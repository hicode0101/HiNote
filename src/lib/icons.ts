/**
 * Fluent-style inline SVG icons (24x24 grid, 1.6px rounded strokes).
 * Rendered by Icon.vue via v-html on an <svg> host.
 */
export const icons: Record<string, string> = {
  search: `<circle cx="10.5" cy="10.5" r="6"/><path d="M15.2 15.2 20 20"/>`,
  chevronRight: `<path d="M9.5 5.5 16 12l-6.5 6.5"/>`,
  chevronDown: `<path d="M5.5 9.5 12 16l6.5-6.5"/>`,
  chevronUp: `<path d="M5.5 14.5 12 8l6.5 6.5"/>`,
  settings: `<path d="M4 7h8.2M16.8 7H20M4 17h3.2M11.8 17H20"/><circle cx="14.5" cy="7" r="2.3"/><circle cx="9.5" cy="17" r="2.3"/>`,
  info: `<circle cx="12" cy="12" r="8.5"/><path d="M12 11.2v5"/><path d="M12 7.6h.01"/>`,
  dismiss: `<path d="M6 6l12 12M18 6 6 18"/>`,
  minimize: `<path d="M5 12h14"/>`,
  maximize: `<rect x="5.5" y="5.5" width="13" height="13" rx="1.8"/>`,
  restore: `<rect x="5" y="8.2" width="10.8" height="10.8" rx="1.6"/><path d="M8.6 5.8h8.6A1.6 1.6 0 0 1 18.8 7.4v8.6"/>`,
  plus: `<path d="M12 5v14M5 12h14"/>`,
  folder: `<path d="M3 7.6A2.6 2.6 0 0 1 5.6 5h3.1c.7 0 1.36.3 1.82.85L11.4 7h7A2.6 2.6 0 0 1 21 9.6v7.8a2.6 2.6 0 0 1-2.6 2.6H5.6A2.6 2.6 0 0 1 3 17.4V7.6z"/>`,
  folderPlus: `<path d="M3 7.6A2.6 2.6 0 0 1 5.6 5h3.1c.7 0 1.36.3 1.82.85L11.4 7h7A2.6 2.6 0 0 1 21 9.6v7.8a2.6 2.6 0 0 1-2.6 2.6H5.6A2.6 2.6 0 0 1 3 17.4V7.6z"/><path d="M12 10.5v5M9.5 13h5"/>`,
  document: `<path d="M6.3 3.2h6.8c.26 0 .52.1.71.3l4.7 4.7c.19.18.29.44.29.7v10.6a1.5 1.5 0 0 1-1.5 1.5H6.3a1.5 1.5 0 0 1-1.5-1.5V4.7a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M13.2 3.6V9h5.4"/>`,
  documentPlus: `<path d="M6.3 3.2h6.8c.26 0 .52.1.71.3l4.7 4.7c.19.18.29.44.29.7v10.6a1.5 1.5 0 0 1-1.5 1.5H6.3a1.5 1.5 0 0 1-1.5-1.5V4.7a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M13.2 3.6V9h5.4"/><path d="M12 11.2v5.6M9.2 14h5.6"/>`,
  edit: `<path d="M4 20l1.1-4.2L16.6 4.3a2.1 2.1 0 0 1 3 3L8.2 18.9 4 20z"/><path d="M14.6 6.3l3 3"/>`,
  delete: `<path d="M4.5 7h15M9.5 7V5.6A1.6 1.6 0 0 1 11.1 4h1.8a1.6 1.6 0 0 1 1.6 1.6V7"/><path d="M6.5 7l.8 12.1A1.6 1.6 0 0 0 8.9 20.5h6.2a1.6 1.6 0 0 0 1.6-1.4L17.5 7"/><path d="M10 11v6M14 11v6"/>`,
  open: `<path d="M9.5 14.5 19.5 4.5"/><path d="M11.5 4.5h8v8"/>`,
  bold: `<path d="M8 4.5h5.2a3.2 3.2 0 0 1 0 6.4H8V4.5z"/><path d="M8 10.9h6a3.4 3.4 0 0 1 0 6.8H8v-6.8z"/><path d="M8 4.5v13.2"/>`,
  italic: `<path d="M10 4.5h7M7 19.5h7M14.5 4.5l-5 15"/>`,
  strike: `<path d="M8 4.5h5.2a3.2 3.2 0 0 1 0 6.4H8V4.5z"/><path d="M8 10.9h6a3.4 3.4 0 0 1 0 6.8H8v-6.8z"/><path d="M8 4.5v13.2"/><path d="M4.5 12h15"/>`,
  clearFormat: `<path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21"/><path d="M22 21H7"/><path d="m5 11 9 9"/>`,
  quote: `<path d="M6.3 16.9c-1.6-1.7-2.3-3.5-2-5.4.5-3.1 2.9-5 5.7-5.6l.5 1.8c-1.9.6-3 1.9-3.2 3.5 1.7-.4 3.2.6 3.2 2.6 0 1.9-1.3 3.3-3.1 3.3-.4 0-.8-.1-1.1-.2z"/><path d="M15.6 16.9c-1.6-1.7-2.3-3.5-2-5.4.5-3.1 2.9-5 5.7-5.6l.5 1.8c-1.9.6-3 1.9-3.2 3.5 1.7-.4 3.2.6 3.2 2.6 0 1.9-1.3 3.3-3.1 3.3-.4 0-.8-.1-1.1-.2z"/>`,
  ul: `<path d="M9.5 6.5h11M9.5 12h11M9.5 17.5h11"/><circle cx="5" cy="6.5" r="1.3" fill="currentColor" stroke="none"/><circle cx="5" cy="12" r="1.3" fill="currentColor" stroke="none"/><circle cx="5" cy="17.5" r="1.3" fill="currentColor" stroke="none"/>`,
  ol: `<path d="M10 6.5h10M10 12h10M10 17.5h10"/><text x="3" y="8.6" font-size="6.6" fill="currentColor" stroke="none" font-family="Segoe UI, sans-serif">1</text><text x="3" y="14.1" font-size="6.6" fill="currentColor" stroke="none" font-family="Segoe UI, sans-serif">2</text><text x="3" y="19.6" font-size="6.6" fill="currentColor" stroke="none" font-family="Segoe UI, sans-serif">3</text>`,
  task: `<rect x="3.5" y="4.5" width="7" height="7" rx="1.6"/><path d="M5.6 8l1.4 1.4L9.6 6.8"/><rect x="3.5" y="12.5" width="7" height="7" rx="1.6"/><path d="M13.5 8h7M13.5 16h7"/>`,
  code: `<path d="M8.5 7.5 4 12l4.5 4.5M15.5 7.5 20 12l-4.5 4.5"/><path d="M13.3 5.5l-2.6 13"/>`,
  // 代码块：圆角矩形包裹 <>，与行内代码的裸 <> 区分
  codeblock: `<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M10 9.5 7.5 12l2.5 2.5M14 9.5l2.5 2.5-2.5 2.5"/>`,
  link: `<path d="M10.2 13.8a4 4 0 0 1 0-5.6l2.4-2.4a4 4 0 0 1 5.6 5.6l-1.4 1.4"/><path d="M13.8 10.2a4 4 0 0 1 0 5.6l-2.4 2.4a4 4 0 0 1-5.6-5.6l1.4-1.4"/>`,
  image: `<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4.5 17.5l4.5-4.5 3 3 3.5-3.5 3.5 3.5"/>`,
  // HTML <img> 插入：图片框内 IMG 字样，与 Markdown 图片图标区分
  imgTag: `<rect x="3.5" y="5" width="17" height="14" rx="2"/><text x="12" y="15.2" text-anchor="middle" font-size="7.2" font-weight="700" fill="currentColor" stroke="none" font-family="Segoe UI, sans-serif">IMG</text>`,
  table: `<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="M3.5 9.5h17M9.7 9.5v10M16 9.5v10"/>`,
  hr: `<path d="M4 12h16"/>`,
  br: `<path d="M20 5.5v4.5a3.5 3.5 0 0 1-3.5 3.5H5"/><path d="M8.5 10 5 13.5l3.5 3.5"/>`,
  // 行尾两个空格（硬换行补全）：文本行末尾的两枚圆点
  brFix: `<path d="M4 7h11"/><circle cx="17.6" cy="7" r="1.2" fill="currentColor" stroke="none"/><circle cx="20.4" cy="7" r="1.2" fill="currentColor" stroke="none"/><path d="M4 12h16"/><circle cx="17.6" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="20.4" cy="12" r="1.2" fill="currentColor" stroke="none"/><path d="M4 17h16"/><circle cx="17.6" cy="17" r="1.2" fill="currentColor" stroke="none"/><circle cx="20.4" cy="17" r="1.2" fill="currentColor" stroke="none"/>`,
  // 自动换行：末行折返 + 回折箭头（编辑器顶栏显示切换用）
  wordWrap: `<path d="M4 6h16M4 12h11.4a3.3 3.3 0 0 1 0 6.6H12M14.2 15.8 11.4 18.6l2.8 2.8M4 18h3.6"/>`,
  undo: `<path d="M8 5 4 9l4 4"/><path d="M4 9h9.5A6.5 6.5 0 0 1 20 15.5V19"/>`,
  redo: `<path d="M16 5l4 4-4 4"/><path d="M20 9h-9.5A6.5 6.5 0 0 0 4 15.5V19"/>`,
  moon: `<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>`,
  sun: `<circle cx="12" cy="12" r="4"/><path d="M12 2.8v1.8M12 19.4v1.8M2.8 12h1.8M19.4 12h1.8M5.2 5.2l1.3 1.3M17.5 17.5l1.3 1.3M18.8 5.2l-1.3 1.3M6.5 17.5l-1.3 1.3"/>`,
  note: `<rect x="4.5" y="3.5" width="15" height="17" rx="2"/><path d="M8 8.5h8M8 12h8M8 15.5h5"/>`,
  sparkle: `<path d="M12 4l1.8 4.7L18.5 10.5l-4.7 1.8L12 17l-1.8-4.7L5.5 10.5l4.7-1.8L12 4z"/>`,
  chevronLeft: `<path d="M14.5 5.5 8 12l6.5 6.5"/>`,
  zoomIn: `<circle cx="11" cy="11" r="6.5"/><path d="M15.8 15.8 20.5 20.5"/><path d="M8.5 11h5M11 8.5v5"/>`,
  zoomOut: `<circle cx="11" cy="11" r="6.5"/><path d="M15.8 15.8 20.5 20.5"/><path d="M8.5 11h5"/>`,
  rotateLeft: `<path d="M12 4.5a7.5 7.5 0 1 0 7.5 7.5"/><path d="M15.5 2.6 12 4.5l3.5 1.9"/>`,
  fit: `<path d="M3.5 8.5v-3a2 2 0 0 1 2-2h3M15.5 3.5h3a2 2 0 0 1 2 2v3M20.5 15.5v3a2 2 0 0 1-2 2h-3M8.5 20.5h-3a2 2 0 0 1-2-2v-3"/><circle cx="12" cy="12" r="3.2"/>`,
  copy: `<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 6V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h1"/>`,
  download: `<path d="M12 4v10M7.5 10.5 12 15l4.5-4.5"/><path d="M4.5 16.5v2a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2"/>`,
  refresh: `<path d="M23 4v6h-6"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/>`,
  // Document with folded corner + PDF lettering
  pdf: `<path d="M6.3 3.2h6.8c.26 0 .52.1.71.3l4.7 4.7c.19.18.29.44.29.7v10.6a1.5 1.5 0 0 1-1.5 1.5H6.3a1.5 1.5 0 0 1-1.5-1.5V4.7a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M13.2 3.6V9h5.4"/><text x="7" y="16.4" font-size="7.4" font-weight="700" fill="currentColor" stroke="none" font-family="Segoe UI, sans-serif">P</text>`,
  // Flowchart: rounded start block, decision diamond, connector arrows
  flowchart: `<rect x="3.5" y="4" width="7.5" height="4.6" rx="1.2"/><path d="M11 13.2l3.4-2.6 3.4 2.6-3.4 2.6z"/><rect x="13.4" y="4.2" width="4.6" height="4.2" rx="2.1"/><path d="M7.2 8.6v3.1a1.4 1.4 0 0 0 1.4 1.4h2.4"/><path d="M14.4 8.4v2.2"/><path d="M14.4 15.8v2.7h-6"/><path d="M8.4 18.5 6.6 17.2v2.6z" fill="currentColor" stroke="none"/>`,
  flowchartPlus: `<rect x="3.5" y="4" width="7.5" height="4.6" rx="1.2"/><path d="M11 13.2l3.4-2.6 3.4 2.6-3.4 2.6z"/><rect x="13.4" y="4.2" width="4.6" height="4.2" rx="2.1"/><path d="M7.2 8.6v3.1a1.4 1.4 0 0 0 1.4 1.4h2.4"/><path d="M14.4 8.4v2.2"/><path d="M14.4 15.8v2.7h-6"/><path d="M8.4 18.5 6.6 17.2v2.6z" fill="currentColor" stroke="none"/><path d="M18.4 14.2v5M15.9 16.7h5"/>`,
  // 勾选（菜单选中态：当前显示隐藏文件）
  check: `<path d="M5 12.6l4.3 4.3L19 7.2"/>`,
  // 斜眼（当前不显示隐藏文件）
  eyeOff: `<path d="M4.2 4.2l15.6 15.6"/><path d="M9.9 5.4A9.9 9.9 0 0 1 12 5.2c3.8 0 6.8 1.9 9 5.5a13 13 0 0 1-2.5 3.1M6.4 6.5A12 12 0 0 0 3 10.7a13.7 13.7 0 0 0 2.4 3.2"/><path d="M9.5 9.9a3.4 3.4 0 0 0 4.7 4.6"/>`,
};
