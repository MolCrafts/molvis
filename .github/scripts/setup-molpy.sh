#!/usr/bin/env bash
# `setup` of the checks in ci.toml, on GitHub only: compile what this repository
# takes from ../molpy, then install the rest. Compiling takes minutes, so the
# result stays in .ci-cache/ (a `cache` in ci.toml) until ../molpy moves.
#
#   setup-molpy.sh wasm    @molcrafts/molwasm, then the npm workspace. The shell
#                          form of .github/actions/setup-source, which release.yml
#                          and nightly.yml use: change both.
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
    # Build-tool pins, matching molpy master's shared WASM setup.
    wasm_pack=wasm-pack-v0.15.0-x86_64-unknown-linux-musl
    binaryen=version_133
    curl -fsSL "https://github.com/wasm-bindgen/wasm-pack/releases/download/v0.15.0/$wasm_pack.tar.gz" | tar -xz -C "$RUNNER_TEMP"
    curl -fsSL "https://github.com/WebAssembly/binaryen/releases/download/$binaryen/binaryen-$binaryen-x86_64-linux.tar.gz" | tar -xz -C "$RUNNER_TEMP"
    PATH="$RUNNER_TEMP/$wasm_pack:$RUNNER_TEMP/binaryen-$binaryen/bin:$PATH" npm run build:molwasm
    cp -r "$pkg" "$out/pkg"
  fi
  rm -rf "$pkg"
  cp -r "$out/pkg" "$pkg"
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
