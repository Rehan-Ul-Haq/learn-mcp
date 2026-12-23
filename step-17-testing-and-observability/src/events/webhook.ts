// Webhook delivery for the Events extension: checking the URL a client gives
// us, signing each event (Standard Webhooks), posting it, and the
// verification handshake before a webhook is turned on.
//
// Why we check URLs ourselves: a webhook URL is chosen by the client, and our
// Worker then sends requests to it. Without checks, a client could point it at
// an internal address (a cloud metadata service, an admin page on a private
// network, our own Worker) and use Stockroom to reach places it can't. So we
// accept only https, to a public host, and never follow a redirect, rather
// than trusting the platform to block internal addresses for us.
//
// Nothing here knows about companies or subscriptions: the caller (the queue
// consumer) decides who gets which event. This file only answers "may we send
// to this URL?" and "send this body there, signed".

import { z } from "zod";

// ---- 1. The URL's shape (no network) -----------------------------------------

const MAX_URL_LENGTH = 2048;

// Names that never point to a public server: local networks, test and
// documentation domains, and Tor (RFC 6761, RFC 8375, RFC 7686 and common
// private suffixes such as .internal and .lan).
const PRIVATE_SUFFIXES = [".localhost", ".local", ".internal", ".lan", ".home.arpa", ".onion", ".invalid", ".test", ".example"];

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

export function checkWebhookUrlShape(raw: string): UrlCheck {
  // Checked before parsing, so a huge string is refused cheaply.
  if (raw.length > MAX_URL_LENGTH) return refuse(`the URL is longer than ${MAX_URL_LENGTH} characters`);

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return refuse("the URL isn't a valid URL");
  }

  // https only: the events leave Stockroom, so they must be encrypted on the way.
  if (url.protocol !== "https:") return refuse("the URL must start with https://");
  // A password in a URL ends up in logs; the signature is how the receiver
  // knows the request is ours.
  if (url.username !== "" || url.password !== "") return refuse("the URL must not contain a username or password");
  // Only the standard https port, so the URL can't be aimed at some other
  // service (a database, an admin port) on the host. The parser drops ":443".
  if (url.port !== "" && url.port !== "443") return refuse("the URL must use the standard https port (443)");
  // A fragment is never sent to the server, so one is a sign of a mistake.
  if (url.hash !== "" || raw.includes("#")) return refuse("the URL must not contain a # fragment");

  const host = hostOf(url);

  // An IP address instead of a name: judge the address itself. The URL parser
  // has already turned tricky forms such as "127.1" or "0x7f000001" into
  // plain "127.0.0.1", so they are caught here too.
  if (isIpLiteral(host)) {
    return isPublicAddress(host) ? { ok: true, url } : refuse("the URL points to a private or local address");
  }

  if (host === "localhost" || PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return refuse("the URL's host is a local or reserved name, not a public server");
  }
  // A name without a dot ("intranet", "db") can only be found on a local network.
  if (!host.includes(".")) return refuse("the URL's host must be a full public domain name");

  return { ok: true, url };
}

// The hostname in lower case, without one trailing dot: "localhost." is the
// same host as "localhost", and must not slip past the checks above.
function hostOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/\.$/, "");
}

// "[...]" is IPv6. A name whose last part is all digits is an IPv4 address
// (the URL parser already rewrote every IPv4 form to dotted decimal).
function isIpLiteral(host: string): boolean {
  if (host.startsWith("[")) return true;
  const last = host.split(".").pop() ?? "";
  return /^\d+$/.test(last);
}

function refuse(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

// ---- 2. Is this address public? ----------------------------------------------

// IPv4 ranges that are not on the public internet (IANA special-purpose
// registry): [first address, prefix length].
const NON_PUBLIC_V4: ReadonlyArray<[string, number]> = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, where cloud metadata services live
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // old 6to4 relays
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, including 255.255.255.255 (broadcast)
];

export function isPublicAddress(ip: string): boolean {
  const v4 = parseIPv4(ip);
  if (v4) return isPublicIPv4(v4);
  const v6 = parseIPv6(ip);
  if (v6) return isPublicIPv6(v6);
  // Anything we can't read is refused: an unclear address is never trusted.
  return false;
}

function isPublicIPv4(octets: number[]): boolean {
  const value = toUint32(octets);
  return !NON_PUBLIC_V4.some(([first, bits]) => {
    const start = toUint32(parseIPv4(first) ?? [0, 0, 0, 0]);
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((value & mask) >>> 0) === start;
  });
}

