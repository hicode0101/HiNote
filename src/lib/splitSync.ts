import type { EditorView } from "@codemirror/view";

// ===== 分屏模式滚动同步（编辑区 ⇄ 预览区）=====
// 两个组件各自把自己的实例/滚动容器注册进来。核心是一张"分段线性映射
// 表"：markdown-it 输出的每个 [data-line] 锚点（块级元素首行，0 基）与
// 下一锚点构成一段，段的两端在编辑区（文档相对像素）与预览区（内容偏
// 移）之间线性对应。相比"只对齐块首锚点"的旧方案，它解决三类问题：
//
//  1. 块内插值：顶部落在长代码块/折行段落内部时按段内比例继续映射，
//     而不是回落到块首（块越长偏差越大）；
//  2. 块间空隙：源码空行/块间距对应预览里元素间的 margin 区，段内线性
//     让两侧跨过边界时连续无跳变，且正反向互为反函数，交替微调两侧
//     不会互相追赶；
//  3. 端点对齐：两侧同一文档的渲染高度天然不同（编辑器 .cm-content 还
//     有 30vh 底部 padding，末段滚动期间顶部行号根本不变）。末段锚点
//     延伸到两侧内容底边，再加末段线性靠拢：编辑区滚进 padding 区后
//     向预览区底部收敛、预览区滚进最后一个视口后向编辑区底部收敛，
//     保证"一边到底、另一边也到底"。
//
// 程序写入 scrollTop 引发的回声滚动事件按"写入值比对"识别（事件值与最
// 近一次写入一致即回声，直接忽略）。旧实现用固定时间窗，用户在窗内的
// 真实滚动会被整段吞掉且事后不再补偿，快速滚动时同步永久丢失；值比对
// 只拦住回声本身，无变化的写入不产生事件，自然收敛。
//
// scroll 事件经 rAF 合帧，长文档高频滚动时不做重复映射。
//
// 坐标换算依据 CodeMirror 内部约定：scrollDOM.scrollTop = 文档相对高度 +
// documentPadding.top（.cm-content 的 padding-top 计入滚动区，见
// viewState.getScrollOffset / scrollAnchorAt 的实现）。

const ECHO_EPS = 1.5; // px：事件 scrollTop 与写入值之差在此内视为回声
const ECHO_TTL = 150; // ms：写入记录保鲜期，防止残留记录误吞真实滚动

let cm: EditorView | null = null;
let preview: HTMLElement | null = null;
let editorRaf = 0;
let previewRaf = 0;

// 最近一次程序写入的 scrollTop（回声识别依据）
let editorWrite: { top: number; at: number } | null = null;
let previewWrite: { top: number; at: number } | null = null;

/** data-line 锚点：0 基源码行 + 元素顶边的视口坐标。 */
interface Anchor {
  line: number;
  top: number;
}

/** 分段线性映射的一段：e 为编辑区文档相对像素，p 为预览内容偏移。 */
interface Seg {
  e0: number;
  e1: number;
  p0: number;
  p1: number;
}

export function registerSplitEditor(view: EditorView | null): void {
  cm = view;
  editorWrite = null;
}

export function registerSplitPreview(el: HTMLElement | null): void {
  preview = el;
  previewWrite = null;
}

/** 编辑区滚动（分屏模式）：回声事件直接忽略，真实滚动驱动预览区跟随。 */
export function onEditorScrolled(): void {
  if (isEcho("editor")) return;
  if (editorRaf) return;
  editorRaf = requestAnimationFrame(() => {
    editorRaf = 0;
    syncPreviewFromEditor();
  });
}

/** 预览区滚动（分屏模式）：回声事件直接忽略，真实滚动驱动编辑区跟随。 */
export function onPreviewScrolled(): void {
  if (isEcho("preview")) return;
  if (previewRaf) return;
  previewRaf = requestAnimationFrame(() => {
    previewRaf = 0;
    syncEditorFromPreview();
  });
}

// ===== 回声识别与写入记录 =====

