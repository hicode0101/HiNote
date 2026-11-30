// 把 pdf.js worker 经 esbuild 降级后写进 public/，作为静态文件直出
// （predev / prebuild 时执行）。
//
// 为什么要复制：worker 若通过 `import("pdf.worker.min.mjs?url")` 动态加载，
// 在开发模式下得到的是 vite 转换 URL（…?import）。vite 重启或重新预优化依赖后，
// 旧窗口里对该 URL 的动态 import 会失败，表现为打开 PDF 时报
// "Setting up fake worker failed: Failed to fetch dynamically imported module"。
// 静态文件 URL 固定（/pdf.worker.min.mjs），开发/打包行为一致，无此失效模式。
//
// 为什么要 esbuild 降级：public/ 直出的文件不过 vite 管线，而 pdf.js legacy
// 构建里仍有 class static block 等 ES2022 语法（详见 PdfViewer.vue 顶部说明），
// 旧系统 WebKit 解析不了。这里统一降到 es2021，与 vite.config.ts 的 target 一致。
import { transform } from "esbuild";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
// legacy 构建：与 PdfViewer.vue 的 pdfjs-dist/legacy/build/pdf.mjs 配套。
const src = join(root, "node_modules", "pdfjs-dist", "legacy", "build", "pdf.worker.min.mjs");
const dest = join(root, "public", "pdf.worker.min.mjs");

if (!existsSync(src)) {
  console.error("[copy-pdf-worker] node_modules/pdfjs-dist 不存在，跳过");
  process.exit(0);
}

const { code } = await transform(readFileSync(src, "utf8"), {
  loader: "js",
  format: "esm",
  target: "es2021",
  minify: true,
  sourcefile: "pdf.worker.min.mjs",
});

// 内容相同则跳过，避免无谓触碰文件（vite 会因 public 变更触发刷新）
if (existsSync(dest) && statSync(dest).size === Buffer.byteLength(code)) {
  process.exit(0);
}

writeFileSync(dest, code);
console.log("[copy-pdf-worker] pdf.worker.min.mjs (es2021) -> public/");
