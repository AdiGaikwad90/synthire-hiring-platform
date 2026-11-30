#!/bin/sh
# Checks .github/ci/needs-deploy.sh (SYN-042). Run: sh .github/ci/needs-deploy.test.sh
# CI runs it before it trusts the rule: a broken rule must fail the run, not
# quietly skip a deploy.
set -eu
here=$(dirname "$0")
fail=0

# expect <true|false> <what> <path>...
expect() {
  want=$1; what=$2; shift 2
  got=$(printf '%s\n' "$@" | sh "$here/needs-deploy.sh")
  if [ "$got" = "$want" ]; then
    echo "ok   $what -> $got"
  else
    echo "FAIL $what: wanted $want, got $got"
    fail=1
  fi
}

# Documentation only: checked, not deployed.
expect false "the backlog and its tracker page"      docs/BACKLOG.md task_tracker/index.html
expect false "a doc inside a code folder"            backend/CLAUDE.md frontend/UI_CONVENTIONS.md
expect false "root docs"                             CLAUDE.md TESTING.md README.md
expect false "a file under docs/ that is not .md"    docs/diagrams/flow.png

# Anything else: deployed.
expect true  "backend code"                          backend/src/index.ts
expect true  "frontend code"                         "frontend/components/(recruiter)/Jobs.tsx"
expect true  "a migration"                           backend/src/db/migrations/0016_x.sql
expect true  "the Worker's configuration"            backend/wrangler.toml
expect true  "a dependency change"                   frontend/package-lock.json
expect true  "the workflow itself"                   .github/workflows/ci.yml
expect true  "this rule"                             .github/ci/needs-deploy.sh
expect true  "code beside a doc"                     docs/BACKLOG.md backend/src/routes/jobs.ts
expect true  "a path with a space"                   "frontend/public/my file.svg"

# Names that only look like documentation.
expect true  "a folder named like the docs folder"   backend/docs/handler.ts
expect true  "a file that ends in md but is not .md" frontend/lib/cmd
expect true  "markdown as code: an .mdx page"        frontend/app/help/page.mdx
expect true  "a source file with md in its name"     backend/src/readme.md.ts
expect true  "a folder that starts like docs"        docsite/handler.ts
expect true  "a tracker folder that is not at the root" backend/task_tracker/x.ts

# Nothing to compare (a first push, a rewritten history, a failed diff): deploy.
got=$(printf '' | sh "$here/needs-deploy.sh")
if [ "$got" = "true" ]; then echo "ok   no paths at all -> true"; else echo "FAIL no paths at all: wanted true, got $got"; fail=1; fi
got=$(printf '\n\n' | sh "$here/needs-deploy.sh")
if [ "$got" = "true" ]; then echo "ok   only empty lines -> true"; else echo "FAIL only empty lines: wanted true, got $got"; fail=1; fi

# ── The git side: what changed since production was last deployed ────────────
# .github/ci/paths-since-deploy.sh compares the commit with the ref that the
# workflow moves when a production deploy has finished — not with the push
# before this one. A run that was superseded in the queue, or that failed, did
# not finish a deploy; the next push must still carry its code, even when that
# push only touches docs.
#
# Nothing of the caller's git setup may reach the temporary repository: not a
# GIT_DIR (this can run from a hook), not signing, hooks or diff settings.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
tools=$(cd "$here" && pwd)
repo=$(mktemp -d)
trap 'rm -rf "$repo"' EXIT
git -C "$repo" init -q
git -C "$repo" config user.email ci@example.com
git -C "$repo" config user.name ci
commit() { git -C "$repo" add -A && git -C "$repo" commit -q -m "$1"; }
deployed() { git -C "$repo" update-ref refs/deploy/production HEAD; }

# since_deploy <true|false> <what>
since_deploy() {
  got=$(cd "$repo" && sh "$tools/paths-since-deploy.sh" HEAD | sh "$tools/needs-deploy.sh")
  if [ "$got" = "$1" ]; then
    echo "ok   $2 -> $got"
  else
    echo "FAIL $2: wanted $1, got $got"
    fail=1
  fi
}

mkdir -p "$repo/docs" "$repo/backend/src"
echo one > "$repo/backend/src/a.ts"; echo one > "$repo/docs/BACKLOG.md"; commit "first"
since_deploy true  "no deploy has been recorded yet"

deployed
since_deploy true  "nothing changed since the deploy (a re-run deploys again)"

echo two > "$repo/docs/BACKLOG.md"; commit "backlog"
since_deploy false "only the backlog changed since the deploy"

echo two > "$repo/backend/src/a.ts"; commit "code that never deployed (its run was superseded, or failed)"
echo three > "$repo/docs/BACKLOG.md"; commit "link the PR"
since_deploy true  "a docs-only push on top of code that never deployed"

deployed
git -C "$repo" mv backend/src/a.ts docs/a.ts; commit "move a source file into docs/"
since_deploy true  "a source file renamed into docs/ (its old path counts)"

deployed
git -C "$repo" mv docs/a.ts docs/b.ts; commit "rename inside docs/"
since_deploy false "a rename inside docs/"

# Production runs a commit that main no longer has (the branch was reset).
echo four > "$repo/backend/src/c.ts"; commit "a commit that will be thrown away"
deployed
git -C "$repo" reset -q --hard HEAD~1
echo five > "$repo/docs/BACKLOG.md"; commit "docs after the reset"
since_deploy true  "production runs code that main no longer has"

git -C "$repo" update-ref -d refs/deploy/production
since_deploy true  "the record of the deploy is gone"

exit $fail
