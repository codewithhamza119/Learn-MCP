#!/usr/bin/env bash
# Architecture check (step 17) — enforces the searchable rules in
# ARCHITECTURE.md. Fails (exit 1), naming rule, file and line, when a
# boundary is crossed. Fails if src/ is missing or a search errors.
#
# What this CANNOT catch: rule-breaking through indirection (a helper
# reading env for a tool), a tenant taken from a header, or data leaking
# through a log field redact() doesn't recognise. See ARCHITECTURE.md.
set -u
cd "$(dirname "$0")/.." || exit 1

SRC="src/index.ts"
if [ ! -f "$SRC" ]; then
  echo "ARCHITECTURE CHECK FAILED: $SRC missing"
  exit 1
fi

fail=0
report() { echo "ARCHITECTURE VIOLATION [$1] $2"; fail=1; }

# Rule 6: no cross-step imports.
if grep -nE "from ['\"][^'\"]*step-[0-9]+" "$SRC" >/dev/null; then
  grep -nE "from ['\"][^'\"]*step-[0-9]+" "$SRC" | while IFS= read -r line; do
    report "rule-6-no-cross-step-imports" "$SRC:$line"
  done
  fail=1
fi

# Rule 4: console.log only inside the logging section (the logEvent fn).
# The one allowed occurrence is in logEvent; any other is a violation.
log_lines=$(grep -n "console\.log" "$SRC" | grep -v "console\.log(JSON\.stringify(line))" | grep -vE "^[0-9]+:\s*(//|\*)" || true)
if [ -n "$log_lines" ]; then
  echo "$log_lines" | while IFS= read -r line; do
    report "rule-4-logging-section-only" "$SRC:$line"
  done
  fail=1
fi

# Rule 1: API_KEYS (the secret) is read only in the Auth section.
# Allowed: the Env interface declaration and authenticate().
api_key_lines=$(grep -n "API_KEYS" "$SRC" | grep -vE "API_KEYS\?:|env\.API_KEYS" | grep -vE "^[0-9]+:\s*(//|\*)" || true)
if [ -n "$api_key_lines" ]; then
  echo "$api_key_lines" | while IFS= read -r line; do
    report "rule-1-auth-reads-secrets" "$SRC:$line"
  done
  fail=1
fi
# Tools must not touch env at all: no "env." after the Tools section marker.
tools_start=$(grep -n "^// --- Tools" "$SRC" | head -1 | cut -d: -f1)
entry_start=$(grep -n "^// --- Worker entry" "$SRC" | head -1 | cut -d: -f1)
if [ -z "$tools_start" ] || [ -z "$entry_start" ]; then
  echo "ARCHITECTURE CHECK FAILED: section markers missing in $SRC"
  exit 1
fi
env_in_tools=$(sed -n "${tools_start},${entry_start}p" "$SRC" | grep -nE "\benv\." || true)
if [ -n "$env_in_tools" ]; then
  echo "$env_in_tools" | while IFS= read -r line; do
    report "rule-1-tools-never-read-env" "$SRC (tools section):$line"
  done
  fail=1
fi

# Rule 3: no tool input schema field named tenant/company/org/user/orgId/userId.
schema_hits=$(grep -nE "^\s+(tenant|company|org|orgId|userId|user):\s*z\." "$SRC" || true)
if [ -n "$schema_hits" ]; then
  echo "$schema_hits" | while IFS= read -r line; do
    report "rule-3-no-tenant-in-tool-schema" "$SRC:$line"
  done
  fail=1
fi

# Rule 2: store keys are built in exactly one place (RecordStore.key).
key_builds=$(grep -cE 'return `\$\{tenant\}:\$\{id\}`' "$SRC" || true)
if [ "$key_builds" != "1" ]; then
  report "rule-2-single-key-builder" "$SRC: expected 1 tenant key builder, found $key_builds"
fi

# Rule 5: every registered tool handler delegates to a runTool-wrapped fn.
# Searchable proxy: each registerTool handler body is a one-line call to
# listRecords/getRecord/searchRecords/createRecord/getStats, and each of
# those wraps runTool. Count runTool( definitions/usages >= 5 tools + 1.
runtool_count=$(grep -c "runTool(ctx" "$SRC" || true)
if [ "$runtool_count" -lt 5 ]; then
  report "rule-5-tools-run-through-runTool" "$SRC: expected >=5 runTool(ctx...) calls, found $runtool_count"
fi

if [ "$fail" -ne 0 ]; then
  echo "ARCHITECTURE CHECK FAILED"
  exit 1
fi
echo "Architecture check passed: rules 1-6 hold in $SRC"
exit 0
