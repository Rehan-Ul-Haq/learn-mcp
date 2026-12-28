// Reading a list from a spreadsheet: what is accepted, and that every wrong row
// is named. No database.

import { describe, expect, it } from "vitest";
import { COLUMNS, MAX_ROWS, readList, splitCsv } from "../src/inventory/csv";

const problemOf = (result: ReturnType<typeof readList>) => (result.ok ? `accepted: ${JSON.stringify(result.value)}` : result.problem);
const products = (...rows: string[]) => [COLUMNS.products.join(","), ...rows].join("\n");

describe("splitCsv", () => {
  it("reads quotes, commas and line breaks inside quotes, Windows line ends and blank lines", () => {
    expect(splitCsv('a,"b, ""c""",d\r\n\r\n"two\nlines",,x\n')).toEqual({ ok: true, value: [["a", 'b, "c"', "d"], ["two\nlines", "", "x"]] });
  });
  it("refuses a quote that is never closed", () => {
    expect(splitCsv('a,"b')).toMatchObject({ ok: false });
  });
});

describe("readList", () => {
  it("reads rows as numbers and capitals, with the columns in any order", () => {
    const read = readList("products", "\uFEFFName,Code,unit,category,target_level,reorder_point\nDoor hinge, hng-075 ,piece,,150,40");
    expect(read).toEqual({ ok: true, value: [{ code: "HNG-075", name: "Door hinge", category: null, unit: "piece", reorder_point: 40, target_level: 150, rowNo: 2 }] });
    expect(readList("supplier_prices", `${COLUMNS.supplier_prices.join(",")}\nAcme,A-1,12.50,,`)).toMatchObject({ ok: true, value: [{ unit_cost: 12.5, min_order: 1, supplier_code: null }] });
  });

  it("names every wrong row by its spreadsheet number, and why", () => {
    const answer = problemOf(
      readList("products", products("OK-1,Fine,,piece,1,2", "OK-1,Again,,piece,1,2", "B 2,Bad code,,piece,1,2", 'C-3,Comma,,piece,"1,000",2000', "D-4,Below,,piece,10,5", "E-5,Short,,piece,1", "F-6,,,piece,1,2")),
    );
    for (const text of ["6 row(s)", "Row 3: repeats OK-1 from row 2", "Row 4: code must be", "Row 5: reorder_point must be a whole number", "Row 6: target_level is below", "Row 7: has 5 columns instead of 6", "Row 8: name is empty"]) {
      expect(answer).toContain(text);
    }
  });

  it.each(["-1", "2.5", "1e3", "ten", ""])("refuses a count of %j", (counted) => {
    expect(problemOf(readList("stock_count", `code,counted\nA-1,${counted}`))).toContain("Row 2: counted must be a whole number");
  });
  it.each(["PKR 5", "1,250.00", "-3", "1.999"])("refuses a price of %j", (cost) => {
    expect(problemOf(readList("supplier_prices", `${COLUMNS.supplier_prices.join(",")}\nAcme,A-1,"${cost}",1,`))).toContain("Row 2: unit_cost must be a plain amount");
  });

  it("refuses hidden characters, the wrong header, no rows, and too many", () => {
    expect(problemOf(readList("products", products("A-1,Hin\u202Ege,,piece,1,2")))).toContain("Row 2: name contains hidden characters");
    expect(problemOf(readList("stock_count", "code,count\nA-1,3"))).toContain("must name these columns");
    expect(problemOf(readList("stock_count", "code,counted\n"))).toContain("no rows");
    const many = (n: number) => ["code,counted", ...Array.from({ length: n }, (_, i) => `A-${i},1`)].join("\n");
    expect(readList("stock_count", many(MAX_ROWS)).ok).toBe(true);
    expect(problemOf(readList("stock_count", many(MAX_ROWS + 1)))).toContain("the most at once is 200");
  });

  it("names at most 20 rows and counts the rest", () => {
    const answer = problemOf(readList("stock_count", ["code,counted", ...Array.from({ length: 30 }, (_, i) => `A-${i},x`)].join("\n")));
    expect(answer).toContain("30 row(s)");
    expect(answer.match(/- Row /g)).toHaveLength(20);
    expect(answer).toContain("and 10 more");
  });
});
