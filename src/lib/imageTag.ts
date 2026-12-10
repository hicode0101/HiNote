import { refToAbsPath } from "./imgSrc";
import { baseName } from "./tauri";

/**
 * 图片标签定位与属性改写（共享工具，供图片属性对话框使用）。
 * 命中的引用既可以是 HTML `<img ...>`，也可以是 Markdown `![alt](src)`；
 * 定位策略：优先在给定行范围内找（预览右键命中的 data-line 块，同图多处
 * 引用时精确命中那一处），找不到再全文档兜底。本模块保持纯净：内容与路径
 * 由调用方显式传入、新内容作为结果返回，不直接读写编辑器 store（避免任何
 * 模块实例差异导致读写不同的文档状态）。
 */

/** 文档中的 src 与目标图片是否指向同一文件的匹配器。 */
export interface ImgSrcMatcher {
  /** 工作区内图片的绝对路径：文档引用解析后按绝对路径比对（相对/绝对/URL 编码书写等价）。 */
  abs?: string;
  /** 按字面量比对（外部 http/data 图片的 src，或刚插入的引用原文）。 */
  literal?: string;
}

export interface ImgTagHit {
  /** 起始行（传入行数组内的绝对行索引，0 基） */
  idx: number;
  /** 起始行内偏移 */
  start: number;
  /** 结束行（绝对行索引） */
  endIdx: number;
  /** 结束行内偏移 */
  end: number;
  /** 命中的完整标签文本（可跨行） */
  text: string;
  /** true = HTML `<img>`；false = Markdown `![alt](src)` */
  html: boolean;
  /** 文档中的 src/dest 原文 */
  docSrc: string;
  /** Markdown 形式的 alt（仅 md 形式有） */
  mdAlt?: string;
  /** Markdown 形式的目标原文（可能带尖括号；仅 md 形式有） */
  mdDest?: string;
  /** Markdown 形式的悬停标题 title（仅 md 形式有，无则空串） */
  mdTitle?: string;
}

function normAbs(p: string): string {
  return String(p ?? "").replace(/\\/g, "/").toLowerCase();
}

/**
 * 生成分配给插入 `<img>` 的全局唯一随机 ID（data-img-id 属性值）。
 * 编辑属性时按 ID 在文档中精确定位引用位置——不依赖 src 与本地路径的
 * 解析比对（相对/绝对/URL 编码/大小写等书写差异都不会导致匹配失败）。
 */
export function generateImgId(): string {
  const chars = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 8; i++) s += chars[Math.floor(Math.random() * chars.length)];
  return `img-${s}`;
}

/** 读取 HTML `<img>` 标签上的 data-img-id 属性值（未设置返回 null）。 */
function getImgId(tag: string): string | null {
  const m = /\bdata-img-id=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "").trim() || null : null;
}

/** 构造“文档中的 src 是否命中目标图片”的判定函数。 */
function makeSrcTest(m: ImgSrcMatcher, notePath: string): (docSrc: string) => boolean {
  const absTarget = m.abs ? normAbs(m.abs) : null;
  const litTarget = m.literal ? String(m.literal).trim().toLowerCase() : null;
  return (docSrc: string): boolean => {
    const d = docSrc.trim();
    if (!d) return false;
    if (absTarget && notePath) {
      const a = refToAbsPath(d, notePath);
      if (a && normAbs(a) === absTarget) return true;
    }
    return !!litTarget && d.toLowerCase() === litTarget;
  };
}

