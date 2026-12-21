// Embeddings: what they must look like, and the test embedder.
//
// Used by the Worker (src/search/embed.ts) and by the scripts on your
// computer (scripts/embed.ts), so it imports nothing.
//
// An embedding is a list of numbers a model makes from a text, so that texts
// with similar meaning get similar numbers (book lesson 19.13). Each model
// builds its own "map" of meaning: the numbers from two different models
// can't be compared, even when the lists are the same length. So every
// embedding is stored with the name of the model that made it, and a search
// only compares a question with passages from the same model.

// The real model: BAAI's bge-m3, run by Cloudflare Workers AI.
export const BGE_M3 = "@cf/baai/bge-m3";

// The stand-in for tests and CI: no network, no account, the same numbers
// every time. Not a model of meaning, only a fixed word list (below).
// Its name changes with its word list: the same text then gets different
// numbers, so rows stored with the old list must count as another model
// (v2: hyphenated words split, time words dropped, stationery split up,
// returns and refunds one idea, after the question set showed the gaps).
export const TEST_EMBEDDER = "test-lexicon-v2";

// bge-m3 makes 1,024 numbers per text, and the database columns are
// vector(1024). Cloudflare doesn't publish the length, so every embedding is
// checked against it (book field guide F4).
export const EMBEDDING_DIMENSIONS = 1024;

// How the server embeds text: EMBEDDINGS=test picks the test embedder;
// workers-ai, or nothing at all, picks bge-m3.
export type EmbeddingsMode = "workers-ai" | "test";

export function embeddingsMode(value: string | undefined): EmbeddingsMode {
  if (value === undefined || value === "" || value === "workers-ai") return "workers-ai";
  if (value === "test") return "test";
  throw new EmbeddingError(`EMBEDDINGS must be "workers-ai" or "test", not "${value}".`);
}

export class EmbeddingError extends Error {
  override name = "EmbeddingError";
}

// Fails loudly unless there is exactly one vector per text, each of 1,024
// real numbers and not all zero. A vector of the wrong length would be
// refused by the database anyway, but a wrong count would silently pair a
// rule with another rule's numbers, and a zero vector has no direction, so
// cosine distance can't be worked out for it.
export function checkVectors(vectors: unknown, expected: number, model: string): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    const got = Array.isArray(vectors) ? `${vectors.length} vectors` : "no vectors";
    throw new EmbeddingError(`${model} returned ${got} for ${expected} text(s).`);
  }
  vectors.forEach((vector: unknown, i) => {
    if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
      const length = Array.isArray(vector) ? vector.length : "no";
      throw new EmbeddingError(
        `${model} returned ${length} numbers for text ${i + 1}, not ${EMBEDDING_DIMENSIONS}. ` +
          "The model or its output has changed: nothing was stored.",
      );
    }
    if (!vector.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new EmbeddingError(`${model} returned something other than numbers for text ${i + 1}.`);
    }
    if (vector.every((n) => n === 0)) throw new EmbeddingError(`${model} returned all zeros for text ${i + 1}.`);
  });
  return vectors as number[][];
}

// The text form Postgres reads into a vector column: [0.1,-0.2,...]
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

// ---------------------------------------------------------------------------
// The test embedder (book field guide F4 calls its own "test-lexicon-v1").
//
// It turns words into numbers with a short fixed word list, so that words a
// person might use for the same thing ("PO" and "purchase order", "refund"
// and "money back") land on the same number. Every other word adds a smaller
// number of its own, so texts that share words are close too. Then the list
// is scaled to length 1, as bge-m3's are.
//
// It proves the wiring (splitting, storing, searching, citing, abstaining)
// without a network. It doesn't prove the search is any good: only the real
// model, measured with the question set, does that.
// ---------------------------------------------------------------------------

