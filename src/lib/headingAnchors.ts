import type MarkdownIt from "markdown-it";

// ===== 标题锚点（目录链接跳转）=====
// 预览 / 所见即所得渲染时给每个标题生成与 GitHub 一致的 slug id，
// 让文档里的目录链接（[标题](#slug) 或 HTML <a href="#slug">）能定位到
// 对应标题。链接点击后的滚动/高亮由 jumpToAnchor 负责。

/** GitHub 风格 slug：小写、去标点（保留 Unicode 字母/数字/连接符/连字符/空格）、空格转连字符。 */
const SLUG_STRIP_RE = /[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu;

export function slugifyHeading(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(SLUG_STRIP_RE, "")
    .replace(/ /g, "-");
}

/** 行内 token 的纯文本（与浏览器 textContent / GitHub 取标题文本的方式一致）。 */
function inlineText(token: TextToken | null | undefined): string {
  if (!token) return "";
  const children = token.children as TextToken[] | null | undefined;
  if (!children) return token.content ?? "";
  let out = "";
  for (const child of children) {
    if (child.type === "text" || child.type === "code_inline" || child.type === "image") {
      // image 的 content 是 alt 文本
      out += child.content ?? "";
    } else if (child.type === "softbreak" || child.type === "hardbreak") {
      out += " ";
    } else if (child.children) {
      out += inlineText(child);
    }
    // html_inline 等标签本身不计入文本
  }
  return out;
}

interface TextToken {
  type: string;
  content: string;
  children?: unknown;
}

/**
 * markdown-it 插件：为 heading_open 写入 id="<slug>"。
 * 同名标题按 GitHub 规则递增后缀：foo、foo-1、foo-2 …
 */
export function headingAnchors(md: MarkdownIt): void {
  md.core.ruler.push("hinote_heading_ids", (state) => {
    const used = new Map<string, number>();
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (token.type !== "heading_open") continue;
      const next = tokens[i + 1] as TextToken | undefined;
      const base = slugifyHeading(next && next.type === "inline" ? inlineText(next) : "");
      if (!base) continue;
      const count = used.get(base) ?? 0;
      used.set(base, count + 1);
      const slug = count === 0 ? base : `${base}-${count}`;
      token.attrSet("id", slug);
    }
  });
}

function safeDecode(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

function anchorNameOf(el: HTMLElement): string {
  return el.id || el.getAttribute("name") || "";
}

/**
 * 在渲染容器内查找锚点目标：优先精确 id / <a name>，再按大小写不敏感、
 * slug 归一化以及标题文本兜底（兼容由其他目录生成工具产出的链接）。
 */
export function findAnchorTarget(root: HTMLElement, hash: string): HTMLElement | null {
  const raw = hash.replace(/^#/, "");
  if (!raw) return null;
  const decoded = safeDecode(raw);
  const anchors = Array.from(root.querySelectorAll<HTMLElement>("[id], a[name]"));
  const names = anchors.map((el) => ({ el, name: anchorNameOf(el) })).filter((a) => a.name);

  // 1. 精确匹配（原文或解码后的值）
  for (const want of [decoded, raw]) {
    const hit = names.find((a) => a.name === want);
    if (hit) return hit.el;
  }

  // 2. 大小写不敏感 / slug 归一化匹配
  const wantSlug = slugifyHeading(decoded);
  const lower = decoded.toLowerCase();
  for (const { el, name } of names) {
    if (name.toLowerCase() === lower) return el;
    if (wantSlug && slugifyHeading(name) === wantSlug) return el;
  }

  // 3. 标题文本兜底：直接按标题可见文本做 slug 比较
  if (wantSlug) {
    for (const h of Array.from(root.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6"))) {
      if (slugifyHeading(h.textContent ?? "") === wantSlug) return h;
    }
  }
  return null;
}

/** 目标标题距滚动容器顶部的留白 */
const ANCHOR_OFFSET = 12;

function flashAnchor(el: HTMLElement): void {
  el.classList.remove("md-anchor-flash");
  // 强制回流，连续点击同一锚点时动画可重新触发
  void el.offsetWidth;
  el.classList.add("md-anchor-flash");
  window.setTimeout(() => el.classList.remove("md-anchor-flash"), 1600);
}

/**
 * 文档内锚点跳转：直接把目标滚动到滚动容器顶部附近（瞬时到位，不做平滑
 * 动画——长文档平滑滚动耗时很久）并短暂高亮。
 * 分屏模式下预览区滚动事件会驱动编辑区跟随（见 splitSync）。
 * 返回 false 表示未找到目标。
 */
export function jumpToAnchor(scroller: HTMLElement, root: HTMLElement, hash: string): boolean {
  const target = findAnchorTarget(root, hash);
  if (!target) return false;
  const scrollerRect = scroller.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const rawTop = targetRect.top - scrollerRect.top + scroller.scrollTop - ANCHOR_OFFSET;
  const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
  scroller.scrollTop = Math.min(Math.max(0, rawTop), maxTop);
  flashAnchor(target);
  return true;
}