/** 去掉 URL 查询串/锚点后取文件名（文档 src 与目标路径的书写形式可能完全不同）。 */
function fileNameOf(p: string): string {
  return baseName(p.split(/[?#]/)[0].trim());
}

/**
 * 按文件名兜底匹配：ID 与路径比对都未命中时的最后防线。插入图片的
 * 文件名含时间戳+随机后缀近乎唯一；同名不同目录的图片理论上可能误中，
 * 但该兜底排在所有精确匹配之后，仅在前四种方式全部失败时使用。
 */
function makeBasenameTest(name: string): (docSrc: string) => boolean {
  const target = name.toLowerCase();
  return (docSrc: string): boolean => {
    const d = docSrc.trim();
    return !!d && fileNameOf(d).toLowerCase() === target;
  };
}

// ===== 标签搜索（在行数组内定位，支持跨行的 HTML 标签） =====

const IMG_TAG_SRC = `\\bsrc=(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`;
const MD_IMAGE_TAG = `!\\[[^\\]]*\\]\\(\\s*(?:<[^>]*>|[^)\\s]+)(?:\\s+"[^"]*")?\\s*\\)`;
/** 解析 Markdown 图片标签：捕获组 1=alt、2=目标原文（可能带尖括号）、3=可选 title */
const MD_IMAGE_PARSE = /^!\[([^\]]*)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+"([^"]*)")?\s*\)/;

/** 去掉 Markdown 目标书写形式的尖括号包裹（`<路径>` → `路径`）。 */
function stripMdBrackets(dest: string): string {
  return dest.startsWith("<") && dest.endsWith(">") ? dest.slice(1, -1) : dest;
}

/** 把拼接后的偏移换算回（绝对行索引, 行内偏移）。 */
function offsetToPos(
  lines: string[],
  offset: number,
  baseLine: number
): { idx: number; col: number } {
  let acc = 0;
  for (let i = 0; i < lines.length; i++) {
    const len = lines[i].length + 1; // join 时补的换行
    if (offset < acc + len) return { idx: baseLine + i, col: offset - acc };
    acc += len;
  }
  const last = lines.length - 1;
  return { idx: baseLine + last, col: lines[last]?.length ?? 0 };
}

function searchBlock(
  lines: string[],
  baseLine: number,
  source: string,
  flags: string,
  test: (text: string) => boolean
): { idx: number; start: number; endIdx: number; end: number; text: string } | null {
  const joined = lines.join("\n");
  const g = new RegExp(source, flags.includes("g") ? flags : flags + "g");
  let m: RegExpExecArray | null;
  while ((m = g.exec(joined))) {
    if (!test(m[0])) continue;
    const startP = offsetToPos(lines, m.index, baseLine);
    const endP = offsetToPos(lines, m.index + m[0].length, baseLine);
    return { idx: startP.idx, start: startP.col, endIdx: endP.idx, end: endP.col, text: m[0] };
  }
  return null;
}

/** 在行数组内查找被 test 命中的图片引用：先 HTML `<img>`，再 Markdown 形式。 */
export function findImageTag(lines: string[], test: (docSrc: string) => boolean, baseLine = 0): ImgTagHit | null {
  const htmlHit = searchBlock(lines, baseLine, `<img\\b[^>]*>`, "gi", (text) => {
    const sm = new RegExp(IMG_TAG_SRC, "i").exec(text);
    return !!sm && test(sm[1] ?? sm[2] ?? sm[3] ?? "");
  });
  if (htmlHit) {
    const sm = new RegExp(IMG_TAG_SRC, "i").exec(htmlHit.text)!;
    return { ...htmlHit, html: true, docSrc: sm[1] ?? sm[2] ?? sm[3] ?? "" };
  }
  const mdHit = searchBlock(lines, baseLine, MD_IMAGE_TAG, "g", (text) => {
    const dm = MD_IMAGE_PARSE.exec(text);
    return !!dm && test(stripMdBrackets(dm[2]).trim());
  });
  if (mdHit) {
    const dm = MD_IMAGE_PARSE.exec(mdHit.text)!;
    return {
      ...mdHit,
      html: false,
      docSrc: stripMdBrackets(dm[2]).trim(),
      mdAlt: dm[1],
      mdDest: dm[2],
      mdTitle: dm[3] ?? "",
    };
  }
  return null;
}

/** 在行数组内按 data-img-id 查找 `<img>` 标签（ID 只存在于 HTML 形式）。 */
export function findImageTagById(lines: string[], id: string, baseLine = 0): ImgTagHit | null {
  const target = id.trim().toLowerCase();
  if (!target) return null;
  const hit = searchBlock(lines, baseLine, `<img\\b[^>]*>`, "gi", (text) => getImgId(text) === target);
  if (!hit) return null;
  const sm = new RegExp(IMG_TAG_SRC, "i").exec(hit.text);
  return { ...hit, html: true, docSrc: sm ? (sm[1] ?? sm[2] ?? sm[3] ?? "") : "" };
}

// ===== 字符串级兜底定位（不经正则：正则在个别运行环境里可能表现不一致） =====

/** 不用正则读取标签属性值（双引号/单引号/无引号）。 */
function simpleAttr(tag: string, name: string): string | null {
  const needle = ` ${name.toLowerCase()}=`;
  const lower = tag.toLowerCase();
  const k = lower.indexOf(needle);
  if (k < 0) return null;
  let i = k + needle.length;
  const q = tag[i];
  if (q === '"' || q === "'") {
    const end = tag.indexOf(q, i + 1);
    return end < 0 ? null : tag.slice(i + 1, end);
  }
  let end = i;
  while (end < tag.length && tag[end] !== " " && tag[end] !== ">") end++;
  return tag.slice(i, end);
}

/**
 * 字符串级定位：在 content 中直接 indexOf 定位标签再向两侧扩展出完整标签。
 * needle 定位到标签内部某处；返回 [起始, 结束]（含）闭区间，未找到返回 null。
 */
function locateTagByNeedle(content: string, needle: string): [number, number] | null {
  const at = content.indexOf(needle);
  if (at < 0) return null;
  const start = content.lastIndexOf("<img", at);
  if (start < 0) return null;
  const end = content.indexOf(">", at);
  if (end < 0) return null;
  return [start, end];
}

/** Markdown 引用（`](` 开头到 `)`）的字符串级定位。 */
function locateMdByNeedle(content: string, needle: string): [number, number] | null {
  const at = content.indexOf(needle);
  if (at < 0) return null;
  const start = content.lastIndexOf("![", at);
  if (start < 0) return null;
  const end = content.indexOf(")", at);
  if (end < 0) return null;
  return [start, end];
}

// ===== HTML 属性读写 =====

/** 替换串转义：`$` 在 replace 的替换串里有特殊含义（$& 等），先翻倍。 */
function escapeReplacement(v: string): string {
  return v.replace(/\$/g, "$$$$");
}

function setHtmlAttr(tag: string, name: string, value: string): string {
  const esc = String(value).replace(/"/g, "&quot;");
  const re = new RegExp(`\\b${name}=(?:"[^"]*"|'[^']*'|[^\\s"'>]+)`, "i");
  if (re.test(tag)) return tag.replace(re, `${name}="${escapeReplacement(esc)}"`);
  // 新属性追加到标签尾部，保持 src/alt 在前、尺寸在后的自然属性顺序
  const close = /(\s*\/?>)$/.exec(tag);
  if (close) {
    return (
      tag.slice(0, tag.length - close[1].length) +
      ` ${name}="${escapeReplacement(esc)}"` +
      close[1]
    );
  }
  return tag.replace(/^<img/i, `<img ${name}="${escapeReplacement(esc)}"`);
}

function removeHtmlAttr(tag: string, name: string): string {
  const re = new RegExp(`\\s*\\b${name}=(?:"[^"]*"|'[^']*'|[^\\s"'>]+)`, "i");
  return tag.replace(re, "");
}

/** 生成 HTML 形式的图片标签；空属性不输出，id 作为 data-img-id 保留。 */
export function buildImgTag(attrs: {
  src: string;
  alt?: string;
  width?: string;
  height?: string;
  id?: string;
}): string {
  const esc = (v: string) => v.replace(/"/g, "&quot;");
  let tag = `<img src="${esc(attrs.src)}"`;
  if (attrs.alt) tag += ` alt="${esc(attrs.alt)}"`;
  if (attrs.width) tag += ` width="${esc(attrs.width)}"`;
  if (attrs.height) tag += ` height="${esc(attrs.height)}"`;
  if (attrs.id) tag += ` data-img-id="${esc(attrs.id)}"`;
  return tag + " />";
}

/** 按新属性改写命中的标签文本；title 仅对 Markdown 形式生效（悬停标题）。 */
function rewriteTag(
  hit: ImgTagHit,
  alt: string,
  width: string,
  height: string,
  newId: string,
  title = ""
): string {
  if (hit.html) {
    // 原位改属性：其余属性原样保留；旧标签缺 data-img-id 时补上，
    // 使后续编辑也能按 ID 精确定位
    let tag = hit.text;
    tag = alt ? setHtmlAttr(tag, "alt", alt) : removeHtmlAttr(tag, "alt");
    tag = width ? setHtmlAttr(tag, "width", width) : removeHtmlAttr(tag, "width");
    tag = height ? setHtmlAttr(tag, "height", height) : removeHtmlAttr(tag, "height");
    if (newId && !getImgId(tag)) tag = setHtmlAttr(tag, "data-img-id", newId);
    return tag;
  }
  // Markdown 形式：设置尺寸需转 HTML（语法带不了尺寸），并补一个随机 ID
  // 锚定后续编辑；只改 alt/title 时保持 Markdown 形式——title 为空即移除
  if (width || height) {
    return buildImgTag({ src: hit.docSrc, alt, width, height, id: newId });
  }
  const dest = hit.mdDest ?? hit.docSrc;
  const titlePart = title ? ` "${title.replace(/"/g, "&quot;")}"` : "";
  return `![${escapeReplacement(alt)}](${dest}${titlePart})`;
}

export interface ApplyImgPropsArgs {
  matcher: ImgSrcMatcher;
  alt: string;
  width: string;
  height: string;
  /** 当前文档内容（调用方显式传入，本模块不读 store）。 */
  content: string;
  /** 当前文档路径（src 绝对路径等价比对需要）。 */
  path: string;
  /** 优先搜索的块行范围（1 基闭区间；0 = 未知 → 全文档兜底）。 */
  lineFrom?: number;
  lineTo?: number;
  /** 插入时分配的 data-img-id（按 ID 精确定位，优先于 src 匹配）。 */
  id?: string;
  /** Markdown 转 HTML 形式时为新标签分配的 data-img-id。 */
  newId?: string;
  /** Markdown 形式的悬停标题（title）；仅对 md 引用生效，空串 = 移除。 */
  title?: string;
}

export interface ApplyImgPropsResult {
  ok: boolean;
  /** ok 时为改写后的完整文档内容（调用方经 onContentChange 落盘）。 */
  content?: string;
  /** !ok 时的失败原因：no-content / no-path / no-hit。 */
  reason?: "no-content" | "no-path" | "no-hit";
}

/**
 * 在文档源码中定位图片引用并写回 alt/width/height 属性。
 * 定位顺序：块内按 ID → 全文档按 ID → 块内按 src（绝对路径/字面量）→
 * 全文档按 src → 块内按文件名 → 全文档按文件名 → 字符串级（纯 indexOf）兜底。
 * 返回 ok=false 时带失败原因码。
 */
export function applyImageProps(args: ApplyImgPropsArgs): ApplyImgPropsResult {
  const content = args.content;
  if (!content) return { ok: false, reason: "no-content" };
  if (!args.path) return { ok: false, reason: "no-path" };
  // 入参统一字符串化：Vue v-model 在 type="number" 输入框上会把用户输入转成
  // number，直接 .trim()/.replace() 会抛 TypeError（已实际发生，见属性对话框）
  const alt = String(args.alt ?? "");
  const width = String(args.width ?? "");
  const height = String(args.height ?? "");
  const id = args.id == null ? undefined : String(args.id);
  const newId = args.newId == null ? undefined : String(args.newId);
  const title = args.title == null ? "" : String(args.title);
  const eol = /\r\n/.test(content) ? "\r\n" : "\n";
  const lines = content.split(/\r\n|\n/);
  const test = makeSrcTest(args.matcher ?? {}, args.path);

  const inBlock = !!(args.lineFrom && args.lineTo);
  const base = inBlock ? args.lineFrom! - 1 : 0;
  const block = inBlock ? lines.slice(base, args.lineTo!) : lines;

  let hit: ImgTagHit | null = null;
  if (id) {
    hit = findImageTagById(block, id, base) ?? findImageTagById(lines, id);
  }
  if (!hit) hit = findImageTag(block, test, base) ?? findImageTag(lines, test);
  if (!hit) {
    // 文件名兜底：目标图片的文件名（时间戳随机名近乎唯一），路径书写差异全兜住
    const nameTarget = fileNameOf(args.matcher?.abs ?? args.matcher?.literal ?? "");
    if (nameTarget) {
      const nameTest = makeBasenameTest(nameTarget);
      hit = findImageTag(block, nameTest, base) ?? findImageTag(lines, nameTest);
    }
  }

  // ===== 字符串级兜底：内容里确认存在 ID/src（includes 为真）但正则搜索未命中时，
  // 用纯 indexOf 直接定位标签（个别 WebView 运行时正则表现与 Node 不一致的保险）。
  let strRange: [number, number] | null = null;
  let strHit: ImgTagHit | null = null;
  if (!hit && id) {
    // 依次尝试：标准书写 / 单引号 / 无引号（不带前导空格，兼容属性前是换行、制表符等）
    strRange =
      locateTagByNeedle(content, `data-img-id="${id}"`) ??
      locateTagByNeedle(content, `data-img-id='${id}'`) ??
      locateTagByNeedle(content, `data-img-id=${id}`);
    if (strRange) {
      const oldTag = content.slice(strRange[0], strRange[1] + 1);
      strHit = { idx: 0, start: 0, endIdx: 0, end: 0, text: oldTag, html: true, docSrc: simpleAttr(oldTag, "src") ?? "" };
    }
    // 终极兜底：诊断保证 content.includes(id) 为真——直接按 ID 子串定位，
    // 再向两侧扩展出包含它的标签边界（不做任何属性名/引号假设）
    if (!strRange) {
      const at = content.indexOf(id);
      if (at >= 0) {
        const start = content.lastIndexOf("<img", at);
        const end = content.indexOf(">", (at + id.length) - 1);
        if (start >= 0 && end > at) {
          strRange = [start, end];
          const oldTag = content.slice(start, end + 1);
          strHit = { idx: 0, start: 0, endIdx: 0, end: 0, text: oldTag, html: true, docSrc: simpleAttr(oldTag, "src") ?? "" };
        }
      }
    }
  }
  if (!hit && !strRange) {
    const lit = args.matcher.literal;
    if (lit) {
      strRange = locateTagByNeedle(content, `src="${lit}"`) ?? locateMdByNeedle(content, `(${lit})`);
      // 终极兜底：同理按 src 子串定位再扩展
      if (!strRange) {
        const at = content.indexOf(lit);
        if (at >= 0) {
          const start = content.lastIndexOf("<img", at);
          const end = content.indexOf(">", (at + lit.length) - 1);
          if (start >= 0 && end > at) strRange = [start, end];
          else {
            const mdStart = content.lastIndexOf("![", at);
            const mdEnd = content.indexOf(")", (at + lit.length) - 1);
            if (mdStart >= 0 && mdEnd > at) strRange = [mdStart, mdEnd];
          }
        }
      }
      if (strRange) {
        const oldTag = content.slice(strRange[0], strRange[1] + 1);
        if (oldTag.startsWith("<img")) {
          strHit = { idx: 0, start: 0, endIdx: 0, end: 0, text: oldTag, html: true, docSrc: simpleAttr(oldTag, "src") ?? lit };
        } else {
          const dm = MD_IMAGE_PARSE.exec(oldTag);
          strHit = {
            idx: 0, start: 0, endIdx: 0, end: 0, text: oldTag, html: false,
            docSrc: dm ? stripMdBrackets(dm[2]).trim() : lit,
            mdAlt: dm ? dm[1] : oldTag.slice(oldTag.indexOf("![") + 2, oldTag.indexOf("](")),
            mdDest: dm ? dm[2] : undefined,
            mdTitle: dm?.[3] ?? "",
          };
        }
      }
    }
  }
  if (strRange && strHit) {
    // 直接在整篇内容上做子串替换（不经行数组/正则）
    const next = content.slice(0, strRange[0]) + rewriteTag(strHit, alt, width, height, newId ?? "", title) + content.slice(strRange[1] + 1);
    return { ok: true, content: next };
  }
  if (!hit) {
    // 仍失败：输出可用于排查的原始上下文（字符码级别，暴露不可见字符）
    const idx = content.indexOf("<img");
    console.error("[imgprop] locate failed detail", {
      reason: "no-hit",
      id: args.id,
      literal: args.matcher.literal,
      abs: args.matcher.abs,
      imgAt: idx,
      around: idx >= 0 ? JSON.stringify(content.slice(Math.max(0, idx - 20), idx + 140)) : null,
      headCharCodes: idx >= 0 ? Array.from(content.slice(idx, idx + 12)).map((c) => c.codePointAt(0)) : null,
      rawImgExec: /<img/gi.exec(content)?.[0] ?? null,
      lineCount: lines.length,
      path: args.path,
    });
    return { ok: false, reason: "no-hit" };
  }

  const newTag = rewriteTag(hit, alt, width, height, newId ?? "", title);
  const prefix = lines[hit.idx].slice(0, hit.start);
  const suffix = lines[hit.endIdx].slice(hit.end);
  lines.splice(hit.idx, hit.endIdx - hit.idx + 1, prefix + newTag + suffix);
  return { ok: true, content: lines.join(eol) };
}