// Each group is one idea. A word ending in * matches any word that starts
// with it ("approv*" matches approve, approved, approval); any other word
// must match exactly (so "off" doesn't match "office"). Phrases of several
// words are matched before single words.
const IDEAS: string[][] = [
  ["discount*", "off", "reduction", "reductions", "cheaper", "concession*", "markdown*", "rebate*", "price cut"],
  ["new", "first", "first time", "newcomer*", "new customer", "new shop", "new client"],
  ["repeat", "regular*", "existing", "loyal*", "returning customer", "old customer"],
  ["approv*", "permission", "authori*", "sign off", "manager*", "director*", "supervisor*", "boss"],
  // Sending goods back and getting money back: one idea to a customer.
  ["return", "returns", "returned", "returning", "send back", "sent back", "take back", "taken back", "exchang*",
    "refund*", "money back", "reimburs*", "credited", "repay*"],
  ["opened", "open", "unsealed", "used", "broken seal"],
  ["unopened", "sealed", "unused", "original packaging", "original packing"],
  ["damag*", "broke", "broken", "defect*", "faulty", "fault", "spoil*", "expir*", "rotten", "leak*", "not working",
    "stopped working", "stops working", "stop working"],
  ["credit", "credits", "pay later", "on account", "payment terms", "credit terms", "udhaar"],
  ["overdue", "late", "unpaid", "outstanding", "arrears", "behind on"],
  // "Two months late" and "60 days overdue": the same length of time.
  ["two months", "60 days", "sixty days"],
  ["cash", "cod", "cash on delivery", "advance", "upfront", "up front", "prepay*", "in advance"],
  ["limit*", "maximum", "max", "cap", "most", "up to", "ceiling", "highest", "biggest"],
  ["bulk", "large", "big", "wholesale", "quantit*", "lot of"],
  ["price*", "pricing", "list price", "cost*", "rate", "rates"],
  ["invoice*", "receipt*", "bill", "bills", "proof of purchase"],
  ["deliver*", "transit", "shipping", "shipment*", "courier*", "dispatch*"],
  ["deadline", "how long", "how soon", "due"],
  ["food*", "grocer*", "spice*", "rice", "sugar", "oil", "ghee", "edible", "perishab*", "daal", "tea", "juice"],
  ["stationery", "office supplies"],
  ["paper*", "ream*", "sheet*", "a4"],
  ["pen", "pens", "marker*", "whiteboard*"],
  ["stapler*", "office tool", "office tools"],
  ["file", "files", "folder*"],
  ["school*", "college*", "universit*", "government", "institution*", "public sector"],
  ["customer*", "client*", "buyer*", "shop", "shops", "store", "stores", "retailer*"],
  ["order", "orders", "ordered", "purchase*", "po", "pos", "purchase order"],
  ["combin*", "stack*", "together", "on top", "both", "double"],
  ["replac*", "warrant*", "guarante*", "repair*", "swap*"],
  ["custom*", "printed", "print*", "personali*", "branded", "logo"],
  ["fee", "fees", "penalt*", "interest", "surcharge*", "charge", "charges", "fine"],
  ["hold", "suspend*", "block*", "stop", "stopped", "freeze", "frozen", "cannot place", "not allowed"],
  ["check", "checks", "checked", "verif*", "vetting", "credit check", "background"],
  ["pay", "paid", "payment*", "settle*"],
  ["bank", "bank transfer", "transfer", "cheque*", "check payment"],
];
// Common words that say nothing about the topic.
const STOP_WORDS = new Set(
  ("a an the and or but if of to in on at by for from with as is are was were be been being it its this that these those " +
    "i we you he she they me us him them my our your his her their can could may might will would shall should do does " +
    "did done have has had not no yes any some all each every what which who whom when where why how there here than " +
    "then so such too very just also only about into over under again more less other own same s t " +
    // Lengths of time say little about the topic, and matched everything:
    // "how many days of leave" came close to "due within 30 days".
    "day days week weeks hour hours within").split(" "),
);
// Dimension 0 is used only for a text with no words at all, which then points
// in a direction no passage does: it matches nothing, rather than having no
// direction.
const EMPTY_TEXT = 0;
const FIRST_IDEA = 1;
const FIRST_WORD = 256; // words outside the list hash into 256..1023
const WORD_WEIGHT = 0.5; // a shared word counts half as much as a shared idea

export function testEmbed(texts: string[]): number[][] {
  return texts.map(embedOne);
}

function embedOne(text: string): number[] {
  const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  // Lower case; keep letters and digits; everything else, hyphens too,
  // separates words ("brand-new" is "brand new").
  let rest = ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

  // Phrases first, so "purchase order" counts once, as one idea.
  IDEAS.forEach((terms, idea) => {
    for (const phrase of terms.filter((t) => t.includes(" "))) {
      while (rest.includes(` ${phrase} `)) {
        vector[FIRST_IDEA + idea] += 1;
        rest = rest.replace(` ${phrase} `, " ");
      }
    }
  });

  for (const word of rest.split(" ")) {
    if (word === "" || STOP_WORDS.has(word)) continue;
    const idea = IDEAS.findIndex((terms) =>
      terms.some((t) => !t.includes(" ") && (t.endsWith("*") ? word.startsWith(t.slice(0, -1)) : word === t)),
    );
    if (idea >= 0) vector[FIRST_IDEA + idea] += 1;
    else vector[FIRST_WORD + (hash(word) % (EMBEDDING_DIMENSIONS - FIRST_WORD))] += WORD_WEIGHT;
  }

  const length = Math.hypot(...vector);
  if (length === 0) {
    vector[EMPTY_TEXT] = 1;
    return vector;
  }
  return vector.map((n) => n / length);
}

// FNV-1a: a small, fixed hash, so a word lands on the same number on every
// computer and in every run.
function hash(word: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < word.length; i++) {
    h ^= word.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

// Cosine similarity: 1 when two vectors point the same way, 0 when they are
// unrelated. pgvector's <=> gives the distance, which is 1 minus this.
export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot / (Math.hypot(...a) * Math.hypot(...b));
}
