// Reading an order CSV, packing it into queue messages, and the per-order
// checks the queue consumer runs before saving. No Neon and no queue: these
// are pure functions, so every edge case is cheap to try here, and the
// slower tests (test/import-consumer.test.ts, test/bulk-import.test.ts) only
// need a few rows each.

import { describe, expect, it } from "vitest";
import { checkOrder, checkOrderProblem, EARLIEST_IMPORT_DATE } from "../src/imports/consumer";
import { packOrders, parseOrderCsv, readCsv } from "../src/imports/csv";
import {
  type ImportOrder,
  MAX_CSV_LENGTH,
  MAX_IMPORT_ROWS,
  orderImportMessageSchema,
  ROWS_PER_MESSAGE,
} from "../src/imports/messages";
import { MAX_LINES, MAX_QUANTITY } from "../src/sales/create-order";
import { addDays, TIME_ZONE, todayIn } from "../src/sales/place-order";

const HEADER = "order_ref,order_date,customer,product,quantity";
const csv = (...rows: string[]) => [HEADER, ...rows].join("\n");

// Parses, and fails the test with the message if the CSV was refused.
function parsed(text: string) {
  const result = parseOrderCsv(text);
  if (!result.ok) throw new Error(result.message);
  return result;
}
function refused(text: string): string {
  const result = parseOrderCsv(text);
  if (result.ok) throw new Error("The CSV was accepted");
  return result.message;
}

