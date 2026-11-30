#!/usr/bin/env node
// File comune di TehMaat/unified-docs: non modificare qui.
// Banner del README (inglese e italiano) e anteprima del link, dallo stesso modello per tutti
// i progetti, con i dati di .github/progetto.json. Si lancia dalla radice del repository:
//   node .github/standard/immagini.mjs
// Serve Playwright con Chromium (nelle sessioni di Claude Code c'è già).
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
import { extname } from "node:path";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("Manca Playwright: npm i -D playwright && npx playwright install chromium");
  process.exit(1);
}

const config = JSON.parse(readFileSync(".github/progetto.json", "utf8"));
for (const key of ["nome", "repo", "logo", "colori", "descrizione"]) {
  if (!config[key]) throw new Error(`.github/progetto.json: manca "${key}"`);
}
const [start, end, light] = config.colori;
const mime = { ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp" }[extname(config.logo)];
const logo = `data:${mime};base64,${readFileSync(config.logo).toString("base64")}`;
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const page = (kind, text) => `<!doctype html><meta charset="utf-8">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600&family=Space+Grotesk:wght@700&family=JetBrains+Mono&display=swap">
<style>
  * { margin: 0; box-sizing: border-box; }
  body { width: ${kind.w}px; height: ${kind.h}px; overflow: hidden; position: relative; color: #fff;
    background: linear-gradient(135deg, ${start}, ${end}); font-family: Inter, "DejaVu Sans", sans-serif;
    border-radius: ${kind.radius}px; }
  .rings { position: absolute; right: ${kind.ringX}px; top: ${kind.ringY}px; }
  .rings i { position: absolute; border: 2px solid ${light}; opacity: .17; border-radius: 50%; transform: translate(-50%, -50%); }
  .box { position: absolute; inset: 0; display: grid; padding: ${kind.pad}px; ${kind.grid} }
  img { width: ${kind.logo}px; height: ${kind.logo}px; }
  h1 { font: 700 ${kind.title}px/1.05 "Space Grotesk", "DejaVu Sans", sans-serif; letter-spacing: -.01em; }
  p { font-size: ${kind.text}px; line-height: 1.35; color: #e7e5e4; max-width: ${kind.measure}ch; }
  .foot { display: flex; justify-content: space-between; align-items: center; }
  code { font: ${kind.small}px "JetBrains Mono", "DejaVu Sans Mono", monospace; color: ${light}; }
  .vibe { background: #8a2be2; border-radius: 999px; padding: 8px 22px; font-weight: 600; font-size: ${kind.small - 4}px; }
</style>
<div class="rings">${[1, 1.45, 1.9].map((k) => `<i style="width:${kind.ring * k}px;height:${kind.ring * k}px"></i>`).join("")}</div>
<div class="box">${kind.body(text)}</div>`;

const banner = {
  w: 1280, h: 320, radius: 0, pad: 64, logo: 180, title: 72, text: 26, small: 26, measure: 62,
  ring: 380, ringX: 150, ringY: 60,
  grid: "grid-template-columns: auto 1fr; gap: 56px; align-items: center;",
  body: (t) => `<img src="${logo}" alt=""><div style="display:grid;gap:14px"><h1>${esc(config.nome)}</h1><p>${esc(t)}</p></div>`,
};
const preview = {
  w: 1280, h: 640, radius: 0, pad: 80, logo: 200, title: 92, text: 34, small: 28, measure: 52,
  ring: 400, ringX: 160, ringY: 170,
  grid: "grid-template-rows: auto auto 1fr auto; gap: 28px;",
  body: (t) => `<img src="${logo}" alt=""><h1>${esc(config.nome)}</h1><p>${esc(t)}</p>
    <div class="foot"><code>github.com/${esc(config.repo)}</code><span class="vibe">Full Vibe Coded</span></div>`,
};

const jobs = [
  [banner, config.descrizione.en, "docs/img/banner.en.jpg", 2],
  [banner, config.descrizione.it, "docs/img/banner.it.jpg", 2],
  [preview, config.descrizione.en, "docs/img/social-preview.jpg", 1],
];
mkdirSync("docs/img", { recursive: true });
const executablePath = process.env.CHROMIUM_PATH; // facoltativo: un Chromium già installato
const browser = await chromium.launch(executablePath ? { executablePath } : {});
for (const [kind, text, out, scale] of jobs) {
  if (!text) throw new Error(`.github/progetto.json: manca la descrizione per ${out}`);
  const tab = await browser.newPage({ viewport: { width: kind.w, height: kind.h }, deviceScaleFactor: scale });
  await tab.setContent(page(kind, text), { waitUntil: "networkidle" });
  await tab.evaluate(() => document.fonts.ready);
  await tab.screenshot({ path: out, type: "jpeg", quality: 90 });
  await tab.close();
  console.log(`scritto ${out}`);
}
await browser.close();
