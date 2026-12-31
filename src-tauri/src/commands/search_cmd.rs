//! 工作区全文搜索：文件 / 文件夹名称匹配 + 受支持文本类文件的内容匹配。
//!
//! 设计要点（保证“搜索不卡死、体验流畅”）：
//! - 命令为 async，实际遍历在 `spawn_blocking` 线程池执行，绝不阻塞主线程；
//! - 每轮搜索持有一个自增代号，新一轮搜索会让旧遍历在中途提前退出（取消）；
//! - 通过 `Channel` 边搜边推送增量命中，最后推送 Done（总数 + 是否截断）；
//! - 20 秒时间预算 + 条目数 / 结果数上限，超限返回已收集结果（truncated 标记）；
//! - 内容匹配仅针对目录树支持的文本类文件（20+ 语言，PDF / 图片等二进制除外），
//!   单文件上限 2 MiB，复用 encoding 模块自动识别 UTF-8 / UTF-16 / GBK 等编码。

use serde::Serialize;
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::State;

use crate::commands::encoding;
use crate::commands::fs_cmds::{file_type_of, is_ignored_dir, workspace_root};
use crate::config::AppState;

/// 搜索代号：每次请求自增；旧请求在循环检查时发现代号过期即提前返回。
static SEARCH_GEN: AtomicU64 = AtomicU64::new(0);

/// 内容搜索单文件大小上限（更大的文件跳过内容匹配，仅保留名称匹配）。
const MAX_CONTENT_BYTES: u64 = 2 * 1024 * 1024;
/// 命中位置前后保留的上下文字节数（中文约 1/3 于此的字符数）。
const SNIPPET_RADIUS: usize = 96;
/// 单次搜索的时间预算，超时返回已收集的部分结果。
/// 搜索在后台线程执行、不阻塞 UI；预算放宽到 20s，避免机械盘/杀软首次扫描
/// 目录时过早截断，导致后面的子目录永远搜不到。
const TIME_BUDGET: Duration = Duration::from_secs(20);
/// 内容匹配并发线程上限（I/O + 解码/匹配可并行，显著缩短冷缓存下的首次搜索）。
const MAX_SCAN_THREADS: usize = 8;
/// 遍历条目数硬上限（防御病态目录树）。
const MAX_ENTRIES: usize = 200_000;

#[derive(Debug, Clone, Serialize)]
pub struct SearchHit {
    pub path: String,
    /// 相对工作区根的目录部分（根目录下的条目为空串）。
    pub rel_dir: String,
    pub name: String,
    /// "dir" | "file"
    pub kind: String,
    /// 与目录树一致的 file_type 标识（文件夹为空串）。
    pub file_type: String,
    /// "name"（名称命中）| "content"（内容命中）
    pub matched: String,
    /// 内容命中时首处匹配的上下文片段（原文大小写展示）。
    pub snippet: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct SearchOut {
    pub hits: Vec<SearchHit>,
    /// 因超时 / 上限提前截断时为 true。
    pub truncated: bool,
}

/// 流式搜索事件：`hits` 推送本次新增命中（增量），`done` 表示搜索结束。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SearchEvent {
    Hits { hits: Vec<SearchHit> },
    Done { total: usize, truncated: bool },
}

#[tauri::command]
pub async fn search_workspace(
    state: State<'_, AppState>,
    query: String,
    limit: Option<u32>,
    on_event: Channel<SearchEvent>,
) -> Result<SearchOut, String> {
    let root = workspace_root(&state)?;
    let q = query.trim().to_string();
    if q.is_empty() {
        return Ok(SearchOut {
            hits: Vec::new(),
            truncated: false,
        });
    }
    // 新搜索使旧搜索失效：旧任务在下一次循环检查时退出。
    let gen = SEARCH_GEN.fetch_add(1, Ordering::Relaxed) + 1;
    let limit = limit.unwrap_or(100).max(1) as usize;
    tauri::async_runtime::spawn_blocking(move || run_search(root, q, limit, gen, &on_event))
        .await
        .map_err(|e| e.to_string())
}

