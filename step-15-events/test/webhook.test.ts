// Webhook URL checks, signing and delivery (src/events/webhook.ts).
// No test reaches the network: every fetch goes to a fake that answers DNS
// lookups and the receiver's POST from tables set up in each test.

import { describe, expect, it } from "vitest";
import {
  WEBHOOK_SECRET,
  checkWebhookUrl,
  checkWebhookUrlShape,
  isPublicAddress,
  postWebhook,
  signWebhook,
  verifyWebhookReceiver,
} from "../src/events/webhook";
import { testWebhookSecret } from "./helpers/webhooks";

// ---- A fake fetch ------------------------------------------------------------

interface Call {
  url: string;
  init: RequestInit | undefined;
}

interface FakeOptions {
  // host -> A records (IPv4). Hosts not listed have no records.
  a?: Record<string, string[]>;
  aaaa?: Record<string, string[]>;
  // Answers the POST to the receiver.
  receiver?: (call: Call) => Response | Promise<Response>;
  dnsFails?: boolean;
}

function fakeFetch(options: FakeOptions = {}) {
  const calls: Call[] = [];
  const posts: Call[] = [];
  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const call = { url, init };
    calls.push(call);
    const parsed = new URL(url);
    if (parsed.hostname === "cloudflare-dns.com") {
      if (options.dnsFails) throw new TypeError("network down");
      const name = parsed.searchParams.get("name") ?? "";
      const type = parsed.searchParams.get("type");
      const records = (type === "A" ? options.a : options.aaaa)?.[name] ?? [];
      const typeNo = type === "A" ? 1 : 28;
      const Answer = [
        // A CNAME first, as real answers often have; it must be skipped.
        ...(records.length > 0 ? [{ name, type: 5, TTL: 60, data: "edge.cdn.io." }] : []),
        ...records.map((data) => ({ name, type: typeNo, TTL: 60, data })),
      ];
      return Response.json({ Status: 0, Answer });
    }
    posts.push(call);
    if (!options.receiver) throw new Error("no receiver in this test");
    return options.receiver(call);
  };
  return { impl: impl as typeof fetch, calls, posts };
}

const PUBLIC_DNS = { a: { "hooks.acme.io": ["93.184.215.14"] }, aaaa: { "hooks.acme.io": ["2606:4700::1"] } };
// Any valid secret, made fresh each run (test/helpers/webhooks.ts).
const SECRET = testWebhookSecret();
// The Standard Webhooks spec's own published test vector, used only to check
// signWebhook against the spec's expected signature. It is public example
// data, not a key. Built from two parts so secret scanners don't take it for
// a live Stripe-style key.
const SPEC_SECRET = ["whsec", "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"].join("_");

function delivery(overrides: Partial<Parameters<typeof postWebhook>[0]> = {}) {
  return {
    url: "https://hooks.acme.io/stockroom",
    secret: SECRET,
    webhookId: "msg_evt_123",
    subscriptionId: "sub_abc",
    body: JSON.stringify({ name: "order.created", data: { order_no: "SO-1001" } }),
    ...overrides,
  };
}

// ---- 1. Shape ----------------------------------------------------------------

describe("checkWebhookUrlShape", () => {
  it.each(["https://hooks.acme.io/x", "https://hooks.acme.io:443/x?token=1", "https://[2606:4700:4700::1111]/hook", "https://1.1.1.1/hook"])(
    "accepts %s",
    (url) => {
      expect(checkWebhookUrlShape(url).ok).toBe(true);
    },
  );

  it.each([
    ["http://hooks.acme.io/x", "https://"],
    ["https://user:pass@hooks.acme.io/x", "username or password"],
    ["https://hooks.acme.io:8443/x", "port"],
    ["https://hooks.acme.io/x#frag", "fragment"],
    ["not a url", "valid URL"],
    [`https://hooks.acme.io/${"x".repeat(2048)}`, "longer"],
  ])("refuses %s", (url, reason) => {
    const result = checkWebhookUrlShape(url);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain(reason);
  });

  it.each([
    "https://localhost/x",
    "https://localhost./x",
    "https://api.localhost/x",
    "https://printer.local/x",
    "https://metadata.google.internal/x",
    "https://nas.lan/x",
    "https://router.home.arpa/x",
    "https://abc.onion/x",
    "https://hooks.example/x",
    "https://site.test/x",
    "https://intranet/x",
  ])("refuses the local or reserved name %s", (url) => {
    expect(checkWebhookUrlShape(url).ok).toBe(false);
  });

  it.each([
    "https://10.0.0.5/x",
    "https://127.0.0.1/x",
    "https://169.254.169.254/latest/meta-data",
    "https://192.168.1.1/x",
    "https://172.20.0.1/x",
    "https://0.0.0.0/x",
    // Tricky forms the URL parser turns into 127.0.0.1.
    "https://127.1/x",
    "https://0x7f000001/x",
    "https://2130706433/x",
    "https://0177.0.0.1/x",
  ])("refuses the private IPv4 address in %s", (url) => {
    const result = checkWebhookUrlShape(url);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("private or local");
  });

  it.each(["https://[::1]/x", "https://[fe80::1]/x", "https://[fc00::1]/x", "https://[::ffff:127.0.0.1]/x", "https://[2001:db8::1]/x", "https://[::]/x"])(
    "refuses the non-public IPv6 address in %s",
    (url) => {
      expect(checkWebhookUrlShape(url).ok).toBe(false);
    },
  );
});

