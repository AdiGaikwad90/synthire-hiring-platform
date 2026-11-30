#!/bin/sh
# What changed since production was last deployed? (SYN-042)
#
# Prints the paths that differ between the ref `refs/deploy/production` and the
# commit given as $1 (default HEAD), one per line. The workflow moves that ref
# when a production deploy has finished, so it names what production runs now.
# (A ref of its own, not a tag: a tag that moves makes `git fetch --tags` fail
# in every clone that has the old one.)
#
# It compares with that ref, not with the push before this one, because a run
# can end without a finished deploy — it was superseded in the queue, its tests
# failed, or its deploy failed part of the way. The next push must still carry
# that code, even when the push itself only touches documentation.
#
# --no-renames: a file moved into docs/ is listed under its old path too, so a
# source file that leaves the build is not mistaken for a documentation change.
#
# Prints nothing when there is no such ref or the comparison fails; the rule
# (needs-deploy.sh) reads "no paths" as "deploy".
set -eu

head=${1:-HEAD}
base=$(git rev-parse -q --verify 'refs/deploy/production^{commit}' 2>/dev/null || true)
[ -n "$base" ] || exit 0
# All or nothing: a list cut short by a failure must not pass for the whole list.
paths=$(git diff --name-only --no-renames "$base" "$head" 2>/dev/null) || exit 0
printf '%s\n' "$paths"
