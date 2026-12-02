// ===== Markdown → 纯文本（清除格式，纯转换逻辑）=====
//
// 独立于编辑器的纯函数：把文本中的 Markdown 标记剥离为纯文本，
// 供工具栏"清除格式"按钮作用于选区。不依赖 CodeMirror / DOM / store。
//
// 处理范围：代码围栏（内容原样保留）、行内代码、标题、引用、
// 有序/无序/任务列表、表格（单元格以空格连接）、分割线、
// 图片/链接（保留文字）、自动链接、粗体/斜体/删除线（含下划线形式）、
// 反斜杠转义。仅剥离"完整"的标记对；截断了闭合符的标记保持原样。

/** 代码内容占位：剥离其他标记期间保护代码不被误伤。 */
const CODE_MARK = "\u0000";
/** 转义字符占位：保护 \* 这类字面量不参与强调配对。 */
const ESC_MARK = "\u0002";

/**
 * 剥离文本中的全部 Markdown 标记，返回纯文本。
 */
export function stripMarkdownFormatting(src: string): string {
  // ---- 块级标记（逐行状态机，围栏代码内容整体保护）----
  const codeStash: string[] = [];
  const out: string[] = [];
  let fence: string | null = null; // 当前围栏字符（` 或 ~），null = 不在围栏内
  let fenced: string[] = [];
  for (const line of src.split("\n")) {
    const t = line.trim();
    const m = /^(`{3,}|~{3,})/.exec(t);
    if (fence === null) {
      if (m) {
        fence = m[1][0]; // 围栏行本身删除，进入内容保护
        fenced = [];
        continue;
      }
      const stripped = stripLineMarkers(line);
      if (stripped !== null) out.push(stripped); // null = 整行删除，空行保留
    } else if (m && m[1][0] === fence) {
      fence = null;
      codeStash.push(fenced.join("\n"));
      out.push(CODE_MARK + (codeStash.length - 1) + CODE_MARK);
      fenced = [];
    } else {
      fenced.push(line); // 围栏内容原样保护
    }
  }
  if (fence !== null && fenced.length) {
    // 未闭合的围栏：内容同样原样保护（选区截断了闭合符）
    codeStash.push(fenced.join("\n"));
    out.push(CODE_MARK + (codeStash.length - 1) + CODE_MARK);
  }
  let s = out.join("\n");

  // ---- 行内代码：占位保护（复用外层 codeStash，保护其中的星号、下划线等字面量）----
  s = s.replace(/(`+)([^`]+?)\1/g, (_m, _ticks, body) => {
    codeStash.push(body);
    return CODE_MARK + (codeStash.length - 1) + CODE_MARK;
  });

  // ---- 反斜杠转义：占位保护（\* 等字面量不参与强调配对）----
  const escStash: string[] = [];
  s = s.replace(/\\([`*_{}[\]()#+\-.!>|~])/g, (_m, ch) => {
    escStash.push(ch);
    return ESC_MARK + (escStash.length - 1) + ESC_MARK;
  });

  // ---- 图片 / 链接：保留文字 ----
  s = s.replace(/!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g, "$1");
  s = s.replace(/\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g, "$1");
  s = s.replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1"); // 引用式链接 [label][ref]
  s = s.replace(/<([a-z][a-z0-9+.-]*:[^<>\s]+)>/gi, "$1"); // 自动链接 <https://…>

  // ---- 强调（按 CommonMark 空白边界："* a *" 不是强调，避免误配未闭合标记）----
  s = s.replace(/\*\*\*(?=\S)([\s\S]+?)\*\*\*/g, "$1");
  s = s.replace(/\*\*(?=\S)([\s\S]+?)\*\*/g, "$1");
  s = s.replace(/\*(?=\S)([^*]+?)(?<=\S)\*/g, "$1");
  s = s.replace(/___(?=\S)([\s\S]+?)___/g, "$1");
  s = s.replace(/__(?=\S)([\s\S]+?)__/g, "$1");
  // 单下划线斜体：词内下划线（snake_case）不是斜体，需边界保护
  s = s.replace(/(?<![\w\\])_(?=\S)([^_]+?)(?<=\S)_(?![\w])/g, "$1");
  s = s.replace(/~~(?=\S)([\s\S]+?)~~/g, "$1");

  // ---- 还原转义字面量 ----
  s = s.replace(new RegExp(ESC_MARK + "(\\d+)" + ESC_MARK, "g"), (_m, i) => escStash[Number(i)]);

  // ---- 还原受保护的代码内容（仅去掉反引号/围栏本身）----
  s = s.replace(new RegExp(CODE_MARK + "(\\d+)" + CODE_MARK, "g"), (_m, i) => codeStash[Number(i)]);

  return s;
}

/**
 * 单行的块级标记剥离。返回 null 表示整行删除
 * （分割线、表格分隔行、Setext 下划线；围栏行由上层处理）。
 */
function stripLineMarkers(line: string): string | null {
  const t = line.trim();
  // 分割线（--- *** ___ 及其间可带空格）
  if (/^((-\s*){3,}|(\*\s*){3,}|(_\s*){3,})$/.test(t)) return null;
  // 表格分隔行（| --- | :---: |）
  if (t.includes("|") && t.includes("-") && /^[\s|:-]+$/.test(t)) return null;
  // Setext 二级标题下划线（===）
  if (/^=+\s*$/.test(t)) return null;

  let s = line;
  // 引用（可嵌套 "> > "）
  s = s.replace(/^(\s{0,3}>\s?)+/, "");
  // 标题
  s = s.replace(/^\s{0,3}#{1,6}\s+/, "");
  // 列表标记（- * + / 1. / 1)），保留缩进
  s = s.replace(/^(\s*)([-*+]|\d{1,9}[.)])\s+/, "$1");
  // 任务列表复选框（列表标记已去掉）
  s = s.replace(/^(\s*)\[[ xX]\]\s+/, "$1");
  // 表格行：去掉首尾竖线，单元格以空格连接，转义竖线还原
  if (/^\s*\|/.test(s)) {
    const indent = s.length - s.trimStart().length;
    const inner = s.trim().replace(/^\|/, "").replace(/\|$/, "");
    const cells = inner
      .split("\\|")
      .join("\u0001")
      .split("|")
      .map((c) => c.trim());
    s = " ".repeat(indent) + cells.join(" ").split("\u0001").join("|");
  }
  return s;
}
