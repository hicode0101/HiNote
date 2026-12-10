<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import { listen } from "@tauri-apps/api/event";
import { t } from "@/lib/i18n";
import { buildImgTag, generateImgId } from "@/lib/imageTag";
import { savePastedImage, insertAtCursor } from "@/lib/markdownActions";
import { api, isImagePath, isTauri } from "@/lib/tauri";
import { editor } from "@/stores/editor";
import { closeImagePicker, imgPicker } from "@/stores/imgpick";
import { openImagePropsForInsert } from "@/stores/imgprop";
import { showToast } from "@/stores/ui";
import { useDraggableCard } from "@/lib/dialogDrag";
import Icon from "./Icon.vue";

const { cardStyle, onHeaderPointerDown, reset } = useDraggableCard();
const busy = ref(false);
const dragOver = ref(false);
let dragDepth = 0;

watch(
  () => imgPicker.visible,
  (visible) => {
    if (!visible) {
      reset();
      dragDepth = 0;
      dragOver.value = false;
    }
  }
);

// ===== 入口汇聚：保存（按粘贴图片逻辑）→ 光标处插入 HTML <img> → 属性对话框 =====

/** 文件对象入口（剪贴板粘贴 / HTML5 拖拽）：走 base64 保存链路。 */
async function handleFile(file: File): Promise<void> {
  if (!file.type.startsWith("image/")) {
    showToast(t("imgpick.notImage"));
    return;
  }
  await saveAndInsert(() => savePastedImage(file));
}

/** 本地路径入口（文件选择框 / Linux 拖拽事件）：走 source_path 拷贝链路。 */
async function handlePath(path: string): Promise<void> {
  if (!isImagePath(path)) {
    showToast(t("imgpick.notImage"));
    return;
  }
  const ext = (path.split(".").pop() || "png").toLowerCase();
  await saveAndInsert(() => api.savePasteImage(editor.path!, ext, undefined, path));
}

async function saveAndInsert(save: () => Promise<string | null>): Promise<void> {
  if (!editor.path || busy.value) return;
  busy.value = true;
  try {
    const rel = await save();
    if (!rel) return;
    // 全局唯一随机 ID：属性编辑按它在文档中精确定位引用位置（路径比对兜底）。
    // alt 默认留空（图片挂掉时的替代文字），由用户在属性对话框里按需填写。
    const id = generateImgId();
    insertAtCursor(buildImgTag({ src: rel, alt: "", id }));
    closeImagePicker();
    openImagePropsForInsert(rel, "", id);
  } catch (err) {
    console.error("save image failed", err);
    showToast(`${t("imgpick.saveFailed")}: ${err}`);
  } finally {
    busy.value = false;
  }
}

async function onPick(): Promise<void> {
  const picked = await api.pickImageFile();
  if (!picked) return;
  await handlePath(picked);
}

// ===== Ctrl+V 粘贴（对话框打开期间接管 document 的 paste 事件） =====

function onPaste(e: ClipboardEvent): void {
  if (!imgPicker.visible || busy.value) return;
  // 对话框打开时独占粘贴：阻止事件继续落到遮罩下的编辑器
  e.preventDefault();
  e.stopPropagation();
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (!file) continue;
      void handleFile(file);
      return;
    }
  }
}

// ===== 拖拽（Win/macOS 为 HTML5 拖拽，Linux 由 tauri://drag-drop 给出路径） =====

function isExternalDrag(e: DragEvent): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}

function onDragEnter(e: DragEvent): void {
  if (!isExternalDrag(e)) return;
  e.preventDefault();
  dragDepth++;
  dragOver.value = true;
}

function onDragOver(e: DragEvent): void {
  if (!isExternalDrag(e)) return;
  e.preventDefault();
  e.dataTransfer!.dropEffect = "copy";
}

