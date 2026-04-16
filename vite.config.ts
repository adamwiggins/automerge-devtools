import { defineConfig } from "vite";
import wasm from "vite-plugin-wasm";
import topLevelAwait from "vite-plugin-top-level-await";
import { resolve } from "node:path";

// Patch cbor-x to skip its `new Function('')` capability probe, which
// triggers CSP warnings in the extension panel. The probe's catch block
// already sets `inlineObjectReadThreshold = Infinity` (the no-eval
// fallback), so replacing `new Function('')` with `throw 1` just forces
// that path without touching the CSP.
function cborxNoEval() {
  return {
    name: "cborx-no-eval",
    transform(code: string, id: string) {
      if (id.includes("cbor-x") && code.includes("new Function('')")) {
        return code.replace("new Function('')", "throw 1");
      }
    },
  };
}

export default defineConfig({
  plugins: [wasm(), topLevelAwait(), cborxNoEval()],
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
