// UserState: one Durable Object per signed-in user, in one company.
//
// Its name is org:<orgId>:user:<userId> (tenantObjectName, src/tenant/names.ts),
// and only src/state/user-state-client.ts makes that name, from the verified
// tenant context. Cloudflare runs at most one instance per name, so every
// request from that user, from any client, reaches this same object, and its
// storage gives them exact, up-to-date state:
//   - a draft order, built over several messages (this step's draft tools);
//   - a count of their recent write-tool calls (the rate limit, next);
//   - their webhook subscriptions to events, and which events each has
//     already been sent (step 15, below).
//
// Why a Durable Object and not the places we already have: the Worker forgets
// everything after each request, Workers KV can be up to a minute out of date
// (two calls at once could both read the old count), and Neon is for business
// records, not short-lived drafts and counters.
//
// Rules this class keeps:
//   - It stores nothing that names a company or user: the object's name
//     already decides whose state this is.
//   - It never calls Neon, fetch() or anything else outside itself. A storage
//     read and the write after it, with no await in between, happen as one
//     step that no other request can interrupt. An outside call would open a
//     gap where another request could run (Durable Objects docs: "Rules of
//     Durable Objects").
//   - State lives in its SQLite storage, never in class fields: an object can
//     be evicted from memory at any time, and its storage is what survives.
//
// The /mcp handler stays stateless (createMcpHandler in src/index.ts). This
// object holds application state keyed by the verified user, not an MCP
// session, unlike the old McpAgent pattern of one object per session.

import { DurableObject } from "cloudflare:workers";
import { MAX_LINES, MAX_QUANTITY } from "../sales/create-order";
import { type Draft, type DraftChange, type DraftLine, type DraftResult, draftChangeSchema, removeProductsSchema } from "./draft";

// The rate limit on write tools: Stockroom's "no more than 20 a minute".
export const WRITE_LIMIT = 20;
export const WRITE_WINDOW_MS = 60_000;
// Step 16 (SECURITY.md R8): reads, and searches by meaning (each one spends
// the shared Workers AI allowance), are limited too, over the same minute.
export const READ_LIMIT = 120;
export const SEARCH_LIMIT = 20;
export type LimitedKind = "read" | "search";
const LIMITS: Record<LimitedKind, number> = { read: READ_LIMIT, search: SEARCH_LIMIT };
// How long a submit_draft may hold the draft while it saves the order.
export const SUBMIT_HOLD_MS = 60_000;
// A draft nobody has touched for this long is thrown away by the alarm.
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

// Step 15: webhook subscriptions per user, and how long a delivery is remembered.
export const MAX_WEBHOOKS = 10;
export const DELIVERY_LOG_MS = 2 * 24 * 60 * 60 * 1000;

export type WriteToken = { ok: true; remaining: number } | { ok: false; retryAfterSeconds: number };

