# Web Components and formatter fences

Web Components are appropriate when document content declares a molecular view
but should not manage `MolvisApp` directly. Importing the elements bundle
registers the tags.

## Prefer a formatter in Markdown

Documentation pages use MolCrafts theme fences (`molvis`, `molvis-gallery`,
`molplot`). The theme turns Markdown into Web Components; the page loads
`@molcrafts/molvis-stage` at runtime.

For Python-Markdown with `attr_list` and `pymdownx.superfences`, register
`molvis.mdx.molvis_fence` for `molvis` and `molvis.mdx.molvis_gallery_fence`
for `molvis-gallery`. Both formatters check the source and attributes when
Markdown is converted.

To load a file, set `src` and leave the fence empty. The browser resolves the
URL relative to the published page. You can omit `format` when the filename
identifies the format.

````markdown
```molvis {src="structures/aspirin.sdf" width="100%" height="24rem" background="#f0f4ff"}
```
````

For inline text, omit `src` and specify `format`. Both fences require exactly
one source. Binary trajectories (`dcd`, `trr`, `xtc`) always require `src`.

````markdown
```molvis {format="xyz" controls="view trajectory"}
3
name=water Connct="[0,1,0,2]"
O  0.0000  0.0000  0.0000
H  0.9572  0.0000  0.0000
H -0.2390  0.9266  0.0000
```
````

Set `width` and `height` to non-negative CSS lengths or percentages, such as
`420px` or `80%`. Zero can be unitless. Both fences accept a `background` of
six or eight hex digits with an optional `#` prefix. The last two digits
specify opacity when present.

The viewer also accepts `controls`, `modes`, `mode`, and `representation`.
Include `view` whenever you specify `modes`.

## Representation gallery

The `molvis-gallery` formatter accepts one `src` or one inline molecular source
and renders a card for every requested representation:

````markdown
```molvis-gallery {src="../assets/aspirin.sdf" format="sdf" representations="flat skeletal graph" rotation-speed="0.06"}
```
````

Omitting `representations` uses all ten styles. The visible canvases share one
engine/WebGL context. See the live [representation gallery](../../tutorial/representations.md).

## Direct HTML usage

HTML applications can declare the component themselves:

```html
<molvis-viewer
  src="/structures/caffeine.sdf"
  label="Caffeine"
  format="sdf"
  representation="spacefill"
  controls="view trajectory"
></molvis-viewer>

<molvis-style-gallery
  src="/structures/caffeine.sdf"
  label="Caffeine"
  representations="graph ball-and-stick"
></molvis-style-gallery>
```

Use `label` to name the structure for screen readers. In this example, the viewer
canvas is named “Caffeine” and the gallery canvases are named “Caffeine rendered
as Graph” and “Caffeine rendered as Ball and Stick”. Changing `label` updates the
names as plain text without reloading the structure.

If `label` is missing or blank, both elements use the decoded filename without
its final extension. For example, `src="run%201.v2.xyz?frame=3"` gives “run 1.v2”.
Inline sources default to “Molecular structure”.

Both `<molvis-viewer>` and `<molvis-style-gallery>` infer the format from
the `src` filename, ignoring the query string and fragment. For a packed
record, use `src="/runs/run.mrec.zip"` and omit `format`.

Set `format` for inline text or a URL without a recognizable filename.
It overrides filename inference and accepts a format ID or a registered
extension without the dot, case-insensitively. For example, `mol` selects
`sdf`, `lammpstrj` selects `lammps-dump`, `extxyz` selects `xyz`, and
`PDB` selects `pdb`. An unknown value produces an error listing the accepted
names.

Listen for `molvis:ready` before reading `element.app`; listen for
`molvis:error` to surface fetch, format, or configuration failures. Removing the
element aborts pending fetches and destroys its app.

Use `<molvis-viewer engine="shared" src="/structures/aspirin.sdf"></molvis-viewer>`
to share one WebGL context across previews. Omit `controls`, `modes`, and
`mode`. Shared viewers have no panels and keep camera navigation in View.
Changing `mode` or calling `element.app.setMode()` after load cannot switch to
Select, Edit, Manipulate, or Measure. For those modes, use the default
`engine="own"` and include them alongside `view` in `modes`.

Each shared canvas keeps its last image while idle. Changing the background,
representation or displayed trajectory frame wakes only that viewer. After
`molvis:ready`, you can update the `background` and `representation` attributes
or call methods such as `element.app.setBackgroundColor("#124D54")`,
`element.app.applyVisualPreset("spacefill")` and `element.app.seekFrame(1)`.

The canvas draws two frames to settle after the last change. Offscreen
changes wait until the viewer is visible again. Removing the element
unsubscribes its view and cancels pending draws. Removing the last shared
viewer also disposes the engine.

### Change a mounted viewer

After `molvis:ready`, use `setAttribute` to update the current app. This
example assumes the viewer declares `modes="view select"`.

```js
viewer.addEventListener("molvis:error", ({ detail }) => {
  console.error(detail.attribute, detail.error.message);
});
viewer.setAttribute("mode", "select");
viewer.setAttribute("representation", "flat");
viewer.setAttribute("background", "#203040FF");
```

The same rules apply as on first load. The mode must be enabled in `modes`
(only `view` by default and on shared viewers). If the host changes
`enabledModes` through `app.setConfig()`, the requested mode must also be
enabled in the app's current configuration. Use a
[representation preset](../../tutorial/representations.md) and a six- or
eight-digit hex background with an optional `#`. Removing `mode` restores
`view`, removing `representation` restores `ball-and-stick`, and clearing
`background` reloads the viewer with its default color.

If a live update fails, including a rejected preset change, the viewer
disposes the app and emits `molvis:error`. For these updates,
`event.detail.attribute` identifies the attribute and `event.detail.error`
describes the failure. Correct the attribute and wait for `molvis:ready`
before using the new app. Failures from superseded presets or previous
mounts are ignored.

Continue with [Lifecycle](lifecycle.md).