struct FileCandidate {
    path: PathBuf,
    name: String,
    kind: &'static str,
}

struct Collector {
    root: PathBuf,
    needle: String,
    deadline: Instant,
    gen: u64,
    entries_seen: usize,
    truncated: bool,
    dirs: Vec<SearchHit>,
    name_files: Vec<SearchHit>,
    /// 待做内容匹配的文本类文件（遍历阶段只收集路径，不读文件内容）。
    files: Vec<FileCandidate>,
}

impl Collector {
    /// 被新一轮搜索取代。
    fn superseded(&self) -> bool {
        SEARCH_GEN.load(Ordering::Relaxed) != self.gen
    }

    /// 每处理一个条目前调用：被取代 / 条目超量 / 超时时中止遍历。
    fn should_stop(&mut self) -> bool {
        if self.superseded() {
            return true;
        }
        if self.entries_seen >= MAX_ENTRIES || Instant::now() >= self.deadline {
            self.truncated = true;
            return true;
        }
        false
    }
}

fn run_search(
    root: PathBuf,
    query: String,
    limit: usize,
    gen: u64,
    on_event: &Channel<SearchEvent>,
) -> SearchOut {
    let deadline = Instant::now() + TIME_BUDGET;
    let mut c = Collector {
        needle: query.to_ascii_lowercase(),
        deadline,
        root: root.clone(),
        gen,
        entries_seen: 0,
        truncated: false,
        dirs: Vec::new(),
        name_files: Vec::new(),
        files: Vec::new(),
    };
    walk_tree(&mut c);
    sort_bucket(&mut c.dirs);
    sort_bucket(&mut c.name_files);
    let mut hits = std::mem::take(&mut c.dirs);
    hits.append(&mut c.name_files);

    // 目录名 / 文件名命中优先于内容命中；名称命中已覆盖整个工作区。
    if hits.len() >= limit {
        let truncated = c.truncated || hits.len() > limit || !c.files.is_empty();
        hits.truncate(limit);
        if !hits.is_empty() {
            let _ = on_event.send(SearchEvent::Hits {
                hits: hits.clone(),
            });
        }
        let out = SearchOut { hits, truncated };
        let _ = on_event.send(SearchEvent::Done {
            total: out.hits.len(),
            truncated: out.truncated,
        });
        return out;
    }

    // 名称命中先整批推送；内容命中由 scan_contents 每发现一条立即推送。
    if !hits.is_empty() {
        let _ = on_event.send(SearchEvent::Hits {
            hits: hits.clone(),
        });
    }
    let remaining = limit - hits.len();
    let (mut content_hits, content_truncated) = scan_contents(&c, remaining, on_event);
    c.truncated |= content_truncated;
    sort_bucket(&mut content_hits);
    hits.append(&mut content_hits);
    let out = SearchOut {
        hits,
        truncated: c.truncated,
    };
    let _ = on_event.send(SearchEvent::Done {
        total: out.hits.len(),
        truncated: out.truncated,
    });
    out
}

fn sort_bucket(bucket: &mut [SearchHit]) {
    bucket.sort_by(|a, b| a.path.to_ascii_lowercase().cmp(&b.path.to_ascii_lowercase()));
}

