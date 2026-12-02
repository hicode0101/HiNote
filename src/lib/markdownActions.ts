import type { EditorView } from "@codemirror/view";
import { undo, redo } from "@codemirror/commands";
import { t } from "./i18n";
import { api, baseName, isImagePath } from "./tauri";
import { refToAbsPath } from "./imgSrc";
import { settings } from "@/stores/settings";
import { confirmDialog } from "@/stores/dialog";
import { showToast } from "@/stores/ui";
import { editor, onContentChange } from "@/stores/editor";
import { stripMarkdownFormatting } from "./markdownStrip";

let view: EditorView | null = null;

/** Register/unregister the live CodeMirror view. */
export function registerEditorView(v: EditorView | null): void {
  view = v;
}

/** Current CodeMirror view; used by the search overlay and format actions. */
export function getEditorView(): EditorView | null {
  return view;
}

function requireView(): EditorView {
  if (!view) throw new Error("editor not ready");
  return view;
}

function focusAndSync(): void {
  if (!view) return;
  view.focus();
  syncFromView();
}

function syncFromView(): void {
  if (!view) return;
  editor.content = view.state.doc.toString();
  editor.dirty = editor.content !== editor.savedContent;
}

/** Wrap the selection (or a placeholder) with the given markers. */
export function wrapSelection(
  before: string,
  after: string = before,
  placeholder = ""
): void {
  const v = requireView();
  const sel = v.state.selection.main;
  const selected = v.state.sliceDoc(sel.from, sel.to);
  const inner = selected || placeholder;
  v.dispatch({
    changes: {
      from: sel.from,
      to: sel.to,
      insert: before + inner + after,
    },
    selection: {
      anchor: sel.from + before.length,
      head: sel.from + before.length + inner.length,
    },
    scrollIntoView: true,
  });
  focusAndSync();
}

