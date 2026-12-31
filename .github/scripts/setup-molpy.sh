#!/usr/bin/env bash
# `setup` of the checks in ci.toml, on GitHub only: compile what this repository
# takes from ../molpy, then install the rest. Compiling takes minutes, so the
# result stays in .ci-cache/ (a `cache` in ci.toml) until ../molpy moves.
#
#   setup-molpy.sh wasm    @molcrafts/molwasm, then the npm workspace; also run by
#                          .github/actions/setup-source for release.yml and nightly.yml
#   setup-molpy.sh wheel   python/.venv, with molpy as a wheel
set -euo pipefail

kind=$1
out=.ci-cache/$kind
key="$(git -C ../molpy rev-parse HEAD) $(git hash-object "$0" package.json)"
built=false
[ "$(cat "$out/key" 2>/dev/null)" = "$key" ] && built=true
$built || { rm -rf "$out"; mkdir -p "$out"; }

case $kind in
wasm)
  pkg=../molpy/molwasm/pkg
  if ! $built; then
    npm run build:molwasm
    cp -R "$pkg" "$out/pkg"
  fi
  rm -rf "$pkg"
  cp -R "$out/pkg" "$pkg"
  npm install
  ;;
wheel)
  # A test build: molpy's release profile (codegen-units 1, LTO) is for the
  # published wheel; these tests need its behaviour, not its speed.
  $built || CARGO_PROFILE_RELEASE_LTO=false CARGO_PROFILE_RELEASE_CODEGEN_UNITS=16 \
    uv build --wheel ../molpy/molpy --out-dir "$out"
  # Everything but molpy as resolved, then the wheel; UV_NO_SYNC keeps `uv run`
  # from building the editable path source over it.
  UV_PYTHON=$(python -c 'import sys; sys.stdout.write("%d.%d" % sys.version_info[:2])')
  export UV_PYTHON
  uv sync --project python --extra dev --extra docs --no-install-package molcrafts-molpy
  uv pip install --python python/.venv --no-index --find-links "$out" molcrafts-molpy
  echo "UV_NO_SYNC=1" >> "$GITHUB_ENV"
  ;;
*)
  echo "usage: $0 wasm|wheel" >&2
  exit 2
  ;;
esac

echo "$key" > "$out/key"
