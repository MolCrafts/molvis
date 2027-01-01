# VS Code troubleshooting

## The editor is blank

Open **MolVis: Show Output Channel** and VS Code's **Developer: Toggle Developer
Tools**. A blank canvas is usually one of three classes:

- WebGL/GPU initialization failed;
- a webview script or WASM asset failed to load;
- the file loader rejected the selected format/content.

On Linux, verify hardware acceleration is enabled and restart VS Code after
changing GPU flags.

## The file opens as text

Use **Open With… → Quick look**. Text formats intentionally have `option`
priority so installing MolVis does not unexpectedly replace the user's
editor choice; binary DCD/TRR/XTC open in Quick look by default.

## Save does not change the file

In **Sketch** or **Quick look (Sketch)**, document Save is unavailable even
for writable MOL and SDF files. Before closing or reloading, use **Save Sketch
document** to keep an editable JSON copy under a new name. **Export image…**
produces an image only. See [Save semantics](quick-view.md#save-semantics).

In the 3D editors, Save only commits edits to the scene in memory. To write a
file, right-click the canvas and choose **Export**. If the export fails, confirm
that:

- the format you need is in the **Export** menu, which lists the formats MolVis
  can write;
- the destination folder is writable;
- the Output channel does not report an export or save error.

## A large file never appears

Check transfer and memory messages in the Output channel.

- **Structure files** (LAMMPS data, POSCAR, …) open as one frame. MolVis does
  not refuse them for size. A VS Code `TextDocument` path is still capped at
  ~50 MB — use Quick look / Stage, not the text editor.
- **Streamable trajectories** of 16 MiB or more on a `file:` URI open by
  range (`openUri` / `readRange`), including dumps of 512 MiB and larger.
- **Virtual workspace providers** (non-`file:` URIs) lack range reads in
  MolVis. The extension refuses trajectories at or above 512 MiB before
  reading them. For a streamable format, save a copy on the extension
  host's filesystem and open the `file:` copy. Choose **Details** on the
  error notification to see the reason in the MolVis Output channel.
- **Eager-only** trajectories at or above 512 MiB are still refused — there
  is no range indexer for those formats.
- The standalone web app streams a local `File` handle the same way.

Press Esc on the web app while “Indexing …” is showing to cancel the scan.

## Notebook selection is different

The VS Code extension and a Python/Jupyter `Molvis` scene are separate sessions
unless explicitly connected through the backend workflow. A selection in one
is not automatically mirrored into the other.
