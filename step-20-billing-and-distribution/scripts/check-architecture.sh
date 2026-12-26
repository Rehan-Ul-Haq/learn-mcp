#!/usr/bin/env bash
#
# Checks the boundaries in ARCHITECTURE.md by searching the source.
#
#   npm run check:architecture
#
# Exit 0: every rule holds. Exit 1: a rule is broken (the rule, file and line
# are printed). Exit 2: the check itself couldn't do its job: a folder or file
# is missing, a search failed, or a rule no longer finds the thing even where
# it is allowed (renamed code, so the search guards nothing). CI treats 1 and
# 2 the same: the change doesn't go in.
#
# WHAT IT CANNOT CATCH. It reads text, one line at a time. It doesn't
# understand the code, so it misses:
#   - a forbidden thing reached another way: a value passed along through an
#     allowed file, a re-export, a name put together from pieces ("SET" +
#     "TINGS"), or `const { REQUEST_STATE_KEY: key } = settings` where
#     `settings` came from somewhere else;
#   - an allowed file doing the wrong thing: src/db/tenant.ts could set the
#     wrong company and still pass. Tests catch that (tests/tenancy/ and
#     test/data-matrix.test.ts);
#   - a tool input whose ID field has another name, or a schema that isn't
#     written as `orgId: z...` on one line. test/tenant-context.test.ts calls
#     every tool with a company and a user ID and expects a refusal;
#   - a query that forgets its company. Row-level security and
#     test/query-check.test.ts cover that;
#   - code outside src/ and widgets/: scripts/ and test/ run on a developer's
#     computer and may use the database driver.
# It can also complain about harmless text: a comment at the END of a code line
# is searched like code. Lines that are only a comment are skipped.

set -euo pipefail
cd "$(dirname "$0")/.."

violations=0

broken() {
  echo "✗ The check itself is broken: $1" >&2
  exit 2
}

# search <pattern> <folder>...: prints file:line:text for every match that
# isn't a comment line. grep answers 1 for "no match" and 2 or more for "I
# failed"; only the first is fine.
search() {
  local pattern=$1 found status=0
  shift
  found=$(grep -rnE --include='*.ts' --include='*.tsx' --include='*.js' --include='*.mjs' --include='*.jsx' -e "$pattern" "$@") || status=$?
  if [ "$status" -gt 1 ]; then return 2; fi
  if [ -z "$found" ]; then return 0; fi
  printf '%s\n' "$found" | awk '{ code = $0; sub(/^[^:]*:[0-9]+:[ \t]*/, "", code); if (code !~ /^(\/\/|\/\*|\*)/) print }'
}

# keep / drop <pattern>: filters lines, and passes a real failure on.
keep() { grep -E -e "$1" || [ $? -eq 1 ]; }
drop() { grep -vE -e "$1" || [ $? -eq 1 ]; }

# rule <name> <allowed> <pattern> <folder>...
#   allowed: a pattern on the whole "file:line:text" line, for matches that are
#   fine. It must match at least once, or the rule is guarding nothing. "-"
#   means nothing is allowed anywhere.
rule() {
  local name=$1 allowed=$2 pattern=$3 found bad
  shift 3
  found=$(search "$pattern" "$@") || broken "the search for rule $name failed."
  bad=$found
  if [ "$allowed" != "-" ]; then
    if [ -z "$(printf '%s\n' "$found" | keep "$allowed")" ]; then
      broken "rule $name found nothing even where it is allowed. Was the code renamed? Fix the rule's search."
    fi
    bad=$(printf '%s\n' "$found" | drop "$allowed") || broken "the filter for rule $name failed."
  fi
  if [ -n "$bad" ]; then
    violations=$((violations + 1))
    echo "✗ Rule $name"
    printf '%s\n' "$bad" | sed 's/^/    /'
  else
    echo "✓ Rule $name"
  fi
}

# Every folder and file the rules name must be there. Without this, a renamed
# folder would leave its rule with nothing to search, and it would pass.
for folder in src src/db src/tenant src/state src/auth src/security src/tools src/widgets src/observability src/billing widgets; do
  [ -d "$folder" ] || broken "the folder $folder is missing."
  [ -n "$(find "$folder" -name '*.ts' -print -quit)" ] || broken "the folder $folder has no TypeScript files."