function isEcho(side: "editor" | "preview"): boolean {
  const record = side === "editor" ? editorWrite : previewWrite;
  const el = side === "editor" ? cm?.scrollDOM : preview;
  if (!record || !el) return false;
  if (performance.now() - record.at > ECHO_TTL) {
    clearWrite(side);
    return false;
  }
  if (Math.abs(el.scrollTop - record.top) <= ECHO_EPS) {
    // 消费掉这次写入：记录残留时同值的后续用户事件不再被误吞
    clearWrite(side);
    return true;
  }
  return false;
}

function clearWrite(side: "editor" | "preview"): void {
  if (side === "editor") editorWrite = null;
  else previewWrite = null;
}

/** 程序写入 scrollTop 之后记录实际生效值（浏览器/CM 可能收敛取整）。 */
function recordWrite(side: "editor" | "preview"): void {
  if (side === "editor") {
    if (!cm) return;
    editorWrite = { top: cm.scrollDOM.scrollTop, at: performance.now() };
  } else {
    if (!preview) return;
    previewWrite = { top: preview.scrollTop, at: performance.now() };
  }
}

// ===== 坐标与分段工具 =====

/** 编辑器内容区底边（文档相对像素，不含 .cm-content padding）。 */
function editorContentBottom(view: EditorView): number {
  const last = view.state.doc.line(view.state.doc.lines);
  const block = view.lineBlockAt(last.from);
  return block.top + block.height;
}

/** 0 基行号 line0 所在行块的文档相对 top；超出文档末时取内容底边。 */
function blockTopOfLine(view: EditorView, line0: number): number {
  const doc = view.state.doc;
  if (line0 >= doc.lines) return editorContentBottom(view);
  return view.lineBlockAt(doc.line(line0 + 1).from).top;
}

/** 预览区内全部 data-line 锚点（文档序，含元素顶边视口坐标）。 */
function collectAnchors(root: HTMLElement): Anchor[] {
  const out: Anchor[] = [];
  for (const el of root.querySelectorAll<HTMLElement>("[data-line]")) {
    const line = Number(el.getAttribute("data-line"));
    if (!Number.isFinite(line)) continue;
    out.push({ line, top: el.getBoundingClientRect().top });
  }
  return out;
}

/**
 * 构建分段线性映射表。每个锚点产生一个点（编辑区文档相对像素 ⇄ 预览内
 * 容偏移）；行号相同（嵌套容器，如 blockquote 与其首段）或坐标不前进的
 * 锚点跳过，避免零长度段。首尾各补一个端点：编辑区文档顶/内容底 ⇄ 预览
 * 滚动顶/内容底，让引导区与末段也有连续映射、两端点天然对齐。
 */
function buildSegments(anchors: Anchor[], view: EditorView, previewEl: HTMLElement): Seg[] {
  const contTop = previewEl.getBoundingClientRect().top;
  const scrollTop = previewEl.scrollTop;
  const pts: { e: number; p: number }[] = [{ e: 0, p: 0 }];
  for (const a of anchors) {
    const e = blockTopOfLine(view, a.line);
    const p = a.top - contTop + scrollTop;
    const last = pts[pts.length - 1];
    if (e <= last.e + 0.5 || p <= last.p + 0.5) continue;
    pts.push({ e, p });
  }
  const eEnd = editorContentBottom(view);
  const padBottom = parseFloat(getComputedStyle(previewEl).paddingBottom) || 0;
  const pEnd = previewEl.scrollHeight - padBottom;
  const last = pts[pts.length - 1];
  if (eEnd > last.e + 0.5 && pEnd > last.p + 0.5) pts.push({ e: eEnd, p: pEnd });

  const segs: Seg[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    segs.push({ e0: pts[i].e, e1: pts[i + 1].e, p0: pts[i].p, p1: pts[i + 1].p });
  }
  return segs;
}

