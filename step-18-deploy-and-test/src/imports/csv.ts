// Reading an order CSV and packing it into queue messages, for
// bulk_import_orders. No database and no queue here, so all of it is tested
// without either (test/import-csv.test.ts).
//
// One CSV row is one order line:
//
//   order_ref,order_date,customer,product,quantity
//   A-1001,2025-03-02,ali@shop.pk,Green Tea,12
//   A-1001,2025-03-02,ali@shop.pk,Rusk,4
//
// Rows with the same order_ref become one order. This file only checks the
// CSV's SHAPE (header, columns, sizes): what's wrong with it is refused before
// anything is queued. Whether a date, customer or product is right is the
// queue consumer's job, row by row (src/imports/consumer.ts).

import { MAX_LINES } from "../sales/create-order";
import {
  CSV_COLUMNS,
  type ImportOrder,
  type ImportRow,
  MAX_CSV_LENGTH,
  MAX_FIELD_LENGTH,
  MAX_IMPORT_ROWS,
  MAX_ORDER_REF_LENGTH,
  ROWS_PER_MESSAGE,
} from "./messages";
import { HIDDEN_CHARACTERS_MESSAGE, hasHiddenCharacters } from "../security/untrusted";

export type ParsedImport = { ok: true; orders: ImportOrder[]; rows: number } | { ok: false; message: string };

// How many problem rows to name in one message, so the answer stays small.
const SHOW_ROWS = 5;

// Splits CSV text into rows of fields (RFC 4180): commas, double quotes
// around a field that holds a comma, quote or line break, "" for a quote
// inside one, and \n or \r\n line ends. Blank lines are skipped.
export function readCsv(text: string): string[][] | { error: string } {
  const rows: string[][] = [];
  let row: string[] = [];
  let fieldText = "";
  let quoted = false;
  let i = 0;
  const endRow = () => {
    row.push(fieldText);
    if (!(row.length === 1 && row[0].trim() === "")) rows.push(row);
    row = [];
    fieldText = "";
  };
  while (i < text.length) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        fieldText += '"';
        i += 2;
        continue;
      }
      if (c === '"') quoted = false;
      else fieldText += c;
      i += 1;
      continue;
    }
    if (c === '"' && fieldText.trim() === "") {
      quoted = true;
      fieldText = "";
    } else if (c === ",") {
      row.push(fieldText);
      fieldText = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i += 1;
      endRow();
    } else {
      fieldText += c;
    }
    i += 1;
  }
  if (quoted) return { error: "A quoted field is never closed: check for a missing double quote (\")." };
  if (fieldText !== "" || row.length > 0) endRow();
  return rows;
}

export function parseOrderCsv(text: string): ParsedImport {
  if (text.length > MAX_CSV_LENGTH) {
    return fail(`The CSV is ${text.length} characters; the limit is ${MAX_CSV_LENGTH}. Split it into smaller imports.`);
  }
  const read = readCsv(text.replace(/^\uFEFF/, "")); // a spreadsheet's byte order mark isn't data
  if ("error" in read) return fail(read.error);
  const [header, ...data] = read;
  const expected = CSV_COLUMNS.join(",");
  if (!header || header.map((h) => h.trim().toLowerCase()).join(",") !== expected) {
    return fail(`The first row must be exactly this header: ${expected}`);
  }
  if (data.length === 0) return fail("The CSV has a header but no order lines.");
  if (data.length > MAX_IMPORT_ROWS) {
    return fail(`The CSV has ${data.length} order lines; the limit is ${MAX_IMPORT_ROWS} per import. Split it into smaller imports.`);
  }

  // Shape problems, by spreadsheet row number (the header is row 1).
  const problems: { rowNo: number; problem: string }[] = [];
  const byRef = new Map<string, ImportRow[]>();
  data.forEach((fields, index) => {
    const rowNo = index + 2;
    if (fields.length !== CSV_COLUMNS.length) {
      problems.push({ rowNo, problem: `has ${fields.length} columns instead of ${CSV_COLUMNS.length}` });
      return;
    }
    if (fields.some((f) => f.length > MAX_FIELD_LENGTH)) {
      problems.push({ rowNo, problem: `has a field longer than ${MAX_FIELD_LENGTH} characters` });
      return;
    }
    // Step 16 (SECURITY.md R1): a CSV often comes from outside the company,
    // and hidden characters can hide instructions in a name. The whole file
    // is refused, naming where, so the person sees their file had them.
    const hidden = fields.findIndex((f) => hasHiddenCharacters(f));
    if (hidden !== -1) {
      problems.push({ rowNo, problem: `has a ${CSV_COLUMNS[hidden]} that ${HIDDEN_CHARACTERS_MESSAGE}` });
      return;
    }
    const [orderRef, orderDate, customer, product, quantity] = fields.map((f) => f.trim());
    if (orderRef === "" || orderRef.length > MAX_ORDER_REF_LENGTH) {
      problems.push({ rowNo, problem: `needs an order_ref of 1 to ${MAX_ORDER_REF_LENGTH} characters` });
      return;
    }
    byRef.set(orderRef, [...(byRef.get(orderRef) ?? []), { rowNo, orderDate, customer, product, quantity }]);
  });
  for (const [orderRef, rows] of byRef) {
    if (rows.length > MAX_LINES) {
      problems.push({ rowNo: rows[0].rowNo, problem: `starts order ${orderRef}, which has ${rows.length} lines (at most ${MAX_LINES})` });
    }
  }
  if (problems.length > 0) {
    problems.sort((a, b) => a.rowNo - b.rowNo);
    const shown = problems.slice(0, SHOW_ROWS).map((p) => `row ${p.rowNo} ${p.problem}`);
    const more = problems.length > SHOW_ROWS ? ` (and ${problems.length - SHOW_ROWS} more rows)` : "";
    return fail(`The CSV can't be read as order lines: ${shown.join("; ")}${more}. Fix these rows and send it again.`);
  }

  const orders = [...byRef].map(([orderRef, rows]) => ({ orderRef, rows }));
  return { ok: true, orders, rows: data.length };
}

// Packs whole orders into messages of at most ROWS_PER_MESSAGE rows, so an
// order is never split between two messages: it is saved whole or not at all.
// (An order has at most MAX_LINES rows, fewer than ROWS_PER_MESSAGE.)
export function packOrders(orders: ImportOrder[]): ImportOrder[][] {
  const batches: ImportOrder[][] = [];
  let current: ImportOrder[] = [];
  let rows = 0;
  for (const order of orders) {
    if (rows + order.rows.length > ROWS_PER_MESSAGE && current.length > 0) {
      batches.push(current);
      current = [];
      rows = 0;
    }
    current.push(order);
    rows += order.rows.length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

function fail(message: string): ParsedImport {
  return { ok: false, message };
}
