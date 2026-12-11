#!/usr/bin/env bash
# Prints the lines a change adds or edits in the files that get mutated, as
# Stryker mutate ranges (path:start-end), comma-separated. Pure deletions add
# no range. Usage: mutate-ranges.sh <base-sha>
#
# Which files count is read from .github/mutate-paths.txt, one pattern per
# line. `*` matches any characters, including `/`. A line starting with `:!`
# removes the files it matches. Lines apply in order and the last match wins,
# so a later plain line re-includes a file an earlier `:!` line removed.
# test/gateGlobs.test.ts checks this list against stryker.config.json.
#
# A base that is all zeros (a branch's first push) or missing from history
# falls back to the first parent of HEAD. Prints nothing when no file is in
# scope.
set -euo pipefail
base="${1:-}"
paths="$(dirname "${BASH_SOURCE[0]}")/../mutate-paths.txt"
if [[ -z "$base" || "$base" =~ ^0+$ ]] || ! git cat-file -e "$base^{commit}" 2>/dev/null; then
  base="HEAD^1"
fi
# core.quotePath=false keeps non-ASCII names unquoted. git still appends a tab
# to a name with a space and quotes a name with a quote or control character,
# so both are stripped before use.
git -c core.quotePath=false diff -U0 --diff-filter=AMR "$base"...HEAD \
  | awk -v rules="$paths" '
      BEGIN {
        while ((getline line < rules) > 0) {
          if (line == "") continue
          neg[++n] = (substr(line, 1, 2) == ":!")
          if (neg[n]) line = substr(line, 3)
          gsub(/\./, "\\.", line)
          gsub(/\*/, ".*", line)
          pat[n] = "^" line "$"
        }
      }
      /^\+\+\+ / {
        file = substr($0, 5); sub(/\t$/, "", file)
        if (file ~ /^".*"$/) file = substr(file, 2, length(file) - 2)
        sub(/^b\//, "", file)
        skip = 1
        for (i = 1; i <= n; i++) if (file ~ pat[i]) skip = neg[i]
        next
      }
      /^@@/ && !skip {
        split($3, r, ",")
        start = substr(r[1], 2) + 0
        count = (r[2] == "") ? 1 : r[2] + 0
        if (count > 0) printf "%s:%d-%d\n", file, start, start + count - 1
      }' \
  | paste -sd, -
