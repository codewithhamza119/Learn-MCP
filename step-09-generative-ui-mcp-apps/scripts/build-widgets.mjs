// Bundle each widget entry (src/widgets/*.entry.ts) into a single
// self-contained HTML file (src/widgets/dist/*.html) with esbuild.
// No external resources: the host renders the HTML in a sandboxed iframe.
import * as esbuild from "esbuild";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const widgetsDir = join(root, "src", "widgets");
const outDir = join(widgetsDir, "dist");
mkdirSync(outDir, { recursive: true });

const entries = readdirSync(widgetsDir).filter((f) => f.endsWith(".entry.ts"));

for (const entry of entries) {
  const name = entry.replace(".entry.ts", "");
  const result = await esbuild.build({
    entryPoints: [join(widgetsDir, entry)],
    bundle: true,
    minify: true,
    format: "iife",
    platform: "browser",
    target: ["es2020"],
    write: false,
    logLevel: "warning",
  });
  const js = result.outputFiles[0].text;
  const html = `<!doctype html><html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body><div id="app"></div><script>${js}</script></body></html>`;
  writeFileSync(join(outDir, `${name}.html`), html);
  console.log(`widget built: ${name}.html (${(html.length / 1024).toFixed(1)} KB)`);
}
