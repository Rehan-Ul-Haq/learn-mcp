import { useEffect, useState } from "react";
import type { z } from "zod";
import { listStockOutput } from "../../src/widgets/contracts";
import { type Column, Table, TextField } from "../library";
import { setCurrency } from "../shared/format";
import { parseResult } from "../shared/result";
import { mount, Screen } from "../shared/Screen";
import { ErrorBox, Waiting } from "../shared/StateViews";
import { callTool, say, tellModel, useWidget } from "../shared/useWidget";
import { type Cursors, pageState } from "./pages";
import "../shared/styles.css";

// The stock table, shown with list_stock's result.
//
// The filters, the search and the page buttons call list_stock again, through
// the host. The server filters, counts and pages; the page only asks.

type Page = z.infer<typeof listStockOutput>;
type Show = "all" | "low" | "out";
interface Asked {
  show: Show;
  search: string;
  supplier?: string; // only the model sets this one
  limit?: number;
}

// No supplier column: it would push the numbers off a narrow chat, and the reorder
// form sorts products by supplier.
const COLUMNS: Column[] = [
  { key: "code", label: "Code" },
  { key: "name", label: "Product", wrap: true },
  { key: "on_hand", label: "On hand", format: "count" },
  { key: "stock", label: "Stock" },
  { key: "on_order", label: "On order", format: "count" },
  { key: "reorder_point", label: "Reorder at", format: "count" },
  { key: "order_now", label: "Order now", format: "count" },
];
const STOCK_WORDS = { ok: "OK", low: "Low", out: "Out" } as const;

function askedFrom(input: Record<string, unknown> | null): Asked {
  const text = (key: string) => (typeof input?.[key] === "string" ? (input[key] as string) : undefined);
  const show = text("show");
  return {
    show: show === "low" || show === "out" ? show : "all",
    search: text("search") ?? "",
    supplier: text("supplier"),
    limit: typeof input?.limit === "number" ? input.limit : undefined,
  };
}

function StockTable() {
  const widget = useWidget("Stockroom stock table");
  const { app, input, result } = widget;
  const [view, setView] = useState<{ page: Page; asked: Asked; cursors: Cursors } | null>(null);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The model's own call: show its page.
  useEffect(() => {
    if (!result) return;
    const parsed = parseResult(listStockOutput, result);
    if (!parsed.ok) return setError(parsed.message);
    const asked = askedFrom(input);
    setCurrency(parsed.data.currency);
    setView({ page: parsed.data, asked, cursors: [typeof input?.cursor === "string" ? input.cursor : undefined] });
    setSearch(asked.search);
    setError(null);
  }, [result, input]);

  async function load(asked: Asked, cursors: Cursors) {
    if (!app || busy) return;
    setBusy(true);
    const { show, search: words, supplier, limit } = asked;
    const cursor = cursors.at(-1);
    const answer = await callTool(app, "list_stock", {
      show,
      ...(words ? { search: words } : {}),
      ...(supplier ? { supplier } : {}),
      ...(limit ? { limit } : {}),
      ...(cursor ? { cursor } : {}),
    });
    const parsed = parseResult(listStockOutput, answer);
    if (parsed.ok) {
      setView({ page: parsed.data, asked, cursors });
      setError(null);
      await tellModel(app, answer);
    } else {
      setError(parsed.message);
    }
    setBusy(false);
  }

  if (!view) return error ? <Screen><ErrorBox title="Couldn't load the stock">{error}</ErrorBox></Screen> : <Waiting widget={widget} />;
  const { page, asked, cursors } = view;
  const { counts } = page;
  const at = pageState(cursors, page.next_cursor);
  const find = () => void load({ ...asked, search: search.trim() }, [undefined]);
  // "Low" includes what has run out, as it does for the tool.
  const filters: [Show, string][] = [["all", `All (${counts.products})`], ["low", `Low (${counts.low + counts.out})`], ["out", `Out (${counts.out})`]];
  const narrowed = [asked.search && `matching “${asked.search}”`, asked.supplier && `from “${asked.supplier}”`].filter(Boolean).join(", ");

  return (
    <Screen title="Stock" sub={`${counts.low} low and ${counts.out} out, of ${counts.products} products`} busy={busy}>
      <div className="row controls" role="group" aria-label="Which products">
        {filters.map(([show, label]) => (
          <button key={show} type="button" aria-pressed={asked.show === show} disabled={busy} onClick={() => void load({ ...asked, show }, [undefined])}>
            {label}
          </button>
        ))}
      </div>
      <div className="row controls search">
        <TextField label="Find a product by code, name or category" value={search} onChange={setSearch} maxLength={100} onEnter={find} />
        <button type="button" disabled={busy} onClick={find}>
          Find
        </button>
      </div>
      {error && <ErrorBox title="Couldn't load the stock">{error}</ErrorBox>}
      <Table
        title={at.label}
        note={narrowed ? `Only products ${narrowed}.` : undefined}
        empty={!at.first ? "No more products." : counts.products === 0 ? "Your company has no products yet." : "No products match."}
        busy={busy}
        columns={COLUMNS}
        rows={page.products.map((p) => ({ ...p, name: `${p.name} (${p.unit})`, stock: STOCK_WORDS[p.state], order_now: p.suggested_quantity || null }))}
      />
      <nav className="row spread" aria-label="Pages of products">
        <span className="state" role="status" aria-live="polite">
          {busy ? "Loading…" : at.status}
        </span>
        <span className="row">
          <button type="button" disabled={busy || !at.back.to} onClick={() => at.back.to && void load(asked, at.back.to)}>
            {at.back.label}
          </button>
          <button type="button" disabled={busy || !at.next} onClick={() => at.next && void load(asked, at.next)}>
            Next page
          </button>
        </span>
      </nav>
      {app && counts.low + counts.out > 0 && <StartReorder onStart={() => say(app, "Open the reorder form.")} />}
    </Screen>
  );
}

// One screen can't open another, so this asks for it in the chat.
function StartReorder({ onStart }: { onStart: () => Promise<boolean> }) {
  const [refused, setRefused] = useState(false);
  return (
    <p className="row">
      <button type="button" className="primary" onClick={async () => setRefused(!(await onStart()))}>
        Reorder what is low
      </button>
      {refused && <span className="state">This app doesn't let a screen write in the chat. Type “Open the reorder form” instead.</span>}
    </p>
  );
}

mount(<StockTable />);