/** 编辑区文档相对像素 y → 预览内容偏移（段内线性插值，越界取端点）。 */
function previewAt(segs: Seg[], y: number): number {
  if (y <= segs[0].e0) return segs[0].p0;
  const last = segs[segs.length - 1];
  if (y >= last.e1) return last.p1;
  for (const s of segs) {
    if (y <= s.e1) return s.p0 + ((y - s.e0) / (s.e1 - s.e0)) * (s.p1 - s.p0);
  }
  return last.p1;
}

/** 预览内容偏移 p → 编辑区文档相对像素（previewAt 的反函数）。 */
function editorAt(segs: Seg[], p: number): number {
  if (p <= segs[0].p0) return segs[0].e0;
  const last = segs[segs.length - 1];
  if (p >= last.p1) return last.e1;
  for (const s of segs) {
    if (p <= s.p1) return s.e0 + ((p - s.p0) / (s.p1 - s.p0)) * (s.e1 - s.e0);
  }
  return last.e1;
}

/** 编辑区末段（30vh 底部 padding 区）起点对应的 scrollTop。 */
function editorTailStart(view: EditorView, contentBottom: number): number {
  return Math.max(0, view.documentPadding.top + contentBottom - view.scrollDOM.clientHeight);
}

// ===== 编辑区 → 预览区 =====

/**
 * 把预览区对齐到编辑区顶部可见源码位置。顶部落在某锚点段内时按段内
 * 比例线性映射（长块内部与块间空隙都连续）；编辑区滚进末段（内容底边
 * 贴住视口底边后，剩余滚动只有 30vh padding）后目标位置向预览区底部
 * 线性收敛，编辑区到底时预览区恰好到底。
 * 进入分屏时的初始对齐与内容变化后的跟随也直接调用本函数。
 */
export function syncPreviewFromEditor(): void {
  if (!cm || !preview) return;
  const scroller = cm.scrollDOM;
  const maxE = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const maxP = Math.max(0, preview.scrollHeight - preview.clientHeight);

  // 编辑区在文档起点（或不可滚动）：预览区对齐到自身滚动起点，保留
  // 容器顶部 padding，不把首段元素硬顶到容器边缘
  if (scroller.scrollTop <= 0 || maxE <= 0) {
    preview.scrollTop = 0;
    recordWrite("preview");
    return;
  }

  const contentBottom = editorContentBottom(cm);
  const y = Math.min(scroller.scrollTop - cm.documentPadding.top, Math.max(0, contentBottom - 1));
  const segs = buildSegments(collectAnchors(preview), cm, preview);

  let target: number;
  if (segs.length === 0) {
    // 无锚点（纯 HTML 文档等）：退化为两侧可滚动比例映射
    target = (scroller.scrollTop / maxE) * maxP;
  } else {
    target = previewAt(segs, y);
    // 末段线性靠拢：scrollTop 越过 tailStart 后把目标位置拉向预览区底部
    const tailStart = editorTailStart(cm, contentBottom);
    if (maxE > tailStart && maxP > 0) {
      const k = Math.min(1, Math.max(0, (scroller.scrollTop - tailStart) / (maxE - tailStart)));
      if (k > 0) target += (maxP - target) * k;
    }
  }

  preview.scrollTop = Math.min(Math.max(0, target), maxP);
  recordWrite("preview");
}

// ===== 预览区 → 编辑区 =====

/**
 * 让编辑区跟随预览区顶部：预览顶端位置经分段线性映射反求编辑区位置。
 * 先反演正向的末段拉力（保证两侧交替微调时往返一致、不互相追赶），
 * 再对预览区自身末段（内容底边贴住视口底边后）向编辑区底部线性收敛，
 * 预览区到底时编辑区恰好到底。
 */
