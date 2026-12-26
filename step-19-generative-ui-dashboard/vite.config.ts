import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// The Cloudflare CLI builds and serves this Worker with Vite. Cloudflare's
// Vite plugin reads cloudflare.config.ts and runs the code in the Workers
// runtime (workerd) during `cf dev`, the same runtime it deploys to.
export default defineConfig({
  plugins: [cloudflare()],
});
