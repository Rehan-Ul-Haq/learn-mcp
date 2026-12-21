// Splitting a policy document into passages: one passage per numbered rule.
//
// Used by the embed script on your computer (scripts/embed.ts) and, from
// prompt 6, by the add_policy_document tool, so it imports nothing.
//
// The policies are short numbered rules, so the book makes each rule one
// passage (lesson 19.15): an answer then cites exactly one rule, by its
// document and its line number in the file, and a person can open the file
// and check it in one look.

export interface PolicyDocument {
  title: string;
  rules: { line: number; content: string }[];
}

// A whole document, as pasted into add_policy_document: room for the 50
// rules below with some text around them, and still small enough to embed in
// a couple of calls to Workers AI.
export const MAX_DOCUMENT_LENGTH = 20_000;
export const MAX_RULES = 50;
export const MAX_RULE_LENGTH = 1000; // policy_passages.content allows 1,000 characters
export const MAX_TITLE_LENGTH = 200;
export const DOCUMENT_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/; // as policy_documents.document_id allows

export class PolicyFormatError extends Error {
  override name = "PolicyFormatError";
}

// A document is Markdown: a "# Title" line, any text you like, and numbered
// rules, each on one line ("1. ...", "2. ..."). Only the numbered lines
// become passages. Lines are counted from 1, as an editor shows them.
export function parsePolicyDocument(text: string): PolicyDocument {
  if (text.length > MAX_DOCUMENT_LENGTH) {
    throw new PolicyFormatError(
      `The document is ${text.length.toLocaleString("en-US")} characters long; the limit is ${MAX_DOCUMENT_LENGTH.toLocaleString("en-US")}. Split it into smaller documents.`,
    );
  }
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const title = lines.find((line) => line.startsWith("# "))?.slice(2).trim();
  if (!title) throw new PolicyFormatError('The document needs a title line that starts with "# ".');
  if (title.length > MAX_TITLE_LENGTH) throw new PolicyFormatError(`The title is longer than ${MAX_TITLE_LENGTH} characters.`);

  const rules: PolicyDocument["rules"] = [];
  lines.forEach((line, i) => {
    const rule = /^\s*\d+\.\s+(.*\S)\s*$/.exec(line);
    if (!rule) return;
    if (line.length > MAX_RULE_LENGTH) {
      throw new PolicyFormatError(`The rule on line ${i + 1} is longer than ${MAX_RULE_LENGTH} characters. Split it into two rules.`);
    }
    // The rule's number stays in the passage ("2. A new customer ..."), so
    // the model can say "rule 2" and a person sees the same text as the file.
    rules.push({ line: i + 1, content: line.trim() });
  });

  if (rules.length === 0) throw new PolicyFormatError('The document has no numbered rules ("1. ...", "2. ...").');
  if (rules.length > MAX_RULES) throw new PolicyFormatError(`The document has ${rules.length} rules; the limit is ${MAX_RULES}.`);
  return { title, rules };
}
