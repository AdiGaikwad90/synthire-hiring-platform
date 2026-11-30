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

# Nothing to compare (a first push, a rewritten history, a failed diff): deploy.
got=$(printf '' | sh "$here/needs-deploy.sh")
if [ "$got" = "true" ]; then echo "ok   no paths at all -> true"; else echo "FAIL no paths at all: wanted true, got $got"; fail=1; fi
got=$(printf '\n\n' | sh "$here/needs-deploy.sh")
if [ "$got" = "true" ]; then echo "ok   only empty lines -> true"; else echo "FAIL only empty lines: wanted true, got $got"; fail=1; fi

exit $fail