function replaceLines(prefixFor: (i: number, count: number) => string): void {
  const v = requireView();
  const sel = v.state.selection.main;
  const fromLine = v.state.doc.lineAt(sel.from);
  const toLine = v.state.doc.lineAt(sel.to);
  const lines: { from: number; to: number; insert: string }[] = [];
  let cursor: { anchor: number } | undefined;
  for (let i = 0, n = fromLine.number; n <= toLine.number; n++, i++) {
    const line = v.state.doc.line(n);
    // Strip an existing heading/quote/list prefix before applying the new one.
    const stripped = line.text.replace(/^\s*(#{1,6}\s|>\s|[-*+]\s\[[ x]\]\s|[-*+]\s|\d+\.\s)/, "");
    const insert = prefixFor(i, toLine.number - fromLine.number + 1) + stripped;
    lines.push({ from: line.from, to: line.to, insert });
    if (i === 0) cursor = { anchor: line.from + insert.length };
  }
  v.dispatch({ changes: lines, selection: cursor, scrollIntoView: true });
  focusAndSync();
}

export function setHeading(level: number): void {
  replaceLines(() => "#".repeat(level) + " ");
}

export function toggleQuote(): void {
  replaceLines(() => "> ");
}

export function bulletList(): void {
  replaceLines(() => "- ");
}

export function numberedList(): void {
  replaceLines((i) => `${i + 1}. `);
}

export function taskList(): void {
  replaceLines(() => "- [ ] ");
}

export function insertBlock(text: string): void {
  const v = requireView();
  const sel = v.state.selection.main;
  const line = v.state.doc.lineAt(sel.to);
  const prefix = line.text.trim() === "" ? "" : "\n";
  v.dispatch({
    changes: {
      from: sel.to,
      to: sel.to,
      insert: prefix + text,
    },
    selection: { anchor: sel.to + prefix.length + text.length },
    scrollIntoView: true,
  });
  focusAndSync();
}

export function insertCodeBlock(): void {
  const v = requireView();
  const sel = v.state.selection.main;
  if (sel.from === sel.to) {
    insertBlock("```\n\n```\n");
    // Move cursor inside the fence.
    if (view) {
      const pos = view.state.selection.main.anchor;
      view.dispatch({ selection: { anchor: pos - 5 } });
      view.focus();
      syncFromView();
    }
    return;
  }
  // 有选中内容：扩展到整行，用围栏包住选中行（``` 必须位于行首才是围栏，
  // 精确贴着选区两端会把行内文本撕开）。选区止于某行行首时视为只选到上一行。
  const firstLine = v.state.doc.lineAt(sel.from);
  const atLineStart = v.state.doc.lineAt(sel.to).from === sel.to;
  const lastLine = atLineStart ? v.state.doc.lineAt(sel.to - 1) : v.state.doc.lineAt(sel.to);
  const head = "```\n";
  const tail = "\n```";
  v.dispatch({
    changes: [
      { from: firstLine.from, to: firstLine.from, insert: head },
      { from: lastLine.to, to: lastLine.to, insert: tail },
    ],
    selection: { anchor: firstLine.from + head.length + (lastLine.to - firstLine.from) },
    scrollIntoView: true,
  });
  focusAndSync();
}

export function insertTable(): void {
  const col = t("toolbar.tableCol");
  const text = `| ${col}1 | ${col}2 | ${col}3 |\n| --- | --- | --- |\n|  |  |  |\n`;
  insertBlock(text);
}

export function insertHorizontalRule(): void {
  insertBlock("\n---\n");
}

/** 在光标处插入 <br/> 换行标签（Markdown 渲染为强制换行）。 */
export function insertBr(): void {
  insertAtCursor("<br/>");
}

export function insertLink(): void {
  wrapSelection("[", "](https://)", "https://");
}

export function doUndo(): void {
  if (!view) return;
  undo(view);
  focusAndSync();
}

export function doRedo(): void {
  if (!view) return;
  redo(view);
  focusAndSync();
}

// ===== Editor context-menu actions (clipboard + selection) =====

/** True when the editor has a non-empty selection. */
export function hasSelection(): boolean {
  if (!view) return false;
  const sel = view.state.selection.main;
  return sel.from !== sel.to;
}

function selectedText(): string {
  if (!view) return "";
  const sel = view.state.selection.main;
  return view.state.sliceDoc(sel.from, sel.to);
}

export function deleteSelection(): void {
  if (!view) return;
  const sel = view.state.selection.main;
  if (sel.from === sel.to) return;
  view.dispatch({
    changes: { from: sel.from, to: sel.to },
    selection: { anchor: sel.from },
  });
  focusAndSync();
}

// ===== Deleting a workspace image offers to remove the physical file =====
// Classic (CodeMirror) edition: the trigger is strict — the selection must be
// exactly one complete image tag (markdown `![](...)` or embedded HTML
// `<img src="…">`) whose target resolves inside the workspace. Partial
// selections / plain text deletions never prompt.

/** Complete inline image tag: `![alt](path)`, `![alt](<path>)`, optional title. */
const MD_IMAGE_FULL_RE = /^!\[([^\]]*)\]\(\s*(?:<([^>]*)>|([^\s)]+))(?:\s+"[^"]*")?\s*\)$/;

/** Complete embedded HTML image tag: `<img src="…" …>`, attributes in any order. */
const IMG_TAG_FULL_RE = /^<img\b[^>]*?\bsrc=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))[^>]*\/?>$/i;

/**
 * When the current selection is exactly one complete image tag (markdown or
 * HTML `<img>`) whose target is a workspace-local image file, return that
 * absolute path.
 */
export function selectionImageFile(): string | null {
  if (!view || !editor.path) return null;
  const sel = view.state.selection.main;
  if (sel.from === sel.to) return null;
  const text = view.state.sliceDoc(sel.from, sel.to).trim();
  const md = MD_IMAGE_FULL_RE.exec(text);
  let dest: string;
  if (md) {
    dest = (md[2] ?? md[3] ?? "").trim();
  } else {
    const img = IMG_TAG_FULL_RE.exec(text);
    if (!img) return null;
    dest = (img[1] ?? img[2] ?? img[3] ?? "").trim();
  }
  if (!dest || /^(https?|data|asset|blob|file):/i.test(dest)) return null;
  const abs = refToAbsPath(dest, editor.path);
  if (!abs || !isImagePath(abs)) return null;
  const ws = settings.workspace?.replace(/[\\/]+$/, "").toLowerCase();
  if (!ws) return null;
  const lower = abs.toLowerCase();
  if (lower !== ws && !lower.startsWith(ws + "\\") && !lower.startsWith(ws + "/")) return null;
  return abs;
}

