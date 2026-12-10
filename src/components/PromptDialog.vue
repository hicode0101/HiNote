<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, watch, ref } from "vue";
import { t } from "@/lib/i18n";
import { dialogState, settleDialog } from "@/stores/dialog";
import { useDraggableCard } from "@/lib/dialogDrag";
import Icon from "./Icon.vue";

const inputEl = ref<HTMLInputElement | null>(null);

const { cardStyle, onHeaderPointerDown, reset } = useDraggableCard();

// The component stays mounted in App.vue; re-center whenever it is dismissed
// so the next dialog opens in its default position.
watch(
  () => dialogState.visible,
  (visible) => {
    if (!visible) reset();
  }
);

watch(
  () => dialogState.visible,
  async (visible) => {
    if (visible && dialogState.withInput) {
      await nextTick();
      inputEl.value?.focus();
      inputEl.value?.select();
    }
  }
);

function ok(): void {
  if (dialogState.withInput && !dialogState.value.trim()) return;
  settleDialog(dialogState.withInput ? dialogState.value : "ok");
}

function cancel(): void {
  // Confirm mode distinguishes the explicit 不保存 button ("cancel") from
  // Esc dismissal (null = abort); prompts keep plain null.
  settleDialog(dialogState.withInput ? null : "cancel");
}

// document 级捕获监听：确认框无需先用鼠标点过对话框，Enter=确定、Esc=取消。
// Esc 走 null（直接关闭）而非取消按钮的 "cancel"——两者在“未保存修改”
// 对话框里语义不同（留在当前文件 vs 放弃修改）。
function onDocKeydown(e: KeyboardEvent): void {
  if (!dialogState.visible) return;
  // 输入法选字/取消组合时的 Enter/Esc（keyCode 229）不当作对话框快捷键
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    settleDialog(null);
  } else if (e.key === "Enter") {
    e.preventDefault();
    e.stopPropagation();
    ok();
  }
}

onMounted(() => document.addEventListener("keydown", onDocKeydown, true));
onUnmounted(() => document.removeEventListener("keydown", onDocKeydown, true));
</script>

<template>
  <Teleport to="body">
    <transition name="fade">
      <!-- 遮罩层不响应点击：必须通过对话框内按钮（或 Esc）显式关闭，防止误触 -->
      <div v-if="dialogState.visible" class="prompt-overlay">
        <div class="prompt-panel" role="dialog" :style="cardStyle">
          <!-- 标题栏（含右上角关闭按钮）= 拖动把手：标题到面板顶边的整个区域都可拖动 -->
          <header class="prompt-header" @pointerdown="onHeaderPointerDown">
            <h3 class="prompt-title">{{ dialogState.title }}</h3>
            <button
              class="icon-btn"
              type="button"
              :aria-label="t('settings.close')"
              @click="cancel"
            >
              <Icon name="dismiss" :size="16" />
            </button>
          </header>
          <div class="prompt-body">
            <p v-if="dialogState.message" class="prompt-message">
              {{ dialogState.message }}
            </p>
            <input
              v-if="dialogState.withInput"
              ref="inputEl"
              v-model="dialogState.value"
              class="text-input prompt-input"
              type="text"
              :placeholder="dialogState.placeholder"
              spellcheck="false"
            />
            <div class="prompt-actions">
              <button class="btn" @click="cancel">
                {{ dialogState.cancelText || t("dialog.cancel") }}
              </button>
              <button
                class="btn"
                :class="dialogState.danger ? 'danger' : 'primary'"
                :disabled="dialogState.withInput && !dialogState.value.trim()"
                @click="ok"
              >
                {{ dialogState.okText || t("dialog.ok") }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </transition>
  </Teleport>
</template>

<style scoped>
.prompt-overlay {
  position: fixed;
  inset: 0;
  z-index: 950;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.35);
}

.prompt-panel {
  width: 400px;
  max-width: calc(100vw - 48px);
  padding: 0;
  border: 1px solid var(--stroke);
  border-radius: var(--radius-md);
  background: var(--bg-layer);
  box-shadow: var(--shadow-dialog);
}

/* 标题栏（含右上角关闭按钮）= 拖动把手，覆盖到面板顶边的整个区域 */
.prompt-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 16px 0 24px;
  cursor: grab;
  user-select: none;
}

.prompt-title {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 17px;
  font-weight: 650;
}

.prompt-body {
  padding: 2px 24px 18px;
}

.prompt-message {
  margin: 10px 0 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
  user-select: text;
}

.prompt-input {
  width: 100%;
  margin-top: 10px;
}

.prompt-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 22px;
}
</style>
