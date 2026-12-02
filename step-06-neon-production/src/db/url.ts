// Checks the owner's Neon connection string before a script connects with it.
// Used by the scripts that run on your computer (scripts/migrate.ts,
// seed-my-company.ts, connector-password.ts) and by the tests, so it imports
// nothing. From step 6 the Worker doesn't use it: it connects through the
// HYPERDRIVE binding, and Hyperdrive makes the encrypted connection to Neon.
//
// It fails closed, like requireStrongSecret() in src/auth/auth.ts: a missing
// or unsafe connection string stops the call with a clear message, instead of
// connecting somewhere unexpected or without encryption.
//
// The connection string holds the database password, so no message here ever
// includes it, or any part of it.

const SAFE_SSL_MODES = ["require", "verify-ca", "verify-full"];

export function checkDatabaseUrl(value: string | undefined): string {
  if (!value || value.trim() === "") {
    throw new Error(
      "DATABASE_URL is not set. Put the owner's connection string in .dev.vars (your step-06-dev branch), " +
        "or in .dev.vars.production for the production branch (step-06).",
    );
  }

  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("DATABASE_URL is not a valid URL. Copy it again from the Neon console (Connect).");
  }

  if (url.protocol !== "postgresql:" && url.protocol !== "postgres:") {
    throw new Error("DATABASE_URL must start with postgresql:// (copy it from the Neon console).");
  }
  if (!url.username || !url.password) {
    throw new Error("DATABASE_URL has no user name or password. Copy the full string from the Neon console.");
  }

  // Neon only accepts encrypted connections, and so do we: a string with
  // sslmode=disable (or no sslmode at all) is refused rather than trusted.
  const sslmode = url.searchParams.get("sslmode");
  if (!sslmode || !SAFE_SSL_MODES.includes(sslmode)) {
    throw new Error("DATABASE_URL must end with ?sslmode=require so the connection is encrypted.");
  }

  // The pg driver already treats sslmode=require as verify-full: it encrypts
  // AND checks that the server's certificate is valid for this host name, so
  // nobody in the middle can pretend to be Neon. Saying so explicitly gives
  // the same behaviour without pg's warning about the name.
  url.searchParams.set("sslmode", "verify-full");

  // Neon adds channel_binding=require. pg ignores it in a URL, and channel
  // binding can't work on Workers anyway (Cloudflare's sockets don't expose
  // the server certificate it needs). verify-full above already protects
  // against the same attack, so we drop it rather than leave a setting that
  // looks active but isn't.
  url.searchParams.delete("channel_binding");

  return url.toString();
}

// Where a connection string points, for messages and logs: host and database
// only. Never the user's password.
export function describeDatabaseUrl(checkedUrl: string): string {
  const url = new URL(checkedUrl);
  return `${url.hostname}${url.pathname} as ${decodeURIComponent(url.username)}`;
}