/// 广度优先遍历工作区，收集目录名命中、文件名命中和待做内容匹配的文件。
/// 不再按深度优先读完一棵子树才看下一个目录，任何子目录都能被均匀覆盖。
fn walk_tree(c: &mut Collector) {
    let root = c.root.clone();
    let mut queue: VecDeque<(PathBuf, usize)> = VecDeque::new();
    queue.push_back((root.clone(), 0));
    while let Some((dir, depth)) = queue.pop_front() {
        if c.should_stop() {
            return;
        }
        let Ok(read) = fs::read_dir(&dir) else {
            continue;
        };
        let mut entries: Vec<_> = read.filter_map(|e| e.ok()).collect();
        entries.sort_by_key(|e| e.file_name());
        for entry in entries {
            c.entries_seen += 1;
            if c.should_stop() {
                return;
            }
            let path = entry.path();
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            let name = entry.file_name().to_string_lossy().to_string();
            if ft.is_dir() {
                if is_ignored_dir(&name) {
                    continue;
                }
                if name.to_ascii_lowercase().contains(&c.needle) {
                    c.dirs
                        .push(make_hit(&root, &path, &name, "dir", "", "name", None));
                }
                if depth < 10 {
                    queue.push_back((path, depth + 1));
                }
            } else if ft.is_file() {
                // 仅目录树可见的类型参与搜索（与 file_type_of 一致的 20+ 类型）。
                let Some(kind) = file_type_of(&path) else {
                    continue;
                };
                if name.to_ascii_lowercase().contains(&c.needle) {
                    c.name_files
                        .push(make_hit(&root, &path, &name, "file", kind, "name", None));
                    continue; // 名称已命中，无需再做内容匹配
                }
                if kind == "pdf" || kind == "image" {
                    continue; // 二进制类型不做全文匹配
                }
                c.files.push(FileCandidate { path, name, kind });
            }
        }
    }
}

/// 并行扫描候选文件内容，返回内容命中与“是否因上限/超时被截断”。
/// 每个文件分配前检查取消标记、搜索代号与截止时间，新一轮搜索可立即中止旧任务；
/// 每发现一条命中就通过 `on_event` 立即推给前端，实现边搜边出结果。
fn scan_contents(
    c: &Collector,
    remaining: usize,
    on_event: &Channel<SearchEvent>,
) -> (Vec<SearchHit>, bool) {
    let files = &c.files;
    if remaining == 0 || files.is_empty() {
        return (Vec::new(), false);
    }
    let threads = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4)
        .clamp(1, MAX_SCAN_THREADS)
        .min(files.len());
    let next = AtomicUsize::new(0);
    let processed = AtomicUsize::new(0);
    let found = AtomicUsize::new(0);
    let stop = AtomicBool::new(false);
    let root = &c.root;
    let needle = c.needle.as_str();
    let deadline = c.deadline;
    let gen = c.gen;

    let buckets: Vec<Vec<SearchHit>> = std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(threads);
        for _ in 0..threads {
            let next = &next;
            let processed = &processed;
            let found = &found;
            let stop = &stop;
            handles.push(scope.spawn(move || {
                let mut local = Vec::new();
                loop {
                    if stop.load(Ordering::Relaxed)
                        || SEARCH_GEN.load(Ordering::Relaxed) != gen
                        || Instant::now() >= deadline
                    {
                        stop.store(true, Ordering::Relaxed);
                        break;
                    }
                    let i = next.fetch_add(1, Ordering::Relaxed);
                    if i >= files.len() {
                        break;
                    }
                    let file = &files[i];
                    let matched = first_match_snippet(&file.path, needle);
                    processed.fetch_add(1, Ordering::Relaxed);
                    if let Some(snippet) = matched {
                        if found.fetch_add(1, Ordering::Relaxed) < remaining {
                            let hit = make_hit(
                                root,
                                &file.path,
                                &file.name,
                                "file",
                                file.kind,
                                "content",
                                Some(snippet),
                            );
                            let _ = on_event.send(SearchEvent::Hits {
                                hits: vec![hit.clone()],
                            });
                            local.push(hit);
                            if found.load(Ordering::Relaxed) >= remaining {
                                stop.store(true, Ordering::Relaxed);
                                break;
                            }
                        } else {
                            stop.store(true, Ordering::Relaxed);
                            break;
                        }
                    }
                }
                local
            }));
        }
        handles
            .into_iter()
            .filter_map(|h| h.join().ok())
            .collect()
    });

    let mut out = Vec::new();
    for mut bucket in buckets {
        out.append(&mut bucket);
    }
    let superseded = SEARCH_GEN.load(Ordering::Relaxed) != gen;
    let scanned = processed.load(Ordering::Relaxed);
    let matched = found.load(Ordering::Relaxed);
    let truncated = !superseded && (scanned < files.len() || matched > remaining);
    (out, truncated)
}

