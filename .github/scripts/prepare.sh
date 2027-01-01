#!/usr/bin/env bash
# What a check needs before it can run, here and on GitHub: the first command of
# the checks in ci.toml. In a new worktree it builds; after that it only compares.
#
#   prepare.sh wasm    @molcrafts/molwasm from ../molpy, then the npm workspace
#   prepare.sh wheel   python/.venv with a wheel of ../molpy; use `uv run --no-sync`
#
# Worktrees side by side share ../molpy and what is built there. On GitHub the
# builds stay in .ci-cache/ (a `cache` in ci.toml) from run to run.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

kind=${1:-}
cache=.ci-cache/$kind
[ -d ../molpy ] || { echo "../molpy is missing: run \`molci partners\`" >&2; exit 1; }

# ../molpy as it is, with what is not committed there, and how it is built.
molpy_key() {
  {
    git -C ../molpy rev-parse HEAD
    git -C ../molpy diff HEAD
    git -C ../molpy ls-files --others --exclude-standard -z |
      (cd ../molpy && xargs -0 -r cat)
    cat .github/scripts/prepare.sh
    grep '"build:molwasm"' package.json
  } | git hash-object --stdin
}

has() { [ "$(cat "$1" 2>/dev/null)" = "$2" ]; }

case $kind in
wasm)
  key=$(molpy_key)
  pkg=../molpy/molwasm/pkg
  new=pkg.$$ # renamed when complete: another worktree may be using pkg
  trap 'rm -rf "../molpy/molwasm/$new" "$pkg.old.$$"' EXIT
  if ! has "$pkg/.built-from" "$key"; then
    if has "$cache/.built-from" "$key"; then
      cp -R "$cache" "../molpy/molwasm/$new"
    else
      for tool in wasm-pack wasm-opt; do
        command -v "$tool" >/dev/null ||
          { echo "$tool is not installed: docs/development/testing.md, Partners" >&2; exit 127; }
      done
      MOLWASM_OUT=$new npm run build:molwasm
      echo "$key" > "../molpy/molwasm/$new/.built-from"
    fi
    # Another worktree may do the same now. Unlike mv, rename() never moves a
    # directory into one that exists; whoever comes first has built the same.
    for _ in 1 2 3; do
      if has "$pkg/.built-from" "$key"; then break; fi
      mv "$pkg" "$pkg.old.$$" 2>/dev/null || true
      node -e 'fs.renameSync(...process.argv.slice(1))' "../molpy/molwasm/$new" "$pkg" \
        2>/dev/null || true
      rm -rf "$pkg.old.$$"
    done
    has "$pkg/.built-from" "$key" || { echo "cannot replace $pkg" >&2; exit 1; }
  fi
  if [ -n "${CI:-}" ] && ! has "$cache/.built-from" "$key"; then
    rm -rf "$cache"
    mkdir -p .ci-cache
    cp -R "$pkg" "$cache"
  fi

  installed=node_modules/.installed-from
  key=$(cat package.json ./*/package.json .npmrc "$pkg/package.json" | git hash-object --stdin)
  if ! has "$installed" "$key"; then
    npm install --prefer-offline
    echo "$key" > "$installed"
  fi
  ;;
wheel)
  key=$(molpy_key)
  export UV_PYTHON=${UV_PYTHON:-3.12}
  installed=python/.venv/.installed-from
  if ! has "$cache/.built-from" "$key"; then
    rm -rf "$cache"
    # A test build: molpy's release profile (codegen-units 1, LTO) is for the
    # published wheel; these tests need its behaviour, not its speed.
    CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 \
      uv build --wheel ../molpy/molpy --out-dir "$cache"
    echo "$key" > "$cache/.built-from"
  fi
  key="$UV_PYTHON $key $(git hash-object python/pyproject.toml)"
  if ! has "$installed" "$key"; then
    # Everything but molpy as resolved, then the wheel.
    uv sync --project python --extra dev --extra docs --no-install-package molcrafts-molpy
    uv pip install --python python/.venv --no-index --find-links "$cache" --reinstall-package \
      molcrafts-molpy molcrafts-molpy
    echo "$key" > "$installed"
  fi
  ;;
*)
  echo "usage: $0 wasm|wheel" >&2
  exit 2
  ;;
esac
