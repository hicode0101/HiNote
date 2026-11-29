// 把 pdf.js worker 复制进 public/，作为静态文件直出（predev / prebuild 时执行）。
//
// 为什么要复制：worker 若通过 `import("pdf.worker.min.mjs?url")` 动态加载，
// 在开发模式下得到的是 vite 转换 URL（…?import）。vite 重启或重新预优化依赖后，
// 旧窗口里对该 URL 的动态 import 会失败，表现为打开 PDF 时报
// "Setting up fake worker failed: Failed to fetch dynamically imported module"。
// 静态文件 URL 固定（/pdf.worker.min.mjs），开发/打包行为一致，无此失效模式。
import { copyFileSync, existsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const src = join(root, "node_modules", "pdfjs-dist", "build", "pdf.worker.min.mjs");
const dest = join(root, "public", "pdf.worker.min.mjs");

if (!existsSync(src)) {
  console.error("[copy-pdf-worker] node_modules/pdfjs-dist 不存在，跳过");
  process.exit(0);
}

// 尺寸相同则跳过，避免无谓触碰文件（vite 会因 public 变更触发刷新）
if (existsSync(dest) && statSync(dest).size === statSync(src).size) {
  process.exit(0);
}

copyFileSync(src, dest);
console.log("[copy-pdf-worker] pdf.worker.min.mjs -> public/");
