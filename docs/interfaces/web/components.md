# Web Components and formatter fences

Web Components are appropriate when document content declares a molecular view
but should not manage `MolvisApp` directly. Importing the elements bundle
registers the tags.

## Prefer a formatter in Markdown

Documentation pages use MolCrafts theme fences (`molvis`, `molvis-gallery`,
`molplot`). The theme turns Markdown into Web Components; the page loads
`@molcrafts/molvis-stage` at runtime.

The `molvis` formatter validates its attributes and safely stores inline source
inside the generated component:

````markdown
```molvis {format="xyz" controls="view trajectory"}
3
name=water Connct="[0,1,0,2]"
O  0.0000  0.0000  0.0000
H  0.9572  0.0000  0.0000
H -0.2390  0.9266  0.0000
```
````

Author-facing options include `format`, `controls`, `modes`, `mode`,
`representation`, `background`, `width`, and `height`. View mode is always
retained as a safe fallback.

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
  src="/structures/aspirin.sdf"
  format="sdf"
  representation="spacefill"
  controls="view trajectory"
></molvis-viewer>
```

Listen for `molvis:ready` before reading `element.app`; listen for
`molvis:error` to surface fetch, format, or configuration failures. Removing the
element aborts pending fetches and destroys its app.

Use `<molvis-viewer engine="shared" src="/structures/aspirin.sdf"></molvis-viewer>`
to share one WebGL context across previews. Omit `controls`, `modes`, and
`mode`. Shared viewers have no panels and keep camera navigation in View.
Changing `mode` or calling `element.app.setMode()` after load cannot switch to
Select, Edit, Manipulate, or Measure. For those modes, use the default
`engine="own"` and include them alongside `view` in `modes`.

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
