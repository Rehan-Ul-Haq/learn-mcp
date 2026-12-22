import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantContext } from "../tenant/context";
import { forTenant } from "../db/tenant";
import { databaseErrorResult } from "../sales/format";
import {
  COLUMNS_SQL,
  CONSTRAINTS_SQL,
  DESIGN_RULES,
  ON_DELETE,
  ROW_COUNTS_SQL,
  SCHEMA_TABLES,
  type SchemaTable,
  TABLES_SQL,
} from "../sales/schema";
import { needs } from "../auth/scopes";

// Shows how the sales data is organized: tables, columns, keys and rules,
// read live from Postgres's catalog, plus how many rows the caller's company
// has in each table. Takes no SQL and no company: the model can only choose
// which of the allowed tables to see.

const columnSchema = z.object({
  name: z.string(),
  type: z.string(),
  nullable: z.boolean(),
  generated: z.boolean().describe("True when Postgres generates the value (an identity column)."),
  description: z.string(),
});

const tableSchema = z.object({
  name: z.string(),
  description: z.string(),
  rowsInYourCompany: z.number().int(),
  columns: z.array(columnSchema),
  primaryKey: z.array(z.string()),
  uniqueKeys: z.array(z.array(z.string())),
  foreignKeys: z.array(
    z.object({
      columns: z.array(z.string()),
      referencesTable: z.string(),
      referencesColumns: z.array(z.string()),
      onDelete: z.string().describe("What deleting the referenced row does to this row."),
    }),
  ),
  checks: z.array(z.string()).describe("CHECK rules, as Postgres prints them."),
});

type Table = z.infer<typeof tableSchema>;

export function registerDescribeSchema(server: McpServer, ctx: TenantContext): void {
  server.registerTool(
    "describe_schema",
    {
      // Step 16: the token must carry sales:read (src/auth/scopes.ts).
      scopeChallenge: needs.read,
      title: "Describe the sales database",
      description:
        "Describe how the company's sales data is organized: each table's purpose, columns and types, primary key, " +
        "UNIQUE rules, foreign keys (what points at what) and CHECK rules, plus how many rows the user's company has in " +
        "each table and the design rules behind them. The five normalized tables are customers, categories, products, " +
        "orders and order_items; staging.flat_sales is the original spreadsheet, kept for comparison. " +
        "Use this when the user asks how the data is structured, what a table or column means, how tables relate, " +
        "why the design looks the way it does (normal forms, keys, why org_id is in every key), or before explaining " +
        "a business answer's source. It describes structure only; for figures use answer_business_question, and to " +
        "contrast the spreadsheet with the normalized design use compare_designs.",
      // strictObject: any argument not listed here (an SQL string, a company)
      // is refused, not silently dropped.
      inputSchema: z.strictObject({
        table: z
          .enum(SCHEMA_TABLES)
          .optional()
          .describe("Describe just this table. Omit it to describe all six."),
      }),
      outputSchema: z.object({
        tables: z.array(tableSchema),
        designRules: z.array(z.string()),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ table }) => {
      const wanted: readonly SchemaTable[] = table ? [table] : SCHEMA_TABLES;
      try {
        const tables = await forTenant(ctx, async (db) => {
          // The table list is our own allow-list, passed as a parameter all
          // the same: no name is ever pasted into SQL text.
          const described = await db.query<{ table_name: string; description: string }>(TABLES_SQL, [wanted]);
          const columns = await db.query<z.infer<typeof columnSchema> & { table_name: string }>(COLUMNS_SQL, [wanted]);
          const constraints = await db.query<{
            table_name: string;
            kind: string;
            columns: string[];
            ref_table: string | null;
            ref_columns: string[];
            on_delete: string;
            definition: string;
          }>(CONSTRAINTS_SQL, [wanted]);
          // Row counts are the only company data here: counted for the
          // caller's company only.
          const counts = await db.query<Record<SchemaTable, number>>(ROW_COUNTS_SQL, [ctx.orgId]);

          const byName = new Map<string, Table>();
          for (const name of wanted) {
            const found = described.rows.find((r) => r.table_name === name);
            if (!found) continue; // not created yet on this branch
            byName.set(name, {
              name,
              description: found.description,
              rowsInYourCompany: counts.rows[0][name],
              columns: [],
              primaryKey: [],
              uniqueKeys: [],
              foreignKeys: [],
              checks: [],
            });
          }
          for (const { table_name, ...column } of columns.rows) byName.get(table_name)?.columns.push(column);
          for (const c of constraints.rows) {
            const t = byName.get(c.table_name);
            if (!t) continue;
            if (c.kind === "p") t.primaryKey = c.columns;
            else if (c.kind === "u") t.uniqueKeys.push(c.columns);
            else if (c.kind === "c") t.checks.push(c.definition);
            else if (c.kind === "f" && c.ref_table) {
              t.foreignKeys.push({
                columns: c.columns,
                referencesTable: c.ref_table,
                referencesColumns: c.ref_columns,
                onDelete: ON_DELETE[c.on_delete] ?? c.on_delete,
              });
            }
          }
          return [...byName.values()];
        });

        if (tables.length === 0) {
          return {
            isError: true,
            content: [{ type: "text", text: "The sales tables don't exist on this database yet. Run the migrations first." }],
          };
        }

        const structuredContent = { tables, designRules: DESIGN_RULES };
        return { content: [{ type: "text", text: summarize(tables) }], structuredContent };
      } catch (error) {
        return databaseErrorResult(error);
      }
    },
  );
}

// A short text version for clients that show only text.
function summarize(tables: Table[]): string {
  const list = (columns: string[]) => `(${columns.join(", ")})`;
  const lines = tables.map((t) => {
    const parts = [
      `**${t.name}**: ${t.description} Your company has ${t.rowsInYourCompany} row(s).`,
      `  Columns: ${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? " (optional)" : ""}`).join(", ")}`,
    ];
    if (t.primaryKey.length) parts.push(`  Primary key: ${list(t.primaryKey)}`);
    if (t.uniqueKeys.length) parts.push(`  Unique: ${t.uniqueKeys.map(list).join(", ")}`);
    for (const fk of t.foreignKeys) {
      parts.push(`  Foreign key: ${list(fk.columns)} → ${fk.referencesTable} ${list(fk.referencesColumns)}`);
    }
    return parts.join("\n");
  });
  return [...lines, "", "Design rules:", ...DESIGN_RULES.map((r) => `- ${r}`)].join("\n");
}