/**
 * Delete the selection; when it is exactly one workspace image tag, also ask
 * whether to remove the physical file (the tag is removed first — cancel
 * keeps the file on disk).
 */
export async function deleteSelectionCheckingImage(): Promise<void> {
  const v = view;
  if (!v) return;
  const sel = v.state.selection.main;
  if (sel.from === sel.to) return;
  const abs = selectionImageFile();
  v.dispatch({
    changes: { from: sel.from, to: sel.to },
    selection: { anchor: sel.from },
  });
  focusAndSync();
  if (!abs) return;
  const ok = await confirmDialog({
    title: t("dialog.deleteImageTitle"),
    message: t("dialog.deleteImageBody", { names: baseName(abs) }),
    danger: true,
  });
  if (!ok) return;
  try {
    await api.deletePath(abs);
  } catch {
    showToast(t("dialog.deleteImageFailed"));
  }
}

// ===== 预览右键菜单：删除图片 =====

/** Markdown 图片引用（用于在文档源码中定位 `![](...)`）。 */
const MD_IMAGE_REF_RE = /(!\[[^\]]*\]\()(\s*)(<[^>]*>|[^)\n]+?)(\s*\))/g;
/** 内嵌 HTML `<img src="…">`（引号风格各异）。 */
const IMG_SRC_RE = /(<img\b[^>]*?\bsrc=)(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))([^>]*>)/gi;

/**
 * 从文档源码移除所有被 `match` 命中的图片引用（`![](...)` 与 HTML `<img>`）。
 * 整行只承载图片时连行删除，避免留下空行。返回 null 表示没有命中。
 */
function stripImageRefs(
  content: string,
  match: (src: string) => boolean
): string | null {
  const eol = /\r\n/.test(content) ? "\r\n" : "\n";
  const lines = content.split(/\r\n|\n/);
  const out: string[] = [];
  let count = 0;
  for (const line of lines) {
    let local = 0;
    let next = line.replace(MD_IMAGE_REF_RE, (whole: string, _lead: string, _ws: string, dest: string) => {
      let inner = dest.trim();
      if (inner.startsWith("<") && inner.endsWith(">")) inner = inner.slice(1, -1);
      if (inner && match(inner)) {
        local++;
        return "";
      }
      return whole;
    });
    next = next.replace(IMG_SRC_RE, (
      whole: string,
      _lead: string,
      dq: string | undefined,
      sq: string | undefined,
      uq: string | undefined,
      tail: string | undefined
    ) => {
      const src = (dq ?? sq ?? uq ?? "").trim();
      if (src && tail !== undefined && match(src)) {
        local++;
        return "";
      }
      return whole;
    });
    count += local;
    if (local > 0 && next.trim() === "") {
      // 整行只有图片：删除整行，并顺带去掉紧邻的前一个空行，避免留下连续空行
      if (out.length && out[out.length - 1].trim() === "") out.pop();
      continue;
    }
    out.push(next);
  }
  return count > 0 ? out.join(eol) : null;
}

/** 按解析后的绝对路径匹配（覆盖相对/绝对/URL 编码等不同书写形式，斜向归一）。 */
function matchByAbs(abs: string): (src: string) => boolean {
  const target = abs.replace(/\\/g, "/").toLowerCase();
  return (src: string): boolean => {
    if (!editor.path) return false;
    const a = refToAbsPath(src.trim(), editor.path);
    return !!a && a.replace(/\\/g, "/").toLowerCase() === target;
  };
}

/** 按字面量匹配（外部 http/data 图片的 src 原样出现在文档里）。 */
function matchByLiteral(raw: string): (src: string) => boolean {
  const target = raw.trim();
  return (src: string): boolean => src.trim() === target;
}

/**
 * 预览右键“删除图片”：先从文档源码移除图片引用（预览与后台编辑器即时
 * 同步）；图片位于工作区内时，追加确认是否删除物理文件（取消则文件保留）。
 * `abs` 为本地图片绝对路径；外部图片传 null，按 `rawSrc` 字面量匹配。
 */
