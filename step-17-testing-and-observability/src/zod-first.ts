// Must be the FIRST import in index.ts. A bundling workaround, not app logic.
//
// Better Auth loads some of its modules with dynamic import(). Up to step 7
// this server was bundled by Wrangler's bundler (esbuild, with code-splitting
// off), which turns those modules, and the zod
// they share with the MCP SDK, into "initialise on first use" modules. zod
// declares itself free of side effects, so esbuild leaves out the call that
// initialises it before the MCP SDK's top-level schemas run, and the Worker
// fails at startup with "ZodLazy is not a constructor".
//
// Using zod here, before anything else is imported, makes the bundler
// initialise it first. From step 8 the Cloudflare CLI builds with Vite
// instead. Whether Vite's build still needs this hasn't been checked, and the
// import is harmless, so it stays until a deployed build proves it isn't needed.

import { z } from "zod";

export const zodInitialised = z.never();