function isPublicIPv6(groups: number[]): boolean {
  const [g0 = 0, g1 = 0, , , , g5 = 0, g6 = 0, g7 = 0] = groups;

  // IPv4-mapped (::ffff:a.b.c.d): really an IPv4 address in IPv6 clothing,
  // so judge the IPv4 address inside it. ::ffff:127.0.0.1 is loopback.
  if (groups.slice(0, 5).every((g) => g === 0) && g5 === 0xffff) {
    return isPublicIPv4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }

  // Only global unicast (2000::/3) is public. This one rule refuses loopback
  // (::1), link-local (fe80::), unique-local (fc00::/7), multicast (ff00::),
  // NAT64 (64:ff9b::) and the unspecified address (::).
  if ((g0 & 0xe000) !== 0x2000) return false;
  // Special-purpose blocks inside 2000::/3:
  if (g0 === 0x2001 && g1 < 0x0200) return false; // 2001::/23, IETF special purpose (Teredo, benchmarking, ...)
  if (g0 === 0x2001 && g1 === 0x0db8) return false; // 2001:db8::/32, documentation
  if (g0 === 0x2002) return false; // 2002::/16, 6to4, which wraps an IPv4 address of any kind
  if ((g0 & 0xfff0) === 0x3ff0) return false; // 3fff::/20, documentation (RFC 9637)
  return true;
}

// Exactly four decimal numbers from 0 to 255, without leading zeros. Short,
// octal and hex forms ("127.1", "0177.0.0.1", "0x7f.0.0.1") are refused,
// because different programs read them as different addresses.
function parseIPv4(text: string): number[] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets;
}

function toUint32(octets: number[]): number {
  return octets.reduce((acc, octet) => ((acc << 8) | octet) >>> 0, 0);
}

