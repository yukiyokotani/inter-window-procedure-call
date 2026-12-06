#!/usr/bin/env bash
# Model-check the iwpc v1 protocol (Iwpc.tla) and the window tree
# (tree/WindowTree.tla) with TLC.
#
#   ./check.sh                 every config here and in tree/ must pass
#   ./check.sh --mutants       every mutant in mutants/ and tree/mutants/ must be caught
#   ./check.sh --all           both of the above
#   ./check.sh --deep          the larger bounds in deep/ and tree/deep/ (nightly)
#   ./check.sh Iwpc.cfg ...    only the named configs (main, deep or mutant)
#
# TLC comes from a pinned tla2tools.jar release, downloaded once into
# .cache/ (gitignored) and checked against its SHA-256.  Full TLC output of
# each run is kept in .cache/out/<config>.out.
set -euo pipefail

TLA_VERSION="v1.7.4"
TLA_SHA256="936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
TLA_URL="https://github.com/tlaplus/tlaplus/releases/download/${TLA_VERSION}/tla2tools.jar"

here="$(cd "$(dirname "$0")" && pwd)"
cache="${here}/.cache"
jar="${cache}/tla2tools-${TLA_VERSION}.jar"

# Find a Java that runs: $JAVA_HOME, then PATH (macOS ships a stub `java`
# that exits non-zero), then Homebrew's keg-only openjdk.
find_java() {
  local candidates=()
  [[ -n "${JAVA_HOME:-}" ]] && candidates+=("${JAVA_HOME}/bin/java")
  command -v java >/dev/null 2>&1 && candidates+=("$(command -v java)")
  if command -v brew >/dev/null 2>&1; then
    local prefix
    prefix="$(brew --prefix openjdk 2>/dev/null || true)"
    [[ -n "$prefix" ]] && candidates+=("${prefix}/bin/java")
  fi
  local c
  for c in "${candidates[@]+"${candidates[@]}"}"; do
    if [[ -x "$c" ]] && "$c" -version >/dev/null 2>&1; then echo "$c"; return 0; fi
  done
  return 1
}
if ! JAVA="$(find_java)"; then
  echo "check.sh: no working java found (tried \$JAVA_HOME, PATH, brew openjdk); install a JDK 11 or newer and rerun." >&2
  exit 2
fi

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  else shasum -a 256 "$1" | cut -d' ' -f1; fi
}

if [[ ! -f "$jar" ]] || [[ "$(sha256 "$jar")" != "$TLA_SHA256" ]]; then
  mkdir -p "$cache"
  tmp="$(mktemp "${cache}/tla2tools.XXXXXX")"
  echo "check.sh: downloading tla2tools.jar ${TLA_VERSION}" >&2
  curl -fsSL -o "$tmp" "$TLA_URL"
  got="$(sha256 "$tmp")"
  if [[ "$got" != "$TLA_SHA256" ]]; then
    rm -f "$tmp"
    echo "check.sh: tla2tools.jar checksum mismatch (got ${got}, want ${TLA_SHA256}); refusing to run it." >&2
    exit 2
  fi
  mv "$tmp" "$jar"
fi

mkdir -p "${cache}/out" "${cache}/states"

# run_tlc <cfg path relative to spec/> -> sets $out (output file), returns TLC's exit code
run_tlc() {
  local cfg="$1" name dir="$here" module=Iwpc.tla
  name="$(echo "${cfg%.cfg}" | tr '/' '-')"
  out="${cache}/out/${name}.out"
  # Configs under tree/ check the companion module tree/WindowTree.tla.
  if [[ "$cfg" == tree/* ]]; then
    dir="${here}/tree"; module=WindowTree.tla; cfg="${cfg#tree/}"
  fi
  local start end
  start=$(date +%s)
  set +e
  (cd "$dir" && "$JAVA" -XX:+UseParallelGC -cp "$jar" tlc2.TLC \
      -workers auto -deadlock -cleanup \
      -metadir "${cache}/states/${name}" \
      -config "$cfg" "$module") >"$out" 2>&1
  local code=$?
  set -e
  end=$(date +%s)
  elapsed=$((end - start))
  return $code
}

summary() {
  grep -E "distinct states found|depth of the complete state graph search" "$1" | grep -v "^Progress" \
    | sed -e 's/^/    /' || true
}

failures=0

check_pass() {
  local cfg="$1"
  if run_tlc "$cfg" && grep -q "Model checking completed. No error has been found." "$out"; then
    echo "PASS  ${cfg}  (${elapsed}s)"
    summary "$out"
  else
    echo "FAIL  ${cfg}  (${elapsed}s) -- read ${out}"
    grep -E "^Error|is violated|were violated" "$out" | sed -e 's/^/    /' || true
    failures=$((failures + 1))
  fi
}

check_mutant() {
  local cfg="$1" expect pattern
  expect="$(sed -n 's/^\\\* expect: *//p' "${here}/${cfg}" | head -n1)"
  if [[ -z "$expect" ]]; then
    echo "BAD   ${cfg}: no '\\* expect: <Property>' line"; failures=$((failures + 1)); return
  fi
  if grep -qE "^PROPERTIES?" "${here}/${cfg}"; then
    pattern="Temporal properties were violated"
  else
    pattern="Invariant ${expect} is violated"
  fi
  run_tlc "$cfg" || true
  if grep -q "$pattern" "$out"; then
    echo "CAUGHT  ${cfg}  -> ${expect} violated  (${elapsed}s)"
  else
    echo "MISSED  ${cfg}  -> expected '${pattern}' -- read ${out}"
    grep -E "^Error|No error has been found" "$out" | sed -e 's/^/    /' || true
    failures=$((failures + 1))
  fi
}

mode="${1:-}"
case "$mode" in
  ""|--all|--mutants|--deep) ;;
  -h|--help) sed -n '2,13p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
esac

if [[ "$mode" == "" || "$mode" == "--all" ]]; then
  for cfg in $(cd "$here" && ls ./*.cfg | sed 's|^\./||'); do check_pass "$cfg"; done
  for cfg in $(cd "$here" && ls tree/*.cfg); do check_pass "$cfg"; done
fi
if [[ "$mode" == "--deep" ]]; then
  for cfg in $(cd "$here" && ls deep/*.cfg); do check_pass "$cfg"; done
  for cfg in $(cd "$here" && ls tree/deep/*.cfg); do check_pass "$cfg"; done
fi
if [[ "$mode" == "--mutants" || "$mode" == "--all" ]]; then
  for cfg in $(cd "$here" && ls mutants/*.cfg); do check_mutant "$cfg"; done
  for cfg in $(cd "$here" && ls tree/mutants/*.cfg); do check_mutant "$cfg"; done
fi
if [[ -n "$mode" && "$mode" != --* ]]; then
  for cfg in "$@"; do
    case "$cfg" in
      mutants/*|tree/mutants/*) check_mutant "$cfg" ;;
      *) check_pass "$cfg" ;;
    esac
  done
fi

if (( failures > 0 )); then
  echo "check.sh: ${failures} check(s) failed" >&2
  exit 1
fi
echo "check.sh: all checks as expected"
