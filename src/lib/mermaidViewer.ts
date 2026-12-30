import { t } from "@/lib/i18n";

// ===== Mermaid 图表交互视图（拖动画布 / 缩放 / 适应窗口 / 全屏）=====
// 每个渲染完成的图表挂载一个 DiagramView：
//  - 视口（.mm-viewport）裁切画布，内部 .mm-stage 承载 SVG，用
//    translate + scale 变换实现平移/缩放；
//  - 拖拽：pointer 事件 + setPointerCapture，超出视口时可平移，内容小于视口
//    时自动居中且不限制居中位置，避免把图拖丢；
//  - 缩放：工具栏按钮 / 全屏下滚轮（预览内为 Ctrl+滚轮，避免抢占页面滚动）；
//  - 全屏：独立的全窗口遮罩层，复用同一套 DiagramView，Esc 退出；
//  - 尺寸变化：ResizeObserver 监听视口，用户未手动缩放时自动重新适应宽度。

const MIN_SCALE = 0.05;
const MAX_SCALE = 8;
const ZOOM_STEP = 1.25;

function clamp(v: number, min: number, max: number): number {
  return Math.min(Math.max(v, min), max);
}

const ICONS = {
  minus:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M3.5 8h9"/></svg>',
  plus:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3.5v9M3.5 8h9"/></svg>',
  expand:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2.5H2.5V6M10 2.5h3.5V6M6 13.5H2.5V10M10 13.5h3.5V10"/></svg>',
  close:
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
};

interface ToolbarOptions {
  fullscreen: boolean;
  onFullscreen?: () => void;
  onClose?: () => void;
}

class DiagramView {
  private viewport: HTMLDivElement;
  private stage: HTMLDivElement;
  private fullscreen: boolean;
  private baseW = 0;
  private baseH = 0;
  private scale = 1;
  private tx = 0;
  private ty = 0;
  private userAdjusted = false;
  private dragging = false;
  private activePointer: number | null = null;
  private lastX = 0;
  private lastY = 0;
  private lastW = 0;
  private lastH = 0;
  private ro: ResizeObserver | null = null;
  private ac = new AbortController();
  onScaleChange: ((scale: number) => void) | null = null;

  constructor(viewport: HTMLDivElement, stage: HTMLDivElement, fullscreen: boolean) {
    this.viewport = viewport;
    this.stage = stage;
    this.fullscreen = fullscreen;

    // 以 viewBox 的坐标尺寸作为画布基准尺寸（CSS 变换在此基础上缩放）
    const svg = stage.querySelector("svg") as SVGSVGElement | null;
    let w = 0;
    let h = 0;
    const vb = svg?.viewBox?.baseVal;
    if (vb && vb.width > 0 && vb.height > 0) {
      w = vb.width;
      h = vb.height;
    }
    if (svg && (!w || !h)) {
      const rect = svg.getBoundingClientRect();
      w = rect.width || parseFloat(svg.getAttribute("width") || "") || 480;
      h = rect.height || parseFloat(svg.getAttribute("height") || "") || 240;
    }
    this.baseW = Math.max(1, w);
    this.baseH = Math.max(1, h);
    if (svg) {
      svg.style.width = `${this.baseW}px`;
      svg.style.height = `${this.baseH}px`;
      svg.style.maxWidth = "none";
      svg.style.display = "block";
    }

    this.bindEvents();
    this.lastW = viewport.clientWidth;
    this.lastH = viewport.clientHeight;
    if (typeof ResizeObserver !== "undefined") {
      this.ro = new ResizeObserver(() => this.onResize());
      this.ro.observe(viewport);
    }
    views.add(this);
  }

  isConnected(): boolean {
    return this.viewport.isConnected;
  }

  destroy(): void {
    this.ac.abort();
    this.ro?.disconnect();
    this.ro = null;
    views.delete(this);
  }

  // ---------- 事件 ----------

