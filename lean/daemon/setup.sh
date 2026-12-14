#!/usr/bin/env bash
# Make leand's Lean project: Lean 4.36.0 and all of Mathlib (v4.36.0), with
# Mathlib's prebuilt files (about 7 GB) instead of a multi-hour build.
#
#   ~/dev/patchwork-experiments/lean/daemon/setup.sh [--state ~/.patchwork-lean]
#
# Installs elan (Lean's toolchain manager) if it isn't there. Safe to run
# again: it only fetches what's missing.
set -euo pipefail
state="$HOME/.patchwork-lean"
if [ "${1:-}" = "--state" ]; then state="$2"; fi
project="$state/project"
LEAN="leanprover/lean4:v4.36.0"
MATHLIB="v4.36.0"

if ! command -v elan >/dev/null && [ ! -x "$HOME/.elan/bin/elan" ]; then
  echo "installing elan…" >&2
  curl -sSfL https://raw.githubusercontent.com/leanprover/elan/master/elan-init.sh | sh -s -- -y --default-toolchain none
fi
export PATH="$HOME/.elan/bin:$PATH"

mkdir -p "$project"
cd "$project"
echo "$LEAN" > lean-toolchain
cat > lakefile.toml <<EOF
name = "patchwork_lean"
defaultTargets = []

[[require]]
name = "mathlib"
scope = "leanprover-community"
rev = "$MATHLIB"
EOF

elan toolchain install "$LEAN"
lake update
lake exe cache get

# Lake writes a trace or two into the packages the first time a file is set
# up; leand runs Lean sandboxed with the packages read-only, so do it once
# here, unconfined, on a file of our own.
echo "setting up a file once (loads Mathlib: a minute, or several on a busy machine)…" >&2
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
node "$here/warm.mjs" "$project"
echo "ready: $project" >&2
