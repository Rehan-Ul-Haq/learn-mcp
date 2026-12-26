import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// Builds the widgets (React pages shown inside the chat). This is separate from
// the Worker's own vite.config.ts: the widgets run in the browser, in the
// host's sandboxed frame, not in the Workers runtime.
//
// Two uses:
//   WIDGET=<name>  (set by scripts/build-widgets.ts, `npm run build:widgets`)
//       builds widgets/<name>/index.html into ONE self-contained file,
//       widgets/dist/<name>/index.html: React, the MCP Apps library, the CSS
//       and our code all inlined. The host's sandbox blocks loading scripts
//       from anywhere else, so a page that fetched React from a CDN would
//       show up blank (practice question 14).
//   no WIDGET  (`npm run widgets:preview`, open http://localhost:5174/preview/)
//       a local dev server for widgets/preview/, a test host that feeds each
//       BUILT widget sample results, so it can be checked in a normal browser
//       tab before it is tried in Claude or ChatGPT. It shows the widgets as
//       they were when it started: after changing one, stop it and run
//       `npm run widgets:preview` again (that rebuilds them first).
//       /preview/gallery.html shows the widget library itself, straight from
//       the source: every widget in every state, light or dark, at any width.

// This folder, with a trailing slash. (Not new URL(): the Worker's types and
// Node's disagree about URL, and this file is type-checked with the Worker's.)
const here = `${dirname(fileURLToPath(import.meta.url))}/`;
const widget = process.env.WIDGET;

export default defineConfig(
  widget
    ? {
        root: `${here}${widget}`,
        plugins: [react(), viteSingleFile()],
        build: {
          outDir: `${here}dist/${widget}`,
          emptyOutDir: true,
          // No source maps: they would be inlined too, and double the size.
          sourcemap: false,
        },
        logLevel: "warn",
      }
    : {
        root: here,
        plugins: [react()],
        server: { port: 5174, strictPort: true },
      },
);
