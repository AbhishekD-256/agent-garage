#!/usr/bin/env bash
# my-review cleanup. Safe to run on success, failure, or cancel.
#   bash cleanup.sh <ROOT> [<review-name>]
# Copies screenshots to my-review/shots/<review-name>/, stops Storybook (PIDs listed in $ROOT/pids),
# removes the scratch worktrees, and deletes $ROOT.
set -uo pipefail

ROOT="${1:?usage: cleanup.sh <ROOT> [<review-name>]}"; name="${2:-}"
[[ -f "$ROOT/repo" ]] || { echo "not a my-review root: $ROOT" >&2; exit 2; }
repo=$(cat "$ROOT/repo")

if [[ -n "$name" && -n "$(ls -A "$ROOT/shots" 2>/dev/null)" ]]; then
  mkdir -p "$repo/my-review/shots/$name"
  cp -R "$ROOT/shots/." "$repo/my-review/shots/$name/"
fi

if [[ -f "$ROOT/pids" ]]; then
  while IFS= read -r p; do [[ -n "$p" ]] && kill "$p" 2>/dev/null; done < "$ROOT/pids"
fi

cd "$repo"
for d in "$ROOT"/*/; do
  [[ -e "${d}.git" ]] && git worktree remove --force "$d" 2>/dev/null
done
git worktree prune
rm -rf "$ROOT"
echo "cleaned $ROOT"
