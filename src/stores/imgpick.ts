import { reactive } from "vue";
import { editor } from "./editor";

/**
 * “Img图片”选择对话框状态：支持选文件 / 拖文件 / Ctrl+V 粘贴三种入口，
 * 选定后按粘贴图片逻辑保存并插入 HTML `<img>` 标签（保存与插入在对话框
 * 组件内完成，成功后接力打开图片属性对话框）。
 */
export const imgPicker = reactive({ visible: false });

export function openImagePicker(): void {
  if (!editor.path) return; // 需要有打开的文档才能落盘图片
  imgPicker.visible = true;
}

export function closeImagePicker(): void {
  imgPicker.visible = false;
}