// ---- 2. Addresses --------------------------------------------------------------

describe("isPublicAddress", () => {
  it.each(["1.1.1.1", "8.8.8.8", "93.184.215.14", "2606:4700::1", "[2606:4700:4700::1111]", "2a00:1450:4001::200e", "::ffff:8.8.8.8"])(
    "accepts %s",
    (ip) => {
      expect(isPublicAddress(ip)).toBe(true);
    },
  );

  it.each([
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.1",
    "192.0.2.1",
    "192.88.99.1",
    "192.168.0.1",
    "198.18.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "0.0.0.0",
  ])("refuses the IPv4 address %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each(["127.1", "0x7f.0.0.1", "0x7f000001", "010.0.0.1", "1.2.3.256", "1.2.3", "1.2.3.4.5", "", "hooks.acme.io"])(
    "refuses the unclear form %j",
    (ip) => {
      expect(isPublicAddress(ip)).toBe(false);
    },
  );

  it.each([
    "::1",
    "::",
    "fe80::1",
    "fc00::1",
    "fd12:3456::1",
    "ff02::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:10.0.0.1",
    "64:ff9b::a00:1",
    "2001:db8::1",
    "2001::1",
    "2002:7f00:1::1",
    "3fff::1",
    "fe80::1%eth0",
    "1:2:3:4:5:6:7:8:9",
    "1::2::3",
  ])("refuses the IPv6 address %s", (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });
});

// ---- 3. DNS --------------------------------------------------------------------

describe("checkWebhookUrl", () => {
  it("accepts a host whose every address is public, asking for A and AAAA", async () => {
    const fake = fakeFetch(PUBLIC_DNS);
    const result = await checkWebhookUrl("https://hooks.acme.io/x", fake.impl);
    expect(result.ok).toBe(true);
    const types = fake.calls.map((c) => new URL(c.url).searchParams.get("type")).sort();
    expect(types).toEqual(["A", "AAAA"]);
    expect(new Headers(fake.calls[0]?.init?.headers).get("accept")).toBe("application/dns-json");
  });

  it("refuses a host with one private address among public ones", async () => {
    const fake = fakeFetch({ a: { "hooks.acme.io": ["93.184.215.14", "10.0.0.7"] } });
    const result = await checkWebhookUrl("https://hooks.acme.io/x", fake.impl);
    expect(result).toEqual({ ok: false, reason: "the host resolves to a private or local address" });
  });

  it("refuses a host with a private IPv6 address", async () => {
    const fake = fakeFetch({ a: { "hooks.acme.io": ["93.184.215.14"] }, aaaa: { "hooks.acme.io": ["fd00::1"] } });
    expect((await checkWebhookUrl("https://hooks.acme.io/x", fake.impl)).ok).toBe(false);
  });

  it("refuses a host that doesn't resolve", async () => {
    const fake = fakeFetch({});
    expect(await checkWebhookUrl("https://hooks.acme.io/x", fake.impl)).toEqual({ ok: false, reason: "the host doesn't resolve" });
  });

  it("refuses when the DNS lookup fails", async () => {
    const fake = fakeFetch({ dnsFails: true });
    expect(await checkWebhookUrl("https://hooks.acme.io/x", fake.impl)).toEqual({
      ok: false,
      reason: "the host couldn't be checked (DNS lookup failed)",
    });
  });

  it("skips DNS for an IP address, and stops at the shape check", async () => {
    const fake = fakeFetch({});
    expect((await checkWebhookUrl("https://1.1.1.1/x", fake.impl)).ok).toBe(true);
    expect((await checkWebhookUrl("http://hooks.acme.io/x", fake.impl)).ok).toBe(false);
    expect(fake.calls).toHaveLength(0);
  });
});

