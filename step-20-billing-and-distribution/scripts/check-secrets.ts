// Is a secret about to be committed, or packed into a build?
//
//   npm run check:secrets     every file of this step that git tracks or would add
//
// Two searches:
//   1. the shapes secrets have: a Neon password, an API key, a private key.
//      This is all CI can do, because it has no secret to compare with.
//   2. on your computer, the real values in your .dev.vars files too, so a
//      secret with no particular shape is found as well.
//
// It prints the file and the kind of secret, never the value.
// scripts/check-environments.ts runs the same search on each build.

import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

const STEP = join(import.meta.dirname, "..");

// The three names it lets through are placeholders: two in .dev.vars.example,
// and the made-up password in test/db-url.test.ts.
const SHAPES: [string, RegExp][] = [
  ["a Neon password", /npg_[A-Za-z0-9]{8,}/],
  ["a database address with a password", /postgres(?:ql)?:\/\/[\w.-]+:(?!OWNER_PASSWORD@|WRITTEN_BY_THE_SCRIPT@|s3cret-Pa55word@)[^\s:@/"'`$<{]{12,}@[\w.-]+\.neon\.tech/],
  ["an Anthropic API key", /sk-ant-[A-Za-z0-9_-]{20,}/],
  ["a Stripe key", /[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/],
  ["a GitHub token", /gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}/],
  ["a private key", /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----\s*[A-Za-z0-9+/]{40,}/],
];

// The secret values on this computer: whole values, and the password inside
// each database address. Settings that aren't secret are skipped.
function localSecrets(): [string, string][] {
  const found: [string, string][] = [];
  for (const file of readdirSync(STEP).filter((name) => name.startsWith(".dev.vars") && name !== ".dev.vars.example")) {
    const text = readFileSync(join(STEP, file), "utf8");
    // The evals' sign-ins are JSON; the rest are NAME=value.
    const values = text.trimStart().startsWith("{") ? (JSON.parse(text) as Record<string, string>) : parseEnv(text);
    for (const [name, value] of Object.entries(values)) {
      if (!value || ["EMBEDDINGS", "WORKERS_AI_ACCOUNT_ID", "client_id"].includes(name)) continue;
      const secret = value.startsWith("postgres") ? decodeURIComponent(new URL(value).password) : value;
      if (secret.length >= 12) found.push([`the value of ${name} in ${file}`, secret]);
    }
  }
  return found;
}

// Every problem in these files, as "file: what it holds".
export function findSecrets(files: { name: string; text: string }[]): string[] {
  const values = localSecrets();
  return files.flatMap(({ name, text }) => [
    ...SHAPES.filter(([, shape]) => shape.test(text)).map(([kind]) => `${name}: ${kind}`),
    ...values.filter(([, secret]) => text.includes(secret)).map(([kind]) => `${name}: ${kind}`),
  ]);
}

function main(): void {
  // Tracked files, plus new ones git doesn't ignore: what a commit could hold.
  const listed = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: STEP, encoding: "utf8" });
  const names = [...new Set(listed.split("\0").filter(Boolean))];
  const badNames = names.filter((name) => /(^|\/)(\.dev\.vars|\.env)(?!\.example$)|(^|\/)hyperdrive\.json$/.test(name));
  const files = names.flatMap((name) => {
    try {
      return [{ name, text: readFileSync(join(STEP, name), "latin1") }];
    } catch {
      return []; // deleted, but not committed yet
    }
  });
  const problems = [...badNames.map((name) => `${name}: this file holds secrets and must stay ignored`), ...findSecrets(files)];
  for (const problem of problems) console.error(`✗ ${problem}`);
  if (problems.length > 0) {
    console.error("Don't commit. If one was already pushed, change that secret: deleting the line is not enough.");
    process.exitCode = 1;
  } else {
    console.log(`✓ No secret in the ${files.length} files git tracks or would add.`);
  }
}

if (import.meta.main) main();
