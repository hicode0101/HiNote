<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import MarkdownIt from "markdown-it";
import taskListsPlugin from "markdown-it-task-lists";
import hljs from "highlight.js";
import { assetEpoch, refToAbsPath, displayUrl, assetUrlToAbsPath } from "@/lib/imgSrc";
import { findImageTag } from "@/lib/imageTag";
import {
  registerSplitPreview,
  onPreviewScrolled,
  syncPreviewFromEditor,
  consumePendingPreviewPosition,
  onPreviewScrollActivity,
  reapplyPreviewAnchor,
  releasePreviewAnchor,
  clearPreviewAnchor,
} from "@/lib/splitSync";
import { headingAnchors, jumpToAnchor } from "@/lib/headingAnchors";
import { mermaidFenceHtml, renderMermaidIn } from "@/lib/mermaidRender";
import { resolvedTheme } from "@/lib/theme";
import { api, isImagePath } from "@/lib/tauri";
import { editor } from "@/stores/editor";
import { activateFile } from "@/stores/workspace";
import { openEditorMenu, showToast, type EditorImageInfo } from "@/stores/ui";
import { t } from "@/lib/i18n";
import { openFromContainer } from "@/stores/imgpreview";
import { hlAuto } from "@/lib/hljsAuto";
import PreviewSearch from "./PreviewSearch.vue";

const scrollEl = ref<HTMLElement | null>(null);
const mdEl = ref<HTMLElement | null>(null);
const searchRef = ref<InstanceType<typeof PreviewSearch> | null>(null);

/** Double-click an image in the preview to open the gallery overlay. */
function onDblClick(e: MouseEvent): void {
  const img = (e.target as Element).closest("img");
  const container = (e.currentTarget as Element).querySelector(".md-preview");
  if (img && container) openFromContainer(container as HTMLElement, img);
}

// Read-only surface: clipboard menu with copy only (paste stays grayed).
// 命中图片时携带图片信息，供“删除图片”“属性”菜单项使用：
// - 本地图片解析出绝对路径（asset URL → path），工作区内图片可联动删除物理文件；
// - 外部 http/data 图片仅传原始 src，删除/定位时按字面量移除或匹配文档引用；
// - 属性详情（alt/宽高/原始尺寸/命中块行范围）供“属性”对话框回填与源码定位。
function onContextMenu(e: MouseEvent): void {
  e.preventDefault();
  const img = (e.target as Element).closest("img");
  const rawSrc = img?.getAttribute("src") ?? "";
  const abs = rawSrc ? assetUrlToAbsPath(rawSrc) : null;
  let imageInfo: EditorImageInfo | null = null;
  if (img) {
    // img 是行内元素，自身无 data-line；取最近块级祖先的源码行范围
    let lineFrom = 0;
    let lineTo = 0;
    const block = img.closest("[data-line]");
    if (block) {
      const lineStart = Number(block.getAttribute("data-line"));
      const lineEndAttr = block.getAttribute("data-line-end");
      lineFrom = lineStart + 1;
      lineTo = lineEndAttr !== null ? Number(lineEndAttr) : lineStart + 1;
    }
    // 源码形式检测：在命中块的源码行里找到图片引用，判断是 HTML <img> 还是
    // Markdown 图片（两者在预览 DOM 里都是 <img>，属性对话框字段不同）
    let isMd = false;
    if (lineFrom > 0) {
      const blockLines = editor.content.split("\n").slice(lineFrom - 1, lineTo);
      const hit =
        findImageTag(blockLines, (d) => d.trim() === rawSrc.trim()) ??
        findImageTag(blockLines, () => true);
      if (hit) isMd = !hit.html;
    }
    imageInfo = {
      imgId: img.getAttribute("data-img-id"),
      alt: img.getAttribute("alt") ?? "",
      titleAttr: img.getAttribute("title") ?? "",
      width: img.getAttribute("width") ?? "",
      height: img.getAttribute("height") ?? "",
      natW: img.naturalWidth,
      natH: img.naturalHeight,
      lineFrom,
      lineTo,
      isMd,
    };
  }
  openEditorMenu(e.clientX, e.clientY, {
    clipboardOnly: true,
    canPaste: false,
    onImage: !!img,
    imageFile: abs && isImagePath(abs) ? abs : null,
    imageSrc: rawSrc || null,
    imageInfo,
  });
}

// Ctrl+F opens our own preview search instead of WebView2's find bar.
function onDocKey(e: KeyboardEvent): void {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
    e.preventDefault();
    e.stopPropagation();
    void searchRef.value?.open();
  }
}

/** 分屏模式下预览区滚动驱动编辑区同步（其他视图不需要）。 */
function onScroll(): void {
  if (editor.view === "split") onPreviewScrolled();
  // 预览模式下用户真实滚动后解除语义锚定（程序写入的回声不算）
  else if (editor.view === "preview") onPreviewScrollActivity();
}

