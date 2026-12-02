// ===== 剪贴板 HTML → Markdown（纯转换逻辑）=====
//
// 独立于编辑器的纯函数模块：输入剪贴板里的 text/html，输出 Markdown 文本；
// 返回 null 表示不含富文本特征，由调用方走编辑器默认的纯文本粘贴。
// 支持：表格、标题（h1-h6 标签与 font-size 样式标题）、段落/列表/引用/代码块/
// 分隔线、行内粗斜删除/行内代码/链接/图片；同时识别部分编辑器的自定义块标记
// （yne-bulb-block 的 quote/code/hr div，如语雀导出的 HTML）。

/** 触发转换的富文本特征：含任一标记才值得走 HTML 解析，否则按纯文本粘贴。 */
const RICH_HTML_MARKS =
  /<table[\s>]|<blockquote[\s>]|<pre[\s>]|<h[1-6][\s>]|<(ul|ol|li)[\s>]|<(strong|b|em|i|del|s|strike)[\s>]|<code[\s>]|<img[\s>]|<hr[\s>]|<a[\s][^>]*href|font-size\s*:|font-weight\s*:|yne-bulb-block=/i;

/** 标题判定的最小字号（px）：正文一般 14-16px，≥20px 视为标题样式。 */
const MIN_HEADING_PX = 20;

/** 表格单元格文本：<br> 折叠为空格，内部空白（含 &nbsp;）压缩，竖线转义。 */
function cellText(cell: Element): string {
  const clone = cell.cloneNode(true) as Element;
  clone.querySelectorAll("br").forEach((br) => br.replaceWith(document.createTextNode(" ")));
  return clone.textContent?.replace(/\s+/g, " ").trim().replace(/\|/g, "\\|") ?? "";
}

