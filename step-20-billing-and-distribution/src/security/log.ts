// Step 16, instruction 6 (SECURITY.md R9 and R14): what an error may put in a
// log line.
//
// Logs are kept, read by more people than the database, and copied to other
// tools. An error's message can carry what we never want there: Postgres
// quotes the values that broke a rule ("Key (email)=(someone@example.com)
// already exists"), a fetch error can quote a URL with a token in its path,
// and a library may print its configuration. So a log line names the error,
// never quotes it: its class name and, when it has one, its code (Postgres's
// SQLSTATE, such as 23505, or our own).

export interface LoggedError {
  error: string; // the error's class name, e.g. DatabaseError, TypeError
  code?: string; // its code, when it has one
}

export function errorForLog(error: unknown): LoggedError {
  const name = error instanceof Error ? error.name : typeof error;
  const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code).slice(0, 40) : undefined;
  return code === undefined ? { error: name } : { error: name, code };
}