export class UserState extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Create the tables before the first request runs. blockConcurrencyWhile
    // holds requests back until this finishes; it wraps only this setup, never
    // anything slow or outside the object.
    void ctx.blockConcurrencyWhile(async () => {
      this.migrate();
    });
  }

  // The schema. CREATE ... IF NOT EXISTS makes it safe to run on every start.
  // When a later prompt changes a table, add the change here the same way.
  private migrate(): void {
    this.ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS draft (
        id         INTEGER PRIMARY KEY CHECK (id = 1), -- one draft per user
        customer   TEXT,
        order_date TEXT,
        version    INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER,
        submitting_until INTEGER -- set while submit_draft saves the order (beginSubmit)
      );
      INSERT OR IGNORE INTO draft (id, version) VALUES (1, 0);
      CREATE TABLE IF NOT EXISTS write_calls (
        at INTEGER NOT NULL                         -- when a write tool was let through, in ms
      );
      CREATE TABLE IF NOT EXISTS draft_lines (
        product  TEXT PRIMARY KEY COLLATE NOCASE,    -- "Widget" and "widget" are one line
        quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND ${MAX_QUANTITY})
      );
      -- Step 15: this user's webhook subscriptions (events/subscribe). The
      -- Events extension keys a subscription by (principal, url, name,
      -- arguments); the principal is this object, so the rest is the key.
      CREATE TABLE IF NOT EXISTS webhook_subscriptions (
        id          TEXT PRIMARY KEY,                -- sub_..., made by the caller from the key
        event_name  TEXT NOT NULL,
        url         TEXT NOT NULL,
        arguments   TEXT NOT NULL,                   -- canonical JSON
        secret      TEXT NOT NULL,                   -- the client's whsec_ secret, to sign each delivery
        expires_at  INTEGER NOT NULL,                -- ms; the client must subscribe again before this
        verified_at INTEGER,                         -- when the receiver echoed our challenge
        created_at  INTEGER NOT NULL,
        UNIQUE (url, event_name, arguments)
      );
      -- Which events each subscription has been sent, so a queue message
      -- delivered twice doesn't POST the same event twice.
      CREATE TABLE IF NOT EXISTS webhook_deliveries (
        subscription_id TEXT NOT NULL,
        event_id        TEXT NOT NULL,
        delivered_at    INTEGER NOT NULL,
        PRIMARY KEY (subscription_id, event_id)
      );
      -- Step 16: reads and searches let through in the last minute, per kind
      -- (the same sliding window as write_calls).
      CREATE TABLE IF NOT EXISTS limited_calls (
        kind TEXT NOT NULL,                          -- read or search
        at   INTEGER NOT NULL                        -- ms
      );
      CREATE INDEX IF NOT EXISTS limited_calls_by_kind ON limited_calls (kind, at);
      -- Step 16: confirmations this user has already used (src/security/confirm.ts),
      -- kept until they would have expired anyway, so each works once.
      CREATE TABLE IF NOT EXISTS used_confirmations (
        id         TEXT PRIMARY KEY,                 -- the random ID inside the sealed state
        expires_at INTEGER NOT NULL                  -- ms; after this the codec refuses it anyway
      );
    `);
  }

  // Step 16: marks a confirmation as used. True the first time, false for any
  // later use of the same ID. Expired IDs are dropped first: the codec already
  // refuses an expired confirmation, so they need no remembering. Read, check
  // and write with no await in between, so two retries at once can't both win.
  async redeemConfirmation(id: string, expiresAt: number, now: number = Date.now()): Promise<boolean> {
    return this.ctx.storage.transactionSync((): boolean => {
      const sql = this.ctx.storage.sql;
      sql.exec("DELETE FROM used_confirmations WHERE expires_at <= ?", now);
      const seen = sql.exec<{ n: number }>("SELECT count(*) AS n FROM used_confirmations WHERE id = ?", id).one().n;
      if (seen > 0) return false;
      sql.exec("INSERT INTO used_confirmations (id, expires_at) VALUES (?, ?)", id, expiresAt);
      return true;
    });
  }

  // Sets the customer and date, if given, and adds the lines. A product
  // already in the draft gets the new quantity added to it. Everything is
  // checked first, then written in one transaction: all of it or none of it.
  async addToDraft(change: DraftChange, now: number = Date.now()): Promise<DraftResult> {
    // Checked again here, behind the tools: this object is the last place a
    // bad value could get into storage.
    const parsed = draftChangeSchema.safeParse(change);
    if (!parsed.success) return { ok: false, problem: "The draft change isn't valid: " + parsed.error.issues[0]?.message };
    const { customer, orderDate, items, keepProducts } = parsed.data;

    const repeated = firstRepeated(items.map((item) => item.product));
    if (repeated) return { ok: false, problem: `"${repeated}" is listed more than once. Add the quantities together into one line.` };

    const current = new Map(this.readLines().map((line) => [line.product.toLowerCase(), line]));
    // Step 17: one draft, one customer. Without this, a draft left over from
    // one customer went out on the next customer's order.
    const draftCustomer = this.readDraft().customer;
    if (customer && draftCustomer && current.size > 0 && !keepProducts && customer.toLowerCase() !== draftCustomer.toLowerCase()) {
      return {
        ok: false,
        problem:
          `The draft already has ${current.size} product(s) for "${draftCustomer}". Nothing was changed. If this is a new order, ask the ` +
          "user whether to submit that draft (submit_draft) or empty it (clear_draft) first. If the products are for the new name, " +
          "such as a corrected spelling, call again with keep_products: true.",
      };
    }
    for (const item of items) {
      const before = current.get(item.product.toLowerCase())?.quantity ?? 0;
      if (before + item.quantity > MAX_QUANTITY) {
        return {
          ok: false,
          problem: `"${item.product}" would reach ${before + item.quantity} units; the most one line can hold is ${MAX_QUANTITY}.`,
        };
      }
    }
    const newProducts = items.filter((item) => !current.has(item.product.toLowerCase())).length;
    if (current.size + newProducts > MAX_LINES) {
      return { ok: false, problem: `A draft can hold at most ${MAX_LINES} products; this would make ${current.size + newProducts}.` };
    }

    this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      for (const item of items) {
        sql.exec(
          `INSERT INTO draft_lines (product, quantity) VALUES (?, ?)
             ON CONFLICT (product) DO UPDATE SET quantity = quantity + excluded.quantity`,
          item.product,
          item.quantity,
        );
      }
      sql.exec(
        `UPDATE draft SET customer = COALESCE(?, customer), order_date = COALESCE(?, order_date),
                          version = version + 1, updated_at = ?
          WHERE id = 1`,
        customer ?? null,
        orderDate ?? null,
        now,
      );
    });
    // Wake this object 24 hours after the last change. An object has one
    // alarm, and setting it again replaces it, so each change pushes the
    // clean-up back. Real time, not `now`, which tests may set to anything.
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
    return { ok: true, draft: this.readDraft() };
  }

  // Runs when the alarm fires, even if no request has arrived for a day: it
  // empties a draft untouched for DRAFT_TTL_MS. Cloudflare may run an alarm
  // more than once, or up to a minute late, so this checks the draft's own
  // clock instead of trusting that it was called on time, and doing it twice
  // changes nothing. A draft touched since, or one being submitted right now,
  // gets a new alarm instead.
  async alarm(): Promise<void> {
    const now = Date.now();
    const { updated_at, submitting_until } = this.ctx.storage.sql
      .exec<{ updated_at: number | null; submitting_until: number | null }>("SELECT updated_at, submitting_until FROM draft WHERE id = 1")
      .one();
    // Old rate-limit entries go too, so an idle object keeps nothing it doesn't need.
    this.ctx.storage.sql.exec("DELETE FROM write_calls WHERE at <= ?", now - WRITE_WINDOW_MS);
    this.ctx.storage.sql.exec("DELETE FROM limited_calls WHERE at <= ?", now - WRITE_WINDOW_MS);
    if (updated_at === null) return; // already empty: nothing to do, no new alarm
    if (submitting_until !== null && submitting_until > now) {
      await this.ctx.storage.setAlarm(submitting_until);
      return;
    }
    if (now - updated_at >= DRAFT_TTL_MS) {
      this.clear();
      return;
    }
    await this.ctx.storage.setAlarm(updated_at + DRAFT_TTL_MS);
  }

  // Takes products out of the draft, matched without regard to capitals.
  // Names not in the draft are reported, not treated as an error, as long as
  // at least one product was removed; if none was, nothing changes.
  async removeFromDraft(
    products: string[],
    now: number = Date.now(),
  ): Promise<{ ok: true; draft: Draft; notInDraft: string[] } | { ok: false; problem: string }> {
    const parsed = removeProductsSchema.safeParse(products);
    if (!parsed.success) return { ok: false, problem: "The products to remove aren't valid: " + parsed.error.issues[0]?.message };

    const inDraft = new Set(this.readLines().map((line) => line.product.toLowerCase()));
    const found = parsed.data.filter((product) => inDraft.has(product.toLowerCase()));
    const notInDraft = parsed.data.filter((product) => !inDraft.has(product.toLowerCase()));
    if (found.length === 0) {
      return { ok: false, problem: `None of these is in the draft: ${notInDraft.map((p) => `"${p}"`).join(", ")}. Check with view_draft.` };
    }

    this.ctx.storage.transactionSync(() => {
      for (const product of found) this.ctx.storage.sql.exec("DELETE FROM draft_lines WHERE product = ?", product); // NOCASE column
      this.ctx.storage.sql.exec("UPDATE draft SET version = version + 1, updated_at = ? WHERE id = 1", now);
    });
    // A change, so the 24-hour clean-up starts again from now.
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
    return { ok: true, draft: this.readDraft(), notInDraft };
  }

  async viewDraft(): Promise<Draft> {
    return this.readDraft();
  }

  // Empties the draft. The version still goes up, so a submit that read the
  // old draft can tell it has changed.
  async clearDraft(): Promise<Draft> {
    this.clear();
    return this.readDraft();
  }

  // Clears the draft only if it is still the version the caller read
  // (check-and-set). submit_draft saves the order in Neon, outside this
  // object, so the user could add to the draft in the meantime; this keeps
  // those additions instead of wiping them. Returns whether it cleared.
  async clearDraftIf(version: number): Promise<boolean> {
    const current = this.ctx.storage.sql.exec<{ version: number }>("SELECT version FROM draft WHERE id = 1").one().version;
    if (current !== version) return false;
    this.clear();
    return true;
  }

  // submit_draft, step 1: hands back the draft to save and marks a submit as
  // running, so a second submit_draft at the same moment (a client running
  // calls in parallel, or a retry) can't save the same draft twice. The mark
  // expires on its own after SUBMIT_HOLD_MS, in case the request saving the
  // order dies before finishSubmit runs.
  async beginSubmit(now: number = Date.now()): Promise<{ ok: true; draft: Draft } | { ok: false; retryAfterSeconds: number }> {
    const { submitting_until } = this.ctx.storage.sql
      .exec<{ submitting_until: number | null }>("SELECT submitting_until FROM draft WHERE id = 1")
      .one();
    if (submitting_until !== null && submitting_until > now) {
      return { ok: false, retryAfterSeconds: Math.ceil((submitting_until - now) / 1000) };
    }
    this.ctx.storage.sql.exec("UPDATE draft SET submitting_until = ? WHERE id = 1", now + SUBMIT_HOLD_MS);
    return { ok: true, draft: this.readDraft() };
  }

  // submit_draft, step 2, after Neon has answered: removes the mark and, only
  // if the order was saved, clears the draft, and only the version that was
  // saved (check-and-set). Returns whether the draft was cleared.
  async finishSubmit(version: number, saved: boolean): Promise<boolean> {
    this.ctx.storage.sql.exec("UPDATE draft SET submitting_until = NULL WHERE id = 1");
    return saved ? this.clearDraftIf(version) : false;
  }

  // The rate limit: at most WRITE_LIMIT write-tool calls per WRITE_WINDOW_MS,
  // for this user in this company. A sliding window, counted exactly: the
  // times of the calls let through in the last minute are kept, and a call
  // passes only if there are fewer than WRITE_LIMIT of them. The read, the
  // check and the write happen with no await in between, so two calls that
  // arrive at the same moment are taken one after the other and can't both
  // see the 19th slot free. At most WRITE_LIMIT rows are ever kept.
  async takeWriteToken(now: number = Date.now()): Promise<WriteToken> {
    return this.ctx.storage.transactionSync((): WriteToken => {
      const sql = this.ctx.storage.sql;
      sql.exec("DELETE FROM write_calls WHERE at <= ?", now - WRITE_WINDOW_MS);
      const { used, oldest } = sql
        .exec<{ used: number; oldest: number | null }>("SELECT count(*) AS used, min(at) AS oldest FROM write_calls")
        .one();
      if (used >= WRITE_LIMIT) {
        // The oldest call leaves the window first; that frees the next slot.
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(((oldest ?? now) + WRITE_WINDOW_MS - now) / 1000)) };
      }
      sql.exec("INSERT INTO write_calls (at) VALUES (?)", now);
      return { ok: true, remaining: WRITE_LIMIT - used - 1 };
    });
  }

  // Step 16: the same sliding window for reads and searches, each counted
  // separately: at most LIMITS[kind] calls in the last WRITE_WINDOW_MS.
  async takeToken(kind: LimitedKind, now: number = Date.now()): Promise<WriteToken> {
    const limit = LIMITS[kind];
    return this.ctx.storage.transactionSync((): WriteToken => {
      const sql = this.ctx.storage.sql;
      sql.exec("DELETE FROM limited_calls WHERE kind = ? AND at <= ?", kind, now - WRITE_WINDOW_MS);
      const { used, oldest } = sql
        .exec<{ used: number; oldest: number | null }>("SELECT count(*) AS used, min(at) AS oldest FROM limited_calls WHERE kind = ?", kind)
        .one();
      if (used >= limit) {
        return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(((oldest ?? now) + WRITE_WINDOW_MS - now) / 1000)) };
      }
      sql.exec("INSERT INTO limited_calls (kind, at) VALUES (?, ?)", kind, now);
      return { ok: true, remaining: limit - used - 1 };
    });
  }

  // ---- Step 15: webhook subscriptions ----------------------------------------
  //
  // The rules of this class still hold: no fetch() here. The Worker checks
  // the URL and sends the verification challenge and every delivery; this
  // object only remembers.

  // Adds a subscription, or refreshes the same one (same URL, event and
  // arguments): a new expiry and secret, the same ID. A URL this user has
  // already verified stays verified (the extension lets the check be cached
  // per principal and URL), so a refresh doesn't send a new challenge.
  async saveWebhook(
    input: { id: string; eventName: string; url: string; arguments: string; secret: string; expiresAt: number },
    now: number = Date.now(),
  ): Promise<{ ok: true; verified: boolean } | { ok: false; problem: string }> {
    return this.ctx.storage.transactionSync(() => {
      const sql = this.ctx.storage.sql;
      sql.exec("DELETE FROM webhook_subscriptions WHERE expires_at <= ?", now);
      const exists = sql.exec("SELECT 1 FROM webhook_subscriptions WHERE id = ?", input.id).toArray().length > 0;
      if (!exists) {
        const { active } = sql.exec<{ active: number }>("SELECT count(*) AS active FROM webhook_subscriptions").one();
        if (active >= MAX_WEBHOOKS) {
          return { ok: false as const, problem: `You already have ${MAX_WEBHOOKS} webhook subscriptions; unsubscribe one first.` };
        }
      }
      const verified = sql
        .exec<{ at: number | null }>("SELECT max(verified_at) AS at FROM webhook_subscriptions WHERE url = ?", input.url)
        .one().at;
      sql.exec(
        `INSERT INTO webhook_subscriptions (id, event_name, url, arguments, secret, expires_at, verified_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET secret = excluded.secret, expires_at = excluded.expires_at`,
        input.id,
        input.eventName,
        input.url,
        input.arguments,
        input.secret,
        input.expiresAt,
        verified,
        now,
      );
      return { ok: true as const, verified: verified !== null };
    });
  }

  async markWebhookVerified(id: string, now: number = Date.now()): Promise<void> {
    this.ctx.storage.sql.exec("UPDATE webhook_subscriptions SET verified_at = ? WHERE id = ?", now, id);
  }

  // Removes a subscription. Returns whether there was one.
  async removeWebhook(id: string): Promise<boolean> {
    const before = this.ctx.storage.sql.exec("SELECT 1 FROM webhook_subscriptions WHERE id = ?", id).toArray().length;
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM webhook_subscriptions WHERE id = ?", id);
      this.ctx.storage.sql.exec("DELETE FROM webhook_deliveries WHERE subscription_id = ?", id);
    });
    return before > 0;
  }

  // Step 16: drops every subscription this user has, secrets and delivery log
  // included, when they may no longer have any (removed from the company, or
  // no longer an admin). Returns how many there were.
  async removeAllWebhooks(): Promise<number> {
    const { n } = this.ctx.storage.sql.exec<{ n: number }>("SELECT count(*) AS n FROM webhook_subscriptions").one();
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM webhook_subscriptions");
      this.ctx.storage.sql.exec("DELETE FROM webhook_deliveries");
    });
    return n;
  }

  // The verified, unexpired subscriptions to one event, for the queue consumer.
  // Expired ones are deleted on the way.
  async webhooksFor(eventName: string, now: number = Date.now()): Promise<{ id: string; url: string; secret: string }[]> {
    this.ctx.storage.sql.exec("DELETE FROM webhook_subscriptions WHERE expires_at <= ?", now);
    return this.ctx.storage.sql
      .exec<{ id: string; url: string; secret: string }>(
        "SELECT id, url, secret FROM webhook_subscriptions WHERE event_name = ? AND verified_at IS NOT NULL ORDER BY id",
        eventName,
      )
      .toArray()
      .map(({ id, url, secret }) => ({ id, url, secret }));
  }

  async wasDelivered(subscriptionId: string, eventId: string): Promise<boolean> {
    return (
      this.ctx.storage.sql
        .exec("SELECT 1 FROM webhook_deliveries WHERE subscription_id = ? AND event_id = ?", subscriptionId, eventId)
        .toArray().length > 0
    );
  }

  // Records a delivery. Entries older than DELIVERY_LOG_MS go: by then the
  // queue has long stopped retrying that event.
  async markDelivered(subscriptionId: string, eventId: string, now: number = Date.now()): Promise<void> {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM webhook_deliveries WHERE delivered_at <= ?", now - DELIVERY_LOG_MS);
      this.ctx.storage.sql.exec(
        "INSERT OR IGNORE INTO webhook_deliveries (subscription_id, event_id, delivered_at) VALUES (?, ?, ?)",
        subscriptionId,
        eventId,
        now,
      );
    });
  }

  private clear(): void {
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec("DELETE FROM draft_lines");
      this.ctx.storage.sql.exec(
        "UPDATE draft SET customer = NULL, order_date = NULL, version = version + 1, updated_at = NULL WHERE id = 1",
      );
    });
  }

  private readLines(): DraftLine[] {
    // toArray() reads everything now, before any await could let another
    // request change the table under an open cursor.
    return this.ctx.storage.sql
      .exec<{ product: string; quantity: number }>("SELECT product, quantity FROM draft_lines ORDER BY product COLLATE NOCASE")
      .toArray()
      .map(({ product, quantity }) => ({ product, quantity }));
  }

  private readDraft(): Draft {
    const row = this.ctx.storage.sql
      .exec<{ customer: string | null; order_date: string | null; version: number; updated_at: number | null }>(
        "SELECT customer, order_date, version, updated_at FROM draft WHERE id = 1",
      )
      .one();
    return {
      customer: row.customer,
      orderDate: row.order_date,
      items: this.readLines(),
      version: row.version,
      updatedAt: row.updated_at,
    };
  }
}

// The first name that appears twice, ignoring capitals, or undefined.
function firstRepeated(names: string[]): string | undefined {
  const seen = new Set<string>();
  for (const name of names) {
    const key = name.toLowerCase();
    if (seen.has(key)) return name;
    seen.add(key);
  }
  return undefined;
}
