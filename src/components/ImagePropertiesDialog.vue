<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import { t } from "@/lib/i18n";
import { applyImagePropsFromDialog, closeImageProps, imgProps } from "@/stores/imgprop";
import { useDraggableCard } from "@/lib/dialogDrag";
import Icon from "./Icon.vue";

const altEl = ref<HTMLInputElement | null>(null);

const { cardStyle, onHeaderPointerDown, reset } = useDraggableCard();

// The component stays mounted in App.vue; re-center whenever it is dismissed
// so the next dialog opens in its default position.
watch(
  () => imgProps.visible,
  async (visible) => {
    if (!visible) {
      reset();
      return;
    }
    await nextTick();
    altEl.value?.focus();
    altEl.value?.select();
  }
);

/** 等宽比锁定：改宽→按 natW/natH 比例换算高度。 */
function onWidthInput(): void {
  if (!imgProps.lockRatio || !imgProps.natW || !imgProps.natH) return;
  const w = Number(imgProps.width);
  if (Number.isFinite(w) && w > 0) {
    imgProps.height = String(Math.round((w * imgProps.natH) / imgProps.natW));
  }
}

/** 等宽比锁定：改高→按比例换算宽度。 */
function onHeightInput(): void {
  if (!imgProps.lockRatio || !imgProps.natW || !imgProps.natH) return;
  const h = Number(imgProps.height);
  if (Number.isFinite(h) && h > 0) {
    imgProps.width = String(Math.round((h * imgProps.natW) / imgProps.natH));
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (!imgProps.visible) return;
  // 输入法选字/取消组合时的 Enter/Esc（keyCode 229）不当作对话框快捷键
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeImageProps();
  } else if (e.key === "Enter") {
    e.preventDefault();
    applyImagePropsFromDialog();
  }
}

// document 级监听：焦点不在对话框内（如点在遮罩/预览上）时 Esc/Enter 依然生效
onMounted(() => document.addEventListener("keydown", onKeydown, true));
onUnmounted(() => document.removeEventListener("keydown", onKeydown, true));
</script>

<template>
  <Teleport to="body">
    <transition name="fade">
      <!-- 遮罩层不响应点击：必须通过对话框内按钮（或 Esc）显式关闭，防止误触 -->
      <div v-if="imgProps.visible" class="imgprop-overlay">
        <div class="imgprop-panel" role="dialog" :style="cardStyle">
          <!-- 标题栏（含右上角关闭按钮）= 拖动把手：标题到面板顶边的整个区域都可拖动 -->
          <header class="imgprop-header" @pointerdown="onHeaderPointerDown">
            <h3 class="imgprop-title">{{ t("imgprop.title") }}</h3>
            <button
              class="icon-btn"
              type="button"
              :aria-label="t('settings.close')"
              @click="closeImageProps"
            >
              <Icon name="dismiss" :size="16" />
            </button>
          </header>

          <div class="imgprop-body">
            <div class="imgprop-head">
              <img v-if="imgProps.imgUrl" class="imgprop-thumb" :src="imgProps.imgUrl" alt="" />
              <span class="imgprop-name" :title="imgProps.fileLabel">{{ imgProps.fileLabel }}</span>
            </div>
            <p v-if="!imgProps.md && imgProps.natW && imgProps.natH" class="imgprop-size">
              {{ t("imgprop.naturalSize", { w: imgProps.natW, h: imgProps.natH }) }}
            </p>

            <label class="imgprop-field">
              <span class="imgprop-label">{{ t("imgprop.alt") }}</span>
              <input
                ref="altEl"
                v-model="imgProps.alt"
                class="text-input"
                type="text"
                spellcheck="false"
              />
            </label>

            <!-- Markdown 形式：title = 鼠标悬停提示（语法不支持宽高，不显示尺寸字段） -->
            <label v-if="imgProps.md" class="imgprop-field">
              <span class="imgprop-label">{{ t("imgprop.titleAttr") }}</span>
              <input
                v-model="imgProps.title"
                class="text-input"
                type="text"
                spellcheck="false"
              />
            </label>

            <div v-if="!imgProps.md" class="imgprop-dims">
              <label class="imgprop-field">
                <span class="imgprop-label">{{ t("imgprop.width") }}</span>
                <input
                  v-model="imgProps.width"
                  class="text-input"
                  type="number"
                  min="1"
                  @input="onWidthInput"
                />
              </label>
              <label class="imgprop-field">
                <span class="imgprop-label">{{ t("imgprop.height") }}</span>
                <input
                  v-model="imgProps.height"
                  class="text-input"
                  type="number"
                  min="1"
                  @input="onHeightInput"
                />
              </label>
            </div>

            <label v-if="!imgProps.md" class="imgprop-lock">
              <input v-model="imgProps.lockRatio" type="checkbox" />
              <span>{{ t("imgprop.lockRatio") }}</span>
            </label>

            <div class="imgprop-actions">
              <button class="btn" @click="closeImageProps">
                {{ t("dialog.cancel") }}
              </button>
              <button class="btn primary" @click="applyImagePropsFromDialog">
                {{ t("dialog.ok") }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </transition>
  </Teleport>
</template>

<style scoped>
.imgprop-overlay {
  position: fixed;
  inset: 0;
  z-index: 950;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.35);
}

.imgprop-panel {
  width: 420px;
  max-width: calc(100vw - 48px);
  padding: 0;
  border: 1px solid var(--stroke);
  border-radius: var(--radius-md);
  background: var(--bg-layer);
  box-shadow: var(--shadow-dialog);
}

/* 标题栏（含右上角关闭按钮）= 拖动把手，覆盖到面板顶边的整个区域 */
.imgprop-header {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 16px 0 24px;
  cursor: grab;
  user-select: none;
}

.imgprop-title {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 17px;
  font-weight: 650;
}

.imgprop-body {
  padding: 6px 24px 18px;
}

.imgprop-head {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.imgprop-thumb {
  max-width: 88px;
  max-height: 64px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--stroke);
  object-fit: contain;
  flex: none;
}

.imgprop-name {
  font-size: 13px;
  color: var(--text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  user-select: text;
}

.imgprop-size {
  margin: 8px 0 0;
  font-size: 12.5px;
  color: var(--text-secondary);
  user-select: none;
}

.imgprop-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 14px;
  min-width: 0;
}

.imgprop-label {
  font-size: 12.5px;
  color: var(--text-secondary);
  user-select: none;
}

.imgprop-dims {
  display: flex;
  gap: 12px;
}

.imgprop-dims .imgprop-field {
  flex: 1;
}

.imgprop-lock {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 14px;
  font-size: 13px;
  user-select: none;
  cursor: pointer;
}

.imgprop-actions {
  display: flex;
  justify-content: flex-end;
  gap: 10px;
  margin-top: 22px;
}
</style>
