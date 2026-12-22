# MolVis

[![CI](https://img.shields.io/github/actions/workflow/status/MolCrafts/molvis/test.yml?label=CI)](https://github.com/MolCrafts/molvis/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/@molcrafts/molvis-stage?label=npm)](https://www.npmjs.com/package/@molcrafts/molvis-stage)
[![PyPI](https://img.shields.io/pypi/v/molcrafts-molvis?label=PyPI)](https://pypi.org/project/molcrafts-molvis/)
[![License](https://img.shields.io/badge/license-BSD--3--Clause-blue)](LICENSE)

## Vision

A selection made by eye should be useful in the next calculation. MolVis
brings molecular inspection and editing into the analysis workflow, so a
researcher can move between a 3D view and a script while working on the same
structure.

## Example

Given a page element named `container` and a PDB file served at
`/structure.pdb`, the following code mounts the viewer and loads the structure.

```typescript
import { mountMolvis } from "@molcrafts/molvis-stage";
import { loadFileContent } from "@molcrafts/molvis-stage/io";

const app = mountMolvis(container);
await app.start();

const text = await fetch("/structure.pdb").then((r) => r.text());
await loadFileContent(app, text, "structure.pdb");
```

In Python, `frames` is a sequence of molpy snapshots. The modifier below
computes each atom’s height relative to the lowest atom in that snapshot.
Select `height` in the colour modifier to inspect the result.

```python
import numpy as np
import molvis as mv

stage = mv.Stage()
stage.set_trajectory(frames)

@stage.python_modifier(name="Height above the slab")
def height(frame, frame_index):
    atoms = frame["atoms"]
    z = np.asarray(atoms["z"])
    atoms["height"] = z - z.min()
    return frame

stage.add_modifier("Color by Property")
```

## One viewer across environments

The web application, editor extension and notebook viewer share a viewport and
command model. A script can add a quantity to each atom, the viewer can map it
to colour, and a selection can return to the script as molecular data.

The browser uses [molpy](https://github.com/MolCrafts/molpy) for file parsing,
topology perception and analysis. The modifier pipeline describes how a
structure becomes the scene on screen.

## Installing MolVis

| Interface                 | Package                        | Install                                                                                                                                            |
| ------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web, 3D and 2D            | npm `@molcrafts/molvis`        | `npm install @molcrafts/molvis`                                                                                                                    |
| Web, 3D only              | npm `@molcrafts/molvis-stage`  | `npm install @molcrafts/molvis-stage`                                                                                                              |
| Web, 2D only              | npm `@molcrafts/molvis-sketch` | `npm install @molcrafts/molvis-sketch`                                                                                                             |
| Python ≥ 3.12 and Jupyter | PyPI `molcrafts-molvis`        | `pip install molcrafts-molvis`                                                                                                                     |
| VS Code ≥ 1.120           | extension `molcrafts.molvis`   | [Marketplace](https://marketplace.visualstudio.com/items?itemName=molcrafts.molvis) or [Open VSX](https://open-vsx.org/extension/molcrafts/molvis) |

The npm packages are ES modules targeting ES2022 and need a browser with
WebAssembly and WebGL2. Headless rendering from Python additionally needs
`pip install 'molcrafts-molvis[headless]'` and a Playwright Chromium.

## Building from source

Node.js 22 is required. The WebAssembly kernels are taken from a molpy checkout
placed next to this repository and must be built before the dependencies are
installed; this needs the Rust toolchain pinned by molpy, the
`wasm32-unknown-unknown` target, `wasm-pack` and Binaryen.

```bash
git clone https://github.com/MolCrafts/molvis.git
git clone https://github.com/MolCrafts/molpy.git
cd molvis
npm run build:molwasm
npm install
npm run build:packages
npm run typecheck
npm test
```

`npm run dev:page` serves the application with live reload and `npm run lint`
runs the static checks.

## Documentation

- [The manual](https://docs.molcrafts.org/molvis/) is the entry point.
- [Tutorial](https://docs.molcrafts.org/molvis/tutorial/): frames, camera,
  representations, selection, the modifier pipeline, trajectories and export
- Interface guides for [web and TypeScript](https://docs.molcrafts.org/molvis/interfaces/web/),
  [Python and Jupyter](https://docs.molcrafts.org/molvis/interfaces/python/)
  and [VS Code](https://docs.molcrafts.org/molvis/interfaces/vscode/)
- [Agent workflows](https://docs.molcrafts.org/molvis/interfaces/python/agents/):
  RPC control, selection feedback and review records
- [Development](https://docs.molcrafts.org/molvis/development/): embedding,
  writing modifiers, commands and plugins, headless rendering, testing and
  render benchmarks
- API reference for [TypeScript](https://docs.molcrafts.org/molvis/api/typescript/)
  and [Python](https://docs.molcrafts.org/molvis/api/python/)
- [Issue tracker](https://github.com/MolCrafts/molvis/issues)

## Directory organization

- [`core`](core): `@molcrafts/molvis-core`, the gateway to the molpy
  WebAssembly kernels and the element catalogue shared by both engines
- [`stage`](stage): `@molcrafts/molvis-stage`, the 3D engine: rendering,
  commands, modes, modifier pipeline, analysis, I/O and RPC
- [`sketch`](sketch): `@molcrafts/molvis-sketch`, the 2D structure editor
- [`stage-viewer`](stage-viewer), [`sketch-viewer`](sketch-viewer): The custom
  elements `molvis-viewer` and `molvis-sketch`, which embed each engine in a
  document
- [`plugin`](plugin): `@molcrafts/molvis-plugin`, the plugin authoring SDK
- [`page`](page): The React application shipped inside the Python package and
  the VS Code extension
- [`python`](python): The Python package `molcrafts-molvis`
- [`vsc-ext`](vsc-ext): The VS Code extension
- [`src`](src): Entry points of the umbrella package `@molcrafts/molvis`, which
  re-exports the stage, the sketch and the plugin SDK
- [`vendor`](vendor): Pinned archive of the MolCrafts user-interface
  conformance checker, which is not on npm
- [`docs`](docs): Sources of the manual

All packages are released together under one version number.

## Contributing

Contributions are welcome. The
[development guide](https://docs.molcrafts.org/molvis/development/) describes
the architecture, the extension points and the testing rules.

## License

MolVis is distributed under the [BSD 3-Clause License](LICENSE).

## Capabilities

- Rendering
  - Representations: ball-and-stick, flat, ball-and-tube, tube, metal-tube,
    wireframe, bubble, spacefill, skeletal, graph
  - Molecular surfaces and coordination polyhedra
  - Vector fields, displacement vectors and trajectory lines
  - Volumetric data: isosurfaces and volume clouds of cube and CHGCAR grids
  - Periodic cells: replication and slicing
- Interaction
  - Modes: view, select, edit, manipulate, measure
  - Picking: atoms, bonds, residues
  - Selection: by type, property, mask or expression
  - Measurement: distance, angle, dihedral
  - Editing: building and modifying atoms and bonds, with undo
- Modifier pipeline
  - Selection and visibility: select, expand, invert, hide, delete, hide
    hydrogens
  - Colouring: by type, by property, assigned colour
  - Structure: bond computation, affine transformation, replication, slicing
  - Trajectories: unwrapping, smoothing, camera tracking
  - Analysis modifiers: clusters, Steinhardt order parameters, solid–liquid
    classification, centre of mass, radius of gyration
  - Python functions as pipeline steps
- Analysis
  - Radial distribution functions
  - Mean-squared displacement
  - Cluster statistics
  - Ring perception
  - Shape descriptors
- File formats
  - Structures: PDB, XYZ and extended XYZ, CIF and mmCIF, SDF and MOL, MOL2,
    GRO, LAMMPS data, VASP POSCAR
  - Volumetric data: Gaussian cube, VASP CHGCAR
  - Trajectories: LAMMPS dump, DCD, XTC, TRR
  - Records: MolRec (`.mrec`) stores and live frame streams
- 2D sketching
  - Canvas editor for structural formulae with fragment templates
  - SMILES input
  - SVG export
- Scripting
  - Python package: drawing molpy frames, styles, selection events, snapshots
  - Hosts: browser tab, Jupyter cell, headless Chromium
  - Batch rendering of images and video
  - JSON-RPC control for agents
