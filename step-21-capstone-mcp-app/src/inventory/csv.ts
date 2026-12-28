// Reading a list pasted from a spreadsheet, for import_list. No database here,
// so all of it is tested without one (test/csv.test.ts). Whether a product or
// supplier exists is import.ts's job.

import { z } from "zod";
import { HIDDEN_CHARACTERS_MESSAGE, hasHiddenCharacters } from "../security/untrusted";
import { done, MAX_UNITS, type Outcome, problem } from "./shared";

export const MAX_ROWS = 200;
export const MAX_CSV_LENGTH = 60_000;
// How many wrong rows one answer names. Enough to fix a list in one go, without
// filling the chat when a whole column is wrong.
const SHOW_ROWS = 20;

// ---- The three lists -------------------------------------------------------
// The limits are the database's own (db/migrations/0005), checked here first so
// the answer can name the row.

const text = (max: number) => z.string().min(1, "is empty").max(max, `is longer than ${max} characters`);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === "" ? null : v), schema.nullable());
const whole = (min: number, max: number) =>
  z
    .string()
    .regex(/^\d{1,9}$/, "must be a whole number, without commas or units")
    .transform(Number)
    .pipe(z.number().min(min, `must be at least ${min}`).max(max, `must be at most ${max}`));
const money = z
  .string()
  .regex(/^\d{1,10}(\.\d{1,2})?$/, "must be a plain amount such as 1250.50, without commas or a currency")
  .transform(Number);
const code = z
  .string()
  .toUpperCase()
  .regex(/^[A-Z0-9][A-Z0-9._/-]{0,39}$/, "must be 1 to 40 letters, digits, dots, dashes or slashes");

const SHAPES = {
  products: z
    .object({
      code,
      name: text(200),
      category: optional(text(100)),
      unit: text(20),
      reorder_point: whole(0, 1_000_000),
      target_level: whole(0, 1_000_000),
    })
    .refine((row) => row.target_level >= row.reorder_point, { path: ["target_level"], message: "is below the reorder point" }),
  supplier_prices: z.object({
    supplier: text(200),
    code,
    unit_cost: money,
    min_order: z.preprocess((v) => (v === "" ? "1" : v), whole(1, MAX_UNITS)),
    supplier_code: optional(text(60)),
  }),
  stock_count: z.object({ code, counted: whole(0, 1_000_000) }),
};
export type ListKind = keyof typeof SHAPES;
export const LIST_KINDS = Object.keys(SHAPES) as [ListKind, ...ListKind[]];
export type ListRow<K extends ListKind> = z.output<(typeof SHAPES)[K]> & { rowNo: number };

export const COLUMNS: Record<ListKind, readonly string[]> = {
  products: ["code", "name", "category", "unit", "reorder_point", "target_level"],
  supplier_prices: ["supplier", "code", "unit_cost", "min_order", "supplier_code"],
  stock_count: ["code", "counted"],
};

// ---- Reading one -----------------------------------------------------------

export interface BadRow {
  rowNo: number; // as the spreadsheet numbers it: the header is row 1
  problem: string;
}

// Every wrong row at once, so a list can be fixed in one go.
export function badRows(bad: BadRow[]): Outcome<never> {
  const sorted = [...bad].sort((a, b) => a.rowNo - b.rowNo);
  const shown = sorted.slice(0, SHOW_ROWS).map((row) => `- Row ${row.rowNo}: ${row.problem}`);
  const more = sorted.length > SHOW_ROWS ? `\n- and ${sorted.length - SHOW_ROWS} more` : "";
  return problem(`${sorted.length} row(s) in the list are wrong (the header is row 1):\n${shown.join("\n")}${more}\nCorrect these with the user, then send the whole list again.`);
}

export function readList<K extends ListKind>(kind: K, csv: string): Outcome<ListRow<K>[]> {
  const read = splitCsv(csv.replace(/^\uFEFF/, "")); // a spreadsheet's byte order mark isn't data
  if (!read.ok) return read;
  const [header, ...data] = read.value;
  const columns = COLUMNS[kind];
  const named = header?.map((name) => name.trim().toLowerCase()) ?? [];
  if (named.length !== columns.length || !columns.every((column) => named.includes(column))) {
    return problem(`The first row of a ${kind} list must name these columns, in any order: ${columns.join(",")}`);
  }
  if (data.length === 0) return problem("The list has a header but no rows.");
  if (data.length > MAX_ROWS) return problem(`The list has ${data.length} rows, and the most at once is ${MAX_ROWS}. Split it.`);

  const rows: ListRow<K>[] = [];
  const bad: BadRow[] = [];
  const seen = new Map<string, number>();
  data.forEach((cells, index) => {
    const rowNo = index + 2;
    if (cells.length !== named.length) {
      bad.push({ rowNo, problem: `has ${cells.length} columns instead of ${named.length}. A value that contains a comma needs double quotes around it` });
      return;
    }
    const hidden = cells.findIndex((cell) => hasHiddenCharacters(cell));
    if (hidden !== -1) {
      bad.push({ rowNo, problem: `${named[hidden]} ${HIDDEN_CHARACTERS_MESSAGE}` });
      return;
    }
    const parsed = SHAPES[kind].safeParse(Object.fromEntries(named.map((name, i) => [name, cells[i].trim()])));
    if (!parsed.success) {
      bad.push({ rowNo, problem: parsed.error.issues.map((issue) => `${issue.path.join(".")} ${issue.message}`).join("; ") });
      return;
    }
    // One row per product (or per supplier and product): with two, nobody could
    // say which one was meant.
    const row = parsed.data as { code: string; supplier?: string };
    const key = `${row.supplier?.toLowerCase() ?? ""}\n${row.code}`;
    const first = seen.get(key);
    if (first !== undefined) {
      bad.push({ rowNo, problem: `repeats ${row.code} from row ${first}` });
      return;
    }
    seen.set(key, rowNo);
    // TypeScript can't follow SHAPES[kind] back to K, but that is where it came from.
    rows.push({ ...parsed.data, rowNo } as unknown as ListRow<K>);
  });
  return bad.length > 0 ? badRows(bad) : done(rows);
}

// Splits CSV text into rows of cells (RFC 4180): commas, double quotes around a
// cell that holds a comma, quote or line break, "" for a quote inside one, and
// \n or \r\n line ends. Blank lines are skipped.
export function splitCsv(csv: string): Outcome<string[][]> {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const endRow = () => {
    row.push(cell);
    if (row.length > 1 || cell.trim() !== "") rows.push(row);
    row = [];
    cell = "";
  };
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (csv[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && csv[i + 1] === "\n") i++;
      endRow();
    } else cell += c;
  }
  if (quoted) return problem('A quoted value is never closed: look for a missing double quote (").');
  if (cell !== "" || row.length > 0) endRow();
  return done(rows);
}
