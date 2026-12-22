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
      output = await ai.run(BGE_M3, { text: batch });
    } catch (error) {
      // Workers AI's own message can say why (the daily free allowance used
      // up, say), and it never contains the texts, so it is kept.
      throw new EmbeddingError(`Workers AI couldn't embed the text: ${error instanceof Error ? error.message : String(error)}`);
    }
    // { shape: [n, 1024], data: [[...], ...] } for an array of texts.
    const data = (output as { data?: unknown } | null)?.data;
    vectors.push(...checkVectors(data, batch.length, BGE_M3));
  }
  return { model: BGE_M3, vectors };
}