/** 用户主动滚动/按下/触屏：立即解除语义锚定，避免后续重排把位置拉回。 */
function onUserScrollIntent(): void {
  releasePreviewAnchor();
}

let contentRO: ResizeObserver | null = null;

onMounted(() => {
  document.addEventListener("keydown", onDocKey, true);
  registerSplitPreview(scrollEl.value);
  // 内容重排（图片加载、Mermaid 异步出图、宽度变化）后按语义锚点重新对齐
  if (typeof ResizeObserver !== "undefined" && mdEl.value) {
    contentRO = new ResizeObserver(() => reapplyPreviewAnchor());
    contentRO.observe(mdEl.value);
  }
  void resolveHtmlImages();
});
onUnmounted(() => {
  document.removeEventListener("keydown", onDocKey, true);
  contentRO?.disconnect();
  contentRO = null;
  clearPreviewAnchor();
  registerSplitPreview(null);
});

/**
 * Links open inside HiNote: workspace files activate (image refs open the
 * gallery), web links go to the system browser. Bare navigation (which would
 * leave the app) is always prevented.
 */
function onClick(e: MouseEvent): void {
  if (!(e.target instanceof Element)) return;
  const a = e.target.closest("a");
  if (!a) return;
  const href = a.getAttribute("href") ?? "";
  e.preventDefault();
  if (!href) return;
  // 文档内锚点（目录 / 页内链接）：平滑滚动到对应标题，分屏时编辑区随预览同步
  if (href.startsWith("#")) {
    const scroller = scrollEl.value;
    const root = mdEl.value;
    if (!scroller || !root || !jumpToAnchor(scroller, root, href)) {
      showToast(t("error.anchorNotFound"));
    }
    return;
  }
  if (/^(https?|mailto):/i.test(href)) {
    void api.openUrl(href).catch((e) => {
      showToast(`${t("error.openUrlFailed")}: ${e}`);
    });
    return;
  }
  if (/^(data|asset|blob|file):/i.test(href) || !editor.path) return;
  const abs = refToAbsPath(href, editor.path);
  if (abs) void activateFile(abs);
}

// Common languages for auto-detection live in lib/hljsAuto.

const md: MarkdownIt = new MarkdownIt({
  html: true,
  linkify: true,
  breaks: false,
  highlight(str: string, lang: string): string {
    // ```mermaid 围栏交给 mermaid 渲染（渲染后替换为 SVG，见 mermaidRender）
    if (lang && lang.trim().toLowerCase() === "mermaid") return mermaidFenceHtml(str);
    if (lang && hljs.getLanguage(lang)) {
      try {
        return `<pre class="hljs"><code>${hljs.highlight(str, {
          language: lang,
          ignoreIllegals: true,
        }).value}</code></pre>`;
      } catch {
        /* fall through */
      }
    }
    // Untagged (or unknown) fence: try language auto-detection.
    const auto = hlAuto(str);
    if (auto) return `<pre class="hljs"><code>${auto}</code></pre>`;
    return `<pre class="hljs"><code>${md.utils.escapeHtml(str)}</code></pre>`;
  },
});
md.use(taskListsPlugin, { enabled: true });
// 标题生成 GitHub 风格 slug id，供文档内 #锚点 目录链接定位跳转
md.use(headingAnchors);

// 分屏滚动同步锚点：给块级开标签标注源码行范围（0 基，含起点不含终点），
// 渲染为 data-line / data-line-end 属性，供 splitSync 把滚动位置映射回源码行；
// 行范围同时供预览右键“属性”在命中块内精确定位源码标签。仅开标签
// （nesting !== -1）经 renderToken 输出属性；fence/html_block 等自渲染
// token 不产出锚点，同步时自动落到最近的上方锚点。
md.core.ruler.push("hinote_data_line", (state) => {
  for (const token of state.tokens) {
    if (token.map && token.nesting !== -1) {
      token.attrSet("data-line", String(token.map[0]));
      token.attrSet("data-line-end", String(token.map[1]));
    }
  }
});

// 默认 fence 渲染器遇到以 <pre 开头的 highlight 结果（本文件的 hljs
// 路径全部如此）会原样返回、丢弃 token 属性。补一个规则把 data-line
// 放回 <pre> 上，让代码块也能作为分屏滚动同步锚点。
const defaultFence = md.renderer.rules.fence;
md.renderer.rules.fence = (tokens, idx, options, env, self) => {
  const html = defaultFence
    ? defaultFence(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options);
  const map = tokens[idx].map;
  if (!map) return html;
  return html.replace("<pre", `<pre data-line="${map[0]}" data-line-end="${map[1]}"`);
};

