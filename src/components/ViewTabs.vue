<script setup lang="ts">
import { nextTick } from "vue";
import { t } from "@/lib/i18n";
import { editor, isMarkdownFile } from "@/stores/editor";
import { updateDefaultView, type EditorView } from "@/stores/settings";
import {
  captureEditorPosition,
  capturePreviewPosition,
  restoreEditorPosition,
  stashPreviewPosition,
  setPreviewAnchor,
  restorePreviewAnchor,
  clearPreviewAnchor,
} from "@/lib/splitSync";

function setView(view: EditorView): void {
  const prev = editor.view;
  if (view === prev) return;
  if (isMarkdownFile()) {
    // 预览宽度会随视图变化（分屏半宽 ⇄ 预览整宽）：内容会重新折行，像素
    // 滚动位置不再对应原内容。切换前记录预览顶部对应的源码行作为语义锚点，
    // 待布局更新后按该锚点重新对齐。
    if (prev === "edit" && view === "preview") {
      // 编辑区是当前可见视图：记录编辑区顶部源码行，预览挂载后消费
      stashPreviewPosition(captureEditorPosition());
    } else if (prev === "preview" && view === "edit") {
      // 预览即将卸载：先在预览 DOM 上换算源码行，编辑区恢复可见后定位
      const pos = capturePreviewPosition();
      clearPreviewAnchor();
      editor.view = view;
      void updateDefaultView(view);
      void nextTick(() => restoreEditorPosition(pos));
      return;
    } else if (prev === "split" && view === "preview") {
      // 分屏 → 预览：预览变宽，按当前预览顶部源码行重新锚定
      setPreviewAnchor(capturePreviewPosition());
      editor.view = view;
      void updateDefaultView(view);
      void nextTick(() => restorePreviewAnchor());
      return;
    } else if (prev === "preview" && view === "split") {
      // 预览 → 分屏：预览变窄 + 编辑区重新显示，两侧都对齐到当前预览位置
      const pos = capturePreviewPosition();
      setPreviewAnchor(pos);
      editor.view = view;
      void updateDefaultView(view);
      void nextTick(() => {
        restorePreviewAnchor();
        restoreEditorPosition(pos);
        clearPreviewAnchor();
      });
      return;
    }
  }
  editor.view = view;
  // 记住用户的视图选择：后续打开 Markdown 默认进入该视图（持久化到配置）。
  void updateDefaultView(view);
}
</script>

<template>
  <!-- 经典模式的 编辑/分屏编辑/预览 分段控件（HiEditor 图1 样式）：位于
       格式工具栏之下、编辑区之上。三种视图下都显示，保证随时能切换；
       仅 Markdown 笔记渲染（其他类型直接进入经典编辑器）。 -->
  <div v-if="isMarkdownFile()" class="view-bar">
    <div class="view-seg">
      <button
        class="view-seg-btn"
        :class="{ active: editor.view === 'edit' }"
        @click="setView('edit')"
      >
        {{ t("editor.edit") }}
      </button>
      <button
        class="view-seg-btn"
        :class="{ active: editor.view === 'split' }"
        @click="setView('split')"
      >
        {{ t("editor.split") }}
      </button>
      <button
        class="view-seg-btn"
        :class="{ active: editor.view === 'preview' }"
        @click="setView('preview')"
      >
        {{ t("editor.preview") }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.view-bar {
  flex: 0 0 40px;
  display: flex;
  align-items: center;
  padding: 0 12px;
  border-bottom: 1px solid var(--stroke);
}

.view-seg {
  display: flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--stroke);
  border-radius: 8px;
  background: var(--bg-subtle);
}

.view-seg-btn {
  padding: 4px 20px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  font-family: inherit;
  font-size: 13px;
  cursor: pointer;
  transition: all 0.12s ease;
}
.view-seg-btn:hover {
  color: var(--text-primary);
}
.view-seg-btn.active {
  background: var(--accent);
  color: var(--accent-text);
  font-weight: 600;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
}
.view-seg-btn.active:hover {
  color: var(--accent-text);
  filter: brightness(1.1); /* 已激活段悬停：保持强调色填充，仅微微提亮 */
}
</style>
