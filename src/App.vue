<script setup lang="ts">
import { computed, onMounted, onUnmounted } from "vue";
import { listen } from "@tauri-apps/api/event";
import { t } from "@/lib/i18n";
import { settings } from "@/stores/settings";
import { editor, flushSave, handleFileChangedEvent, isDioFile, isMarkdownFile, isPdfFile } from "@/stores/editor";
import { TREE_FILE_TYPE } from "@/lib/dropRef";
import { toast, ui } from "@/stores/ui";
import { refreshTree, getCreationDir } from "@/stores/workspace";
import { bumpAssetEpoch } from "@/lib/imgSrc";
import { createDocument } from "@/lib/ops";
import TitleBar from "./components/TitleBar.vue";
import Sidebar from "./components/Sidebar.vue";
import WelcomeView from "./components/WelcomeView.vue";
import EditorHeader from "./components/EditorHeader.vue";
import FormatToolbar from "./components/FormatToolbar.vue";
import ViewTabs from "./components/ViewTabs.vue";
import EditorClassic from "./components/EditorClassic.vue";
import PreviewPane from "./components/PreviewPane.vue";
import PdfViewer from "./components/PdfViewer.vue";
import DrawioEditor from "./components/DrawioEditor.vue";
import StatusBar from "./components/StatusBar.vue";
import SettingsDialog from "./components/SettingsDialog.vue";
import AboutDialog from "./components/AboutDialog.vue";
import PromptDialog from "./components/PromptDialog.vue";
import ContextMenu from "./components/ContextMenu.vue";
import ImagePreview from "./components/ImagePreview.vue";
import ImagePickerDialog from "./components/ImagePickerDialog.vue";
import ImagePropertiesDialog from "./components/ImagePropertiesDialog.vue";
import Icon from "./components/Icon.vue";
import { printDocument, printActivePdf } from "@/lib/printActions";

function onKeydown(e: KeyboardEvent): void {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
    e.preventDefault();
    void flushSave();
  }
  // Ctrl+P：PDF 直接打印原稿；预览视图打印渲染后的内容，其余视图按源文本打印
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p") {
    e.preventDefault();
    if (!editor.path || isDioFile()) return;
    if (isPdfFile()) {
      void printActivePdf();
      return;
    }
    void printDocument(isMarkdownFile() && editor.view === "preview" ? "rendered" : "source");
  }
}

// 经典模式的分屏编辑视图（左编辑 / 右预览），仅对 Markdown 笔记生效。
const isSplitView = computed(() => isMarkdownFile() && editor.view === "split");

// ===== Auto-refresh the tree on external FS changes =====
// The Rust watcher emits "workspace-changed" (already debounced + diffed);
// re-debounce briefly here to coalesce bursts across event deliveries.
let treeRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let unlistenFs: (() => void) | null = null;
let unlistenFile: (() => void) | null = null;

function scheduleTreeRefresh(): void {
  if (!settings.workspace || treeRefreshTimer) return;
  treeRefreshTimer = setTimeout(() => {
    treeRefreshTimer = null;
    // 工作区文件变动：资源纪元 +1，预览资产 URL 换缓存键后重渲染——
    // 外部删除的图片立即破图、外部覆盖的图片立即更新（不再显示旧缓存）
    bumpAssetEpoch();
    void refreshTree();
  }, 300);
}

// External edits usually happen while HiNote is in the background, so the
// one-shot "file-changed" event gets dropped by the hasFocus guard in the
// store. Re-check the mtime baseline when the window regains focus; the
// handler is idempotent (same-mtime return + watchBusy re-entry guard).
function onWindowFocus(): void {
  void handleFileChangedEvent();
}

// With Tauri's built-in drag-drop disabled, a stray drop (e.g. an external
// file from Explorer) would navigate the webview away. Block everything that
// isn't our internal tree-file payload; editor text drags keep working.
function isTreeFileDrag(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes(TREE_FILE_TYPE);
}
function onDocDragOver(e: DragEvent): void {
  if (isTreeFileDrag(e)) return; // editor's own handlers decide
  e.preventDefault();
}
function onDocDrop(e: DragEvent): void {
  if (isTreeFileDrag(e)) return;
  e.preventDefault();
}

onMounted(async () => {
  document.addEventListener("keydown", onKeydown);
  window.addEventListener("focus", onWindowFocus);
  document.addEventListener("dragover", onDocDragOver, true);
  document.addEventListener("drop", onDocDrop, true);
  try {
    unlistenFs = await listen("workspace-changed", scheduleTreeRefresh);
    unlistenFile = await listen("file-changed", () => void handleFileChangedEvent());
  } catch {
    // Outside Tauri there is no event bridge; the tree stays manual.
  }
});
onUnmounted(() => {
  document.removeEventListener("keydown", onKeydown);
  window.removeEventListener("focus", onWindowFocus);
  document.removeEventListener("dragover", onDocDragOver, true);
  document.removeEventListener("drop", onDocDrop, true);
  unlistenFs?.();
  unlistenFile?.();
  if (treeRefreshTimer) clearTimeout(treeRefreshTimer);
});
onUnmounted(() => {
  document.removeEventListener("keydown", onKeydown);
  unlistenFs?.();
  if (treeRefreshTimer) clearTimeout(treeRefreshTimer);
});
</script>