  private bindEvents(): void {
    const signal = this.ac.signal;
    const vp = this.viewport;

    vp.addEventListener(
      "pointerdown",
      (e) => {
        if (e.button !== 0) return;
        this.dragging = true;
        this.activePointer = e.pointerId;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        vp.classList.add("mm-dragging");
        try {
          vp.setPointerCapture(e.pointerId);
        } catch {
          /* 指针已释放等情况忽略 */
        }
        e.preventDefault();
      },
      { signal }
    );

    vp.addEventListener(
      "pointermove",
      (e) => {
        if (!this.dragging || e.pointerId !== this.activePointer) return;
        const dx = e.clientX - this.lastX;
        const dy = e.clientY - this.lastY;
        if (dx === 0 && dy === 0) return;
        this.lastX = e.clientX;
        this.lastY = e.clientY;
        this.tx += dx;
        this.ty += dy;
        this.userAdjusted = true;
        this.apply();
      },
      { signal }
    );

    const endDrag = (e: PointerEvent) => {
      if (e.pointerId !== this.activePointer) return;
      this.dragging = false;
      this.activePointer = null;
      vp.classList.remove("mm-dragging");
    };
    vp.addEventListener("pointerup", endDrag, { signal });
    vp.addEventListener("pointercancel", endDrag, { signal });
    vp.addEventListener("lostpointercapture", endDrag, { signal });

    vp.addEventListener(
      "wheel",
      (e) => {
        // 内嵌预览中仅 Ctrl/⌘ + 滚轮缩放（普通滚轮留给页面滚动）；
        // 全屏时页面无滚动，滚轮直接缩放
        if (!this.fullscreen && !e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        const rect = vp.getBoundingClientRect();
        const cx = e.clientX - rect.left;
        const cy = e.clientY - rect.top;
        const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
        this.setScale(this.scale * factor, cx, cy);
      },
      { passive: false, signal }
    );

    // 双击画布：恢复适应窗口
    vp.addEventListener("dblclick", () => this.fit(), { signal });
  }

  private onResize(): void {
    const w = this.viewport.clientWidth;
    const h = this.viewport.clientHeight;
    if (w === 0) return;
    if (this.fullscreen) {
      if (w === this.lastW && h === this.lastH) return;
      this.lastW = w;
      this.lastH = h;
    } else {
      // 内嵌高度由 fitView 自行设定，只响应宽度变化（如侧栏收起、分屏调整）
      if (w === this.lastW) return;
      this.lastW = w;
    }
    if (this.userAdjusted) this.apply();
    else this.fitView();
  }

  // ---------- 视图变换 ----------

  /** 计算适应当前容器的初始缩放与位置（内嵌：适应宽度并限制最大高度；全屏：完整装入视口） */
  private computeFit(): { scale: number; tx: number; ty: number; height: number | null } | null {
    const vw = this.viewport.clientWidth;
    if (vw <= 0) return null;

    if (this.fullscreen) {
      const vh = this.viewport.clientHeight;
      if (vh <= 0) return null;
      const raw = Math.min(vw / this.baseW, vh / this.baseH) * 0.96;
      const scale = clamp(raw, MIN_SCALE, MAX_SCALE);
      return {
        scale,
        tx: (vw - this.baseW * scale) / 2,
        ty: (vh - this.baseH * scale) / 2,
        height: null,
      };
    }

    const maxH = Math.max(200, Math.floor(window.innerHeight * 0.68));
    const scale = Math.min(vw / this.baseW, maxH / this.baseH, 1);
    const contentH = this.baseH * scale;
    // 小图也保留一定高度，避免工具栏遮挡图形
    const height = Math.min(Math.max(contentH, 180), maxH);
    return {
      scale,
      tx: (vw - this.baseW * scale) / 2,
      ty: (height - contentH) / 2,
      height,
    };
  }

  /** 适应窗口（重置缩放与平移） */
  fit(): void {
    this.userAdjusted = false;
    this.fitView();
  }

  private fitView(): void {
    const res = this.computeFit();
    if (!res) return;
    if (res.height !== null) this.viewport.style.height = `${Math.round(res.height)}px`;
    this.scale = res.scale;
    this.tx = res.tx;
    this.ty = res.ty;
    this.lastW = this.viewport.clientWidth;
    this.lastH = this.viewport.clientHeight;
    this.apply();
  }

  zoomIn(): void {
    const cx = this.viewport.clientWidth / 2;
    const cy = this.viewport.clientHeight / 2;
    this.setScale(this.scale * ZOOM_STEP, cx, cy);
  }

  zoomOut(): void {
    const cx = this.viewport.clientWidth / 2;
    const cy = this.viewport.clientHeight / 2;
    this.setScale(this.scale / ZOOM_STEP, cx, cy);
  }

  /** 以视口内 (cx, cy) 为锚点缩放：锚点下的图形位置保持不动 */
  private setScale(next: number, cx: number, cy: number): void {
    const clamped = clamp(next, MIN_SCALE, MAX_SCALE);
    if (clamped === this.scale) return;
    const ratio = clamped / this.scale;
    this.tx = cx - (cx - this.tx) * ratio;
    this.ty = cy - (cy - this.ty) * ratio;
    this.scale = clamped;
    this.userAdjusted = true;
    this.apply();
  }

  private apply(): void {
    const vw = this.viewport.clientWidth;
    const vh = this.viewport.clientHeight;
    const cw = this.baseW * this.scale;
    const ch = this.baseH * this.scale;
    // 内容小于视口：居中显示；内容超出视口：限制平移范围在内容边界内
    this.tx = cw <= vw ? (vw - cw) / 2 : clamp(this.tx, vw - cw, 0);
    this.ty = ch <= vh ? (vh - ch) / 2 : clamp(this.ty, vh - ch, 0);
    this.stage.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
    this.onScaleChange?.(this.scale);
  }
}

// ---------- 视图注册表（清理已随 v-html 重建而脱离文档的视图） ----------

const views = new Set<DiagramView>();

export function pruneDetachedDiagramViews(): void {
  for (const v of Array.from(views)) {
    if (!v.isConnected()) v.destroy();
  }
}

// ---------- 工具栏 ----------

function makeButton(
  content: string,
  title: string,
  onClick: () => void,
  opts: { text?: boolean } = {}
): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = opts.text ? "mm-btn mm-btn-text" : "mm-btn";
  btn.title = title;
  btn.setAttribute("aria-label", title);
  if (opts.text) btn.textContent = content;
  else btn.innerHTML = content;
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    onClick();
  });
  return btn;
}