export function syncEditorFromPreview(): void {
  if (!cm || !preview) return;
  const scroller = cm.scrollDOM;
  const maxE = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  const maxP = Math.max(0, preview.scrollHeight - preview.clientHeight);
  const contentBottom = editorContentBottom(cm);
  const segs = buildSegments(collectAnchors(preview), cm, preview);

  let target: number;
  if (segs.length === 0) {
    // 无锚点：两侧可滚动比例映射
    target = maxP > 0 ? (preview.scrollTop / maxP) * maxE : 0;
  } else {
    const p = preview.scrollTop;
    const padTop = cm.documentPadding.top;
    // scrollTop ⇄ 预览内容偏移 的线性换算（editorAt 返回文档相对坐标）
    const inv = (pv: number) => editorAt(segs, Math.min(Math.max(0, pv), segs[segs.length - 1].p1)) + padTop;
    target = inv(p);
    // 反演正向末段拉力：正向映射为 a + (maxP - a)·k，反求 a 对应的编辑
    // 区位置；k 随 target 变化很慢，定点迭代两轮足够
    const tailStart = editorTailStart(cm, contentBottom);
    if (maxE > tailStart && maxP > 0) {
      for (let i = 0; i < 2; i++) {
        const k = (target - tailStart) / (maxE - tailStart);
        if (k <= 0) break;
        if (k >= 0.98) {
          target = maxE;
          break;
        }
        const a = (p - maxP * k) / (1 - k);
        target = inv(a);
      }
    }
    // 预览区末段（剩余滚动只有容器 padding-bottom）向编辑区底部收敛
    const padBottom = parseFloat(getComputedStyle(preview).paddingBottom) || 0;
    const tailStartP = Math.max(0, preview.scrollHeight - padBottom - preview.clientHeight);
    if (maxP > tailStartP && maxE > 0) {
      const k = Math.min(1, Math.max(0, (preview.scrollTop - tailStartP) / (maxP - tailStartP)));
      if (k > 0) target += (maxE - target) * k;
    }
  }

  scroller.scrollTop = Math.min(Math.max(0, target), maxE);
  recordWrite("editor");
}

// ===== 编辑 ⇄ 预览 直接切换的滚动位置传递 =====
// 分屏模式两侧同时可见，靠上面的分段映射实时同步；而直接切换「编辑」和
// 「预览」时，一侧会被隐藏/卸载——编辑器隐藏时 scrollHeight 为 0、预览
// 卸载后 DOM 消失，无法再做像素映射。这里改为传递「文档语义位置」：
// 切换前把当前视图顶部换算为源码行号（可带小数，表示块内比例），切换后
// 另一侧按标题/段落等块级锚点（data-line）或 CodeMirror 行块定位到该行。

/** 文档语义位置：line 为 0 基源码行号（浮点表示跨行块内的比例），lines 为总行数（无锚点兜底用）。 */
export interface DocAnchorPos {
  line: number;
  lines: number;
}

/** 预览区块级锚点（内容偏移坐标，与块内源码行范围）。 */
interface PreviewAnchor {
  start: number;
  end: number;
  top: number;
  height: number;
  depth: number;
}

function clampNum(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), max);
}

function collectPreviewAnchors(scroller: HTMLElement): PreviewAnchor[] {
  const root = scroller.querySelector<HTMLElement>(".md-preview") ?? scroller;
  const scrollerRect = scroller.getBoundingClientRect();
  const scrollTop = scroller.scrollTop;
  const out: PreviewAnchor[] = [];
  for (const node of root.querySelectorAll<HTMLElement>("[data-line]")) {
    const start = Number(node.getAttribute("data-line"));
    if (!Number.isFinite(start)) continue;
    const endAttr = node.getAttribute("data-line-end");
    const rawEnd = endAttr !== null ? Number(endAttr) : NaN;
    const end = Number.isFinite(rawEnd) && rawEnd > start ? rawEnd : start + 1;
    const rect = node.getBoundingClientRect();
    if (rect.height <= 0) continue;
    let depth = 0;
    for (let p = node.parentElement; p && p !== root; p = p.parentElement) depth++;
    out.push({
      start,
      end,
      top: rect.top - scrollerRect.top + scrollTop,
      height: rect.height,
      depth,
    });
  }
  return out;
}