<template>
  <div class="app-shell">
    <TitleBar />

    <div v-if="settings.workspace" class="app-body">
      <div class="sidebar-slot" :class="{ collapsed: settings.sidebarCollapsed }">
        <Sidebar />
      </div>

      <main class="main-area">
        <EditorHeader />

        <template v-if="editor.path">
          <!-- PDF: dedicated read-only viewer -->
          <PdfViewer v-if="isPdfFile()" />
          <!-- drawio 矢量流程图：内嵌官方 drawio 编辑器（*.dio） -->
          <DrawioEditor v-else-if="isDioFile()" />
          <template v-else>
            <!-- 工具栏三种视图都显示；仅预览视图整体禁用（不可点击） -->
            <FormatToolbar v-if="isMarkdownFile()" :disabled="editor.view === 'preview'" />
            <!-- 编辑/分屏编辑/预览切换在工具栏下面（HiEditor 图1 布局），三种视图都显示 -->
            <ViewTabs />
            <!-- 经典模式内容容器：编辑/预览为单列，分屏时横向排列左右两栏。
                 EditorClassic 始终挂载（v-show 控制），切换视图不重建 CM6 实例。 -->
            <div class="classic-body" :class="{ split: isSplitView }">
              <EditorClassic v-show="editor.view !== 'preview'" />
              <div v-if="isSplitView" class="split-divider"></div>
              <PreviewPane
                v-if="isMarkdownFile() && (editor.view === 'preview' || editor.view === 'split')"
              />
            </div>
          </template>
          <StatusBar v-if="!isPdfFile() && !isDioFile()" />
        </template>

        <div v-else class="editor-empty">
          <div class="empty-card">
            <Icon name="note" :size="44" class="empty-icon" />
            <div class="empty-title">{{ t("editor.emptyTitle") }}</div>
            <div class="empty-desc">{{ t("editor.emptyDesc") }}</div>
            <div class="empty-actions">
              <button class="btn primary empty-btn" @click="createDocument(getCreationDir() || settings.workspace!, 'md')">
                <Icon name="documentPlus" :size="16" />
                {{ t("editor.newDoc") }}
              </button>
              <button class="btn empty-btn" @click="createDocument(getCreationDir() || settings.workspace!, 'dio')">
                <Icon name="flowchartPlus" :size="16" />
                {{ t("editor.newDio") }}
              </button>
            </div>
          </div>
        </div>
      </main>
    </div>

    <div v-else class="app-body">
      <WelcomeView />
    </div>

    <SettingsDialog v-if="ui.settingsOpen" />
    <AboutDialog v-if="ui.aboutOpen" />
    <PromptDialog />
    <ContextMenu />
    <ImagePreview />
    <ImagePickerDialog />
    <ImagePropertiesDialog />

    <!-- Global toast (formatter results, errors) -->
    <transition name="fade">
      <div v-if="toast.visible" class="toast">{{ toast.text }}</div>
    </transition>
  </div>
</template>

<style>
.app-shell {
  display: flex;
  flex-direction: column;
  height: 100vh;
}

.app-body {
  display: flex;
  flex: 1;
  min-height: 0;
}

/* Sidebar collapse: animate the slot width so the editor area grows smoothly. */
.sidebar-slot {
  display: flex;
  height: 100%;
  width: var(--sidebar-width);
  overflow: hidden;
  transition: width 0.18s ease;
}
.sidebar-slot.collapsed {
  width: 0;
}
.sidebar-slot .sidebar {
  flex-shrink: 0;
}

.main-area {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}

/* 经典模式内容容器：编辑/预览时单列占满，分屏编辑时横向排成左右两栏 */
.classic-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.classic-body.split {
  flex-direction: row;
}
/* 分屏两栏各占一半：flex 子项默认 min-width:auto，预览里不换行的代码块
   会把预览栏最小宽度撑到整行代码长度，把编辑区挤扁。显式放开约束后由
   flex-basis 0 均分；长代码行由代码块自身的 overflow:auto 横向滚动。 */
.classic-body.split > .editor-root,
.classic-body.split > .preview-root {
  min-width: 0;
}
.split-divider {
  flex-shrink: 0;
  width: 1px;
  background: var(--stroke);
}
/* 分屏时预览区宽度减半，边距相应收窄 */
.classic-body.split .preview-scroll {
  padding: 16px 24px 40px;
}

.editor-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-layer);
}

.empty-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 40px;
}

.empty-actions {
  display: flex;
  gap: 10px;
}

.empty-icon {
  color: var(--text-tertiary);
  margin-bottom: 18px;
}

.empty-title {
  font-size: 18px;
  font-weight: 600;
  margin-bottom: 6px;
}

.empty-desc {
  font-size: 13px;
  color: var(--text-secondary);
  margin-bottom: 22px;
}

.toast {
  position: fixed;
  right: 20px;
  bottom: 44px;
  z-index: 960;
  max-width: 420px;
  padding: 9px 14px;
  border: 1px solid var(--stroke);
  border-radius: var(--radius-sm);
  background: var(--bg-layer);
  box-shadow: var(--shadow-flyout);
  font-size: 12.5px;
  color: var(--text-primary);
  user-select: text;
  word-break: break-all;
  /* 纯提示不可交互：不拦截下层（对话框按钮等）的点击 */
  pointer-events: none;
}
</style>
