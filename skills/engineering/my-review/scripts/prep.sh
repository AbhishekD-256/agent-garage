#!/usr/bin/env bash
# my-review setup. Run from inside the repo checkout.
#   bash prep.sh create <local|pr:N> "<agent letters: a | a c | a b c>" [--static]
# Prints KEY=value lines: ROOT NAME BASE_REF START_SHA DIFF FILES DIFF_LINES WT_<X> PORT_<X>
# Never commits, stages, pushes, or touches the working tree or index.
set -euo pipefail

[[ "${1:-}" == create ]] || { echo 'usage: prep.sh create <local|pr:N> "<agents>" [--static]' >&2; exit 2; }
target="${2:?target}"; agents="${3:?agents}"; static="${4:-}"
BASE_BRANCH="${MY_REVIEW_BASE:-main}"

repo=$(git rev-parse --show-toplevel)
cd "$repo"
ROOT=$(mktemp -d "${TMPDIR:-/tmp}/my-review.XXXXXX")
echo "$repo" > "$ROOT/repo"
mkdir -p "$ROOT/out" "$ROOT/shots"
echo "ROOT=$ROOT"   # printed first so a failed run can still be cleaned up
EXCL=(-- . ':(exclude)my-review')

if [[ "$target" == local ]]; then
  git fetch -q origin "$BASE_BRANCH" || true
  BASE_REF="origin/$BASE_BRANCH"
  base_sha=$(git merge-base "$BASE_REF" HEAD)
  START=$(git rev-parse HEAD)
  NAME=$(git rev-parse --abbrev-ref HEAD | tr '/' '-')
  git diff "$base_sha" "${EXCL[@]}" > "$ROOT/diff.patch"
  git diff "$base_sha" --name-only "${EXCL[@]}" > "$ROOT/files.txt"
  git diff HEAD "${EXCL[@]}" > "$ROOT/wip.patch"
  git ls-files --others --exclude-standard "${EXCL[@]}" > "$ROOT/untracked.txt"
  while IFS= read -r f; do
    [[ -z "$f" ]] && continue
    git diff --no-index /dev/null "$f" >> "$ROOT/diff.patch" || true
    echo "$f" >> "$ROOT/files.txt"
  done < "$ROOT/untracked.txt"
else
  n="${target#pr:}"
  gh pr view "$n" --json baseRefName > "$ROOT/pr-base.json"
  base=$(python3 -c "import json,sys;print(json.load(open(sys.argv[1]))['baseRefName'])" "$ROOT/pr-base.json")
  git fetch -q origin "$base"
  git fetch -q origin "pull/$n/head"
  START=$(git rev-parse FETCH_HEAD)
  BASE_REF="origin/$base"; NAME="pr-$n"
  git diff "$BASE_REF...$START" "${EXCL[@]}" > "$ROOT/diff.patch"
  git diff "$BASE_REF...$START" --name-only "${EXCL[@]}" > "$ROOT/files.txt"
  : > "$ROOT/wip.patch"; : > "$ROOT/untracked.txt"
fi

make_wt() {
  local dir="$1" f
  git worktree add -q --detach "$dir" "$START"
  if [[ -s "$ROOT/wip.patch" ]]; then git -C "$dir" apply "$ROOT/wip.patch"; fi
  while IFS= read -r f; do
    [[ -z "$f" ]] && continue
    mkdir -p "$dir/$(dirname "$f")"; cp "$f" "$dir/$f"
  done < "$ROOT/untracked.txt"
}

install_deps() {
  ( cd "$1"
    if   [[ -f pnpm-lock.yaml ]]; then pnpm install --frozen-lockfile
    elif [[ -f yarn.lock ]]; then
      if [[ -f .yarnrc.yml ]]; then yarn install --immutable; else yarn install --frozen-lockfile; fi
    elif [[ -f package-lock.json ]]; then npm ci
    elif [[ -f bun.lockb || -f bun.lock ]]; then bun install --frozen-lockfile
    elif [[ -f package.json ]]; then npm install
    fi ) > "$ROOT/install.log" 2>&1 || echo "INSTALL_FAILED=1 (see $ROOT/install.log)"
}

clone_nm() {   # clone every node_modules (root and workspaces) from $1 into $2
  local src="$1" dst="$2" d
  while IFS= read -r d; do
    mkdir -p "$dst/$(dirname "$d")"
    if [[ "$(uname)" == Darwin ]]; then cp -cR "$src/$d" "$dst/$d"; else cp -R --reflink=auto "$src/$d" "$dst/$d"; fi
  done < <(cd "$src" && find . -maxdepth 3 -name node_modules -type d -prune)
}

first=""
for a in $agents; do
  dir="$ROOT/$a"
  make_wt "$dir"
  if [[ -z "$first" ]]; then
    first="$dir"
    [[ "$static" == --static ]] || install_deps "$dir"
  elif [[ "$static" != --static ]]; then
    clone_nm "$first" "$dir"
  fi
  up=$(echo "$a" | tr '[:lower:]' '[:upper:]')
  case "$up" in A) port=6101;; B) port=6102;; C) port=6103;; *) port=6104;; esac
  echo "WT_$up=$dir"; echo "PORT_$up=$port"
done

echo "NAME=$NAME"
echo "BASE_REF=$BASE_REF"
echo "START_SHA=$START"
echo "DIFF=$ROOT/diff.patch"
echo "FILES=$ROOT/files.txt"
echo "DIFF_LINES=$(wc -l < "$ROOT/diff.patch" | tr -d ' ')"
