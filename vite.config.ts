import { defineConfig } from "vite";
import wasm from "vite-plugin-wasm";
import topLevelAwait from "vite-plugin-top-level-await";
import { resolve } from "node:path";

export default defineConfig({
  plugins: [wasm(), topLevelAwait()],
  base: "./",
  build: {
    outDir: "extension/dist",
    emptyOutDir: true,
    target: "esnext",
    minify: false,
    rollupOptions: {
      input: {
        devtools: resolve(__dirname, "src/devtools.ts"),
        panel: resolve(__dirname, "src/panel.ts"),
        "page-inject": resolve(__dirname, "src/page-inject.ts"),
        "content-script": resolve(__dirname, "src/content-script.ts"),
        background: resolve(__dirname, "src/background.ts"),
      },
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
        assetFileNames: "assets/[name]-[hash][extname]",
      },
    },
  },
});
