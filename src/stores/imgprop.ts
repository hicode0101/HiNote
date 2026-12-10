import { reactive } from "vue";
import { t } from "@/lib/i18n";
import { applyImageProps, generateImgId, type ImgSrcMatcher } from "@/lib/imageTag";
import { displayUrl, refToAbsPath } from "@/lib/imgSrc";
import { baseName } from "@/lib/tauri";
import { editor, onContentChange } from "./editor";
import { showToast, ui } from "./ui";

/**
 * 图片属性对话框状态（单实例，两条链路共用）：
 * - “Img图片”插入流程：插入 `<img>` 标签后立即弹出，alt/宽高待用户调整；
 * - 预览右键“属性”：回填命中的图片属性，改写写回文档源码。
 * 宽高联动（等宽比锁定）在对话框组件内处理；确定时经 imageTag.applyImageProps
 * 定位源码标签并改写。
 */
export const imgProps = reactive({
  visible: false,
  alt: "",
  /** Markdown 形式的悬停标题（仅 md 模式显示/写回）。 */
  title: "",
  /** true = Markdown 图片 `![alt](src "title")`：只有 alt/title，无宽高。 */
  md: false,
  width: "",
  height: "",
  /** 等宽比锁定：改宽变高、改高变宽（按 natW/natH 比例）。 */
  lockRatio: true,
  /** 图片原始像素尺寸（0 = 未知，联动不生效）。 */
  natW: 0,
  natH: 0,
  /** 对话框缩略图 URL（asset 协议或外部 src）。 */
  imgUrl: "",
  /** 展示用文件名。 */
  fileLabel: "",
  /** 定位信息：见 ImgPropTarget。 */
  target: null as ImgPropTarget | null,
});

export interface ImgPropTarget {
  /** 插入时分配的 data-img-id（按 ID 精确定位，最可靠）；无 ID 的图片为 null。 */
  id: string | null;
  /** 定位匹配器（绝对路径比对 / 字面量比对），ID 未命中时的兜底。 */
  matcher: ImgSrcMatcher;
  /** 命中块的源码行范围（1 基闭区间；0 = 未知 → 全文档兜底）。 */
  lineFrom: number;
  lineTo: number;
  /** 原始尺寸异步回填的归属校验（避免晚到的加载覆盖另一张图的对话框）。 */
  probeUrl: string;
}

export function openImageProps(opts: {
  id?: string | null;
  matcher: ImgSrcMatcher;
  alt: string;
  /** Markdown 形式的悬停标题初始值（md 模式用）。 */
  title?: string;
  /** Markdown 图片模式：只有 alt/title 字段。 */
  md?: boolean;
  width: string;
  height: string;
  natW?: number;
  natH?: number;
  imgUrl: string;
  fileLabel: string;
  lineFrom?: number;
  lineTo?: number;
}): void {
  imgProps.target = {
    id: opts.id ?? null,
    matcher: opts.matcher,
    lineFrom: opts.lineFrom ?? 0,
    lineTo: opts.lineTo ?? 0,
    probeUrl: opts.imgUrl,
  };
  imgProps.alt = opts.alt;
  imgProps.title = opts.title ?? "";
  imgProps.md = !!opts.md;
  imgProps.width = opts.width;
  imgProps.height = opts.height;
  imgProps.lockRatio = true;
  imgProps.natW = opts.natW ?? 0;
  imgProps.natH = opts.natH ?? 0;
  imgProps.imgUrl = opts.imgUrl;
  imgProps.fileLabel = opts.fileLabel;
  imgProps.visible = true;
}

export function closeImageProps(): void {
  imgProps.visible = false;
}

/** 确认：定位文档中的图片引用并写回属性。定位失败时保持对话框打开并提示
 * （源码可能已被改动），避免一闪而过的 toast 造成“点了没反应”的错觉。
 * 内容/路径显式传参、新内容由本 store 经 onContentChange 落盘——imageTag
 * 保持纯函数，不经其他模块实例读写编辑器状态。 */
