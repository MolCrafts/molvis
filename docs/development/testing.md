# Testing

Use the owning package's unit tests for each change. Tests mirror source:
`src/foo/bar.ts` maps to `tests/foo/bar.test.ts`. Keep outbound dependencies
behind narrow interfaces and inject fakes so a package can pass independently.

Build shared artifacts when required by package imports, then run the relevant
commands from the repository root:

```bash
npm run build
npm run typecheck
npm run test:core
npm run test:stage
npm run test:stage-viewer
npm run test:sketch
npm run test:sketch-viewer
npm run test:plugin
npm run test:page
npm run test:vsc-ext
npm run test:python
npm run test:js       # core, stage, stage-viewer, sketch, sketch-viewer, plugin, page
npm test              # JavaScript, Python, and VS Code suites
```

## Node unit tests

TypeScript unit suites use `@rstest/core` in plain Node, except the VS Code
suite, which uses mocha over TypeScript output. Python uses pytest. Follow
`.nvmrc` for the supported Node version.

A unit test does not require DOM/custom elements, canvas, OPFS, a browser,
a network peer, a server, a subprocess, or an external binary. Do not add DOM
shims, browser mode, e2e/integration directories, performance thresholds,
golden locks, or source-text assertions. Inject a fake at the dependency seam.
Tests do not read built artifacts or assert package size; packaging checks own
those concerns.

## React page and notebook hosts

Run `npm run test:browser` from the repository root after building the engine
packages. Playwright builds the page and serves its production output on a free
port, or on `MOLVIS_BROWSER_PORT` if that is set. Use the Chromium revision for the pinned Playwright
release. The cases in `page/browser` exercise the page entry and the notebook's
`window.MolvisApp.mount` integration. Use role and accessible name to drive
interactions. Name the applicable UI constitution clause in the test.

Run `npm run check:ui` to check the page, plugin SDK, sketch viewer, VS Code
page webview, and native Stage and Sketch hosts against the UI constitution.
Each workspace declares its specialist libraries and host styles in
`ui-conformance.json`.

## A test must be able to fail

Assert observable behavior, including invalid inputs and failure paths. Avoid
comparing literals to themselves, testing that a static import exists, or
letting an assertion disappear behind an unconditional success branch.

Choose inputs that distinguish the intended outcomes. Verify that the test or
contract guard fails when the defect is present, including type-level guards.
Assert individual terms when an aggregate could hide an error. Keep randomness
seeded and results independent of timing.

## One module, its own tests

Keep a module's coverage in its mirrored test file rather than duplicating it
across directories. Small local helpers can remain local. Reuse existing
fixtures and WASM setup when their contracts fit.

Plugin tests use `fakePluginAPI` from `@molcrafts/molvis-plugin/testing`, which
is checked against the public API type. A test must not depend on full app
startup, a sibling package's concrete implementation, or another test's state.

Add a new package suite to the appropriate root test command in the same
change. Python's command bindings, `python/src/molvis/commands/registry.json`,
are generated from the stage command registry by `npm run gen:python-commands`;
`stage/tests/commands/python_bindings.test.ts` fails while the committed copy
is stale, and `Molvis.send_cmd` refuses any call the registry would, so a
Python method that drifts fails in the Python suite. Keys and wire dtypes are
covered by `python/tests/test_wire_parity.py`.

## CI

The checks are listed in `.github/ci.toml`. Install `molci` once per machine and
the hooks once per clone (`npm install` runs `pre-commit install` too):

```bash
uv tool install "molcrafts-ci @ git+https://github.com/MolCrafts/molcrafts-ci@v1"
uvx pre-commit install
```

- A commit runs Biome and Ruff on its own files.
- A push runs what it affects. `js`: package graph, MolRS gateway, synchronized
  versions, UI conformance, `build:packages`, then the typechecks and unit suites
  of the packages that the branch changes and of every package that uses one of
  them. `python`: the Python suite. `page`: the full build, package budgets, the
  page public-path guard and the browser tests. `docs`: the strict build of the
  manual.
- GitHub repeats all of them on Linux for a pull request into `master` or from a
  fork, and `python` also on macOS after the merge into `master`.

A new worktree needs no setup. Each check starts with `.github/scripts/prepare.sh`,
which builds MolWASM or the molpy wheel from `../molpy` and installs the workspace
when something is missing or out of date, and otherwise only compares. Worktrees in
one folder share `../molpy` and its MolWASM build.

`molci check js` runs one check by hand. The scheme is described in
[molcrafts-ci](https://github.com/MolCrafts/molcrafts-ci/blob/dev/docs/ci.md).

`build:packages` owns the Wireit graph for core, Stage, Sketch, plugins, and
both viewers. `build` reuses that graph and builds the page, Python bundles,
and extension. Keep dependency ordering in this graph.

For documentation changes, run:

```bash
MOLVIS_SKIP_UI_BUILD=1 uv run --project python --extra docs zensical build --strict
```

## Partners

Python and MolWASM use the same unified MolPy checkout: `../molpy/molpy` for
Python and `../molpy/molwasm/pkg` for TypeScript. `[partners]` in
`.github/ci.toml` names the version, a tag, for the tests and the releases. `python/uv.lock` is
not tracked: it would record the local sibling checkout's metadata, not the pin.

Building MolWASM needs rustup, wasm-pack and Binaryen's `wasm-opt`; rustup installs
the toolchain and target that molpy pins. CI uses the versions in
[setup-wasm](https://github.com/MolCrafts/molcrafts-ci/blob/v1/actions/setup-wasm/action.yml).
After changing sibling Rust source:

```bash
molci check js
```

Only core imports MolRS/MolWASM directly; other packages use
`@molcrafts/molvis-core/molrs`. Use concrete column types from that gateway.
Domain IDs use `BigUint64Array`; GPU/display indices use `Uint32Array`. Force
field fixtures must provide explicit bond order as well as endpoints.

## Release

Keep the shared version synchronized (`npm run check:versions`). Release
workflows build and dry-run their artifacts before publishing an upstream
`v*` tag. npm publishes the checked tarballs; VSIX packaging uses the existing
`vscode:prepublish` lifecycle. `check:molrs-release` rejects development/local
MolWASM dependencies, which must be replaced with a compatible published
version before release; a manual dry run reports this and still builds and packs
every artifact. `@types/vscode` stays on the minor version in `engines.vscode`,
or `vsce` refuses to package the extension. Read `release.yml` and `nightly.yml` for publication
configuration rather than duplicating it in test scripts.
