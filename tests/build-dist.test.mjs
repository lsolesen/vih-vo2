import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("Projektstruktur og PWA/GitHub Pages-filer er på plads", () => {
  const root = process.cwd();
  for (const rel of [
    "index.html",
    "manifest.json",
    "sw.js",
    "vite.config.js",
    ".github/workflows/deploy.yml",
    "assets/default-logo.svg",
    "data/sample-tests.json",
    "js/version.js"
  ]) {
    assert.equal(fs.existsSync(path.join(root, rel)), true, `Mangler påkrævet fil: ${rel}`);
  }
  const swTxt = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  assert.ok(swTxt.includes('const APP_VERSION = "v174";'));
});

test("Hvis dist/ findes efter vite build, indeholder den manifest, sw.js og assets", () => {
  const distDir = path.join(process.cwd(), "dist");
  if (!fs.existsSync(distDir)) return;
  assert.equal(fs.existsSync(path.join(distDir, "index.html")), true);
  assert.equal(fs.existsSync(path.join(distDir, "manifest.json")), true);
  assert.equal(fs.existsSync(path.join(distDir, "sw.js")), true);
  assert.equal(fs.existsSync(path.join(distDir, "assets", "default-logo.svg")), true);
});
