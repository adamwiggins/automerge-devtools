import { defineConfig } from "vite";
import wasm from "vite-plugin-wasm";
import topLevelAwait from "vite-plugin-top-level-await";
import { resolve } from "node:path";
import { copyFileSync } from "node:fs";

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

// Copy the browser-specific manifest into extension/manifest.json.
// Default is Firefox; set BROWSER=chrome for Chrome.
const targetBrowser = process.env.BROWSER ?? "firefox";
function copyManifest() {
  const src = targetBrowser === "chrome" ? "manifest.chrome.json" : "manifest.firefox.json";
  return {
    name: "copy-manifest",
    writeBundle() {
      copyFileSync(
        resolve(__dirname, "extension", src),
        resolve(__dirname, "extension/manifest.json"),
      );
    },
  };
}

export default defineConfig({
  plugins: [wasm(), topLevelAwait(), cborxNoEval(), copyManifest()],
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