// The eight 16-bit groups of an IPv6 address, with or without [brackets],
// expanding "::" and an IPv4 tail ("::ffff:1.2.3.4"). A zone ("%eth0") is refused.
function parseIPv6(text: string): number[] | null {
  const s = text.startsWith("[") && text.endsWith("]") ? text.slice(1, -1) : text;
  if (s.length === 0 || s.length > 45 || !/^[0-9A-Fa-f:.]+$/.test(s)) return null;

  const halves = s.split("::");
  if (halves.length > 2) return null;
  // An IPv4 tail may only come at the very end.
  if (halves.length === 2 && (halves[0] ?? "").includes(".")) return null;

  const head = parseGroups(halves[0] ?? "");
  const tail = halves.length === 2 ? parseGroups(halves[1] ?? "") : [];
  if (!head || !tail) return null;

  if (halves.length === 1) return head.length === 8 ? head : null;
  // "::" stands for at least one group of zeros.
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function parseGroups(side: string): number[] | null {
  if (side === "") return [];
  const parts = side.split(":");
  const groups: number[] = [];
  for (const [i, part] of parts.entries()) {
    if (part.includes(".")) {
      if (i !== parts.length - 1) return null;
      const v4 = parseIPv4(part);
      if (!v4) return null;
      groups.push(((v4[0] ?? 0) << 8) | (v4[1] ?? 0), ((v4[2] ?? 0) << 8) | (v4[3] ?? 0));
    } else if (/^[0-9A-Fa-f]{1,4}$/.test(part)) {
      groups.push(parseInt(part, 16));
    } else {
      return null;
    }
  }
  return groups;
}

// ---- 3. The full check: shape, then where the name really points ------------

const DNS_TIMEOUT_MS = 3000;
const DNS_A = 1;
const DNS_AAAA = 28;

// Cloudflare's DNS-over-HTTPS JSON answer. Status 0 is "found", 3 is "no such
// name"; CNAME entries (type 5) are skipped, the A and AAAA ones are read.
const dnsResponseSchema = z.object({
  Status: z.number(),
  Answer: z.array(z.object({ type: z.number(), data: z.string() })).optional(),
});

// Called when a client subscribes AND again right before every delivery,
// because a name's DNS can change at any time: a host that was public when
// the client subscribed may point at 10.0.0.1 today.
//
// Known limit (DNS rebinding): a Worker's fetch() resolves the name again
// itself, and can't be told to use the address we just checked. So a DNS
// answer that changes in the moment between this check and the POST is not
// fully closed off. Re-checking just before each delivery narrows that window
// to milliseconds; closing it completely would need a proxy that connects to
// the checked address itself.
export async function checkWebhookUrl(raw: string, fetchImpl: typeof fetch = globalThis.fetch): Promise<UrlCheck> {
  const shape = checkWebhookUrlShape(raw);
  if (!shape.ok) return shape;

  // An IP address was already judged by the shape check; there is no name to look up.
  const host = hostOf(shape.url);
  if (isIpLiteral(host)) return shape;

  let addresses: string[];
  try {
    // Both lookups at once, so the check costs one round trip, not two.
    const [v4, v6] = await Promise.all([lookup(host, "A", fetchImpl), lookup(host, "AAAA", fetchImpl)]);
    addresses = [...v4, ...v6];
  } catch {
    // Can't tell where it points, so don't send there (and don't retry here).
    return refuse("the host couldn't be checked (DNS lookup failed)");
  }

  if (addresses.length === 0) return refuse("the host doesn't resolve");
  // Every address, not just the first: the receiver's fetch may pick any of them.
  if (!addresses.every(isPublicAddress)) return refuse("the host resolves to a private or local address");
  return shape;
}

async function lookup(host: string, type: "A" | "AAAA", fetchImpl: typeof fetch): Promise<string[]> {
  const query = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`;
  const response = await fetchImpl(query, {
    headers: { accept: "application/dns-json" },
    signal: AbortSignal.timeout(DNS_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`DNS lookup answered ${response.status}`);
  const answer = dnsResponseSchema.parse(await response.json());
  if (answer.Status === 3) return []; // no such name
  if (answer.Status !== 0) throw new Error(`DNS lookup status ${answer.Status}`);
  const wanted = type === "A" ? DNS_A : DNS_AAAA;
  return (answer.Answer ?? []).filter((entry) => entry.type === wanted).map((entry) => entry.data);
}

// ---- 4. Signing (Standard Webhooks, https://www.standardwebhooks.com/) -------

const SECRET_PREFIX = "whsec_";

// The secret the client gives when it subscribes: "whsec_" + base64 of 24 to
// 64 random bytes. Fewer than 24 bytes is too easy to guess; the cap keeps a
// stored secret small. The receiver uses the same secret to check that a
// request really came from us.
export const WEBHOOK_SECRET = z
  .string()
  .max(100, "the webhook secret is too long")
  .startsWith(SECRET_PREFIX, 'the webhook secret must start with "whsec_"')
  .refine((value) => {
    const bytes = decodeSecret(value);
    return bytes !== null && bytes.length >= 24 && bytes.length <= 64;
  }, 'the webhook secret must be "whsec_" followed by base64 of 24 to 64 random bytes');

// The raw key bytes after "whsec_", or null if they aren't standard base64.
function decodeSecret(secret: string): Uint8Array | null {
  if (!secret.startsWith(SECRET_PREFIX)) return null;
  const encoded = secret.slice(SECRET_PREFIX.length);
  if (encoded.length === 0 || encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return null;
  try {
    return Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

// "v1," + base64(HMAC-SHA256(key, "<id>.<timestamp>.<body>")). The id and
// timestamp are signed with the body, so a receiver can refuse a replayed or
// re-dated request, not just a changed one.
export async function signWebhook(secret: string, id: string, timestampSeconds: number, body: string): Promise<string> {
  const keyBytes = decodeSecret(secret);
  // Secrets are checked when stored, so a bad one here is a bug. The message
  // leaves the secret out, because errors end up in logs.
  if (!keyBytes) throw new Error("signWebhook: the webhook secret is malformed");
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const message = new TextEncoder().encode(`${id}.${timestampSeconds}.${body}`);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
  return `v1,${btoa(String.fromCharCode(...signature))}`;
}

// ---- 5. One delivery ---------------------------------------------------------

const DELIVERY_TIMEOUT_MS = 5000;

export interface WebhookDelivery {
  url: string;
  secret: string;
  // The same for every attempt at the same event, so the receiver can drop a
  // duplicate (delivery from the queue is at least once).
  webhookId: string;
  subscriptionId: string;
  body: string;
}

// retry tells the queue consumer what to do: true for a passing problem (the
// receiver is down or slow), false when sending again can't help.
export type DeliveryResult = { ok: true; status: number } | { ok: false; retry: boolean; status?: number; reason: string };

// Header values we put together ourselves; anything else (a newline, say)
// would be a bug upstream, and is refused rather than sent.
const HEADER_VALUE = /^[\x21-\x7e]{1,256}$/;

type Sent = { ok: true; response: Response } | { ok: false; retry: boolean; reason: string };

// Checks the URL again, signs and POSTs, and hands back the raw Response, so
// both postWebhook and the verification handshake (which needs the body) use
// exactly the same checks and signing.
async function sendSigned(d: WebhookDelivery, fetchImpl: typeof fetch, nowSeconds: number): Promise<Sent> {
  // DNS may have changed since the client subscribed: check again.
  const check = await checkWebhookUrl(d.url, fetchImpl);
  if (!check.ok) return { ok: false, retry: false, reason: check.reason };
  if (!HEADER_VALUE.test(d.webhookId) || !HEADER_VALUE.test(d.subscriptionId)) {
    return { ok: false, retry: false, reason: "the webhook or subscription ID is malformed" };
  }

  let signature: string;
  try {
    signature = await signWebhook(d.secret, d.webhookId, nowSeconds, d.body);
  } catch {
    return { ok: false, retry: false, reason: "the webhook secret is malformed" };
  }

  try {
    const response = await fetchImpl(check.url.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": d.webhookId,
        "webhook-timestamp": String(nowSeconds),
        "webhook-signature": signature,
        "X-MCP-Subscription-Id": d.subscriptionId,
      },
      body: d.body,
      // Never follow a redirect: the next URL hasn't been checked, and a
      // redirect to an internal address is the classic way around the checks.
      redirect: "manual",
      // A slow receiver must not hold up the queue consumer.
      signal: AbortSignal.timeout(DELIVERY_TIMEOUT_MS),
    });
    return { ok: true, response };
  } catch (error) {
    // Reasons describe what happened, never the body or the secret.
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    return {
      ok: false,
      retry: true,
      reason: timedOut ? `the receiver didn't answer within ${DELIVERY_TIMEOUT_MS / 1000} seconds` : "the receiver couldn't be reached",
    };
  }
}