// ---- 4. Signing ------------------------------------------------------------------

describe("signWebhook and WEBHOOK_SECRET", () => {
  it("matches the Standard Webhooks reference test vector", async () => {
    const signature = await signWebhook(SPEC_SECRET, "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}');
    expect(signature).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("accepts a whsec_ secret of 24 to 64 bytes", () => {
    expect(WEBHOOK_SECRET.safeParse(SPEC_SECRET).success).toBe(true);
    expect(WEBHOOK_SECRET.safeParse(SECRET).success).toBe(true);
    const bytes64 = btoa(String.fromCharCode(...new Uint8Array(64).fill(7)));
    expect(WEBHOOK_SECRET.safeParse(`whsec_${bytes64}`).success).toBe(true);
  });

  it.each([
    ["no prefix", "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"],
    ["too short", `whsec_${btoa("only-16-bytes!!!")}`],
    ["too long", `whsec_${btoa("x".repeat(65))}`],
    ["not base64", "whsec_not*base64*at*all*here*at*all*!!"],
    ["empty", "whsec_"],
  ])("refuses a secret with %s", (_why, secret) => {
    expect(WEBHOOK_SECRET.safeParse(secret).success).toBe(false);
  });

  it("refuses to sign with a malformed secret, without repeating it", async () => {
    await expect(signWebhook("whsec_bad", "id", 1, "{}")).rejects.toThrow(/^signWebhook: the webhook secret is malformed$/);
  });
});

// ---- 5. Delivery -----------------------------------------------------------------

describe("postWebhook", () => {
  it("POSTs the body unchanged, signed, with the Standard Webhooks headers and no redirects", async () => {
    const fake = fakeFetch({ ...PUBLIC_DNS, receiver: () => new Response(null, { status: 204 }) });
    const d = delivery();
    const result = await postWebhook(d, fake.impl, 1_766_400_000);
    expect(result).toEqual({ ok: true, status: 204 });

    expect(fake.posts).toHaveLength(1);
    const post = fake.posts[0];
    expect(post?.url).toBe("https://hooks.acme.io/stockroom");
    expect(post?.init?.method).toBe("POST");
    expect(post?.init?.redirect).toBe("manual");
    expect(post?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(post?.init?.body).toBe(d.body);
    const headers = new Headers(post?.init?.headers);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("webhook-id")).toBe("msg_evt_123");
    expect(headers.get("webhook-timestamp")).toBe("1766400000");
    expect(headers.get("x-mcp-subscription-id")).toBe("sub_abc");
    expect(headers.get("webhook-signature")).toBe(await signWebhook(SECRET, "msg_evt_123", 1_766_400_000, d.body));
  });

  it.each([
    [200, { ok: true, status: 200 }],
    [302, { ok: false, retry: false, status: 302, reason: "the receiver answered with a redirect, which is never followed" }],
    [410, { ok: false, retry: false, status: 410 }],
    [413, { ok: false, retry: false, status: 413 }],
    [500, { ok: false, retry: true, status: 500 }],
    [429, { ok: false, retry: true, status: 429 }],
  ])("maps a %i answer", async (status, expected) => {
    const receiver = () =>
      new Response(status === 302 ? null : "ok", { status, headers: status === 302 ? { location: "http://10.0.0.1/" } : {} });
    const fake = fakeFetch({ ...PUBLIC_DNS, receiver });
    const result = await postWebhook(delivery(), fake.impl);
    expect(result).toMatchObject(expected);
    // The redirect is not followed: one POST, nothing to 10.0.0.1.
    expect(fake.posts).toHaveLength(1);
  });

  it("asks for a retry when the receiver can't be reached, without the body or secret in the reason", async () => {
    const fake = fakeFetch({
      ...PUBLIC_DNS,
      receiver: () => {
        throw new TypeError("connection refused");
      },
    });
    const result = await postWebhook(delivery(), fake.impl);
    expect(result).toEqual({ ok: false, retry: true, reason: "the receiver couldn't be reached" });
    expect(JSON.stringify(result)).not.toContain("SO-1001");
    expect(JSON.stringify(result)).not.toContain("whsec_");
  });

  it("asks for a retry when the receiver times out", async () => {
    const fake = fakeFetch({
      ...PUBLIC_DNS,
      receiver: () => {
        throw new DOMException("timed out", "TimeoutError");
      },
    });
    expect(await postWebhook(delivery(), fake.impl)).toMatchObject({ ok: false, retry: true, reason: expect.stringContaining("5 seconds") });
  });

  it("re-checks DNS and refuses, without POSTing, a host that now resolves to 10.0.0.1", async () => {
    const fake = fakeFetch({ a: { "hooks.acme.io": ["10.0.0.1"] }, receiver: () => new Response("ok") });
    const result = await postWebhook(delivery(), fake.impl);
    expect(result).toEqual({ ok: false, retry: false, reason: "the host resolves to a private or local address" });
    expect(fake.posts).toHaveLength(0);
  });

  it("refuses a malformed secret or header value without POSTing", async () => {
    const fake = fakeFetch({ ...PUBLIC_DNS, receiver: () => new Response("ok") });
    expect(await postWebhook(delivery({ secret: "whsec_short" }), fake.impl)).toMatchObject({ ok: false, retry: false });
    expect(await postWebhook(delivery({ webhookId: "evt\r\nX-Injected: 1" }), fake.impl)).toMatchObject({ ok: false, retry: false });
    expect(fake.posts).toHaveLength(0);
  });
});

// ---- 6. Verification handshake ----------------------------------------------

describe("verifyWebhookReceiver", () => {
  // A receiver that reads our challenge and answers with it (or with something else).
  function echo(transform: (challenge: string) => unknown, status = 200) {
    return (call: Call) => {
      const sent = JSON.parse(String(call.init?.body)) as { type: string; challenge: string };
      expect(sent.type).toBe("verification");
      expect(sent.challenge).toMatch(/^[0-9a-f]{32}$/);
      return Response.json(transform(sent.challenge), { status });
    };
  }

  it("succeeds when the receiver sends back the challenge, and signs the request", async () => {
    const fake = fakeFetch({ ...PUBLIC_DNS, receiver: echo((challenge) => ({ challenge })) });
    expect(await verifyWebhookReceiver("https://hooks.acme.io/x", SECRET, "sub_abc", fake.impl)).toEqual({ ok: true });
    const headers = new Headers(fake.posts[0]?.init?.headers);
    expect(headers.get("webhook-signature")).toMatch(/^v1,/);
    expect(headers.get("webhook-id")).toMatch(/^msg_[0-9a-f]{32}$/);
    expect(headers.get("x-mcp-subscription-id")).toBe("sub_abc");
  });

  it("fails on the wrong challenge", async () => {
    const fake = fakeFetch({ ...PUBLIC_DNS, receiver: echo(() => ({ challenge: "0".repeat(32) })) });
    expect(await verifyWebhookReceiver("https://hooks.acme.io/x", SECRET, "sub_abc", fake.impl)).toEqual({
      ok: false,
      reason: "the receiver didn't send back the challenge",
    });
  });

  it("fails on a non-2xx answer, even one that echoes the challenge", async () => {
    const fake = fakeFetch({ ...PUBLIC_DNS, receiver: echo((challenge) => ({ challenge }), 500) });
    expect(await verifyWebhookReceiver("https://hooks.acme.io/x", SECRET, "sub_abc", fake.impl)).toEqual({
      ok: false,
      reason: "the receiver answered 500",
    });
  });

  it("fails on an answer that isn't JSON or is too large", async () => {
    const notJson = fakeFetch({ ...PUBLIC_DNS, receiver: () => new Response("OK") });
    expect((await verifyWebhookReceiver("https://hooks.acme.io/x", SECRET, "sub_abc", notJson.impl)).ok).toBe(false);
    const huge = fakeFetch({ ...PUBLIC_DNS, receiver: () => new Response("x".repeat(10_000)) });
    expect(await verifyWebhookReceiver("https://hooks.acme.io/x", SECRET, "sub_abc", huge.impl)).toEqual({
      ok: false,
      reason: "the receiver's answer was too large",
    });
  });

  it("fails without POSTing when the URL isn't allowed", async () => {
    const fake = fakeFetch({ receiver: () => new Response("ok") });
    expect((await verifyWebhookReceiver("https://127.0.0.1/x", SECRET, "sub_abc", fake.impl)).ok).toBe(false);
    expect(fake.posts).toHaveLength(0);
  });
});
