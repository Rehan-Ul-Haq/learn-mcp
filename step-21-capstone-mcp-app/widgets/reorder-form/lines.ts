import { MAX_ORDER_LINES, MAX_ORDER_UNITS, type ReorderFormOutput, type ReorderProduct } from "../../src/widgets/contracts";

// What is typed in the reorder form, and what still stops it from being saved.
// Apart from the component, so it can be tested without a browser
// (test/widget-logic.test.ts). These checks only help the user: the tool behind
// Save checks everything again.

export interface Line {
  code: string;
  quantity: string; // as typed
}

export const startingLines = (form: ReorderFormOutput): Line[] => form.lines.map(({ code, quantity }) => ({ code, quantity: String(quantity) }));

const valid = (quantity: string) => /^\d+$/.test(quantity.trim()) && Number(quantity) >= 1 && Number(quantity) <= MAX_ORDER_UNITS;

export function problemsWith(lines: Line[], products: ReorderProduct[]): string[] {
  if (lines.length === 0) return ["add a product"];
  const problems: string[] = [];
  const wrong = lines.filter((line) => !valid(line.quantity));
  if (wrong.length > 0) problems.push(`give a whole quantity from 1 to ${MAX_ORDER_UNITS.toLocaleString("en-US")} for ${wrong.map((l) => l.code).join(", ")}`);
  const short = lines.flatMap((line) => {
    const product = products.find((p) => p.code === line.code);
    return product && valid(line.quantity) && Number(line.quantity) < product.min_order ? [`${product.min_order} of ${line.code}`] : [];
  });
  if (short.length > 0) problems.push(`order at least ${short.join(", ")}, the supplier's minimum`);
  if (lines.length > MAX_ORDER_LINES) problems.push(`keep to ${MAX_ORDER_LINES} products in one order`);
  return problems;
}

// In cents, so a long list doesn't gather rounding errors.
export function totalOf(lines: Line[], products: ReorderProduct[]): number {
  const cents = lines.reduce((sum, line) => {
    const product = products.find((p) => p.code === line.code);
    return product && valid(line.quantity) ? sum + Math.round(product.unit_cost * 100) * Number(line.quantity) : sum;
  }, 0);
  return cents / 100;
}
