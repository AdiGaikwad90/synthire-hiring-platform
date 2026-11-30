#!/bin/sh
# Does a push need a deploy? (SYN-042)
#
# Reads the changed paths on stdin, one per line. Prints "false" when every one
# is documentation — any *.md file, anything under docs/ or task_tracker/ — and
# "true" otherwise. A push that only updates the backlog is then checked by CI
# but does not redeploy production.
#
# No paths at all prints "true": when the list could not be worked out (a first
# push, a rewritten history, a failed diff) the safe answer is to deploy.
#
# Checked by .github/ci/needs-deploy.test.sh, which CI runs before it uses this.
set -eu

paths=$(grep -v '^$' || true)
if [ -z "$paths" ]; then
  echo true
elif printf '%s\n' "$paths" | grep -qvE '(\.md$|^docs/|^task_tracker/)'; then
  echo true
else
  echo false
fi