function onDragLeave(e: DragEvent): void {
  if (!isExternalDrag(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragOver.value = false;
}

function onDrop(e: DragEvent): void {
  dragDepth = 0;
  dragOver.value = false;
  if (!isExternalDrag(e) || busy.value) return;
  e.preventDefault();
  const file = Array.from(e.dataTransfer?.files ?? []).find((f) => f.type.startsWith("image/"));
  if (file) {
    void handleFile(file);
    return;
  }
  showToast(t("imgpick.notImage"));
}

function onKeydown(e: KeyboardEvent): void {
  if (!imgPicker.visible) return;
  // 输入法组合中的 Esc 不当作关闭快捷键
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeImagePicker();
  }
}

const unlisteners: Array<() => void> = [];

onMounted(async () => {
  document.addEventListener("paste", onPaste, true);
  document.addEventListener("keydown", onKeydown, true);
  if (isTauri() && /linux/i.test(navigator.userAgent)) {
    try {
      unlisteners.push(
        await listen<{ paths: string[] | null }>("tauri://drag-drop", (ev) => {
          if (!imgPicker.visible || busy.value) return;
          const path = (ev.payload.paths ?? []).find((p) => isImagePath(p));
          if (path) void handlePath(path);
        })
      );
    } catch {
      // Tauri 事件桥不可用时忽略（非 Tauri 环境）
    }
  }
});

onUnmounted(() => {
  document.removeEventListener("paste", onPaste, true);
  document.removeEventListener("keydown", onKeydown, true);
  for (const un of unlisteners) un();
  unlisteners.length = 0;
});
</script>

<template>
  <Teleport to="body">
    <transition name="fade">
      <!-- 遮罩层不响应点击：必须通过按钮（或 Esc）显式关闭，防止误触 -->
      <div
        v-if="imgPicker.visible"
        class="imgpick-overlay"
        @dragenter="onDragEnter"
        @dragover="onDragOver"
        @dragleave="onDragLeave"
        @drop="onDrop"
      >
        <div class="imgpick-panel" role="dialog" :style="cardStyle">
          <!-- 标题栏（含右上角关闭按钮）= 拖动把手：标题到面板顶边的整个区域都可拖动 -->
          <header class="imgpick-header" @pointerdown="onHeaderPointerDown">
            <h3 class="imgpick-title">{{ t("imgpick.title") }}</h3>
            <button
              class="icon-btn"
              type="button"
              :aria-label="t('settings.close')"
              @click="closeImagePicker"
            >
              <Icon name="dismiss" :size="16" />
            </button>
          </header>
          <div class="imgpick-body">
            <div class="imgpick-dropzone" :class="{ active: dragOver }">
              <Icon name="imgTag" :size="36" />
              <button class="btn primary" :disabled="busy" @click="onPick">
                {{ t("imgpick.chooseFile") }}
              </button>
              <p class="imgpick-hint">{{ t("imgpick.dropHint") }}</p>
            </div>
            <p class="imgpick-paste">{{ t("imgpick.pasteHint") }}</p>
          </div>
        </div>
      </div>
    </transition>
  </Teleport>
</template>

<style scoped>
.imgpick-overlay {
  position: fixed;
  inset: 0;
  z-index: 950;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.35);
}

.imgpick-panel {
  width: 420px;
  max-width: calc(100vw - 48px);
  padding: 0;
  border: 1px solid var(--stroke);
  border-radius: var(--radius-md);
  background: var(--bg-layer);
  box-shadow: var(--shadow-dialog);
}

/* 标题栏（含右上角关闭按钮）= 拖动把手，覆盖到面板顶边的整个区域 */
.imgpick-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 16px 0 24px;
  cursor: grab;
  user-select: none;
}

.imgpick-title {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 17px;
  font-weight: 650;
}

.imgpick-body {
  padding: 6px 24px 18px;
}

.imgpick-dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 30px 20px 24px;
  border: 1.5px dashed var(--stroke);
  border-radius: var(--radius-md);
  color: var(--text-secondary);
  transition: border-color 0.15s, background 0.15s;
}

.imgpick-dropzone.active {
  border-color: var(--accent, #4a8fe7);
  background: rgba(74, 143, 231, 0.08);
}

.imgpick-hint {
  margin: 0;
  font-size: 12.5px;
  user-select: none;
}

.imgpick-paste {
  margin: 12px 0 0;
  font-size: 12.5px;
  color: var(--text-secondary);
  text-align: center;
  user-select: none;
}</style>
