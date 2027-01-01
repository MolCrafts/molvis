# Remote, WSL, and container workspaces

MolVis separates the extension host from the webview renderer. In SSH, WSL, and
Dev Container sessions the extension host reads remote files while the local VS
Code window renders the WebGL canvas.

## File flow

1. You choose a resource through Explorer or **Open Structure…**.
2. The remote extension host stats the file and picks a format.
3. **Structures** (LAMMPS `.data`, POSCAR, single-frame GRO, …) are read
   through VS Code's file-system API and transferred to the webview as one
   payload. Size is not a MolVis refusal; the provider may still fail.
4. **Streamable trajectories** (LAMMPS dump, XYZ, PDB, SDF, DCD, XTC, TRR)
   of 16 MiB or more on a `file:` URI send `openUri`. The webview pulls
   `[start, end)` slices with `readRange`. The host answers with a positional
   `fs.read`, avoiding a whole-file copy in the host or across Remote IPC.
5. **Virtual workspace providers** (non-`file:` URIs) require a whole-file
   read even when the format supports streaming. MolVis checks the size
   before reading and refuses trajectories at or above 512 MiB. Smaller
   trajectories travel in one `loadFile` message. The same cap applies to
   eager-only trajectories on any provider.

When you add a second trajectory to the same view, both files stay available
for seeking. Replacing the scene or closing the view stops pending reads, and
late replies are ignored. If the replacement fails to load, the scene on screen
stays seekable.

Explorer drag-and-drop of a workspace uri still goes through the extension
host. A file dropped _onto the webview_ from the local machine uses the
browser `File` handle and can stream without a full host copy.

## Export flow

Export reverses the route: the webview serializes the current frame, the
extension asks for a name in the VS Code save dialog, and VS Code's provider
writes the file remotely. Normal workspace permissions still apply.

Save stays in the webview and writes nothing. See
[Save semantics](quick-view.md#save-semantics).

## Performance considerations

- File transfer time depends on the remote connection.
- Rendering uses the GPU available to the local VS Code window.
- Hundred-GB dumps can play after the first frame is indexed. The first
  open still scans near the data (index-near-data writes `.molidx` beside
  the file or in workspace cache).
- Avoid opening many independent Quick look panels because every interactive viewer
  owns a WebGL context.

Use the MolVis Output channel to distinguish remote read failures from local
webview/GPU failures.

Continue with [Troubleshooting](troubleshooting.md).
