// The connection-string check fails closed, and never repeats the password.

import { describe, expect, it } from "vitest";
import { checkDatabaseUrl, describeDatabaseUrl } from "../src/db/url";

const GOOD = "postgresql://neondb_owner:s3cret-Pa55word@ep-test-123.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require";

function messageOf(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error("expected checkDatabaseUrl to refuse this value");
}

describe("checkDatabaseUrl", () => {
  it("accepts Neon's string, checking the certificate fully and dropping channel_binding", () => {
    const url = new URL(checkDatabaseUrl(GOOD));
    expect(url.searchParams.get("sslmode")).toBe("verify-full");
    expect(url.searchParams.has("channel_binding")).toBe(false);
    expect(url.hostname).toBe("ep-test-123.us-east-2.aws.neon.tech");
  });

  it.each([
    ["missing", undefined, "not set"],
    ["empty", "  ", "not set"],
    ["not a URL", "neondb", "not a valid URL"],
    ["another scheme", "mysql://u:p@host/db?sslmode=require", "postgresql://"],
    ["no password", "postgresql://neondb_owner@host/db?sslmode=require", "no user name or password"],
    ["no sslmode", "postgresql://u:s3cret-Pa55word@host/db", "sslmode=require"],
    ["sslmode=disable", "postgresql://u:s3cret-Pa55word@host/db?sslmode=disable", "sslmode=require"],
    ["sslmode=prefer", "postgresql://u:s3cret-Pa55word@host/db?sslmode=prefer", "sslmode=require"],
  ])("refuses a %s connection string", (_label, value, expected) => {
    const message = messageOf(() => checkDatabaseUrl(value));
    expect(message).toContain(expected);
    expect(message).not.toContain("s3cret-Pa55word");
  });

  it("describes where it connects without the password", () => {
    const text = describeDatabaseUrl(checkDatabaseUrl(GOOD));
    expect(text).toBe("ep-test-123.us-east-2.aws.neon.tech/neondb as neondb_owner");
    expect(text).not.toContain("s3cret");
  });
});
