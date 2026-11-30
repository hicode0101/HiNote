import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath, URL } from "node:url";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  // Tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  // es2021：macOS 的 WKWebView 跟随系统 WebKit（未更新系统的旧机器是
  // Safari 15/16 时代引擎），pdf.js legacy 构建里仍有 class static block
  // 等 ES2022 语法，必须让 esbuild 降级（dev 预打包与 build 都要设）。
  optimizeDeps: {
    esbuildOptions: {
      target: "es2021",
    },
  },
  build: {
    target: "es2021",
    minify: "esbuild",
    sourcemap: false,
  },
});
