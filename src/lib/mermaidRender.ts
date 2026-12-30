import { resolvedTheme } from "@/lib/theme";
import { t } from "@/lib/i18n";
import { mountInlineDiagram, pruneDetachedDiagramViews } from "@/lib/mermaidViewer";

// ===== Mermaid 图表渲染 =====
// markdown-it 把 ```mermaid 围栏输出为 <pre class="mermaid">源码</pre>，
// 渲染后的 DOM 更新完成后由 renderMermaidIn 找到这些节点，懒加载 mermaid
// （独立分包，首屏不为图表库买单），用 mermaid.render 生成 SVG 替换源码。
//
//  - 渲染结果按「主题 + 源码」缓存：分屏打字时 v-html 会整块重建 DOM，
//    命中缓存的图表同步回填 SVG，不重复渲染、不闪烁；
//  - 所有渲染串行排队：mermaid 内部依赖全局配置与临时 DOM，并发渲染会
//    互相干扰；
//  - 语法错误时保留源码并标记错误状态（样式在 global.css）。
//  - 加载失败（分块加载异常等）时同样回退为源码。

type MermaidApi = typeof import("mermaid").default;

interface Rendered {
  svg: string;
  bindFunctions?: (el: Element) => void;
}

let loader: Promise<MermaidApi> | null = null;
let renderSeq = 0;
let queue: Promise<void> = Promise.resolve();
const svgCache = new Map<string, Rendered>();
const pending = new Map<string, Promise<Rendered>>();

function loadMermaid(): Promise<MermaidApi> {
  if (!loader) {
    loader = import("mermaid")
      .then((mod) => mod.default)
      .catch((err) => {
        loader = null; // 允许下次重试
        throw err;
      });
  }
  return loader;
}

function cacheKey(source: string, theme: "light" | "dark"): string {
  return `${theme}\u0000${source}`;
}

/** 转义 Mermaid 源码为 <pre> 文本内容（mermaid 从 textContent 读取源码）。 */
function escapeSource(src: string): string {
  return src.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** markdown-it highlight 钩子返回的图表占位 HTML（后续由 renderMermaidIn 替换为 SVG）。 */
export function mermaidFenceHtml(source: string): string {
  return `<pre class="mermaid">${escapeSource(source)}</pre>`;
}

function renderSvg(source: string, theme: "light" | "dark"): Promise<Rendered> {
  const key = cacheKey(source, theme);
  const hit = svgCache.get(key);
  if (hit) return Promise.resolve(hit);
  const running = pending.get(key);
  if (running) return running;

  const task = new Promise<Rendered>((resolve, reject) => {
    queue = queue.then(async () => {
      try {
        const mermaid = await loadMermaid();
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          suppressErrorRendering: true,
          theme: theme === "dark" ? "dark" : "default",
          fontFamily: '"Segoe UI", "Microsoft YaHei", "PingFang SC", system-ui, sans-serif',
        });
        const id = `hinote-mermaid-${++renderSeq}`;
        try {
          const result = await mermaid.render(id, source);
          const rendered: Rendered = { svg: result.svg, bindFunctions: result.bindFunctions };
          svgCache.set(key, rendered);
          resolve(rendered);
        } finally {
          // 清理 mermaid 渲染过程中可能残留在 body 下的临时/错误节点
          document.getElementById(`d${id}`)?.remove();
          document.getElementById(id)?.remove();
        }
      } catch (err) {
        reject(err);
      }
    });
  });

  pending.set(key, task);
  const settle = () => pending.delete(key);
  task.then(settle, settle);
  return task;
}

function applySvg(el: HTMLElement, rendered: Rendered): void {
  el.dataset.mermaidState = "done";
  el.classList.add("mermaid-rendered");
  el.classList.remove("mermaid-error");
  el.removeAttribute("data-mermaid-error");
  try {
    // 挂载为可拖动/缩放/全屏的交互视图（替换 el 内容为 SVG 画布 + 工具栏）
    mountInlineDiagram(el, rendered.svg);
  } catch (err) {
    el.dataset.mermaidState = "error";
    el.classList.add("mermaid-error");
    el.dataset.mermaidError = t("mermaid.renderFailed");
    console.warn("[mermaid] mount failed:", err);
    return;
  }
  try {
    rendered.bindFunctions?.(el.querySelector(".mm-stage svg") ?? el);
  } catch {
    /* 交互绑定失败不影响图表显示 */
  }
}

function markError(el: HTMLElement): void {
  el.dataset.mermaidState = "error";
  el.classList.add("mermaid-error");
  el.dataset.mermaidError = t("mermaid.renderFailed");
}

/**
 * 渲染容器内所有未处理的 <pre class="mermaid">。
 * 命中缓存时同步完成；外部可 await（错误已内部消化，不会 reject）。
 */
export async function renderMermaidIn(root: HTMLElement | null): Promise<void> {
  if (!root) return;
  // 清理随 v-html 重建而脱离文档的旧视图（释放 ResizeObserver 等）
  pruneDetachedDiagramViews();
  const nodes = Array.from(root.querySelectorAll<HTMLElement>("pre.mermaid"));
  if (nodes.length === 0) return;
  const theme = resolvedTheme.value;

  for (const el of nodes) {
    const state = el.dataset.mermaidState;
    if (state === "rendering" || state === "done") continue;
    const source = (el.textContent ?? "").trim();
    if (!source) continue;

    const cached = svgCache.get(cacheKey(source, theme));
    if (cached) {
      applySvg(el, cached);
      continue;
    }

    el.dataset.mermaidState = "rendering";
    void renderSvg(source, theme).then(
      (rendered) => {
        if (!el.isConnected) return;
        applySvg(el, rendered);
      },
      (err) => {
        if (!el.isConnected) return;
        markError(el);
        console.warn("[mermaid] render failed:", err);
      }
    );
  }
}
