// Must be the FIRST import in index.ts. A bundling workaround, not app logic.
//
// Better Auth loads some of its modules with dynamic import(). Wrangler's
// bundler (esbuild, with code-splitting off) turns those modules, and the zod
// they share with the MCP SDK, into "initialise on first use" modules. zod
// declares itself free of side effects, so esbuild leaves out the call that
// initialises it before the MCP SDK's top-level schemas run, and the Worker
// fails at startup with "ZodLazy is not a constructor".
//
// Using zod here, before anything else is imported, makes esbuild initialise
// it first. Remove this file once a later esbuild or Better Auth release
// fixes the ordering (the Worker will start without it).

import { z } from "zod";

export const zodInitialised = z.never();
