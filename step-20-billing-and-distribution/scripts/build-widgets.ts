// Builds every widget into one self-contained HTML file, then checks each one.
//
//   npm run build:widgets
//
// `npm run dev`, `build`, `deploy` and `test` run this first, because the
// Worker imports the built files (src/widgets/resources.ts). The output,
// widgets/dist/, is git-ignored: it is built from the code, never edited.
//
// The checks fail the build, so a widget that would show up blank in the chat
// never reaches a deploy:
//   - nothing loaded from elsewhere: no <script src>, no <link href>, no
//     http(s) URL in a src or href attribute. The host's sandbox would block it;
//   - not too big: the page travels to the host with every resources/read.

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "vite";

export const WIDGETS = ["orders-table", "sales-chart", "order-form", "task-status", "dashboard", "plan"] as const;

// React and ReactDOM alone are about 190 KB minified, so each page is mostly
// that. 600 KB leaves room for our code while catching a stray big dependency.
const MAX_BYTES = 600 * 1024;

const STEP_DIR = join(import.meta.dirname, "..");
const CONFIG = join(STEP_DIR, "widgets", "vite.config.ts");

// What would make the page reach outside itself.
const EXTERNAL = [
  /<script\b[^>]*\bsrc\s*=/i,
  /<link\b[^>]*\bhref\s*=/i,
  /\b(?:src|href)\s*=\s*["']?(?:https?:)?\/\//i,
];

async function main(): Promise<void> {
  const problems: string[] = [];
  for (const widget of WIDGETS) {
    // widgets/vite.config.ts reads WIDGET to know which page to build.
    process.env.WIDGET = widget;
    await build({ configFile: CONFIG });
    const file = join(STEP_DIR, "widgets", "dist", widget, "index.html");
    const html = await readFile(file, "utf8");
    const bytes = Buffer.byteLength(html);
    console.log(`${widget.padEnd(14)} ${(bytes / 1024).toFixed(0).padStart(4)} KB  widgets/dist/${widget}/index.html`);
    if (bytes > MAX_BYTES) problems.push(`${widget} is ${(bytes / 1024).toFixed(0)} KB, over ${MAX_BYTES / 1024} KB.`);
    for (const pattern of EXTERNAL) {
      const match = pattern.exec(html);
      if (match) problems.push(`${widget} loads something from outside the page: ${match[0]}`);
    }
  }
  delete process.env.WIDGET;
  if (problems.length > 0) {
    throw new Error(`The widgets aren't ready for the chat:\n  ${problems.join("\n  ")}`);
  }
}

await main();
