# `@molcrafts/molvis-core` (workspace-private)

Shared MolVis **core**: the monorepo’s sole `@molcrafts/molwasm` import face,
element catalog, and framework-free controls shared by the 2D and 3D hosts.

**Not a consumer-facing product.** Product packages:

- `@molcrafts/molvis-sketch` — 2D
- `@molcrafts/molvis-stage` — 3D
- `@molcrafts/molvis` — root umbrella (re-exports both)

## Imports

```ts
import { Conformer, Frame } from "@molcrafts/molvis-core/molrs";
import {
  normalizeElement,
  PeriodicTable,
  PeriodicTableElements,
} from "@molcrafts/molvis-core/elements";
```

Do **not** import `@molcrafts/molwasm` from sketch, stage, or page.

### Worker cancellation

`WorkloadHost` from `@molcrafts/molvis-core/workload` returns a ticket from
`submit()` immediately. Call `host.cancel(ticket.id)` even while the worker
is starting. Repeated calls and unknown or finished IDs are ignored.

- With `cancelMode: "reject"`, cancellation rejects both pending ticket
  promises with `WorkloadCancelledError`. Before dispatch, the job stays
  local and its transfer buffers remain usable. After dispatch, cancellation
  asks the worker to stop at its next checkpoint. An early result keeps its
  value.
- With the default `"resolve-partial"`, the worker still receives the job
  and its buffers. A cancellation during startup reaches the worker before
  the job starts, so it can return a partial result at its first checkpoint.
  The worker's terminal reply settles `completion`.

### Worker failures

`WorkloadHost` from `@molcrafts/molvis-core/workload` terminates its worker on
an error event, an unreadable reply (`messageerror`), or a `readyTimeoutMs`
expiry. Pending jobs and any pending `whenReady()` reject with the host name.
Calling `cancel()` or `dispose()` afterward is safe. The next `get()` on a
`createWorkloadSingleton` starts a fresh host. Retry failed jobs explicitly.

An exception from `onProgress` is logged. The job can still resolve early
and report its final result.

### Image export

The page exports Stage raster captures. The Sketch composer exports editable SVG
artwork and raster images. Both use the crop and print-resolution primitives in
`@molcrafts/molvis-core/image-crop` and the browser file sink in
`@molcrafts/molvis-core/save-file`.

### Element picker

The periodic-table picker is a native Web Component. Registration is explicit
so importing the default core barrel never mutates the global custom-element
registry:

```ts
import {
  defineMolvisElementPicker,
  type MolvisElementPickerElement,
} from "@molcrafts/molvis-core/element-picker";

defineMolvisElementPicker();

const picker = document.createElement(
  "molvis-element-picker",
) as MolvisElementPickerElement;
picker.value = "C";
picker.addEventListener("input", () => {
  console.log(picker.value);
});
```

Use the `compact` attribute in a toolbar and `disabled` to match native input
semantics. User selection emits bubbling, composed `input` followed by
`change`.

### Persistent source cache

`fingerprintFile(file, kind)` from `@molcrafts/molvis-core/opfs` gives repeated
opens of a local `File` a stable key. It uses the full filename, reader kind,
byte length and `lastModified`. Stage uses this key for trajectory indexes.
Files with identical metadata can still share a key, since fingerprinting
doesn't read the contents or include the parent directory.

To persist source bytes too, call `await OpfsBlobCache.set(key, file)`.
A failed write rejects. After a failed first write, `has(key)` returns
`false` and worker-side `openSync(key)` returns `null` even if an empty
file remains on disk. You can retry with the same key. A failed write
leaves other writers' committed bytes available, including a successfully
stored empty blob. The cache records empty commits with a separate marker.
Writes and evictions for one key run in sequence. Web Locks coordinate
tabs and workers when available. Otherwise the queue is local to the
current page or worker.