fn make_hit(
    root: &Path,
    path: &Path,
    name: &str,
    kind: &str,
    file_type: &str,
    matched: &str,
    snippet: Option<String>,
) -> SearchHit {
    let rel = path
        .strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .to_string();
    let rel_dir = match rel.rfind(['\\', '/']) {
        Some(i) => rel[..i].to_string(),
        None => String::new(),
    };
    SearchHit {
        path: path.to_string_lossy().to_string(),
        rel_dir,
        name: name.to_string(),
        kind: kind.into(),
        file_type: file_type.into(),
        matched: matched.into(),
        snippet,
    }
}

/// 读取文件（自动识别编码）并做大小写不敏感查找，命中时返回上下文片段。
/// 仅匹配 ASCII 大小写（与常规编辑器行为一致），中英文均可正常检索。
fn first_match_snippet(path: &Path, needle: &str) -> Option<String> {
    let Ok(meta) = fs::metadata(path) else {
        return None;
    };
    if meta.len() == 0 || meta.len() > MAX_CONTENT_BYTES {
        return None;
    }
    let Ok(bytes) = fs::read(path) else {
        return None;
    };
    // 快速路径：绝大多数笔记/源码是合法 UTF-8，直接在字节上匹配并构造片段，
    // 免去整文件复制、转小写副本和编码检测的开销。
    if let Ok(text) = std::str::from_utf8(&bytes) {
        let idx = find_ascii_ci(text.as_bytes(), needle.as_bytes())?;
        return Some(build_snippet(text, idx, needle.len()));
    }
    let enc = encoding::detect(&bytes);
    let text = encoding::decode(&bytes, &enc);
    // to_ascii_lowercase 保持字节长度与字符边界不变，命中位置可直接映射回原文。
    let lower = text.to_ascii_lowercase();
    let idx = lower.find(needle)?;
    Some(build_snippet(&text, idx, needle.len()))
}