/** 编辑区顶部可见位置 → 源码行语义位置（编辑区需处于可见状态）。 */
export function captureEditorPosition(): DocAnchorPos | null {
  const view = cm;
  if (!view) return null;
  const doc = view.state.doc;
  const scroller = view.scrollDOM;
  if (scroller.scrollTop <= 0) return { line: 0, lines: doc.lines };
  const y = Math.max(0, scroller.scrollTop - view.documentPadding.top);
  let block: { from: number; to: number; top: number; height: number };
  try {
    block = view.lineBlockAtHeight(y);
  } catch {
    return null;
  }
  const startLine = doc.lineAt(block.from).number - 1;
  const endPos = Math.max(block.from, Math.min(doc.length, block.to - 1));
  const endLine = doc.lineAt(endPos).number - 1;
  const ratio = block.height > 0 ? clampNum((y - block.top) / block.height, 0, 1) : 0;
  return { line: startLine + ratio * Math.max(0, endLine - startLine), lines: doc.lines };
}

/** 预览区顶部可见位置 → 源码行语义位置（按 data-line 块锚点换算）。 */
export function capturePreviewPosition(): DocAnchorPos | null {
  const el = preview;
  if (!el) return null;
  if (el.scrollTop <= 0) return { line: 0, lines: 0 };
  const anchors = collectPreviewAnchors(el);
  if (anchors.length === 0) return null;
  const y = el.scrollTop + 1;
  let best: PreviewAnchor | null = null;
  for (const a of anchors) {
    const bottom = a.top + a.height;
    // 顶部落在某个块内部：同名嵌套锚点取最内层（行范围最贴近内容）
    if (a.top <= y && bottom > y) {
      if (!best || a.depth > best.depth) best = a;
    }
  }
  if (!best) {
    // 顶部落在块间空白（margin）：取距顶边最近的块
    let bestDist = Infinity;
    for (const a of anchors) {
      const d = y < a.top ? a.top - y : y - (a.top + a.height);
      if (d < bestDist) {
        bestDist = d;
        best = a;
      }
    }
  }
  if (!best) return null;
  const ratio = best.height > 0 ? clampNum((y - best.top) / best.height, 0, 1) : 0;
  const span = Math.max(0, best.end - best.start);
  return { line: best.start + ratio * span, lines: 0 };
}

function pickPreviewAnchor(anchors: PreviewAnchor[], line: number): PreviewAnchor | null {
  let best: PreviewAnchor | null = null;
  for (const a of anchors) {
    if (a.start <= line && line < a.end) {
      if (!best || a.depth > best.depth) best = a;
    }
  }
  if (best) return best;
  // 目标行落在块间空行：取其后最近的块（块顶部对齐）
  let next: PreviewAnchor | null = null;
  for (const a of anchors) {
    if (a.start >= line) {
      if (
        !next ||
        a.start < next.start ||
        (a.start === next.start && a.depth > next.depth)
      ) {
        next = a;
      }
    }
  }
  if (next) return next;
  // 超出末尾：取最后一个块
  for (const a of anchors) {
    if (
      !best ||
      a.start > best.start ||
      (a.start === best.start && a.depth > best.depth)
    ) {
      best = a;
    }
  }
  return best;
}

/** 按源码行语义位置滚动预览区（预览需已挂载并完成渲染）。 */
export function restorePreviewPosition(pos: DocAnchorPos): void {
  const el = preview;
  if (!el) return;
  if (pos.line <= 0.001) {
    el.scrollTop = 0;
    recordWrite("preview");
    return;
  }
  const maxP = Math.max(0, el.scrollHeight - el.clientHeight);
  const anchors = collectPreviewAnchors(el);
  let targetY: number | null = null;
  if (anchors.length > 0) {
    const best = pickPreviewAnchor(anchors, pos.line);
    if (best) {
      const ratio =
        best.end > best.start
          ? clampNum((pos.line - best.start) / (best.end - best.start), 0, 1)
          : 0;
      targetY = best.top + ratio * best.height;
    }
  }
  if (targetY === null) {
    // 无块锚点（纯 HTML 文档等）：按文档行比例映射
    targetY = pos.lines > 1 && maxP > 0 ? (pos.line / (pos.lines - 1)) * maxP : 0;
  }
  el.scrollTop = clampNum(targetY - 8, 0, maxP);
  recordWrite("preview");
}

