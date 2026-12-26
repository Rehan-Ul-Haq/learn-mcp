// The two deployed environments, for the scripts on your computer.
//
// Their names and IDs are written once, in the switch in cloudflare.config.ts.
// Node can't import that file (it imports the Worker itself), so this reads
// the switch as text and stops if it doesn't find what it expects.

import { readFileSync } from "node:fs";
import { join } from "node:path";

export const DEPLOYED = ["staging", "production"] as const;
export type Deployed = (typeof DEPLOYED)[number];

// The same rule as in cloudflare.config.ts. scripts/check-environments.ts
// compares it with the address in each build.
export function originOf(worker: string, domain: string | null): string {
  return domain === null ? `https://${worker}.replace-with-subdomain.workers.dev` : `https://${domain}`;
}

export interface DeployedEnvironment {
  worker: string;
  domain: string | null;
  origin: string;
  authDb: string;
  settingsKv: string;
  hyperdrive: string;
  hyperdriveRetailer: string;
}

export function isDeployed(name: string | undefined): name is Deployed {
  return (DEPLOYED as readonly (string | undefined)[]).includes(name);
}

export function parseEnvironment(config: string, name: Deployed): DeployedEnvironment {
  // From this case to the next one. The brace keeps `case` in a comment out.
  const block = new RegExp(`case "${name}": \\{([\\s\\S]*?)\\n    \\}`).exec(config)?.[1];
  if (block === undefined) throw new Error(`cloudflare.config.ts has no case "${name}".`);
  const value = (key: string): string | null => {
    const found = [...block.matchAll(new RegExp(`^\\s*(?:const )?${key}(?: =|:) (?:"([^"]+)"|null)[;,]`, "gm"))];
    if (found.length !== 1) throw new Error(`cloudflare.config.ts: expected one ${key} for ${name}, found ${found.length}.`);
    return found[0][1] ?? null;
  };
  const text = (key: string): string => {
    const found = value(key);
    if (found === null) throw new Error(`cloudflare.config.ts: ${key} is empty for ${name}.`);
    return found;
  };
  const worker = text("worker");
  const domain = value("domain");
  return {
    worker,
    domain,
    origin: originOf(worker, domain),
    authDb: text("authDb"),
    settingsKv: text("settingsKv"),
    hyperdrive: text("hyperdrive"),
    hyperdriveRetailer: text("hyperdriveRetailer"),
  };
}

export function readEnvironment(name: Deployed): DeployedEnvironment {
  return parseEnvironment(readFileSync(join(import.meta.dirname, "..", "cloudflare.config.ts"), "utf8"), name);
}

// `--env staging` or `--env production` on the command line. Production unless
// you say otherwise, because step 20 has no staging. The scripts that use this
// only read: smoke, the evals and the oracle.
export function chosenEnvironment(): Deployed {
  const at = process.argv.indexOf("--env");
  if (at === -1) return "production";
  const name = process.argv[at + 1];
  if (!isDeployed(name)) throw new Error("--env is staging or production.");
  return name;
}