/// 字节级 ASCII 大小写不敏感查找（UTF-8 多字节部分按原字节精确匹配）。
/// `needle` 已由调用方转成 ASCII 小写；返回值是 `needle` 在原文中的字节偏移。
fn find_ascii_ci(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    if needle.len() > haystack.len() {
        return None;
    }
    let first = needle[0];
    let first_upper = first.to_ascii_uppercase();
    let end = haystack.len() - needle.len();
    let mut i = 0;
    while i <= end {
        let b = haystack[i];
        if b == first || b == first_upper {
            let mut matched = true;
            for (j, &nb) in needle.iter().enumerate().skip(1) {
                let hb = haystack[i + j];
                if hb != nb && hb != nb.to_ascii_uppercase() {
                    matched = false;
                    break;
                }
            }
            if matched {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

fn build_snippet(text: &str, idx: usize, needle_len: usize) -> String {
    let start = floor_boundary(text, idx.saturating_sub(SNIPPET_RADIUS));
    let end = ceil_boundary(text, (idx + needle_len + SNIPPET_RADIUS).min(text.len()));
    let raw = &text[start..end];
    // 折叠换行与连续空白，保证结果里单行展示。
    let mut folded = String::with_capacity(raw.len());
    let mut prev_ws = false;
    for ch in raw.chars() {
        if ch.is_whitespace() {
            if !prev_ws {
                folded.push(' ');
                prev_ws = true;
            }
        } else {
            folded.push(ch);
            prev_ws = false;
        }
    }
    let mut out = folded.trim().to_string();
    if start > 0 {
        out.insert(0, '…');
    }
    if end < text.len() {
        out.push('…');
    }
    out
}

fn floor_boundary(s: &str, mut i: usize) -> usize {
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn ceil_boundary(s: &str, mut i: usize) -> usize {
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::encoding::{encode, Encoding};
    use std::sync::atomic::AtomicU32;

    static SEQ: AtomicU32 = AtomicU32::new(0);

    fn gen() -> u64 {
        // 测试互相并行，不能各自递增共享代号（会互相取消）；
        // 直接读取当前值：测试期间没有真实搜索递增它，因此不会失效。
        SEARCH_GEN.load(Ordering::Relaxed)
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "hinote_search_{}_{}_{}",
            tag,
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    /// 不关心流式事件时的测试包装。
    fn run_search_out(root: PathBuf, query: String, limit: usize, gen: u64) -> SearchOut {
        let channel = Channel::<SearchEvent>::new(|_| Ok(()));
        run_search(root, query, limit, gen, &channel)
    }

    #[test]
    fn streams_incremental_hits_then_done() {
        use std::sync::{Arc, Mutex};
        let root = temp_dir("stream");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("needle-name.md"), "plain body").unwrap();
        fs::write(root.join("sub").join("a.txt"), "first NEEDLE hit").unwrap();
        fs::write(root.join("sub").join("b.txt"), "second needle hit").unwrap();

        let captured: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let sink = captured.clone();
        let channel = Channel::<SearchEvent>::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                sink.lock().unwrap().push(json);
            }
            Ok(())
        });
        let out = run_search(root.clone(), "needle".into(), 50, gen(), &channel);
        assert_eq!(out.hits.len(), 3, "{:?}", out.hits);

        let events = captured.lock().unwrap();
        let parsed: Vec<serde_json::Value> = events
            .iter()
            .map(|s| serde_json::from_str(s).expect("valid event json"))
            .collect();
        assert!(parsed.len() >= 3, "expected name batch + content hits + done: {parsed:?}");
        let done = parsed.last().unwrap();
        assert_eq!(done["kind"], "done");
        assert_eq!(done["total"], 3);
        assert_eq!(done["truncated"], false);

        let streamed: usize = parsed
            .iter()
            .filter(|e| e["kind"] == "hits")
            .map(|e| e["hits"].as_array().unwrap().len())
            .sum();
        assert_eq!(streamed, 3, "streamed hit count should equal final total");
        // 名称命中整批先送达，内容命中随后到达。
        assert_eq!(parsed[0]["kind"], "hits");
        assert!(parsed[0]["hits"].as_array().unwrap().iter().any(|h| h["matched"] == "name"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn finds_dir_file_and_content_matches() {
        let root = temp_dir("basic");
        fs::create_dir_all(root.join("sub")).unwrap();
        fs::write(root.join("项目笔记.md"), "# hello\nworld").unwrap();
        fs::write(root.join("sub").join("plain.txt"), "body with NEEDLE inside").unwrap();
        fs::write(root.join("sub").join("other.md"), "nothing relevant").unwrap();

        // 名称命中
        let out = run_search_out(root.clone(), "项目".into(), 50, gen());
        assert_eq!(out.hits.len(), 1, "{:?}", out.hits);
        assert_eq!(out.hits[0].matched, "name");
        assert_eq!(out.hits[0].rel_dir, "");

        // 内容命中 + 相对目录 + 片段保留原文大小写
        let out = run_search_out(root.clone(), "needle".into(), 50, gen());
        assert_eq!(out.hits.len(), 1, "{:?}", out.hits);
        assert_eq!(out.hits[0].matched, "content");
        assert_eq!(out.hits[0].rel_dir, "sub");
        assert!(
            out.hits[0].snippet.as_deref().unwrap().contains("NEEDLE"),
            "snippet: {:?}",
            out.hits[0].snippet
        );

        // 文件夹名命中（大小写不敏感）
        let out = run_search_out(root.clone(), "SUB".into(), 50, gen());
        assert_eq!(out.hits.len(), 1);
        assert_eq!(out.hits[0].kind, "dir");

        // 无匹配
        let out = run_search_out(root.clone(), "zzz-not-there".into(), 50, gen());
        assert!(out.hits.is_empty());
        assert!(!out.truncated);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn name_match_wins_over_content() {
        let root = temp_dir("dup");
        fs::write(root.join("report.md"), "report body").unwrap();
        let out = run_search_out(root.clone(), "report".into(), 50, gen());
        assert_eq!(out.hits.len(), 1);
        assert_eq!(out.hits[0].matched, "name");
        assert!(out.hits[0].snippet.is_none());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn respects_limit_and_marks_truncated() {
        let root = temp_dir("limit");
        for i in 0..5 {
            fs::write(root.join(format!("note{i}.md")), "hit".to_string()).unwrap();
        }
        let out = run_search_out(root.clone(), "hit".into(), 2, gen());
        assert!(out.truncated);
        assert_eq!(out.hits.len(), 2);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn searches_nested_subdirectories_completely() {
        let root = temp_dir("nested");
        // 模拟真实工作区：多个子目录并列，且目标文件藏在较深层、名字靠后的目录里。
        fs::create_dir_all(root.join("a").join("deep").join("deeper")).unwrap();
        fs::create_dir_all(root.join("middle")).unwrap();
        fs::create_dir_all(root.join("z-last")).unwrap();
        fs::write(root.join("README.md"), "root file mentions KEYWORD too").unwrap();
        fs::write(
            root.join("z-last").join("note.md"),
            "子目录深处的唯一标记甲乙丙丁",
        )
        .unwrap();
        fs::write(
            root.join("a").join("deep").join("deeper").join("plain.txt"),
            "another KEYWORD in nested dir",
        )
        .unwrap();

        let out = run_search_out(root.clone(), "甲乙丙丁".into(), 100, gen());
        assert_eq!(out.hits.len(), 1, "{:?}", out.hits);
        assert_eq!(out.hits[0].matched, "content");
        assert_eq!(out.hits[0].name, "note.md");
        assert!(out.hits[0].path.contains("z-last"));

        let out = run_search_out(root.clone(), "keyword".into(), 100, gen());
        let names: Vec<_> = out.hits.iter().map(|h| h.name.as_str()).collect();
        assert!(names.contains(&"README.md"), "{:?}", out.hits);
        assert!(names.contains(&"plain.txt"), "{:?}", out.hits);
        assert!(names.contains(&"note.md") == false);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn ascii_case_insensitive_byte_match_keeps_utf8_snippets() {
        assert_eq!(find_ascii_ci(b"Hello World", b"world"), Some(6));
        assert_eq!(find_ascii_ci("中文 ABC 结尾".as_bytes(), b"abc"), Some(7));
        assert_eq!(find_ascii_ci(b"abc", b"abcd"), None);
        assert_eq!(find_ascii_ci("中文内容".as_bytes(), "中文".as_bytes()), Some(0));
        assert_eq!(find_ascii_ci(b"aaaaaB", b"aab"), Some(3));
    }

    #[test]
    fn searches_gbk_encoded_content() {
        let root = temp_dir("gbk");
        let text = "中文测试内容，用于验证工作区全文搜索对 GBK 编码文件的匹配能力，样本足够长以便稳定识别编码。";
        let bytes = encode(text, &Encoding::Ansi("gbk".into()));
        fs::write(root.join("legacy.txt"), bytes).unwrap();
        let out = run_search_out(root.clone(), "全文搜索".into(), 50, gen());
        assert_eq!(out.hits.len(), 1, "{:?}", out.hits);
        let snippet = out.hits[0].snippet.clone().unwrap();
        assert!(snippet.contains("全文搜索"), "snippet: {snippet}");
        let _ = fs::remove_dir_all(&root);
    }
}
