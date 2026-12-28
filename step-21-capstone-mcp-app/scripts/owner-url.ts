// The owner's connection string, from the environment: .dev.vars, or
// .dev.vars.staging and .dev.vars.production for the scripts with those names.

import { checkDatabaseUrl } from "../src/db/url.ts";

export const OWNER_URL_NAME = "DATABASE_URL";

export function ownerUrl(): string {
  return checkDatabaseUrl(process.env[OWNER_URL_NAME]);
}
