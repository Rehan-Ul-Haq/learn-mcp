// How our Worker fetches an AI client's Client ID Metadata Document (and any
// keys it points to), for the CIMD plugin in options.ts.
//
// Why we need our own: with CIMD the client_id IS a URL, chosen by whoever
// connects, and our server fetches it. A careless fetch lets a stranger make
// our server request any URL (server-side request forgery). Better Auth ships
// a Node transport that pins DNS to a checked public address; Workers have no
// DNS API, so this file applies the checks a Worker can do:
//   - HTTPS only, GET or HEAD only
//   - no IP-address hosts and no local or internal names
//   - redirects refused, never followed
//   - a 5 second timeout and a 64 KB size cap
// What it can't do is pin DNS. That matters far less on Workers than on a
// normal server: a deployed Worker's requests leave from Cloudflare's network,
// and there is no private network or cloud metadata service behind it to
// reach. (Under `cf dev` the fetch runs from your own machine, so treat
// local testing as local.)

import type { CimdOptions } from "@better-auth/cimd";

type MetadataFetch = CimdOptions["fetchClientMetadataResource"];

const TIMEOUT_MS = 5_000;
// Metadata documents are a few hundred bytes; key sets are a few KB.
const MAX_BYTES = 64 * 1024;

// Hostnames that never belong to a public client.
const LOCAL_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa"];

export function isPublicHostname(hostname: string): boolean {
  // Step 16 (SECURITY.md R16): "localhost." and "x.internal." are the same
  // names as without the final dot, so the dot comes off before any check.
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (host.startsWith("[")) return false; // IPv6 literal
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return false; // IPv4 literal
  if (!host.includes(".")) return false; // "localhost", "intranet", ...
  return !LOCAL_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

export const fetchClientMetadataResource: MetadataFetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();

  if (url.protocol !== "https:") throw new Error(`Client metadata must be served over HTTPS: ${url.href}`);
  if (method !== "GET" && method !== "HEAD") throw new Error(`Client metadata fetch must be GET or HEAD, not ${method}`);
  if (url.username || url.password) throw new Error("Client metadata URLs must not contain credentials");
  if (!isPublicHostname(url.hostname)) throw new Error(`Client metadata host is not a public name: ${url.hostname}`);
  // Step 16 (R16): HTTPS on its own port only, so the fetch can't be aimed at
  // another service on a public host (an admin panel on :8443, say).
  if (url.port !== "") throw new Error(`Client metadata must be served on the default HTTPS port, not :${url.port}`);

  // Stop on whichever comes first: our timeout or the caller's own signal.
  const signals = [AbortSignal.timeout(TIMEOUT_MS)];
  if (init?.signal) signals.push(init.signal);

  const response = await fetch(url, {
    method,
    headers: init?.headers ?? (input instanceof Request ? input.headers : undefined),
    // Never follow a redirect: it could point anywhere, including places the
    // checks above would have refused.
    redirect: "manual",
    signal: AbortSignal.any(signals),
  });

  // 304 Not Modified is not a redirect: it is the answer to the plugin's
  // "has this changed?" refresh (If-None-Match), and the plugin keeps using
  // its stored copy. Step 11 found that refusing it broke every ChatGPT
  // sign-in after the first: chatgpt.com sends an ETag, so each refresh got
  // 304, and the plugin reported "Failed to fetch metadata document".
  if (response.status >= 300 && response.status < 400 && response.status !== 304) {
    throw new Error(`Client metadata URL redirected (HTTP ${response.status}); redirects are refused`);
  }

  const body = method === "HEAD" ? null : await readCapped(response, MAX_BYTES);
  // A fresh Response with the same status and headers, and the capped body.
  return new Response(body, { status: response.status, headers: response.headers });
};

// Reads the body but gives up as soon as it passes `limit` bytes, so a huge
// (or endless) response can't use up the Worker's memory.
async function readCapped(response: Response, limit: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > limit) throw new Error(`Client metadata is too large (${declared} bytes)`);
  if (!response.body) return new Uint8Array();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error(`Client metadata is too large (over ${limit} bytes)`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
