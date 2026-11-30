import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Returns true if the runtime recognises the name as an IANA time zone.
function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false; // Intl throws a RangeError for an unknown zone
  }
}

export function registerGetTime(server: McpServer): void {
  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time, optionally in a specific time zone. " +
        "Use this whenever the user asks what time or date it is, here or in another city or region. " +
        "Pass an IANA time zone name such as 'Asia/Karachi' or 'America/New_York' " +
        "(convert a city or country to its IANA name yourself). Defaults to UTC. " +
        "Returns an ISO 8601 timestamp and a human-readable local time.",
      inputSchema: z.object({
        timezone: z
          .string()
          .trim()
          .min(1)
          .max(64)
          .optional()
          .describe("IANA time zone name, e.g. 'Europe/London' or 'Asia/Karachi'. Omit it for UTC."),
      }),
      outputSchema: z.object({
        timezone: z.string().describe("The IANA time zone used."),
        iso: z.string().describe("The current instant as an ISO 8601 timestamp in UTC."),
        local: z.string().describe("The current date and time in that zone, for people to read."),
      }),
      // Read-only and closed-world. Not idempotent in spirit (the answer changes
      // every second), but idempotentHint only applies to tools that write.
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ timezone = "UTC" }) => {
      // A bad zone is the model's mistake to fix, so return a clear,
      // recoverable error instead of throwing.
      if (!isValidTimeZone(timezone)) {
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone '${timezone}'. Use an IANA name such as 'Europe/London' or 'Asia/Karachi', or omit it for UTC.`,
            },
          ],
        };
      }

      const now = new Date();
      const local = new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone,
        dateStyle: "full",
        timeStyle: "long",
      }).format(now);
      const result = { timezone, iso: now.toISOString(), local };

      return {
        content: [{ type: "text", text: `It is ${local} (${timezone}).` }],
        structuredContent: result,
      };
    },
  );
}