export async function deletePreviewImage(rawSrc: string, abs: string | null): Promise<void> {
  if (!editor.path) return;
  const src = rawSrc.trim();
  if (!src) return;
  const next = stripImageRefs(editor.content, abs ? matchByAbs(abs) : matchByLiteral(src));
  if (next === null) return;
  onContentChange(next);

  if (!abs || !isImagePath(abs)) return; // 外部/非本地图片：只移除引用
  const ws = settings.workspace?.replace(/[\\/]+$/, "").toLowerCase();
  const lower = abs.toLowerCase();
  if (!ws || (lower !== ws && !lower.startsWith(ws + "\\") && !lower.startsWith(ws + "/"))) return;
  const ok = await confirmDialog({
    title: t("dialog.deleteImageTitle"),
    message: t("dialog.deleteImageBody", { names: baseName(abs) }),
    danger: true,
  });
  if (!ok) return;
  try {
    await api.deletePath(abs);
  } catch {
    showToast(t("dialog.deleteImageFailed"));
  }
}

// ===== 大小写转换（作用于选区，无选区时不动，避免误改与脏标记）=====

function transformSelection(fn: (s: string) => string): void {
  if (!view) return;
  const sel = view.state.selection.main;
  if (sel.from === sel.to) return;
  const text = view.state.sliceDoc(sel.from, sel.to);
  const replaced = fn(text);
  view.dispatch({
    changes: { from: sel.from, to: sel.to, insert: replaced },
    selection: { anchor: sel.from, head: sel.from + replaced.length },
  });
  focusAndSync();
}

export function transformUpper(): void {
  transformSelection((s) => s.toUpperCase());
}

export function transformLower(): void {
  transformSelection((s) => s.toLowerCase());
}

/** 每个单词首字母大写、其余小写（Unicode 感知）。 */
export function transformCapitalize(): void {
  transformSelection((s) =>
    s.toLowerCase().replace(/\p{L}+/gu, (w) => w.charAt(0).toUpperCase() + w.slice(1))
  );
}

/** 清除选中文本的全部 Markdown 标记（工具栏"清除格式"按钮；剥离逻辑见 ./markdownStrip）。 */
export function clearSelectionFormatting(): void {
  transformSelection(stripMarkdownFormatting);
}

async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Clipboard API unavailable (older webview) — ignore.
  }
}

export async function editorCopy(): Promise<void> {
  const text = selectedText();
  if (text) await copyText(text);
}

export async function editorCut(): Promise<void> {
  const text = selectedText();
  if (!text) return;
  await copyText(text);
  deleteSelection();
}

export async function editorPaste(): Promise<void> {
  let text: string;
  try {
    text = await navigator.clipboard.readText();
  } catch {
    return; // clipboard read denied
  }
  if (text) insertAtCursor(text);
}

export function editorSelectAll(): void {
  if (!view) return;
  view.dispatch({
    selection: { anchor: 0, head: view.state.doc.length },
  });
  view.focus();
}

// ===== Clipboard-only menu hooks (read-only preview surface) =====

/** Copy the DOM selection (read-only preview surface, outside CodeMirror). */
export async function copySelectionText(): Promise<void> {
  const text = window.getSelection()?.toString() ?? "";
  if (text) await copyText(text);
}