export function applyImagePropsFromDialog(): void {
  const target = imgProps.target;
  if (!target) {
    imgProps.visible = false;
    return;
  }
  let res: ReturnType<typeof applyImageProps>;
  try {
    res = applyImageProps({
      matcher: target.matcher,
      // v-model 在 type="number" 输入框上会把用户输入转成 number，统一回字符串
      alt: String(imgProps.alt ?? "").trim(),
      width: imgProps.md ? "" : String(imgProps.width ?? "").trim(),
      height: imgProps.md ? "" : String(imgProps.height ?? "").trim(),
      title: imgProps.md ? String(imgProps.title ?? "").trim() : undefined,
      content: editor.content,
      path: editor.path ?? "",
      lineFrom: target.lineFrom,
      lineTo: target.lineTo,
      id: target.id ?? undefined,
      // Markdown 转 HTML 形式时为新标签分配随机 ID，锚定后续编辑
      newId: target.id ?? generateImgId(),
    });
  } catch (err) {
    console.error("apply image props failed", err);
    showToast(t("imgprop.error", { msg: err instanceof Error ? err.message : String(err) }));
    return;
  }
  if (!res.ok || res.content == null) {
    // 诊断信息：帮助定位“文档里到底有什么”，控制台带完整上下文
    const content = editor.content;
    const imgCount = (content.match(/<img/gi) || []).length;
    const idInDoc = target.id ? content.includes(target.id) : null;
    const lit = target.matcher.literal;
    const litInDoc = lit ? content.includes(lit) : null;
    console.error("[imgprop] locate failed", {
      reason: res.reason,
      id: target.id,
      idInDoc,
      literal: lit,
      litInDoc,
      abs: target.matcher.abs,
      imgTagCount: imgCount,
      path: editor.path,
      contentHead: content.slice(0, 500),
    });
    const bits: string[] = [];
    bits.push(t(
      res.reason === "no-path"
        ? "imgprop.diagNoPath"
        : res.reason === "no-content"
          ? "imgprop.diagNoContent"
          : "imgprop.diagNoHit"
    ));
    if (target.id) bits.push(t(idInDoc ? "imgprop.diagIdFound" : "imgprop.diagIdMissing"));
    if (lit) bits.push(t(litInDoc ? "imgprop.diagSrcFound" : "imgprop.diagSrcMissing"));
    // 原始片段直接可见（转义后截断），用户截图即可暴露不可见字符等异常
    const at = content.indexOf("<img");
    const slice = at >= 0 ? JSON.stringify(content.slice(at, at + 90)) : "";
    showToast(`${t("imgprop.notFound")}（${bits.join("；")}）\n${slice}`);
    return;
  }
  onContentChange(res.content);
  imgProps.visible = false;
}

/**
 * 插入流程入口：刚插入 `<img src=”rel” ... data-img-id=”id” />` 后调用。
 * 原始尺寸未知的先弹框，用 Image 异步加载读取 naturalWidth/Height 后回填
 * （宽高为空时顺带预填）。
 */
export function openImagePropsForInsert(rel: string, altDefault: string, id: string): void {
  if (!editor.path) return;
  const abs = refToAbsPath(rel, editor.path) ?? "";
  const imgUrl = abs ? displayUrl(abs, true) : rel;
  openImageProps({
    id,
    matcher: abs ? { abs, literal: rel } : { literal: rel },
    alt: altDefault,
    md: false,
    width: "",
    height: "",
    imgUrl,
    fileLabel: baseName(abs || rel),
  });
  void probeNaturalSize(imgUrl);
}

/** 预览右键“属性”入口：从 ui.editorMenu 中取命中图片的信息。 */
export function openImagePropsFromMenu(): void {
  if (!editor.path) return;
  const m = ui.editorMenu;
  if (!m.imageInfo) return;
  const abs = m.imageFile;
  const rawSrc = m.imageSrc ?? "";
  const info = m.imageInfo;
  // Markdown 图片（![alt](src "title")）只有 alt/title；工作区图片按绝对路径
  // 等价比对，外部图片按 DOM src 字面量比对（两者书写一致）
  openImageProps({
    id: info.imgId,
    matcher: abs ? { abs } : { literal: rawSrc },
    alt: info.alt,
    title: info.titleAttr ?? "",
    md: !!info.isMd,
    width: info.isMd ? "" : info.width,
    height: info.isMd ? "" : info.height,
    natW: info.natW,
    natH: info.natH,
    imgUrl: abs ? displayUrl(abs, true) : rawSrc,
    fileLabel: abs ? baseName(abs) : "image",
    lineFrom: info.lineFrom,
    lineTo: info.lineTo,
  });
}

/** 异步读取图片原始尺寸；对话框已切换到别的图片时丢弃结果。 */
async function probeNaturalSize(probeUrl: string): Promise<void> {
  const dims = await new Promise<{ w: number; h: number } | null>((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth, h: img.naturalHeight });
    img.onerror = () => resolve(null);
    img.src = probeUrl;
  });
  if (!dims || !imgProps.visible || !imgProps.target) return;
  if (imgProps.target.probeUrl !== probeUrl) return;
  imgProps.natW = dims.w;
  imgProps.natH = dims.h;
  if (!imgProps.width.trim()) imgProps.width = String(dims.w);
  if (!imgProps.height.trim()) imgProps.height = String(dims.h);
}
