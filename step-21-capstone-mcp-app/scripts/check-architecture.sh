#!/usr/bin/env bash
# Architecture check (step 17) — fails any change that crosses a boundary.
# Run before every deploy: bash scripts/check-architecture.sh
set -u
cd "$(dirname "$0")/.."

fail=0

# 1. Only src/store.ts may import the Neon driver.
other=$(grep -rl "@neondatabase/serverless" src --include="*.ts" | grep -v "^src/store\.ts$" || true)
if [ -n "$other" ]; then
  echo "FAIL: Neon driver imported outside src/store.ts: $other"
  fail=1
else
  echo "ok: Neon driver only in src/store.ts"
fi

# 2. No tool input schema takes an org/user id (org comes from auth).
if grep -n "orgId\|org_id\|userId" src/server.ts | grep -qi "z.string"; then
  echo "FAIL: orgId/userId appears in a tool input schema"
  fail=1
else
  echo "ok: no org/user id in tool inputs"
fi

# 3. No secrets in tracked files (placeholders/redacted are fine).
if grep -rn "postgres://[^\"' ]*:[^\"' @]*@" --include="*.ts" --include="*.md" --include="*.json" --include="*.jsonc" src test db *.md *.json *.jsonc 2>/dev/null | grep -v "redacted" | grep -v "example" | grep -q .; then
  echo "FAIL: secret-like value in tracked files"
  fail=1
else
  echo "ok: no secrets in tracked files"
fi

# 4. No .dev.vars committed.
if [ -f .dev.vars ]; then
  echo "FAIL: .dev.vars present in the working tree"
  fail=1
else
  echo "ok: no .dev.vars in the working tree"
fi

exit $fail
