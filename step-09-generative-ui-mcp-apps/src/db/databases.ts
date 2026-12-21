// Every business database this server uses, by the name of its Hyperdrive
// binding in cloudflare.config.ts. The Worker's router (router.ts) and the scripts
// on your computer (scripts/) share this list, so a database can't be routed
// to but forgotten by the migrations. It imports nothing, so both can use it.
//
// To add a dedicated database: add its binding here and in cloudflare.config.ts.
export const SHARED_DATABASE = "HYPERDRIVE";
export const DATABASES = [SHARED_DATABASE, "HYPERDRIVE_RETAILER"] as const;
export type DatabaseBinding = (typeof DATABASES)[number];

export function isDatabase(name: string): name is DatabaseBinding {
  return (DATABASES as readonly string[]).includes(name);
}
