// Embedding from your computer, for the scripts (embed.ts, eval-retrieval.ts):
// the test embedder, or bge-m3 through Workers AI's REST API with your token.
//
// The Worker doesn't use this: it reaches Workers AI through its AI binding
// (src/search/embed.ts). Both give the same numbers for the same text,
// because they call the same model.
//
// The token comes from .dev.vars.ai (git-ignored):
//   WORKERS_AI_ACCOUNT_ID=<your Cloudflare account ID>
//   WORKERS_AI_API_TOKEN=<a token with Workers AI permission>
// These names don't start with CLOUDFLARE_, so cf never picks them up for
// deploys. The token is never printed.

import { BGE_M3, checkVectors, type EmbeddingsMode, TEST_EMBEDDER, testEmbed } from "../src/search/vectors.ts";

const BATCH = 32; // texts per call to Workers AI

export async function embedTexts(texts: string[], mode: EmbeddingsMode): Promise<{ model: string; vectors: number[][] }> {
  if (mode === "test") return { model: TEST_EMBEDDER, vectors: checkVectors(testEmbed(texts), texts.length, TEST_EMBEDDER) };

  const account = process.env.WORKERS_AI_ACCOUNT_ID?.trim();
  const token = process.env.WORKERS_AI_API_TOKEN?.trim();
  if (!account || !token) {
    throw new Error(
      "WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN are not set. Put them in .dev.vars.ai (see .dev.vars.example), " +
        "or use the test embedder instead.",
    );
  }
  const vectors: number[][] = [];
  for (let start = 0; start < texts.length; start += BATCH) {
    const batch = texts.slice(start, start + BATCH);
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/ai/run/${BGE_M3}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: batch }),
    });
    const body = (await response.json().catch(() => null)) as {
      success?: boolean;
      result?: { data?: unknown };
      errors?: { message?: string }[];
    } | null;
    if (!response.ok || !body?.success) {
      // Cloudflare's own reasons (a token without Workers AI permission, a
      // wrong account ID, the free allowance used up). They never include the token.
      const reasons = body?.errors?.map((e) => e.message).filter(Boolean).join("; ") || "no reason given";
      throw new Error(`Workers AI refused the request (HTTP ${response.status}): ${reasons}`);
    }
    vectors.push(...checkVectors(body.result?.data, batch.length, BGE_M3));
  }
  return { model: BGE_M3, vectors };
}
