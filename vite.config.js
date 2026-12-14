import { defineConfig } from "vite";
import fs from "node:fs";
import path from "node:path";

function vo2PwaStaticCopyPlugin() {
  return {
    name: "vo2-pwa-static-copy",
    closeBundle() {
      const rootDir = process.cwd();
      const distDir = path.resolve(rootDir, "dist");
      if (!fs.existsSync(distDir)) return;

      // 1. Kopiér manifest.json og opret .nojekyll til GitHub Pages
      const manifestSrc = path.join(rootDir, "manifest.json");
      if (fs.existsSync(manifestSrc)) {
        fs.copyFileSync(manifestSrc, path.join(distDir, "manifest.json"));
      }
      fs.writeFileSync(path.join(distDir, ".nojekyll"), "");

      // 2. Kopiér rå filer fra assets/ (default-logo.svg, pwa-icon.svg m.fl.) og data/
      const srcAssets = path.join(rootDir, "assets");
      const distAssets = path.join(distDir, "assets");
      if (fs.existsSync(srcAssets)) {
        fs.mkdirSync(distAssets, { recursive: true });
        for (const file of fs.readdirSync(srcAssets)) {
          const fullSrc = path.join(srcAssets, file);
          if (fs.statSync(fullSrc).isFile()) {
            fs.copyFileSync(fullSrc, path.join(distAssets, file));
          }
        }
      }

      const srcData = path.join(rootDir, "data");
      const distData = path.join(distDir, "data");
      if (fs.existsSync(srcData)) {
        fs.mkdirSync(distData, { recursive: true });
        for (const file of fs.readdirSync(srcData)) {
          const fullSrc = path.join(srcData, file);
          if (fs.statSync(fullSrc).isFile()) {
            fs.copyFileSync(fullSrc, path.join(distData, file));
          }
        }
      }

      // 3. Generér dist/sw.js med de eksakte byggede bundle-filer i PRECACHE_ASSETS
      const swSrcPath = path.join(rootDir, "sw.js");
      if (fs.existsSync(swSrcPath)) {
        const builtAssets = fs.existsSync(distAssets)
          ? fs.readdirSync(distAssets).sort().map((f) => `./assets/${f}`)
          : [];
        const builtData = fs.existsSync(distData)
          ? fs.readdirSync(distData).sort().map((f) => `./data/${f}`)
          : [];
        const precacheList = [
          "./",
          "./index.html",
          "./manifest.json",
          ...builtAssets,
          ...builtData
        ];
        let swCode = fs.readFileSync(swSrcPath, "utf8");
        swCode = swCode.replace(
          /const PRECACHE_ASSETS = \[[\s\S]*?\];/,
          `const PRECACHE_ASSETS = ${JSON.stringify(precacheList, null, 2)};`
        );
        fs.writeFileSync(path.join(distDir, "sw.js"), swCode, "utf8");
      }
    }
  };
}

export default defineConfig({
  base: "./",
  server: {
    port: 5173,
    host: true
  },
  plugins: [vo2PwaStaticCopyPlugin()]
});
