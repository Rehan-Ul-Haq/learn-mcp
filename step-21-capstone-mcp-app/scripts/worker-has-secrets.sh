#!/usr/bin/env bash
# Does a deployed Worker have both of its secrets? CI asks before it deploys.
#
#   bash scripts/worker-has-secrets.sh learn-mcp-step-21-staging
#
# It sees the secrets' names only. The first release of each environment is made
# by hand, with --secrets-file (RELEASE.md, "Set up").
set -euo pipefail
names=$(npx cf workers secrets list --worker "$1" 2>/dev/null || true)
for name in BETTER_AUTH_SECRET REQUEST_STATE_KEY; do
  if ! grep -q "\"$name\"" <<< "$names"; then
    echo "::error::Couldn't find $name on $1. The first release is made by hand (RELEASE.md)."
    exit 1
  fi
done
echo "✓ $1 has both of its secrets."