describe("readCsv", () => {
  it("splits plain rows on commas and line ends", () => {
    expect(readCsv("a,b,c\n1,2,3")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("keeps commas, line breaks and doubled quotes inside a quoted field", () => {
    expect(readCsv('ref,"Tea, green","line one\nline two","say ""hi"""')).toEqual([
      ["ref", "Tea, green", "line one\nline two", 'say "hi"'],
    ]);
  });

  it("reads Windows line ends (CRLF) the same as \\n, with no stray \\r", () => {
    expect(readCsv("a,b\r\n1,2\r\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("skips blank lines, including a trailing one, but keeps empty fields", () => {
    expect(readCsv("a,b\n\n1,\n   \n,2\n")).toEqual([
      ["a", "b"],
      ["1", ""],
      ["", "2"],
    ]);
  });

  it("reports a quoted field that is never closed", () => {
    expect(readCsv('a,b\n1,"never closed\n2,3')).toEqual({ error: expect.stringContaining("never closed") });
  });
});

describe("parseOrderCsv", () => {
  it("groups rows with the same order_ref into one order, keeping row numbers as a spreadsheet shows them", () => {
    const result = parsed(
      csv(
        "A-1,2025-03-02,ali@shop.pk,Green Tea,12",
        "B-7,2025-03-03,Bano Store,Rusk,1",
        "A-1,2025-03-02,ali@shop.pk,Rusk,4", // A-1 again, after another order
      ),
    );
    expect(result.rows).toBe(3);
    expect(result.orders).toEqual([
      {
        orderRef: "A-1",
        rows: [
          { rowNo: 2, orderDate: "2025-03-02", customer: "ali@shop.pk", product: "Green Tea", quantity: "12" },
          { rowNo: 4, orderDate: "2025-03-02", customer: "ali@shop.pk", product: "Rusk", quantity: "4" },
        ],
      },
      { orderRef: "B-7", rows: [{ rowNo: 3, orderDate: "2025-03-03", customer: "Bano Store", product: "Rusk", quantity: "1" }] },
    ]);
  });

  it("accepts the header in any capitals and with spaces around names, and trims the fields", () => {
    const result = parsed(" Order_Ref , ORDER_DATE,customer ,Product,QUANTITY\n A-1 , 2025-03-02 , Ali , Tea , 2 ");
    expect(result.orders[0]).toEqual({
      orderRef: "A-1",
      rows: [{ rowNo: 2, orderDate: "2025-03-02", customer: "Ali", product: "Tea", quantity: "2" }],
    });
  });

  it("ignores the byte order mark a spreadsheet puts at the start", () => {
    expect(parsed(`\uFEFF${csv("A-1,2025-03-02,Ali,Tea,2")}`).rows).toBe(1);
  });

  it("refuses a missing, reordered or extra header column", () => {
    for (const header of ["A-1,2025-03-02,Ali,Tea,2", "order_date,order_ref,customer,product,quantity", `${HEADER},price`]) {
      expect(refused(`${header}\nA-1,2025-03-02,Ali,Tea,2`)).toContain(`header: ${HEADER}`);
    }
  });

  it("refuses an empty CSV and a header with no order lines", () => {
    expect(refused("")).toContain("header");
    expect(refused(`${HEADER}\n\n`)).toContain("no order lines");
  });

  it(`refuses more than ${MAX_IMPORT_ROWS} order lines, and accepts exactly ${MAX_IMPORT_ROWS}`, () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `R-${i},2025-03-02,Ali,Tea,1`);
    expect(parsed(csv(...lines(MAX_IMPORT_ROWS))).rows).toBe(MAX_IMPORT_ROWS);
    expect(refused(csv(...lines(MAX_IMPORT_ROWS + 1)))).toContain(`${MAX_IMPORT_ROWS + 1} order lines`);
  });

  it("refuses a CSV longer than the limit before reading it", () => {
    expect(refused(`${HEADER}\n${"x".repeat(MAX_CSV_LENGTH)}`)).toContain(`limit is ${MAX_CSV_LENGTH}`);
  });

  it("names the rows with the wrong number of columns, counting the header as row 1", () => {
    const message = refused(csv("A-1,2025-03-02,Ali,Tea,2", "A-2,2025-03-02,Ali,Tea", "A-3,2025-03-02,Ali,Tea,2,extra"));
    expect(message).toContain("row 3 has 4 columns instead of 5");
    expect(message).toContain("row 4 has 6 columns instead of 5");
    expect(message).not.toContain("row 2");
  });

  it("names a row with an empty order_ref", () => {
    expect(refused(csv("A-1,2025-03-02,Ali,Tea,2", "  ,2025-03-02,Ali,Tea,2"))).toContain("row 3 needs an order_ref");
  });

  it("names a field that is far too long to be an order line", () => {
    expect(refused(csv(`A-1,2025-03-02,${"x".repeat(301)},Tea,2`))).toContain("row 2 has a field longer than 300");
  });

  it(`refuses an order with more than ${MAX_LINES} lines, naming its first row; ${MAX_LINES} is fine`, () => {
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `BIG,2025-03-02,Ali,Product ${i},1`);
    expect(parsed(csv(...lines(MAX_LINES))).orders).toHaveLength(1);
    expect(refused(csv("A-1,2025-03-02,Ali,Tea,2", ...lines(MAX_LINES + 1)))).toContain(
      `row 3 starts order BIG, which has ${MAX_LINES + 1} lines`,
    );
  });

  it("names only the first five problem rows, and says how many more there are", () => {
    const bad = Array.from({ length: 8 }, () => "A-1,too,few");
    const message = refused(csv(...bad));
    expect(message).toContain("row 6 has 3 columns");
    expect(message).not.toContain("row 7 ");
    expect(message).toContain("(and 3 more rows)");
  });
});

describe("packOrders", () => {
  const order = (ref: string, lines: number): ImportOrder => ({
    orderRef: ref,
    rows: Array.from({ length: lines }, (_, i) => ({ rowNo: 2 + i, orderDate: "2025-03-02", customer: "Ali", product: `P${i}`, quantity: "1" })),
  });

  it(`never splits an order between messages, and keeps every message at ${ROWS_PER_MESSAGE} rows or fewer`, () => {
    // 20 + 20 fills 40; the next 20 would make 60, so it starts a new message.
    const orders = [order("A", 20), order("B", 20), order("C", 20), order("D", 10), order("E", MAX_LINES), order("F", 1)];
    const batches = packOrders(orders);
    expect(batches.map((b) => b.map((o) => o.orderRef))).toEqual([["A", "B"], ["C", "D"], ["E", "F"]]);
    for (const batch of batches) expect(batch.reduce((n, o) => n + o.rows.length, 0)).toBeLessThanOrEqual(ROWS_PER_MESSAGE);
    // Every order comes out whole, exactly once.
    expect(batches.flat()).toEqual(orders);
  });

  it("packs exactly 50 rows into one message", () => {
    expect(packOrders([order("A", 25), order("B", 25)])).toHaveLength(1);
  });

  it("turns the largest CSV into messages the consumer's schema accepts", () => {
    const lines = Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `R-${Math.floor(i / 3)},2025-03-02,Ali,Product ${i % 3},1`);
    const { orders } = parsed(csv(...lines));
    const batches = packOrders(orders);
    expect(batches.length).toBeGreaterThanOrEqual(MAX_IMPORT_ROWS / ROWS_PER_MESSAGE);
    for (const [i, batch] of batches.entries()) {
      const message = {
        v: 1,
        tenant: { orgId: "org_a", userId: "user_a", requestId: "r" },
        importId: crypto.randomUUID(),
        planRank: 0,
        batchNo: i + 1,
        orders: batch,
      };
      expect(orderImportMessageSchema.safeParse(message).success).toBe(true);
      // Far below the 128 KB a queue message may hold.
      expect(JSON.stringify(message).length).toBeLessThan(128_000);
    }
  });
});

describe("checkOrder (the consumer's checks, per order)", () => {
  const today = todayIn(TIME_ZONE);
  const row = (rowNo: number, over: Partial<{ orderDate: string; customer: string; product: string; quantity: string }> = {}) => ({
    rowNo,
    orderDate: "2025-03-02",
    customer: "ali@shop.pk",
    product: `Product ${rowNo}`,
    quantity: "3",
    ...over,
  });
  const check = (...rows: ReturnType<typeof row>[]) => checkOrder({ orderRef: "A-1", rows });

  it("passes a good order, from the earliest allowed date up to today", () => {
    expect(check(row(2), row(3))).toBeNull();
    expect(check(row(2, { orderDate: EARLIEST_IMPORT_DATE }))).toBeNull();
    expect(check(row(2, { orderDate: today }))).toBeNull();
    expect(check(row(2, { quantity: String(MAX_QUANTITY) }))).toBeNull();
  });

  it("refuses a date in the future (tomorrow in Pakistan)", () => {
    const tomorrow = addDays(today, 1);
    expect(check(row(2, { orderDate: tomorrow }))).toBe(
      `Order A-1 not imported: row 2 has order_date ${tomorrow}, which is in the future (today is ${today}).`,
    );
  });

  it(`refuses a date before ${EARLIEST_IMPORT_DATE}, as a likely typo in the year`, () => {
    expect(check(row(2, { orderDate: "1999-12-31" }))).toContain("before 2000-01-01: check the year");
  });

  it("refuses a day that doesn't exist, and dates not written as YYYY-MM-DD", () => {
    for (const orderDate of ["2025-02-30", "2025-13-01", "02/03/2025", "2025-3-2", ""]) {
      expect(check(row(2, { orderDate })), orderDate).toContain(`has order_date "${orderDate}", which isn't a date`);
    }
  });

  it("refuses a quantity that isn't a whole number in range, naming the row", () => {
    for (const quantity of ["0", "-1", "1.5", "two", "", String(MAX_QUANTITY + 1)]) {
      expect(check(row(2), row(3, { quantity })), quantity).toContain(`row 3 has quantity "${quantity}"`);
    }
  });

  it("refuses an empty customer or product", () => {
    expect(check(row(2, { customer: "" }))).toContain("row 2 has no customer");
    expect(check(row(2, { product: "" }))).toContain("row 2 has no product");
  });

  it("refuses an order whose lines disagree on the date or the customer (capitals aside)", () => {
    expect(check(row(2), row(3, { orderDate: "2025-03-03" }))).toContain("row 3 has date 2025-03-03, but row 2 has 2025-03-02");
    expect(check(row(2), row(3, { customer: "ALI@SHOP.PK" }))).toBeNull();
    expect(check(row(2), row(3, { customer: "bano@shop.pk" }))).toContain("row 3 names a different customer than row 2");
  });

  it("gives each problem its kind, for get_import_status to count, with the same reason checkOrder gives", () => {
    const cases: [string, ReturnType<typeof row>[]][] = [
      ["bad_date", [row(2, { orderDate: "2025-02-30" })]],
      ["future_date", [row(2, { orderDate: addDays(today, 1) })]],
      ["too_old", [row(2, { orderDate: "1999-12-31" })]],
      ["missing_field", [row(2, { customer: "" })]],
      ["missing_field", [row(2, { product: "" })]],
      ["bad_quantity", [row(2, { quantity: "0" })]],
      ["mixed_order", [row(2), row(3, { orderDate: "2025-03-03" })]],
      ["mixed_order", [row(2), row(3, { customer: "bano@shop.pk" })]],
      ["repeated_product", [row(2, { product: "Tea" }), row(3, { product: "TEA" })]],
    ];
    for (const [kind, rows] of cases) {
      const order = { orderRef: "A-1", rows };
      expect(checkOrderProblem(order), kind).toEqual({ problem: kind, reason: checkOrder(order) });
    }
    expect(checkOrderProblem({ orderRef: "A-1", rows: [row(2)] })).toBeNull();
  });

  it("refuses the same product on two lines, capitals aside", () => {
    expect(check(row(2, { product: "Green Tea" }), row(3, { product: "green tea" }))).toContain(
      'product "green tea" appears on more than one line',
    );
  });
});
