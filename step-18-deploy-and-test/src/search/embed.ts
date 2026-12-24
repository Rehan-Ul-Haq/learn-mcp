// embed(): text in, embeddings out, inside the Worker.
//
// It calls bge-m3 through the Worker's AI binding (cloudflare.config.ts), or
// the test embedder when EMBEDDINGS is "test" (the tests set that, so they
// need no network and no Cloudflare login).
//
// A search must embed the user's question with the same model that embedded
// the passages, so embed() always says which model it used, and the caller
// keeps that name with the numbers.

import { env } from "cloudflare:workers";
import {
  BGE_M3,
  checkVectors,
  EmbeddingError,
  type EmbeddingsMode,
  embeddingsMode,
  TEST_EMBEDDER,
  testEmbed,
} from "./vectors";
import { errorForLog } from "../security/log";
import { withSpan } from "../observability/spans";

export interface Embeddings {
  model: string;
  vectors: number[][];
}

// Texts per call to Workers AI. Cloudflare doesn't publish a limit for
// bge-m3; one policy document is far below this.
const BATCH = 32;

// The binding and the mode come from the Worker's env. Tests pass their own,
// to check what happens when the model misbehaves.
export interface EmbedOptions {
  ai?: Pick<Ai, "run">;
  mode?: EmbeddingsMode;
}

export async function embed(texts: string[], options: EmbedOptions = {}): Promise<Embeddings> {
  if (texts.length === 0) return { model: options.mode === "test" ? TEST_EMBEDDER : BGE_M3, vectors: [] };
  if (texts.some((text) => text.trim() === "")) throw new EmbeddingError("Can't embed an empty text.");

  const mode = options.mode ?? embeddingsMode(env.EMBEDDINGS);
  if (mode === "test") return { model: TEST_EMBEDDER, vectors: checkVectors(testEmbed(texts), texts.length, TEST_EMBEDDER) };

  const ai = options.ai ?? env.AI;
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += BATCH) {
    const batch = texts.slice(start, start + BATCH);
    let output: unknown;
    try {
      output = await withSpan("ai.embed", { "gen_ai.request.model": BGE_M3, "stockroom.texts": batch.length }, () => ai.run(BGE_M3, { text: batch }));
    } catch (error) {
      // Step 16 (SECURITY.md R9, R14): the model sees a fixed message, never
      // Workers AI's own text, which we don't control and which could quote
      // the request or our account. Its code (4006 is the daily free
      // allowance used up) is enough to look the cause up, and the log line
      // names the error without quoting it.
      const logged = errorForLog(error);
      console.error({ event: "search.workers_ai_failed", ...logged });
      const code = logged.code ?? leadingCode(error);
      throw new EmbeddingError(
        `Workers AI couldn't embed the text right now${code ? ` (error ${code})` : ""}. Try again in a moment.`,
      );
    }
    // { shape: [n, 1024], data: [[...], ...] } for an array of texts.
    const data = (output as { data?: unknown } | null)?.data;
    vectors.push(...checkVectors(data, batch.length, BGE_M3));
  }
  return { model: BGE_M3, vectors };
}

// Workers AI puts its error code at the start of the message ("4006: you have
// used up ..."). Only those digits are taken; the rest of the text is not.
function leadingCode(error: unknown): string | undefined {
  const message = error instanceof Error ? error.message : "";
  return /^(\d{3,5})\b/.exec(message)?.[1];
}
