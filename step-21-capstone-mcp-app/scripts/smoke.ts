// Right after a deploy: is the server up, and is it the right one?
//
//   npm run smoke                       production (staging isn't set up yet)
//   npm run smoke -- --env staging
//
// It needs no sign-in, so it can't tell whether the tools work: the evals and
// a read call as a test user do that.

import { chosenEnvironment, readEnvironment } from "./environment.ts";

const TRIES = 6;
const WAIT_MS = 5_000; // a new version can take a few seconds to reach every place

const environment = chosenEnvironment();
const { origin } = readEnvironment(environment);

async function problems(): Promise<string[]> {
  const found: string[] = [];
  const ask = (path: string, init: RequestInit = {}) => fetch(origin + path, { ...init, signal: AbortSignal.timeout(15_000) });

  const refused = await ask("/mcp", { method: "POST" });
  if (refused.status !== 401) found.push(`/mcp without a token answered ${refused.status}, not 401`);
  if (!refused.headers.get("www-authenticate")?.includes(`${origin}/.well-known/`)) found.push("/mcp doesn't say where to sign in at its own address");

  const madeUp = await ask("/mcp", { method: "POST", headers: { authorization: "Bearer not-a-token" } });
  if (madeUp.status !== 401) found.push(`/mcp with a made-up token answered ${madeUp.status}, not 401`);

  const metadata = await ask("/.well-known/oauth-protected-resource/mcp");
  const { resource } = metadata.ok ? ((await metadata.json()) as { resource?: string }) : {};
  if (resource !== `${origin}/mcp`) found.push(`its tokens are for ${resource}, not ${origin}/mcp`);

  // Reads the signing keys from D1 with BETTER_AUTH_SECRET in place.
  const keys = await ask("/api/auth/jwks");
  if (!keys.ok) found.push(`the signing keys answered ${keys.status}: check its secrets and its D1 migrations`);
  return found;
}

let found: string[] = [];
for (let i = 1; i <= TRIES; i++) {
  found = await problems().catch((error: unknown) => [error instanceof Error ? error.message : String(error)]);
  if (found.length === 0) break;
  if (i < TRIES) await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
}
for (const problem of found) console.error(`✗ ${environment}: ${problem}`);
if (found.length > 0) process.exitCode = 1;
else console.log(`✓ ${environment} is up at ${origin}/mcp and asks for its own sign-in.`);
