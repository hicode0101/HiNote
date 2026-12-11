import { reactive } from "vue";
import { api, baseName, TreeNode, isImagePath } from "@/lib/tauri";
import { t } from "@/lib/i18n";
import { displayUrl } from "@/lib/imgSrc";
import { settings, persistSettings } from "./settings";
import { editor, flushSave, openFile, closeFile } from "./editor";
import { confirmDialog } from "./dialog";
import { openImagePreview } from "./imgpreview";

/** 一层可见节点：“显示隐藏文件”关闭时滤掉 `.` 开头的名字（.git/.obsidian 等）。
 * 顶层在 Sidebar 过滤、子级在 TreeNodeItem 递归过滤，整棵树全生效。 */
export function visibleNodes(nodes: TreeNode[]): TreeNode[] {
  return settings.showHiddenFiles ? nodes : nodes.filter((n) => !n.name.startsWith("."));
}

export const workspace = reactive({
  tree: [] as TreeNode[],
  expanded: new Set<string>(),
  activePath: null as string | null,
  /** 树中点选的条目（目录或文件）：顶部工具栏 / 欢迎页新建按钮的默认位置依据。 */
  selectedPath: null as string | null,
  selectedKind: null as "dir" | "file" | null,
  filter: "",
  loading: false,
  error: null as string | null,
  /** Recently opened workspace dirs, most recent first (missing dirs filtered out). */
  recents: [] as string[],
});

function findNode(nodes: TreeNode[], path: string): TreeNode | null {
  for (const n of nodes) {
    if (n.path === path) return n;
    const hit = findNode(n.children ?? [], path);
    if (hit) return hit;
  }
  return null;
}

/**
 * 顶部工具栏 / 欢迎页新建按钮的目标目录：优先取树中选中项
 * （文件夹取其自身，文件取其父目录），未选中时回退工作区根目录。
 * 树节点右键菜单不经过这里，保持各自的原有定位逻辑。
 */
export function getCreationDir(): string | null {
  const sel = workspace.selectedPath;
  if (sel && workspace.selectedKind === "dir") return sel;
  if (sel && workspace.selectedKind === "file") {
    const idx = Math.max(sel.lastIndexOf("\\"), sel.lastIndexOf("/"));
    if (idx > 0) return sel.slice(0, idx);
  }
  return settings.workspace;
}

export async function refreshTree(): Promise<void> {
  if (!settings.workspace) {
    workspace.tree = [];
    workspace.selectedPath = null;
    workspace.selectedKind = null;
    return;
  }
  workspace.loading = true;
  workspace.error = null;
  try {
    // 隐藏文件由后端建树时决定是否纳入（node_modules 等噪音目录始终排除）
    workspace.tree = await api.readTree(settings.workspace, settings.showHiddenFiles);
  } catch {
    workspace.tree = [];
    workspace.error = "workspace_missing";
  }
  workspace.loading = false;
  // 选中项被外部删除 / 重命名后已不存在：清掉，避免新建落到失效路径
  if (workspace.selectedPath && !findNode(workspace.tree, workspace.selectedPath)) {
    workspace.selectedPath = null;
    workspace.selectedKind = null;
  }
}

/**
 * Open a workspace as the current session workspace. On success the dir is
 * recorded in recent_workspaces.json. Callers should fall back to the welcome
 * screen when `workspace.error` is set afterwards.
 */
export async function chooseWorkspace(dir: string | null): Promise<void> {
  if (!dir) {
    settings.workspace = null;
    return;
  }
  settings.workspace = dir;
  await persistSettings();
  // Flush + close the previous doc (also clears the watched file).
  await closeFile();
  workspace.expanded.clear();
  workspace.filter = ""; // 同时清空侧边栏搜索状态
  workspace.activePath = null;
  workspace.selectedPath = null;
  workspace.selectedKind = null;
  try {
    await api.setSessionWorkspace(dir);
  } catch {
    // Outside Tauri there is no backend; tree reading will still fail.
  }
  await refreshTree();
  if (!workspace.error) {
    try {
      await api.addRecentWorkspace(dir);
      await loadRecents();
    } catch {
      // Recents are best-effort; ignore persistence failures.
    }
  }
}

export async function loadRecents(): Promise<void> {
  try {
    workspace.recents = await api.getRecentWorkspaces();
  } catch {
    // Outside Tauri the list stays empty.
  }
}

export async function removeRecent(path: string): Promise<void> {
  try {
    await api.removeRecentWorkspace(path);
  } catch {
    // Ignore.
  }
  workspace.recents = workspace.recents.filter(
    (p) => p.toLowerCase() !== path.toLowerCase()
  );
}

export function toggleExpand(path: string): void {
  if (workspace.expanded.has(path)) {
    workspace.expanded.delete(path);
  } else {
    workspace.expanded.add(path);
  }
}

/** Ensure a directory is expanded (used after creating children inside it). */
export function expandPath(path: string): void {
  workspace.expanded.add(path);
}

/** Sibling list (within the same tree folder) containing `path`, if any. */
function findSiblingList(nodes: TreeNode[], path: string): TreeNode[] | null {
  const lower = path.toLowerCase();
  for (const node of nodes) {
    if (node.path.toLowerCase() === lower) return nodes;
    const found = findSiblingList(node.children, path);
    if (found) return found;
  }
  return null;
}

/** Open an image file from the tree in the gallery preview. */
function previewImageFile(path: string): void {
  const siblings = findSiblingList(workspace.tree, path);
  const images = (siblings ?? [])
    .filter((n) => n.kind === "file" && isImagePath(n.path))
    .map((n) => ({ url: displayUrl(n.path, true), absPath: n.path, name: n.name }));
  const index = images.findIndex((img) => img.absPath.toLowerCase() === path.toLowerCase());
  openImagePreview(images, Math.max(index, 0));
}

/**
 * Resolve unsaved edits before leaving the current file: autosave on → save
 * silently and proceed; autosave off → ask first. Returns false when the
 * user dismissed the dialog (stay on the current file).
 */
async function settleUnsaved(): Promise<boolean> {
  if (!(editor.dirty && editor.path)) return true;
  if (settings.autosave) {
    await flushSave();
    return true;
  }
  const save = await confirmDialog({
    title: t("dialog.unsavedTitle"),
    message: t("dialog.unsavedBody", { name: baseName(editor.path) }),
    okText: t("dialog.save"),
    cancelText: t("dialog.dontSave"),
  });
  if (save === null) return false; // dismissed — stay on the current file
  if (save) {
    await flushSave();
  } else {
    editor.dirty = false; // discard pending edits
  }
  return true;
}

export async function activateFile(path: string): Promise<void> {
  if (isImagePath(path)) {
    previewImageFile(path);
    return;
  }
  // Switching to a different file while the current one has unsaved edits:
  // autosave on → save silently and proceed; autosave off → ask first.
  if (editor.path && editor.path.toLowerCase() !== path.toLowerCase()) {
    if (!(await settleUnsaved())) return;
  }
  await openFile(path);
  workspace.activePath = path;
}

/** Close button: leave the editor view and return to the empty state. */
export async function closeActiveFile(): Promise<void> {
  if (!(await settleUnsaved())) return;
  await closeFile();
  workspace.activePath = null;
}

export function removeOpenStateIfDeleted(path: string): void {
  if (workspace.activePath === path) workspace.activePath = null;
  void closeFile();
}
