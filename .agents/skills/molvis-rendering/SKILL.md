---
name: molvis-rendering
description: Implement MolVis 3D rendering, visual presets, atom and bond materials, selection, picking, and canvas edits. Use when changing Artist, shaders, render settings, draw modifiers, SceneIndex, or scene rebuild behavior.
---

# MolVis rendering

## Keep visual responsibilities separate

| Concern                             | Canonical owner                                         |
| ----------------------------------- | ------------------------------------------------------- |
| Molecular geometry and radii        | `stage/src/artist/representation.ts`                    |
| Atom/bond surface response          | `stage/src/artist/material.ts`                          |
| Element palette and data colors     | Theme/color state in `StyleManager` and color modifiers |
| Lighting, effects, device quality   | Separate settings in `stage/src/settings.ts`            |
| Complete coordinated look           | `stage/src/artist/visual_preset.ts`                     |
| Render implementation and snapshots | Artist/shaders and `MolvisRenderer`                     |

- Materials (`matte`, `glossy`, `illustrative`, `unlit`) describe shading and
  specular response, independent of geometry, data colors, lighting, and backend.
  Adding a material does not require another renderer.
- `Representation` controls geometry. `flat` is a complete visual preset,
  not a geometry ID; `metal-tube` controls element visibility.
- Atom and bond materials are independent. Surfaces and ribbons own their
  style contracts; do not silently apply atom/bond settings to them.
- Reuse `StyleManager`, the material/representation catalogs, and engine
  commands. Material-only edits update uniforms without rebuilding buffers.
- A visual preset applies geometry, atom/bond materials, outline settings, and
  bond-color routing as one undoable operation. It preserves palette, data
  colors, background, lighting, and device quality.
- `MolvisRenderer` remains the snapshot facade. New scene operations belong on
  the app/commands rather than in a parallel renderer API.

Current public behavior is documented in
[Molecular representations](../../../docs/tutorial/representations.md).

## Molecular objects

A `MolecularObject` (`stage/src/scene/molecular_object.ts`) owns one
object's System (playhead), `ModifierPipeline`, `SceneIndex`, `Artist` and
the `TransformNode` every one of its layers hangs under. Objects share only
`SceneServices` (scene, camera, `StyleManager`, settings, events, overlays).
`MolvisApp.primary` is the scene's object; `app.artist`, `app.system` and
`app.modifierPipeline` are its parts.

- Modifiers reach their object through `PipelineContext.object`
  (`ctx.object.artist`, `ctx.object.system`, `ctx.object.services`), and
  `applyVisibility(object, visible)` receives it. Never reach for the app.
- An object's meshes parent to `object.root`; do not freeze their world
  matrices or look them up by global name (the Artist holds `boxMesh`).
- Positions inside a layer are object-local; screen projection uses the
  root's world matrix.
- Representation is a draw parameter, not only global state: an Artist
  draws `owner.representation()`, and `StyleManager.getAtomStyle` /
  `getTypeStyle` / `getBondStyle` take the representation to size by.
- `object.layers` (`RepresentationLayers`) are extra drawings over the
  pipeline's default one: `{ selection, representation, style, visible }`.
  Each draws through its own `LayerDrawing` (own SceneIndex and Artist,
  meshes under `object.root`) from `frame.subset("atoms", rows)`, so an atom
  several layers select is drawn once per layer. Layers are display-only:
  picking, selection and edits stay on the default drawing.

## Occlusion and captures

Ambient occlusion and soft shadows (`effects.ssao`, `effects.shadows`) come
from the impostor G-buffer, not Babylon's SSAO: the `gbuffer` impostor
variant writes the ray-traced sphere/cylinder view normal and view z
(`stage/src/render/gbuffer.ts`), so occlusion sees the true surfaces rather
than the billboard quads' depth. `OcclusionRenderer` draws one noisy sample
at a time (kernel and light rotated by the sample index).

- The viewport (`OcclusionPass`) folds one sample per frame into a
  per-pixel running mean, restarted when the camera moves or a pixel's depth
  changes, and composites it first on the camera, in linear light.
- `captureImage` (`stage/src/render/capture.ts`) renders any size in tiles
  of at most 4096 px, each the mean of jittered samples (default 4, 16 with
  occlusion), at full chunk LOD. With occlusion each tile renders a 256 px
  guard band so rays near its edge find their occluders: no seams. The
  tiling arithmetic is pure (`capture_plan.ts`) and unit-tested.
- Uniforms set inside a material's `onBind`, or an `EffectWrapper` draw, go
  to the bound effect (`material.getEffect()`, `onApplyObservable`): stored
  `ShaderMaterial` values upload before `onBind` fires.

## Update versus rebuild

`frameUpdateKind` in `stage/src/system/trajectory.ts` (molrs `frameChange`)
decides the pipeline pass's `changeKind`.

- `position`: update existing buffers only. Do not register Frames again or
  recreate `ImpostorState`.
- `full`: reset topology once in `MolecularObject.render`, before Draw steps,
  then rebuild. Individual layer registration never resets topology; Bonds
  may register before Particles.
- Carry this verdict through `PipelineContext` and `frame-rendered`. Consumers
  must not infer topology changes from row counts: equal-count swaps exist.

For canvas interaction, export, edit overlays, and selection remapping, read
[SceneIndex contracts](references/canvas-sceneindex.md). For coordinate and
WASM lifetime changes, also read [molvis-data-flow](../molvis-data-flow/SKILL.md).