// html_block 的内容原样输出（属性丢失）。包一层带行号锚点的容器，让块级
// HTML（<br/>、<a>、<img> 等）也有 data-line/data-line-end，可被右键“属性”
// 在命中块内定位源码标签（与 lib/markdownRender.ts 的处理一致）。
const defaultHtmlBlock = md.renderer.rules.html_block;
md.renderer.rules.html_block = (tokens, idx, options, env, self) => {
  const blockHtml = defaultHtmlBlock
    ? defaultHtmlBlock(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options);
  const map = tokens[idx].map;
  if (!map) return blockHtml;
  return `<div class="md-htmlblock" data-line="${map[0]}" data-line-end="${map[1]}">${blockHtml}</div>`;
};

// Inline code gets auto-detected highlighting too (short snippets only).
const defaultInlineCode = md.renderer.rules.code_inline;
md.renderer.rules.code_inline = (tokens, idx, options, env, self) => {
  const content = tokens[idx].content;
  if (content && content.length <= 200) {
    const auto = hlAuto(content, 2);
    if (auto) return `<code class="hljs">${auto}</code>`;
  }
  return defaultInlineCode
    ? defaultInlineCode(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options);
};

const defaultImage = md.renderer.rules.image;
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const src = token.attrGet("src");
  if (src && !/^(https?|data|asset|blob):/i.test(src)) {
    token.attrSet("src", resolveLocalSrc(src));
  }
  return defaultImage
    ? defaultImage(tokens, idx, options, env, self)
    : self.renderToken(tokens, idx, options);
};

/** Resolve a note-relative image path into a webview-loadable asset URL. */
function resolveLocalSrc(src: string): string {
  if (!editor.path) return src;
  const abs = refToAbsPath(src, editor.path);
  return abs ? displayUrl(abs, true) : src;
}

const html = computed(() => {
  // 依赖资源纪元：外部增删/覆盖图片文件后（workspace-changed → bump）预览
  // 重新渲染，img URL 带上新缓存键，删除/修改立即反映而非显示旧缓存
  void assetEpoch.value;
  // 依赖主题：切换明暗后重新渲染 DOM，Mermaid 图表按新主题重新出图
  void resolvedTheme.value;
  return md.render(editor.content);
});

/**
 * markdown-it 的 token 改写只覆盖 `![](...)` 语法；markdown 里直接内嵌的
 * HTML `<img src="相对路径">`（如 README 表格截图）会原样输出，webview 按
 * 虚拟域名解析导致破图。渲染后在 DOM 上兜底：仍为本地相对/绝对路径的 img
 * 一律改写为 asset URL（与 HiEditor 预览 resolveLocalImages 同思路）。
 * refToAbsPath 对 http/data/asset 等外部源返回 null，已处理的图片自动跳过。
 */
async function resolveHtmlImages(): Promise<void> {
  await nextTick();
  if (!editor.path || !mdEl.value) return;
  for (const img of mdEl.value.querySelectorAll("img[src]")) {
    const raw = img.getAttribute("src") ?? "";
    if (!raw) continue;
    const abs = refToAbsPath(raw, editor.path);
    if (abs) img.setAttribute("src", displayUrl(abs, true));
  }
  // Mermaid 代码块 → SVG（命中缓存同步完成，新图异步渲染不阻塞滚动同步）
  void renderMermaidIn(mdEl.value);
  // 分屏模式：内容变化（打字、切换文档、图片占位替换）后让预览区
  // 重新跟随编辑区顶部可见源码行。
  if (editor.view === "split") syncPreviewFromEditor();
  // 编辑 → 预览 直接切换：按切换前暂存的源码行位置定位（仅消费一次）
  else if (editor.view === "preview") consumePendingPreviewPosition();
}

watch(html, () => void resolveHtmlImages());
// 切换文档 / 文件：清除上一文档遗留的语义锚点
watch(
  () => editor.path,
  () => clearPreviewAnchor()
);
</script>

<template>
  <div class="preview-root">
    <div
      ref="scrollEl"
      class="preview-scroll"
      @dblclick="onDblClick"
      @click="onClick"
      @contextmenu="onContextMenu"
      @scroll="onScroll"
      @wheel="onUserScrollIntent"
      @pointerdown="onUserScrollIntent"
      @touchstart="onUserScrollIntent"
    >
      <div ref="mdEl" class="md-preview" v-html="html"></div>
    </div>
    <PreviewSearch ref="searchRef" :container="scrollEl" />
  </div>
</template>

<style scoped>
.preview-root {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}
.preview-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 20px 36px 48px;
  background: var(--bg-layer);
}
.md-preview {
  /* 靠左显示：不做水平居中（max-width + margin:auto 已移除），左右边距由 .preview-scroll 提供 */
}
</style>
