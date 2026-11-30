#!/bin/sh
# What changed since production was last deployed? (SYN-042)
#
# Prints the paths that differ between the tag `deployed-production` and the
# commit given as $1 (default HEAD), one per line. The production deploy moves
# that tag when it has finished, so the tag is what production runs now.
#
# It compares with the tag, not with the push before this one, because a run
# can deploy nothing — it was superseded in the queue, its tests failed, or
# its deploy failed. The next push must still carry that code, even when the
# push itself only touches documentation.
#
# --no-renames: a file moved into docs/ is listed under its old path too, so a
# source file that leaves the build is not mistaken for a documentation change.
#
# Prints nothing when there is no tag or the comparison fails; the rule
# (needs-deploy.sh) reads "no paths" as "deploy".
set -eu

head=${1:-HEAD}
base=$(git rev-parse -q --verify 'refs/tags/deployed-production^{commit}' 2>/dev/null || true)
[ -n "$base" ] || exit 0
git diff --name-only --no-renames "$base" "$head" 2>/dev/null || true
