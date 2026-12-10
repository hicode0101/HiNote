import { reactive } from "vue";

interface ContextMenuState {
  visible: boolean;
  x: number;
  y: number;
  /** Right-clicked node; null means the workspace root. */
  node: { name: string; path: string; kind: "dir" | "file" } | null;
}

interface FloatingMenuState {
  visible: boolean;
  x: number;
  y: number;
}

/** 预览命中的图片详情：“属性”菜单回填与源码定位用。 */
export interface EditorImageInfo {
  /** 插入时分配的 data-img-id（按 ID 精确定位源码引用）；无则 null。 */
  imgId: string | null;
  /** 文档 alt 属性当前值（Markdown 形式取链接文字）。 */
  alt: string;
  /** 悬停标题（Markdown 形式的 title / DOM title 属性）。 */
  titleAttr: string;
  /** HTML 形式的 width/height 属性值（未设置为空串）。 */
  width: string;
  height: string;
  /** 图片原始像素尺寸（预览 DOM 已加载，直接可读）。 */
  natW: number;
  natH: number;
  /** 命中块源码行范围（1 基闭区间；0 = 未知 → 全文档兜底定位）。 */
  lineFrom: number;
  lineTo: number;
  /** true = 源码为 Markdown 图片 `![alt](src "title")`（属性对话框只有 alt/title）。 */
  isMd: boolean;
}

/** Editor context menu: full menu (editor), clipboard-only (preview) or PDF (copy+print). */
export interface EditorMenuState extends FloatingMenuState {
  clipboardOnly: boolean;
  /** PDF 阅读器右键：仅 复制 + 打印 两项。 */
  pdfOnly: boolean;
  /** Paste enabled (editable editor) vs disabled (read-only preview). */
  canPaste: boolean;
  /** 预览右键命中图片（“删除图片”菜单可点）。 */
  onImage: boolean;
  /** 命中的本地图片绝对路径（工作区物理删除确认用）；外部图片为 null。 */
  imageFile: string | null;
  /** 预览 DOM 上的原始 src（外部图片按字面量匹配文档引用）。 */
  imageSrc: string | null;
  /** 命中图片的属性详情（“属性”菜单用）；未命中图片为 null。 */
  imageInfo: EditorImageInfo | null;
}

export const ui = reactive({
  settingsOpen: false,
  aboutOpen: false,
  contextMenu: { visible: false, x: 0, y: 0, node: null } as ContextMenuState,
  /** Right-click menu inside the editor area (formatting/clipboard). */
  editorMenu: {
    visible: false,
    x: 0,
    y: 0,
    clipboardOnly: false,
    pdfOnly: false,
    canPaste: false,
    onImage: false,
    imageFile: null,
    imageSrc: null,
    imageInfo: null,
  } as EditorMenuState,
});

export function openContextMenu(
  x: number,
  y: number,
  node: ContextMenuState["node"]
): void {
  ui.editorMenu.visible = false;
  ui.contextMenu.visible = true;
  ui.contextMenu.x = x;
  ui.contextMenu.y = y;
  ui.contextMenu.node = node;
}

export function closeContextMenu(): void {
  ui.contextMenu.visible = false;
}

export function openEditorMenu(
  x: number,
  y: number,
  opts: {
    clipboardOnly?: boolean;
    pdfOnly?: boolean;
    canPaste?: boolean;
    onImage?: boolean;
    imageFile?: string | null;
    imageSrc?: string | null;
    imageInfo?: EditorImageInfo | null;
  } = {}
): void {
  ui.contextMenu.visible = false;
  ui.editorMenu.visible = true;
  ui.editorMenu.x = x;
  ui.editorMenu.y = y;
  ui.editorMenu.clipboardOnly = !!opts.clipboardOnly;
  ui.editorMenu.pdfOnly = !!opts.pdfOnly;
  ui.editorMenu.canPaste = !!opts.canPaste;
  ui.editorMenu.onImage = !!opts.onImage;
  ui.editorMenu.imageFile = opts.imageFile ?? null;
  ui.editorMenu.imageSrc = opts.imageSrc ?? null;
  ui.editorMenu.imageInfo = opts.imageInfo ?? null;
}

export function closeEditorMenu(): void {
  ui.editorMenu.visible = false;
}

// ===== Global toast (bottom-right, e.g. formatter results) =====

export const toast = reactive({ text: "", visible: false });

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export function showToast(text: string, ms = 2600): void {
  toast.text = text;
  toast.visible = true;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.visible = false;
  }, ms);
}