/** Read the clipboard and insert into the active editable surface. */
export async function pasteFromClipboardIntoActive(): Promise<void> {
  let text = "";
  try {
    text = await navigator.clipboard.readText();
  } catch {
    return; // clipboard read denied
  }
  if (!text) return;
  if (view) insertAtCursor(text);
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function extFromMime(mime: string): string {
  const sub = mime.split("/")[1] || "png";
  return sub.replace("jpeg", "jpg").replace("svg+xml", "svg");
}

/**
 * Save a pasted image next to the current note and return its relative path.
 */
export async function savePastedImage(file: File): Promise<string | null> {
  if (!editor.path) return null;
  const buf = await file.arrayBuffer();
  const b64 = arrayBufferToBase64(buf);
  const ext = file.type.startsWith("image/")
    ? extFromMime(file.type)
    : (file.name.split(".").pop() || "png").toLowerCase();
  return api.savePasteImage(editor.path, ext, b64);
}

export function insertAtCursor(text: string): void {
  const v = requireView();
  const pos = v.state.selection.main.to;
  v.dispatch({
    changes: { from: pos, to: pos, insert: text },
    selection: { anchor: pos + text.length },
    scrollIntoView: true,
  });
  focusAndSync();
}

// ===== 粘贴 HTML → Markdown =====
// 转换逻辑（纯函数）已独立到 ./htmlToMarkdown.ts；此处仅保留依赖
// CodeMirror 视图的语义插入。re-export 保持既有导入路径不变。
export { markdownFromClipboardHtml } from "./htmlToMarkdown";

/**
 * 粘贴语义插入转换结果（替换选区），首尾按需补空行——
 * 表格行/标题紧贴段落文字时不会被解析。
 */
export function insertMarkdownBlock(md: string): void {
  const v = requireView();
  const sel = v.state.selection.main;
  const fromLine = v.state.doc.lineAt(sel.from);
  const toLine = v.state.doc.lineAt(sel.to);
  const before = fromLine.text.slice(0, sel.from - fromLine.from);
  const after = toLine.text.slice(sel.to - toLine.from);
  const prevLine = fromLine.number > 1 ? v.state.doc.line(fromLine.number - 1).text : "";
  const nextLine = toLine.number < v.state.doc.lines ? v.state.doc.line(toLine.number + 1).text : "";
  // 光标行有残留文字 → 需断行 + 空行；行首但上一行非空 → 需一个空行
  const lead = before.trim() !== "" ? "\n\n" : prevLine.trim() !== "" ? "\n" : "";
  const tail = after.trim() !== "" || nextLine.trim() !== "" ? "\n\n" : "";
  const insert = lead + md + tail;
  v.dispatch({
    changes: { from: sel.from, to: sel.to, insert },
    selection: { anchor: sel.from + insert.length },
    scrollIntoView: true,
  });
  focusAndSync();
}

/** Replace the whole document (JSON/XML formatting), keeping undo history. */
export function replaceAllText(text: string): void {
  const v = requireView();
  v.dispatch({
    changes: { from: 0, to: v.state.doc.length, insert: text },
    selection: { anchor: Math.min(text.length, v.state.selection.main.anchor) },
    scrollIntoView: true,
  });
  focusAndSync();
}

// ===== 行尾硬换行补全（行尾两个空格 → Markdown 强制换行）=====

/** 围栏代码块开/闭行（缩进 ≤3 空格的 ``` / ~~~ ）。 */
const FENCE_RE = /^\s{0,3}(`{3,}|~{3,})/;
/** 行尾已是硬换行：≥2 空格、反斜杠或 <br> 标签。 */
const HARD_BREAK_TAIL_RE = /\s{2,}$|\\$|<br\s*\/?>$/i;

/**
 * 整篇检查：为每个会被单个换行折叠的行尾补上两个空格。跳过空行、
 * 围栏代码块内部（尾随空格在代码里有语义）、行尾已是硬换行
 * （空格 / 反斜杠 / <br>）的行，以及文档最后一行（其后没有换行）。
 * 编辑器内部恒为 \n（见 eol.ts），按行切分再合并不改变行尾约定。
 */
export function fixHardBreaks(): void {
  const lines = editor.content.split("\n");
  let inFence = false;
  let fenceChar = "";
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = FENCE_RE.exec(line);
    if (fence) {
      const ch = fence[1][0];
      if (!inFence) {
        inFence = true;
        fenceChar = ch;
      } else if (ch === fenceChar) {
        inFence = false;
      }
      continue; // 围栏行本身不动
    }
    if (inFence) continue;
    if (line.trim() === "") continue;
    if (i === lines.length - 1) continue;
    if (HARD_BREAK_TAIL_RE.test(line)) continue;
    lines[i] = line + "  ";
    count++;
  }
  if (count > 0) {
    replaceAllText(lines.join("\n"));
    showToast(t("format.brFixed", { count }));
  } else {
    showToast(t("format.brAlready"));
  }
}
