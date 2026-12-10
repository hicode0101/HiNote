import { computed, ref } from "vue";

/**
 * Drag-to-move behavior for custom dialog cards. Bind `cardStyle` to the
 * card root element, bind `onHeaderPointerDown` to the header acting as the
 * drag handle, and call `reset()` when the dialog closes so it re-centers
 * on next open.
 *
 * 把手通过 setPointerCapture 锁定指针：光标被拖出窗口（如顶到屏幕上缘）
 * 后 pointermove/pointerup 仍会重定向到把手并冒泡到 window，拖动不中断；
 * 若不捕获，窗口外松开鼠标会丢失 pointerup，dragging 卡在 true，面板从此
 * 跟着鼠标移动，对话框内的按钮就永远点不中。
 */
export function useDraggableCard() {
  const x = ref(0);
  const y = ref(0);
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let baseX = 0;
  let baseY = 0;

  function onPointerMove(e: PointerEvent): void {
    if (!dragging) return;
    x.value = baseX + (e.clientX - startX);
    y.value = baseY + (e.clientY - startY);
  }

  function onPointerUp(): void {
    dragging = false;
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onPointerUp);
  }

  function onHeaderPointerDown(e: PointerEvent): void {
    if (e.button !== 0) return;
    // Never start a drag from interactive controls inside the header.
    if ((e.target as HTMLElement).closest("button, a, input, select")) return;
    dragging = true;
    startX = e.clientX;
    startY = e.clientY;
    baseX = x.value;
    baseY = y.value;
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      // 指针已失效等异常：退化为仅 window 监听（光标不出窗口时行为一致）
    }
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
  }

  function reset(): void {
    onPointerUp();
    x.value = 0;
    y.value = 0;
  }

  const cardStyle = computed(() => ({
    transform: `translate(${x.value}px, ${y.value}px)`,
  }));

  return { cardStyle, onHeaderPointerDown, reset };
}
