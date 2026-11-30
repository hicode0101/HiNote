// ===== 打印 =====
// 与 HiEditor 同思路：Windows 优先调 Rust print_text（Win32 打印公共对话框 +
// GDI 直印），失败或非 Windows 时回退隐藏 iframe + window.print()。
// 两种打印内容：
// - source：编辑区源文本（等宽纯文本直印）——编辑区右键 / 快捷键入口；
// - rendered：Markdown 预览渲染结果——预览区右键入口。把当前可见的
//   .md-preview 连同文档样式克隆进 iframe 打印；iframe 文档不带 data-theme，
//   CSS 变量自动落到浅色值，适合纸面输出。

import { invoke } from "@tauri-apps/api/core";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { t } from "@/lib/i18n";
import { editor } from "@/stores/editor";
import { showToast } from "@/stores/ui";

export type PrintMode = "source" | "rendered";

// ===== 平台分支 =====
// WKWebView（macOS）不实现 window.print()，隐藏 iframe 兜底在 mac 上是
// no-op，因此 mac 的三类打印都调原生命令（NSPrintOperation 打印面板）；
// Windows 保留原有 Win32 GDI 直印 / iframe 打印。

function isMac(): boolean {
  return /mac/i.test(navigator.userAgent);
}

// ===== PDF 打印 =====
// PdfViewer 加载文档后注册到这里，供右键/Ctrl+P 打印使用。
let pdfDoc: PDFDocumentProxy | null = null;

export function registerPdfDoc(doc: PDFDocumentProxy | null): void {
  pdfDoc = doc;
}

/**
 * 打印当前打开的 PDF：与文本编辑打印一致 —— 弹系统打印对话框后 GDI 直印
 * 各页位图（无打印预览），不依赖系统 PDF 关联程序。前端先把每页渲染成
 * JPEG（~240 DPI）传给 Rust。非 Windows / 系统打印不可用时回退 WebView 打印。
 */
export async function printActivePdf(): Promise<void> {
  const path = editor.path;
  if (!path) return;
  const doc = pdfDoc;
  if (!doc || doc.numPages === 0) {
    showToast(`${t("pdf.printFailed")}: ${t("pdf.openFailed")}`);
    return;
  }
  if (doc.numPages > 200) {
    showToast(t("pdf.tooManyPages"));
    return;
  }
  const title = (path.split(/[\\/]/).pop() || "PDF") + "";
  // macOS：按文件矢量打印（不走位图），失败再落到下方通用回退
  if (isMac()) {
    try {
      const r = await invoke<string>("print_pdf_file", { title, path });
      if (r && r !== "cancelled") showToast(r);
      return;
    } catch {
      // 继续走通用流程
    }
  }
  try {
    showToast(t("pdf.preparingPrint"));
    const pages = await renderPdfPagesB64(doc, 2000);
    if (!pages.length) {
      showToast(t("pdf.printFailed"));
      return;
    }
    const r = await invoke<string>("print_pdf_pages", { title, pages });
    if (r && r !== "cancelled") showToast(r);
    return;
  } catch {
    // 非 Windows / 系统打印不可用：回退 WebView 打印预览
  }
  await printPdfCanvas(title, doc);
}

/** pdf.js 各页渲染为 JPEG base64（无 dataURL 前缀）。 */
async function renderPdfPagesB64(doc: PDFDocumentProxy, targetW: number): Promise<string[]> {
  const pages: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    try {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const s = Math.min(3, targetW / base.width);
      const vp = page.getViewport({ scale: s });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(vp.width));
      canvas.height = Math.max(1, Math.floor(vp.height));
      const ctx = canvas.getContext("2d");
      if (!ctx) continue;
      ctx.fillStyle = "#fff"; // JPEG 无透明通道，先铺白底避免透出黑底
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      pages.push(canvas.toDataURL("image/jpeg", 0.92).split(",")[1] ?? "");
      canvas.width = 0;
      canvas.height = 0;
    } catch {
      // 单页渲染失败跳过，不让整份文档打印中断
    }
  }
  return pages;
}

