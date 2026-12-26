// The owner's connection string for one of the server's databases, from the
// environment (.dev.vars, or .dev.vars.production for the :production scripts).
//   HYPERDRIVE           DATABASE_URL
//   HYPERDRIVE_RETAILER  DATABASE_URL_RETAILER

import { DATABASES, type DatabaseBinding, isDatabase } from "../src/db/databases.ts";
import { checkDatabaseUrl } from "../src/db/url.ts";

export function ownerUrlName(database: DatabaseBinding): string {
  return database.replace("HYPERDRIVE", "DATABASE_URL");
}

export function ownerUrl(database: DatabaseBinding): string {
  const name = ownerUrlName(database);
  if (!process.env[name]?.trim()) {
    throw new Error(`${name} is not set. Put the owner's connection string for ${database} in .dev.vars (or .dev.vars.production).`);
  }
  return checkDatabaseUrl(process.env[name]);
}

// A database named on the command line; the shared one if none is.
export function databaseArgument(value: string | undefined): DatabaseBinding {
  if (value === undefined) return DATABASES[0];
  if (!isDatabase(value)) throw new Error(`Unknown database "${value}". Use one of: ${DATABASES.join(", ")}`);
  return value;
}