// What the receiver's answer means for delivery.
function judgeResponse(response: Response): DeliveryResult {
  const status = response.status;
  if (status >= 200 && status < 300) return { ok: true, status };
  // With redirect: "manual", the Workers runtime hands back the 3xx itself
  // (Location header and all) instead of following it. It is a failure.
  if (status >= 300 && status < 400) {
    return { ok: false, retry: false, status, reason: "the receiver answered with a redirect, which is never followed" };
  }
  // 410 Gone: the receiver says this subscription no longer exists.
  if (status === 410) return { ok: false, retry: false, status, reason: "the receiver says this webhook is gone (410)" };
  // 413: the event is too large for it, and will be just as large next time.
  if (status === 413) return { ok: false, retry: false, status, reason: "the receiver refused the event as too large (413)" };
  return { ok: false, retry: true, status, reason: `the receiver answered ${status}` };
}

export async function postWebhook(
  d: WebhookDelivery,
  fetchImpl: typeof fetch = globalThis.fetch,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): Promise<DeliveryResult> {
  const sent = await sendSigned(d, fetchImpl, nowSeconds);
  if (!sent.ok) return sent;
  // We don't need the receiver's answer body; release the connection.
  await sent.response.body?.cancel().catch(() => undefined);
  return judgeResponse(sent.response);
}

// ---- 6. The verification handshake --------------------------------------------

const MAX_VERIFICATION_ANSWER_BYTES = 4096;

const verificationAnswerSchema = z.object({ challenge: z.string() });

// Before a webhook is turned on, we send it a random challenge, signed like
// any event, and the receiver must send the same challenge back. That proves
// the URL's owner asked for these events (and holds the secret), so nobody
// can subscribe someone else's URL and have Stockroom flood it.
export async function verifyWebhookReceiver(
  url: string,
  secret: string,
  subscriptionId: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const challenge = randomHex(16); // 32 hex characters
  const sent = await sendSigned(
    {
      url,
      secret,
      webhookId: `msg_${randomHex(16)}`,
      subscriptionId,
      body: JSON.stringify({ type: "verification", challenge }),
    },
    fetchImpl,
    Math.floor(Date.now() / 1000),
  );
  if (!sent.ok) return { ok: false, reason: sent.reason };

  const judged = judgeResponse(sent.response);
  if (!judged.ok) {
    await sent.response.body?.cancel().catch(() => undefined);
    return { ok: false, reason: judged.reason };
  }

  // Read only a little: a real answer is tiny, and a huge one must not fill memory.
  let text: string | null;
  try {
    text = await readAtMost(sent.response, MAX_VERIFICATION_ANSWER_BYTES);
  } catch {
    return { ok: false, reason: "the receiver's answer couldn't be read" };
  }
  if (text === null) return { ok: false, reason: "the receiver's answer was too large" };

  let answer: unknown;
  try {
    answer = JSON.parse(text);
  } catch {
    return { ok: false, reason: "the receiver's answer wasn't JSON with the challenge" };
  }
  const parsed = verificationAnswerSchema.safeParse(answer);
  if (!parsed.success || parsed.data.challenge !== challenge) {
    return { ok: false, reason: "the receiver didn't send back the challenge" };
  }
  return { ok: true };
}

// The body as text, or null if it is longer than limit bytes (then it stops
// reading and drops the rest).
async function readAtMost(response: Response, limit: number): Promise<string | null> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(all);
}

function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}