function buildToolbar(view: DiagramView, opts: ToolbarOptions): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "mm-toolbar";
  if (opts.fullscreen) bar.classList.add("mm-fs-toolbar");

  const label = document.createElement("span");
  label.className = "mm-zoom-label";
  label.textContent = "100%";
  view.onScaleChange = (s) => {
    label.textContent = `${Math.round(s * 100)}%`;
  };

  bar.appendChild(makeButton(ICONS.minus, t("mermaid.zoomOut"), () => view.zoomOut()));
  bar.appendChild(label);
  bar.appendChild(makeButton(ICONS.plus, t("mermaid.zoomIn"), () => view.zoomIn()));
  bar.appendChild(makeButton(t("mermaid.fit"), t("mermaid.fit"), () => view.fit(), { text: true }));
  if (opts.fullscreen) {
    bar.appendChild(makeButton(ICONS.close, t("mermaid.exitFullscreen"), () => opts.onClose?.()));
  } else {
    bar.appendChild(makeButton(ICONS.expand, t("mermaid.fullscreen"), () => opts.onFullscreen?.()));
  }

  // 不让工具栏上的点击/右键冒泡到预览区或所见即所得面板
  bar.addEventListener("click", (e) => e.stopPropagation());
  bar.addEventListener("dblclick", (e) => e.stopPropagation());
  bar.addEventListener("contextmenu", (e) => e.stopPropagation());
  return bar;
}

// ---------- 内嵌挂载 ----------

const mounted = new WeakMap<HTMLElement, DiagramView>();

/**
 * 把渲染好的 Mermaid SVG 挂载为可拖拽/缩放的内嵌视图（替换 el 原有内容）。
 * el 为 markdown-it 输出的 <pre class="mermaid">，需已在文档中。
 */
export function mountInlineDiagram(el: HTMLElement, svg: string): void {
  mounted.get(el)?.destroy();

  const viewport = document.createElement("div");
  viewport.className = "mm-viewport";
  const stage = document.createElement("div");
  stage.className = "mm-stage";
  stage.innerHTML = svg;
  viewport.appendChild(stage);

  el.innerHTML = "";
  el.appendChild(viewport);

  const view = new DiagramView(viewport, stage, false);
  const bar = buildToolbar(view, {
    fullscreen: false,
    onFullscreen: () => openFullscreenDiagram(svg),
  });
  el.appendChild(bar);

  mounted.set(el, view);
  view.fit();
}

// ---------- 全屏 ----------

let activeFullscreen: { close: () => void } | null = null;

export function openFullscreenDiagram(svg: string): void {
  activeFullscreen?.close();

  const overlay = document.createElement("div");
  overlay.className = "mm-fullscreen";
  overlay.setAttribute("role", "dialog");
  overlay.setAttribute("aria-modal", "true");

  const bar = document.createElement("div");
  bar.className = "mm-fs-bar";
  const hint = document.createElement("span");
  hint.className = "mm-fs-hint";
  hint.textContent = t("mermaid.fsHint");
  bar.appendChild(hint);

  const body = document.createElement("div");
  body.className = "mm-fs-body";
  const viewport = document.createElement("div");
  viewport.className = "mm-viewport";
  const stage = document.createElement("div");
  stage.className = "mm-stage";
  stage.innerHTML = svg;
  viewport.appendChild(stage);
  body.appendChild(viewport);

  overlay.appendChild(bar);
  overlay.appendChild(body);
  document.body.appendChild(overlay);

  const view = new DiagramView(viewport, stage, true);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("keydown", onKey, true);
    view.destroy();
    overlay.remove();
    if (activeFullscreen?.close === close) activeFullscreen = null;
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      return;
    }
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      view.zoomIn();
      return;
    }
    if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      view.zoomOut();
      return;
    }
    if (e.key === "0") {
      e.preventDefault();
      view.fit();
    }
  };

  bar.appendChild(buildToolbar(view, { fullscreen: true, onClose: close }));
  window.addEventListener("keydown", onKey, true);
  activeFullscreen = { close };
  view.fit();
}
