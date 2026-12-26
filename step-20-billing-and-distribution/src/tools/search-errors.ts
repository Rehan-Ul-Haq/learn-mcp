import type { CallToolResult } from "@modelcontextprotocol/server";
import { EmbeddingError } from "../search/vectors";
import { withErrorType } from "../security/outcome";

// When the question can't be embedded (Workers AI down, the daily free
// allowance used up, a model that answered in the wrong shape), the search
// can't run. The model is told so plainly, so it doesn't fill the gap from
// memory. Logged without the question: it is the user's own text.
export function embeddingErrorResult(error: unknown, what: string): CallToolResult {
  if (!(error instanceof EmbeddingError)) throw error;
  console.error({ event: "search.embed_failed", what });
  const result: CallToolResult = {
    isError: true,
    content: [
      {
        type: "text",
        text:
          `The ${what} couldn't be searched right now. ${error.message}` +
          // A Workers AI failure already says to try again; the other
          // EmbeddingErrors (a model answering in the wrong shape) don't.
          (/try again/i.test(error.message) ? "" : " Try again in a moment.") +
          " Meanwhile, don't answer it from general knowledge.",
      },
    ],
  };
  return withErrorType(result, "workers_ai");
}