/** WebView 打印回退（非 Windows / 系统打印不可用时）：各页位图 → iframe 打印。 */
async function printPdfCanvas(title: string, doc: PDFDocumentProxy): Promise<void> {
  showToast(t("pdf.preparingPrint"));
  const b64s = await renderPdfPagesB64(doc, 1240); // ~150 DPI 的 A4 宽度
  if (!b64s.length) {
    showToast(t("pdf.printFailed"));
    return;
  }
  const style =
    `<style>@page { margin: 1cm; } html, body { margin: 0; padding: 0; background: #fff; }` +
    ` img { display: block; width: 100%; page-break-after: always; page-break-inside: avoid; }</style>`;
  const imgs = b64s.map((b) => `<img src="data:image/jpeg;base64,${b}">`).join("");
  printViaIframe(title, style, imgs, true);
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function fileTitle(): string {
  const name = (editor.path ?? "").split(/[\\/]/).pop();
  return name || "HiNote";
}

/** 打印当前文档：编辑区（源文本）或预览区（渲染结果）。 */
export async function printDocument(mode: PrintMode): Promise<void> {
  if (mode === "rendered") {
    await printRendered();
    return;
  }
  await printSource();
}

/** 编辑区源文本：系统打印对话框直印，失败回退 WebView 打印。 */
async function printSource(): Promise<void> {
  const title = fileTitle();
  try {
    const r = await invoke<string>("print_text", { title, text: editor.content });
    if (r && r !== "cancelled") showToast(r);
    return;
  } catch {
    // 非 Windows / 系统对话框不可用：回退 WebView 打印
  }
  const style =
    `<style>@page { margin: 2cm; } body { margin: 0; color: #000; ` +
    `font-family: "Cascadia Mono", Consolas, "Courier New", monospace; font-size: 12pt; ` +
    `line-height: 1.5; } pre.print-plain { margin: 0; white-space: pre-wrap; word-break: break-all; }</style>`;
  printViaIframe(title, style, `<pre class="print-plain">${escapeHtml(editor.content)}</pre>`, false);
}

/** 预览渲染内容：克隆可见 .md-preview 与文档样式进 iframe；预览未挂载时兜底按源码打印。 */
async function printRendered(): Promise<void> {
  const el = findVisiblePreview();
  if (!el) {
    await printSource();
    return;
  }
  // 克隆预览 DOM：去掉 script/iframe 等活动元素（iframe 里 document.write
  // 会执行脚本，预览中的内嵌 HTML 不应获得执行机会），其余样式类原样保留。
  const clone = el.cloneNode(true) as HTMLElement;
  clone.querySelectorAll("script, iframe, object, embed").forEach((n) => n.remove());
  const style = collectStyles() + PRINT_OVERRIDES;
  printViaIframe(
    fileTitle(),
    style,
    `<div class="md-preview">${clone.innerHTML}</div>`,
    true
  );
}

function findVisiblePreview(): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>(".md-preview")) {
    if (el.getClientRects().length > 0) return el;
  }
  return null;
}

/** 文档头里的全部样式（Vite 开发态是 style 标签、构建后是 link），保证克隆排版一致。 */
function collectStyles(): string {
  let css = "";
  for (const node of document.head.querySelectorAll("style, link[rel='stylesheet']")) {
    css += node.outerHTML;
  }
  return css;
}

// 追加在克隆样式之后的打印修正：白底黑字、代码块不裁剪改折行。
const PRINT_OVERRIDES = `
<style>
@page { margin: 2cm; }
html, body { margin: 0; padding: 0; height: auto; overflow: visible; background: #fff; }
body { font-family: var(--font); color: #1b1b1b; user-select: text; }
.md-preview pre, .md-preview pre code { overflow: visible; white-space: pre-wrap; word-break: break-all; }
</style>`;

/** 隐藏 iframe 打印；afterprint 清理，部分引擎取消打印不触发事件由兜底定时器回收。 */
export function printViaIframe(
  title: string,
  stylesHtml: string,
  bodyHtml: string,
  waitForImages: boolean
): void {
  // macOS：WKWebView 无 window.print()，同样的 HTML 交给原生
  // （NSAttributedString HTML 导入 → NSPrintOperation 打印面板）。
  if (isMac()) {
    void invoke<string>("print_html", { title, stylesHtml, bodyHtml })
      .then((r) => {
        if (r && r !== "cancelled") showToast(r);
      })
      .catch(() => {
        showToast(t("pdf.printFailed"));
      });
    return;
  }
  const iframe = document.createElement("iframe");
  iframe.setAttribute("aria-hidden", "true");
  iframe.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;opacity:0;border:0;";
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow?.document;
  if (!doc) {
    iframe.remove();
    return;
  }
  doc.open();
  doc.write(
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
      stylesHtml +
      `</head><body>${bodyHtml}</body></html>`
  );
  doc.close();
  // 注意：document.open() 会重建 Window 对象，这里必须重新读取 contentWindow
  //（沿用 HiEditor 的写法），缓存写入前的引用会导致 print 调到旧 Window 上。
  const win = iframe.contentWindow;
  if (!win) {
    iframe.remove();
    return;
  }
  const cleanup = () => iframe.remove();
  win.addEventListener("afterprint", cleanup);
  const go = () => {
    win.focus();
    win.print();
  };
  if (waitForImages) void waitImages(doc, 3000).then(go);
  else go();
  setTimeout(cleanup, 120000);
}

/** 渲染内容可能带本地图片：等图片加载（或失败，超时兜底）后再打印，避免打出空图。 */
function waitImages(doc: Document, timeoutMs: number): Promise<void> {
  const imgs = Array.from(doc.images);
  if (!imgs.length) return Promise.resolve();
  return new Promise((resolve) => {
    let left = imgs.length;
    const done = () => {
      if (--left <= 0) resolve();
    };
    for (const img of imgs) {
      if (img.complete) done();
      else {
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", done, { once: true });
      }
    }
    setTimeout(resolve, timeoutMs);
  });
}