/** 按源码行语义位置滚动编辑区（编辑区需已恢复可见）。 */
export function restoreEditorPosition(pos: DocAnchorPos | null): void {
  const view = cm;
  if (!view) return;
  const doc = view.state.doc;
  const scroller = view.scrollDOM;
  const maxE = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  if (!pos || pos.line <= 0.001) {
    scroller.scrollTop = 0;
    recordWrite("editor");
    return;
  }
  const lineFloat = clampNum(pos.line, 0, Math.max(0, doc.lines - 1));
  const line0 = Math.floor(lineFloat);
  const frac = lineFloat - line0;
  const line = doc.line(Math.min(doc.lines, line0 + 1));
  try {
    const block = view.lineBlockAt(line.from);
    const y = block.top + frac * block.height;
    scroller.scrollTop = clampNum(y + view.documentPadding.top, 0, maxE);
  } catch {
    /* 定位失败保持原位置 */
  }
  recordWrite("editor");
}

// 编辑 → 预览 切换时暂存的位置，由新挂载的 PreviewPane 在渲染完成后消费
let pendingPreviewPos: DocAnchorPos | null = null;

// 预览区的「语义锚定」位置：视图切换 / 宽度变化 / 图片加载 / Mermaid 异步
// 渲染造成内容重排时，按它重新对齐预览区（滚动到同一源码位置），直到用户
// 真正滚动预览或离开预览为止。
let previewScrollLock: DocAnchorPos | null = null;
let previewLockAt = 0;

export function stashPreviewPosition(pos: DocAnchorPos | null): void {
  pendingPreviewPos = pos ?? { line: 0, lines: 0 };
}

export function consumePendingPreviewPosition(): void {
  const pos = pendingPreviewPos;
  pendingPreviewPos = null;
  if (pos) {
    previewScrollLock = pos;
    previewLockAt = performance.now();
    restorePreviewPosition(pos);
  }
}

export function clearPendingPreviewPosition(): void {
  pendingPreviewPos = null;
}

/** 设置（或清除）预览语义锚点，不立即滚动。 */
export function setPreviewAnchor(pos: DocAnchorPos | null): void {
  previewScrollLock = pos;
  if (pos) previewLockAt = performance.now();
}

export function clearPreviewAnchor(): void {
  previewScrollLock = null;
}

/** 按当前锁定的语义锚点重新对齐预览区（用于内容异步重排后）。 */
export function reapplyPreviewAnchor(): void {
  if (!previewScrollLock || !preview || !preview.isConnected) return;
  restorePreviewPosition(previewScrollLock);
}

/** 立即应用已锁定的预览锚点（用于视图切换后的布局更新）。 */
export function restorePreviewAnchor(): void {
  if (!previewScrollLock) return;
  restorePreviewPosition(previewScrollLock);
}

/** 用户主动交互（滚轮/按下/触屏）时解除语义锁定。 */
export function releasePreviewAnchor(): void {
  previewScrollLock = null;
}

/**
 * 预览区发生滚动：程序写入（recordWrite/isEcho 回声）不算用户操作；
 * 视图切换 / 布局收缩时浏览器钳制 scrollTop 也会触发 scroll（并非用户
 * 滚动），因此锚定刚建立的一小段稳定窗口内不解除锁定；窗口之后的真实
 * 滚动才解除，后续重排不再把位置拉回。
 */
export function onPreviewScrollActivity(): void {
  if (!previewScrollLock) return;
  if (isEcho("preview")) return;
  if (performance.now() - previewLockAt < 400) return;
  previewScrollLock = null;
}
