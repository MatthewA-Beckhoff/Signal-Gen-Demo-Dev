#!/bin/sh
# Short test output: one line per test plus measured values. Usage: scripts/run-tests.sh [files]
[ $# -eq 0 ] && set -- tests/*.test.js
node --test --test-concurrency=1 --test-reporter=tap "$@" 2>&1 |
  grep --line-buffered -E "^ *(not )?ok |^ *# |^ *(error|expected|actual):|^ +[A-Z][A-Za-z]+Error|assert\.|Timeout" | grep --line-buffered -vE "# (Subtest|suites|cancelled|skipped|todo)"