done
for file in src/server.ts src/db/tenant.ts src/db/client.ts src/db/router.ts src/tenant/names.ts src/state/user-state-client.ts src/auth/auth.ts src/security/confirm.ts src/billing/stripe.ts src/tools/whoami.ts; do
  [ -f "$file" ] || broken "the file $file is missing."
done

W='[^[:alnum:]_]' # what may stand beside a whole word

# 1. The database
rule "1a: only src/db/tenant.ts opens a transaction or sets the company" \
  '^src/db/tenant\.ts:' \
  "[\"'\`][[:space:]]*(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|START TRANSACTION|begin|commit|rollback|savepoint|start transaction)($W|\$)|^[[:space:]]*(BEGIN|COMMIT|ROLLBACK|START TRANSACTION)($W|\$)|set_config|app\\.tenant_id" \
  src widgets
rule "1b: only src/db/ imports a database driver, types included" \
  '^src/db/' \
  "[\"'](pg|pg-[a-z-]+|postgres|@neondatabase/[a-z-]+)(/[^\"']*)?[\"']" \
  src widgets
rule "1c: only src/db/ connects to a database; everything else calls forTenant()" \
  '^src/db/' \
  "(^|$W)(withDb|databaseFor)[[:space:]]*[(<]" \
  src widgets

# 2. Names and the stores they open
rule "2a: only src/tenant/names.ts builds KV keys and Durable Object names" \
  '^src/tenant/names\.ts:' \
  "[\"'\`]org:|:user:" \
  src widgets
rule "2b: only src/tenant/ uses the KV store (SETTINGS)" \
  '^src/tenant/' \
  "(^|$W)SETTINGS($W|\$)" \
  src widgets
rule "2c: only the two clients in src/state/ open a user's or a company's Durable Object" \
  '^src/state/(user-state|company-usage)-client\.ts:' \
  "(^|$W)(USER_STATE|COMPANY_USAGE|getByName|idFromName|idFromString|newUniqueId)($W|\$)" \
  src widgets

# 3. Secrets
rule "3a: only src/auth/auth.ts reads BETTER_AUTH_SECRET" \
  '^src/auth/auth\.ts:' \
  'BETTER_AUTH_SECRET' \
  src widgets
rule "3b: only src/security/confirm.ts reads REQUEST_STATE_KEY" \
  '^src/security/confirm\.ts:' \
  'REQUEST_STATE_KEY' \
  src widgets
rule "3c: only src/db/ reads a database connection, or env by a computed name" \
  '^src/db/' \
  "HYPERDRIVE|connectionString|(^|$W)env\\[" \
  src widgets
rule "3e: only src/billing/stripe.ts reads the Stripe secrets" \
  '^src/billing/stripe\.ts:' \
  'STRIPE_(SECRET_KEY|WEBHOOK_SECRET)' \
  src widgets
# src/ only: widgets/vite.config.ts is a build script that runs on a computer.
rule "3d: nothing in src/ reads process.env" \
  - \
  'process\.env' \
  src

# 4. Which folder may import which. A match is the path in quotes, so it finds
# import ... from "x", import "x", export ... from "x" and import("x").
rule "4a: only src/server.ts imports src/tools/" \
  '^src/server\.ts:' \
  "[\"'](\\./|(\\.\\./)+)(src/)?tools/" \
  src widgets
rule "4b: widgets/ (the browser) imports nothing from src/ except src/widgets/" \
  "[\"'](\\.\\./)+src/widgets/" \
  "[\"'](\\.\\./)+src/" \
  widgets
rule "4c: src/widgets/ imports no other src/ folder" \
  "[\"']\\.\\./\\.\\./widgets/" \
  "[\"']\\.\\./" \
  src/widgets
rule "4d: src/db/ imports only src/tenant/ and src/observability/" \
  "[\"']\\.\\./(tenant|observability)/" \
  "[\"']\\.\\./" \
  src/db

# 5. Tool inputs
rule "5: no tool takes a company or user ID (whoami only shows them)" \
  '^src/tools/whoami\.ts:' \
  "(^|$W)(org|company|tenant|user)_?(id|Id|ID)[\"']?[[:space:]]*:[[:space:]]*z($W|\$)" \
  src/tools

echo
if [ "$violations" -gt 0 ]; then
  echo "✗ $violations rule(s) broken. ARCHITECTURE.md says why each rule exists. Change the code, not the rule:"
  echo "  a rule changes only when its owner decides, in a commit of its own."
  exit 1
fi
echo "✓ Every rule holds."