/** 行内片段整理：归一化 CRLF、压缩空格（保留换行）、去首尾空白。 */
function tidy(s: string): string {
  return s
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** 元素内部是否含块级子元素（需要递归展开，而非当作一行行内文本）。 */
function hasBlockChild(el: Element): boolean {
  return !!el.querySelector("table, p, div, ul, ol, blockquote, pre, h1, h2, h3, h4, h5, h6");
}

/** 解析元素 style 属性为小写键值表（无 style 时返回空表）。 */
function styleOf(el: Element): Record<string, string> {
  const out: Record<string, string> = {};
  const style = el.getAttribute("style");
  if (!style) return out;
  for (const decl of style.split(";")) {
    const i = decl.indexOf(":");
    if (i <= 0) continue;
    out[decl.slice(0, i).trim().toLowerCase()] = decl.slice(i + 1).trim().toLowerCase();
  }
  return out;
}

/** font-size 值 → px 数值（px/pt，其余单位或无法解析返回 0）。 */
function fontSizePx(v: string): number {
  const m = /^(\d+(?:\.\d+)?)\s*(px|pt)$/.exec(v);
  if (!m) return 0;
  return m[2] === "pt" ? Number(m[1]) * (4 / 3) : Number(m[1]);
}

/** 字号 → 标题级别：≥28px→1，≥24px→2，≥20px→3。 */
function fontSizeToLevel(px: number): number {
  if (px >= 28) return 1;
  if (px >= 24) return 2;
  return 3;
}

/**
 * 段落是否应映射为标题：部分编辑器（如语雀导出）不用 <h1>-<h6>，
 * 而把标题文字整体包在 font-size ≥20px 的 span 里。
 * 仅当段落文本全部来自同一字号的这类 span 时才认定（混排视为正文段落）。
 */
function headingLevelOfParagraph(el: Element): number {
  const text = (el.textContent ?? "").trim();
  if (!text) return 0;
  const spans = Array.from(el.querySelectorAll("span[style]"));
  let size = -1;
  for (const span of spans) {
    const spanText = (span.textContent ?? "").trim();
    if (!spanText) continue;
    const px = fontSizePx(styleOf(span)["font-size"] ?? "");
    if (px >= MIN_HEADING_PX) {
      if (size === -1) size = Math.round(px);
      else if (size !== Math.round(px)) return 0; // 多种大字号混排 → 非标题
    } else if (px > 0) {
      return 0; // 含小字号正文 span → 混排段落
    }
  }
  if (size <= 0) return 0;
  // 段落文本必须全部来自这些大字号 span
  let covered = 0;
  for (const span of spans) {
    if (fontSizePx(styleOf(span)["font-size"] ?? "") >= MIN_HEADING_PX) {
      covered += (span.textContent ?? "").trim().length;
    }
  }
  return covered >= text.length ? fontSizeToLevel(size) : 0;
}

/** 行内节点 → Markdown 行内文本（粗/斜/删除线/行内代码/链接/图片/样式 span）。 */
function inlineToMarkdown(node: Node, skip: ReadonlySet<Element>): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (node.nodeType !== Node.ELEMENT_NODE) return "";
  const el = node as Element;
  if (skip.has(el)) return "";
  const wrap = (mark: string): string => {
    const t = tidy(inlineOfChildren(el, skip));
    return t ? mark + t + mark : "";
  };
  switch (el.tagName.toLowerCase()) {
    case "br":
      return "\n";
    case "strong":
    case "b":
      return wrap("**");
    case "em":
    case "i":
      return wrap("*");
    case "del":
    case "s":
    case "strike":
      return wrap("~~");
    case "code": {
      const t = (el.textContent ?? "").trim();
      return t ? "`" + t.replace(/`/g, "'") + "`" : "";
    }
    case "a": {
      const t = tidy(inlineOfChildren(el, skip));
      const href = el.getAttribute("href") ?? "";
      if (t && href && !/^(javascript:|#)/i.test(href)) return `[${t}](${href})`;
      return t;
    }
    case "img": {
      const src = el.getAttribute("src") ?? "";
      return src ? `![${(el.getAttribute("alt") ?? "").trim()}](${src})` : "";
    }
    case "span": {
      // 样式 span：Word/WPS/语雀等编辑器用 style 表达粗斜，Markdown 无法
      // 表示的下划线/颜色/字号降级为普通文本（保留子节点内容）。
      const st = styleOf(el);
      const weight = parseInt(st["font-weight"] ?? "", 10);
      const bold = st["font-weight"] === "bold" || (Number.isFinite(weight) && weight >= 600);
      const italic = st["font-style"] === "italic";
      if (!bold && !italic) return inlineOfChildren(el, skip);
      return wrap(bold && italic ? "***" : bold ? "**" : "*");
    }
    case "u":
      // 下划线无 Markdown 对应语法：保留内容、丢弃样式
      return inlineOfChildren(el, skip);
    case "script":
    case "style":
    case "meta":
    case "link":
      return "";
    default:
      return inlineOfChildren(el, skip);
  }
}

function inlineOfChildren(el: Element, skip: ReadonlySet<Element> = new Set()): string {
  let s = "";
  for (const n of Array.from(el.childNodes)) s += inlineToMarkdown(n, skip);
  return s;
}

/** 单个 <table> → Markdown 表格（首个行为表头）。 */
function tableToMarkdown(table: Element): string | null {
  const rows: string[][] = [];
  let width = 0;
  for (const tr of table.querySelectorAll("tr")) {
    const cells = Array.from(tr.querySelectorAll("td, th"));
    if (!cells.length) continue;
    const row: string[] = [];
    for (const cell of cells) {
      const span = Math.max(1, parseInt(cell.getAttribute("colspan") ?? "1", 10) || 1);
      const text = cellText(cell);
      for (let i = 0; i < span; i++) row.push(text);
    }
    rows.push(row);
    width = Math.max(width, row.length);
  }
  if (!rows.length || width === 0) return null;
  // 补齐为矩形（列数 = 最宽行；不足的补空单元格）
  const pad = (row: string[]) => {
    const filled = row.slice(0, width);
    while (filled.length < width) filled.push("");
    return filled;
  };
  return [
    "| " + pad(rows[0]).join(" | ") + " |",
    "| " + Array.from({ length: width }, () => "---").join(" | ") + " |",
    ...rows.slice(1).map((r) => "| " + pad(r).join(" | ") + " |"),
  ].join("\n");
}

/** 列表（含嵌套）→ "- " / "1. " 行，子列表缩进两空格。 */
function listToLines(list: Element, depth: number): string {
  const ordered = list.tagName.toLowerCase() === "ol";
  const indent = "  ".repeat(depth);
  const lines: string[] = [];
  let n = 1;
  for (const li of Array.from(list.children)) {
    if (li.tagName.toLowerCase() !== "li") continue;
    const nested = Array.from(li.children).filter((c) =>
      ["ul", "ol"].includes(c.tagName.toLowerCase())
    );
    const text = tidy(inlineOfChildren(li, new Set(nested)));
    lines.push(indent + (ordered ? `${n++}. ` : "- ") + text);
    for (const nl of nested) lines.push(listToLines(nl, depth + 1));
  }
  return lines.filter(Boolean).join("\n");
}

/** 行内文本 → 行数组（显式换行作为分行依据）。 */
function tidyTextLines(s: string): string[] {
  return tidy(s)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/** 引用块内部（含块级子元素）→ 行数组。 */
function quoteInnerLines(el: Element): string[] {
  const inner: string[] = [];
  for (const c of Array.from(el.childNodes)) pushBlock(c, inner, 0);
  return inner.filter(Boolean).flatMap((b) => b.split("\n"));
}

/**
 * 代码块语言：data-language 优先；部分编辑器默认把所有块标成 javascript，
 * 按内容纠正为更贴切的语言（shebang → sh，INI 段 → ini）。
 */
function codeFenceLang(el: Element, text: string): string {
  const declared = (el.getAttribute("data-language") ?? "").trim();
  if (declared && declared !== "javascript") return declared;
  const first = text.split("\n").find((l) => l.trim() !== "")?.trim() ?? "";
  if (/^#!\s*\S+/.test(first)) return "sh";
  if (/^\[[A-Za-z0-9_. -]+\]\s*$/.test(first) && /^[A-Za-z_][\w.-]*\s*=/m.test(text)) {
    return "ini";
  }
  return declared;
}

/** 按文档顺序收集块级内容：表格转表格，其余转标题/段落/列表/引用/代码块。 */
function pushBlock(node: Node, out: string[], depth: number): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = tidy(node.textContent ?? "");
    if (text) out.push(text);
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const el = node as Element;
  // 部分编辑器（如有道云导出 HTML）用自定义 div 表示引用/代码块/分隔线，
  // 而非标准 <blockquote>/<pre>/<hr> 标签。
  const role = el.getAttribute("yne-bulb-block");
  if (role === "quote") {
    const lines = hasBlockChild(el) ? quoteInnerLines(el) : tidyTextLines(inlineOfChildren(el));
    if (lines.length) out.push(lines.map((l) => "> " + l).join("\n"));
    return;
  }
  if (role === "code") {
    const text = (el.textContent ?? "")
      .replace(/\r\n?/g, "\n")
      .replace(/^\n+|\n+$/g, "");
    if (text) out.push("```" + codeFenceLang(el, text) + "\n" + text + "\n```");
    return;
  }
  if (role === "hr") {
    out.push("---");
    return;
  }
  switch (el.tagName.toLowerCase()) {
    case "table":
      out.push(tableToMarkdown(el) ?? "");
      return;
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6": {
      const text = tidy(inlineOfChildren(el));
      if (text) out.push("#".repeat(Number(el.tagName[1])) + " " + text);
      return;
    }
    case "hr":
      out.push("---");
      return;
    case "ul":
    case "ol":
      out.push(listToLines(el, depth));
      return;
    case "blockquote": {
      const inner: string[] = [];
      if (hasBlockChild(el)) {
        for (const c of Array.from(el.childNodes)) pushBlock(c, inner, depth);
      } else {
        const t = tidy(inlineOfChildren(el));
        if (t) inner.push(t);
      }
      const quoted = inner
        .filter(Boolean)
        .map((l) => l.split("\n").map((seg) => "> " + seg).join("\n"))
        .join("\n");
      if (quoted) out.push(quoted);
      return;
    }
    case "pre":
      out.push(
        "```\n" +
          (el.textContent ?? "").replace(/\r\n?/g, "\n").replace(/^\n+|\n+$/g, "") +
          "\n```"
      );
      return;
    case "br":
      return;
    case "script":
    case "style":
    case "head":
    case "title":
    case "meta":
    case "link":
      return;
    default: {
      // p / div / section 等容器与散落的行内元素：字号标题 → 标题；
      // 含块级子元素则递归展开，否则整段压成一行行内文本。
      const level = headingLevelOfParagraph(el);
      if (level) {
        const text = tidy(inlineOfChildren(el));
        if (text) out.push("#".repeat(level) + " " + text);
        return;
      }
      if (hasBlockChild(el)) {
        for (const c of Array.from(el.childNodes)) pushBlock(c, out, depth);
      } else {
        const text = tidy(inlineOfChildren(el));
        if (text) out.push(text);
      }
      return;
    }
  }
}

/**
 * 剪贴板 HTML → Markdown：按文档顺序转换表格（→ Markdown 表格）、
 * 标题（→ #）、段落/列表/引用/代码块/分隔线/行内样式，表格之间的文字不丢失。
 * Markdown 无嵌套表格：内层表格降级为空格。
 * 同时识别部分编辑器的自定义块标记（yne-bulb-block 的 quote/code/hr div）、
 * font-size 样式标题与 font-weight 样式加粗。
 * 不含富文本特征时返回 null（走编辑器默认的纯文本粘贴）。
 */
export function markdownFromClipboardHtml(html: string): string | null {
  if (!RICH_HTML_MARKS.test(html)) {
    return null;
  }
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style, meta, link, noscript, title").forEach((el) => el.remove());
  doc.querySelectorAll("table table").forEach((nested) =>
    nested.replaceWith(document.createTextNode(" "))
  );
  const out: string[] = [];
  for (const node of Array.from(doc.body.childNodes)) pushBlock(node, out, 0);
  // 相邻的引用块合并为一个（部分编辑器把一行引用拆成多个 div）
  const merged: string[] = [];
  for (const b of out) {
    const prev = merged[merged.length - 1];
    if (prev !== undefined && isQuoteBlock(prev) && isQuoteBlock(b)) {
      merged[merged.length - 1] = prev + "\n" + b;
    } else {
      merged.push(b);
    }
  }
  const joined = merged
    .map((b) => b.trim())
    .filter(Boolean)
    .join("\n\n");
  return joined || null;
}

/** 所有行都以 "> " 开头的块（引用块）。 */
function isQuoteBlock(b: string): boolean {
  const lines = b.split("\n").filter((l) => l.trim() !== "");
  return lines.length > 0 && lines.every((l) => l.startsWith("> "));
}
