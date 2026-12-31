"""``molvis`` command-line entry point.

Open a molecular structure file straight in the browser::

    molvis stage structure.data           # LAMMPS data (atom_style 'full')
    molvis stage protein.pdb --style spacefill
    molvis open protein.pdb               # alias of ``molvis stage``; still works
    molvis stage run.lammpstrj            # trajectory → playable in the viewer
    molvis stage run.lammpstrj --follow   # a running simulation: draw frames as written
    molvis stage growth.mrec --every 10   # keep every 10th frame
    molvis stage protein.pdb --output shot.png   # headless, no display needed
    molvis sketch trimer.pdb                      # 2D formula board
    molvis sketch "c1ccc(CCCBr)cc1" --output f.svg

``sketch`` draws one molecule — a file molpy reads, or a SMILES string — on
the 2D formula board (:class:`~molvis.Sketch`), the board beside the 3D
stage. It opens the board in the browser and blocks until the page is
closed, or with ``--output`` renders headless and writes a PNG or SVG.

``stage`` (and its alias ``open``) reads the file with :mod:`molpy`, pushes
it to a fresh :class:`~molvis.Molvis` viewer, then blocks until the page is
closed or ``Ctrl+C``. ``--output`` loads the page in headless Chromium
instead of a tab, writes one PNG and exits — it works on a machine with no
display (the ``molcrafts-molvis[headless]`` extra).

A multi-step agent uses the same shell a notebook kernel uses. ``serve``
keeps an IPython shell alive; ``exec`` runs one cell in it via
``InteractiveShell.run_cell``. ``mv.Stage(name=...)`` is the 3D viewer and
``mv.Sketch(name=...)`` is the 2D board. ``sessions`` prints both
registries. ``close --name`` closes one viewer and does not guess when
the name is on both.

A ``.mrec`` store is a directory, not a file, and may be ragged — frames are
free to differ in atom count (a growing system stays a single trajectory).
Large stores are strided down automatically (``--every 0``, the default,
targets ≲600 frames).
"""

from __future__ import annotations

import argparse
import json
import logging
import mmap
import os
import sys
import webbrowser
from collections.abc import Callable, Sequence
from functools import wraps
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import TYPE_CHECKING, Any, TextIO

import molpy as mp

import molvis as mv
from molvis.commands.drawing import STYLE as _STYLES
from molvis.follow import (
    DEFAULT_INTERVAL_S,
    FOLLOWED_SUFFIXES,
    TrajectoryFollower,
    TrajectoryRewritten,
)
from molvis.sketch import resolve_sketch_dist

if TYPE_CHECKING:
    from molpy import Frame

__all__ = ["main"]

# Single-frame readers keyed by lowercased file extension.
_READERS: dict[str, Callable[[Path], Frame]] = {
    ".pdb": mp.io.read_pdb,
    ".ent": mp.io.read_pdb,
    ".xyz": mp.io.read_xyz,
    ".extxyz": mp.io.read_xyz,
    ".gro": mp.io.read_gro,
    ".mol2": mp.io.read_mol2,
    ".xsf": mp.io.read_xsf,
    ".cif": mp.io.read_cif,
    ".mmcif": mp.io.read_cif,
    ".sdf": mp.io.read_sdf,
    ".mol": mp.io.read_sdf,
    ".poscar": mp.io.read_poscar,
    ".contcar": mp.io.read_poscar,
    ".vasp": mp.io.read_poscar,
    ".cube": mp.io.read_cube,
    ".cub": mp.io.read_cube,
    ".chgcar": mp.io.read_chgcar,
}

_VASP_NAMES = ("POSCAR", "CONTCAR", "CHGCAR")

# LAMMPS data carries no atom_style on disk, so it is dispatched separately
# with the caller-supplied ``--atom-style``.
_LAMMPS_DATA_EXT = frozenset({".data", ".lmp", ".lammps", ".lammpsdata"})
_STRUCTURE_EXTENSIONS = " ".join(sorted({*_READERS, *_LAMMPS_DATA_EXT}))
_VASP_HELP = f"Also accepts {' '.join(_VASP_NAMES)} and their _suffix variants."

# Trajectory formats → an iterable molrs lazy reader.
_BINARY_TRAJECTORIES = {
    ".dcd": mp.io.dcd.DcdReader,
    ".trr": mp.io.trr.TrrReader,
    ".xtc": mp.io.xtc.XtcReader,
}
_MISSING_ELEMENTS = (
    "trajectory lacks element information. Use molvis stage to view its coordinates"
)
_TRAJECTORY_READERS: dict[str, Callable[[Path], object]] = {
    **_BINARY_TRAJECTORIES,
    ".lammpstrj": mp.io.lammps.LammpsDumpReader,
    ".dump": mp.io.lammps.LammpsDumpReader,
    ".xyz": mp.io.xyz.XyzReader,
    ".extxyz": mp.io.xyz.XyzReader,
}

# mrec trajectory stores are directories (``growth.mrec/``). Dispatched
# separately from the file readers above. (A packed ``*.mrec.zip`` archive
# needs molrs ``open_packed`` bound to Python; not wired yet.)
_MREC_DIR_SUFFIX = ".mrec"
_MREC_SUFFIXES = (_MREC_DIR_SUFFIX,)

# ``--every 0`` (auto) strides a large store down to at most this many frames.
_MREC_TARGET_FRAMES = 600

# Headless software WebGL is slow on a large system; a snapshot is one frame,
# so a generous bound costs nothing when the page answers promptly.
_SNAPSHOT_TIMEOUT_S = 60.0

# Trajectories longer than this are streamed frame-by-frame (``append_frame``)
# instead of one ``set_trajectory`` message carrying every buffer at once.
# Governs every trajectory transport, not just mrec.
_TRAJECTORY_STREAM_THRESHOLD = 64


def _supported_extensions() -> str:
    """Space-joined list of every extension ``open`` understands."""
    exts = {*_READERS, *_LAMMPS_DATA_EXT, *_TRAJECTORY_READERS, *_MREC_SUFFIXES}
    exts.add(".stl")
    return " ".join(sorted(exts))


def _is_mrec_store(path: Path) -> bool:
    """True when ``path`` names an mrec store directory (``*.mrec``)."""
    return path.name.lower().endswith(_MREC_DIR_SUFFIX)


def _file_errors(load: Callable[..., Any]) -> Callable[..., Any]:
    """Give every CLI reader failure a filename and a single diagnostic line."""

    @wraps(load)
    def checked(path: Path, *args: Any, **kwargs: Any) -> Any:
        try:
            if path.stat().st_size == 0:
                raise ValueError("empty file")
            return load(path, *args, **kwargs)
        except Exception as exc:
            detail = " ".join(str(exc).splitlines())
            raise ValueError(f"failed to read {path.name}: {detail}") from exc

    return checked


def _vasp_extension(path: Path) -> str:
    name = path.name.partition("_")[0]
    return "." + name.lower() if name in _VASP_NAMES else ""


@_file_errors
def _load_single_frame(path: Path, atom_style: str) -> Frame:
    """Read ``path`` as a single static frame."""
    ext = path.suffix.lower()
    if not ext:
        ext = _vasp_extension(path)
    if ext in _BINARY_TRAJECTORIES:
        raise ValueError(_MISSING_ELEMENTS)
    if ext in _LAMMPS_DATA_EXT:
        return mp.io.read_lammps_data(path, atom_style)
    reader = _READERS.get(ext)
    if reader is None:
        raise ValueError(
            f"unsupported file type '{ext or path.name}'. "
            f"supported: {_supported_extensions()}"
        )
    return reader(path)


def _check_trr_tail(path: Path) -> None:
    """Reject a partial next header that TrrReader treats as clean EOF."""
    with (
        path.open("rb") as source,
        mmap.mmap(source.fileno(), 0, access=mmap.ACCESS_READ) as data,
    ):
        if len(data) % 4:
            raise ValueError("truncated TRR: incomplete XDR word")
        # Every TRR header starts with the same 24-byte magic/version field,
        # then 13 XDR integers and two reals (up to 8 bytes each).
        prefix = data[:24]
        max_header_size = len(prefix) + 13 * 4 + 2 * 8
        for length in range(4, max_header_size, 4):
            if not data[-length:].startswith(prefix[:length]):
                continue
            # A coordinate can end in the magic word too. Only reject if
            # molpy can still decode the preceding frame without this suffix.
            start = data.rfind(prefix, 0, -length)
            if start < 0:
                continue
            try:
                mp.io.read_trr(data[start:-length])
            except (OSError, ValueError):
                continue
            raise ValueError("truncated TRR: incomplete frame header")


@_file_errors
def _load_trajectory(path: Path) -> list[Frame]:
    """Read ``path`` as a multi-frame trajectory."""
    ext = path.suffix.lower()
    reader_factory = _TRAJECTORY_READERS.get(ext)
    if reader_factory is None:
        supported = " ".join(sorted([*_TRAJECTORY_READERS, *_MREC_SUFFIXES]))
        raise ValueError(
            f"'{ext or path.name}' is not a recognised trajectory format. "
            f"trajectory formats: {supported}"
        )
    reader = reader_factory(path)
    count = len(reader)
    if count == 0:
        raise ValueError("no complete trajectory frames")
    if ext == ".dcd":
        # MolRS indexes only complete frames. Check the DCD header's NSET
        # against that index so a torn last frame isn't silently discarded.
        with path.open("rb") as source:
            header = source.read(12)
        # The first record marker is the 84-byte control block length.
        byteorder = "little" if int.from_bytes(header[:4], "little") == 84 else "big"
        declared = int.from_bytes(header[8:12], byteorder, signed=True)
        if declared > count:
            raise ValueError(
                f"truncated DCD: expected {declared} frames, found {count}"
            )
    if ext == ".trr":
        _check_trr_tail(path)
    return list(reader)


def _mrec_stride_indices(n: int, every: int) -> list[int]:
    """Frame indices for ``--every``; ``every<=0`` auto-caps at ``_MREC_TARGET_FRAMES``."""
    if n <= 0:
        return []
    stride = every if every > 0 else max(1, -(-n // _MREC_TARGET_FRAMES))
    indices = list(range(0, n, stride))
    if indices[-1] != n - 1:
        indices.append(n - 1)
    return indices


def _load_mrec_trajectory(
    path: Path, every: int = 0
) -> tuple[list[Frame], list[int] | None, Frame | None]:
    """Read a molpy ``*.mrec`` trajectory store → ``(frames, steps)``.

    Frames may be ragged (per-frame atom counts differ — e.g. a chain-growth
    trajectory where atoms exist only once placed). ``every=0`` auto-strides
    a large store down to ≤ ``_MREC_TARGET_FRAMES`` frames; any positive value
    keeps every ``every``-th frame (the last frame is always kept).

    MrecFile reads the record sections; MrecReader decodes only the selected
    trajectory frames and exposes their step labels.
    """
    record = mp.io.mrec.MrecFile(path)
    secs = record.sections()
    overlay: mp.Frame | None = None
    if "trajectory" in secs:
        traj = mp.io.mrec.MrecReader(path)
        n = len(traj)
        if n == 0:
            raise ValueError(f"{path.name} holds no frames")
        indices = _mrec_stride_indices(n, every)
        frames = [traj[i] for i in indices]
        raw_step = getattr(traj, "step", None)
        steps = None if raw_step is None else [int(raw_step[i]) for i in indices]
        if "frame" in secs:
            overlay = record.frame()
        return frames, steps, overlay
    if "frame" in secs:
        return [record.frame()], None, None
    raise ValueError(
        f"{path.name} has no frame or trajectory section (sections: {sorted(secs)})"
    )


def _png_output(value: str) -> str:
    """Argparse type: a ``.png`` path, or ``-`` for stdout."""
    if value != "-" and Path(value).suffix.lower() != ".png":
        raise argparse.ArgumentTypeError("stage --output accepts a .png path or -")
    return value


def _positive_int(value: str) -> int:
    """Argparse type: an integer greater than zero."""
    try:
        number = int(value)
    except ValueError:
        raise argparse.ArgumentTypeError(
            f"expected an integer, got {value!r}"
        ) from None
    if number <= 0:
        raise argparse.ArgumentTypeError(f"expected a positive integer, got {number}")
    return number


def _render_error(exc: Exception) -> str:
    """Transport futures can raise a timeout or disconnect without a message."""
    if message := str(exc).strip():
        return message
    if isinstance(exc, TimeoutError):
        return "Timed out waiting for the viewer"
    if isinstance(exc, ConnectionError):
        return "Viewer connection failed"
    return type(exc).__name__


def _write_png(path: str, data: bytes) -> None:
    """Write snapshot bytes to a file, or to stdout when *path* is ``-``."""
    if path == "-":
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()
        return
    target = Path(path).expanduser()
    # Publish only a complete image, even when replacing an earlier snapshot.
    try:
        # Check each parent before resolving "..", including paths stored in
        # output symlinks. Only the final PNG itself may be missing.
        seen: set[Path] = set()
        while True:
            target.parent.stat()
            target = target.parent.resolve(strict=True) / target.name
            if not target.is_symlink():
                break
            if target in seen:
                raise OSError("Too many levels of symbolic links")
            seen.add(target)
            target = target.parent / target.readlink()
        mode = None
        if target.exists():
            if not target.is_file():
                # Never replace a pipe or device with a regular file.
                target.write_bytes(data)
                return
            # A rename alone would bypass the file's write permissions.
            if not os.access(target, os.W_OK):
                raise PermissionError("Permission denied")
            mode = target.stat().st_mode & 0o777
        with TemporaryDirectory(dir=target.parent) as directory:
            pending = Path(directory) / target.name
            pending.write_bytes(data)
            if mode is not None:
                pending.chmod(mode)
            pending.replace(target)
    except OSError as exc:
        raise OSError(f"cannot write {target}: {exc.strerror or exc}") from exc


def _cmd_follow(args: argparse.Namespace, path: Path) -> int:
    """``molvis stage <dump> --follow``: draw a running simulation's frames as
    they are written, until the page closes or ``Ctrl+C``."""
    if args.output is not None or getattr(args, "preview", False):
        print(
            "molvis: --follow keeps a live page; it does not go with --output or --preview",
            file=sys.stderr,
        )
        return 1
    if args.interval <= 0:
        print(f"molvis: --interval must be positive, got {args.interval:g}")
        return 1
    if path.suffix.lower() not in FOLLOWED_SUFFIXES:
        print(f"molvis: --follow reads LAMMPS dumps ({' '.join(FOLLOWED_SUFFIXES)}), not {path.name}")
        return 1
    follower = TrajectoryFollower(path)
    transport = mv.WebSocketTransport(
        open_browser=False,
        viewport=(args.width, args.height),
        surface="full",
        appearance=getattr(args, "theme", None),
    )
    scene = mv.Molvis(name=args.name, transport=transport, gui=True)
    _attend(scene, no_browser=args.no_browser)
    print(f"molvis: following {path} — frames are drawn as they are written; Ctrl+C to stop", flush=True)
    status = 0
    try:
        while True:
            for frame in follower.poll():
                if follower.frames_read == 1:
                    # The first frame builds the scene (and its box); the rest stream.
                    scene.set_trajectory([frame], wait=True)
                    scene.set_style(style=args.style)
                    scene.fit()
                else:
                    scene.append_frame(frame)
            if transport.wait_for_disconnection(args.interval):
                break  # the page was closed
    except KeyboardInterrupt:
        pass
    except (ValueError, TrajectoryRewritten) as exc:
        print(f"molvis: {exc}")
        status = 1
    finally:
        scene.close()
    print(f"molvis: drew {follower.frames_read} frame(s) of {path.name}")
    return status


def _cmd_open(args: argparse.Namespace) -> int:
    """Handle ``molvis stage <file>`` and the ``open`` alias."""
    output: str | None = getattr(args, "output", None)
    log = sys.stderr if output == "-" else sys.stdout
    path: Path = args.file.expanduser()
    if args.follow:
        return _cmd_follow(args, path)
    is_stl = path.suffix.lower() == ".stl"
    is_mrec = _is_mrec_store(path)
    if is_mrec:
        if not path.is_dir():
            print(f"molvis: no such mrec store: {path}", file=log)
            return 1
    elif not path.is_file():
        print(f"molvis: no such file: {path}", file=log)
        return 1

    is_trajectory = (
        is_mrec
        or args.trajectory
        or path.suffix.lower()
        in (
            ".lammpstrj",
            ".dump",
            *_BINARY_TRAJECTORIES,
        )
    )
    steps: list[int] | None = None
    overlay: object | None = None
    try:
        if is_stl:
            if path.stat().st_size == 0:
                raise ValueError(f"{path.name}: empty file")
            payload = None
        elif is_mrec:
            payload, steps, overlay = _load_mrec_trajectory(path, args.every)
        elif is_trajectory:
            payload = _load_trajectory(path)
        else:
            payload = _load_single_frame(path, args.atom_style)
    except ValueError as exc:
        print(f"molvis: {exc}", file=log)
        return 1
    except Exception as exc:  # noqa: BLE001 — surface any reader failure cleanly
        print(f"molvis: failed to read {path.name}: {exc}", file=log)
        return 1

    preview: bool = getattr(args, "preview", False)
    if preview and output is not None:
        print("molvis: --preview serves a page; it does not go with --output", file=log)
        return 1
    # ``--output`` never opens a tab, so the page is loaded in headless
    # Chromium instead and the snapshot is taken from it: no display needed.
    transport = mv.WebSocketTransport(
        open_browser=False,
        headless=output is not None,
        viewport=(args.width, args.height),
        surface="preview" if preview else "full" if output is None else "canvas",
        appearance=getattr(args, "theme", None),
        title=path.name if preview else None,
    )
    scene = mv.Molvis(name=args.name, transport=transport, gui=output is None)

    def send() -> str:
        if is_stl:
            scene.add_mesh(path)
            message = f"molvis: loaded mesh from {path.name}"
        elif is_trajectory:
            if len(payload) > _TRAJECTORY_STREAM_THRESHOLD:
                # One set_trajectory message would carry every frame's buffers at
                # once; a long trajectory goes over as one blocking head frame
                # (which waits for the page to connect) plus a stream of appends.
                scene.set_trajectory(payload[:1], wait=True)
                for frame in payload[1:]:
                    scene.append_frame(frame, follow=False)
            else:
                scene.set_trajectory(payload, wait=True)
            if overlay is not None:
                scene.add_data_source(overlay, filename=f"{path.name} (frame)")
            if steps is not None:
                scene.set_frame_labels({"step": steps})
            message = f"molvis: loaded {len(payload)} frame(s) from {path.name}"
        else:
            # A file is viewed, not edited: one frame on the trajectory path keeps
            # the box and topology the file states, exactly as opening it on the
            # page does. ``draw_frame`` places atoms into the edit working tree.
            scene.set_trajectory([payload], wait=True)
            message = f"molvis: opened {path.name}"
        scene.set_style(style=args.style)
        if preview:
            # A structure file is often far from the origin; frame it so the
            # page does not open on an empty view.
            scene.fit()
        return message

    if preview:
        return _serve_preview(
            scene, transport, lambda: print(send(), file=log), path.name, log
        )

    if output is not None:
        # The controller logs rejected RPCs before raising. Avoid a second
        # diagnostic from logging's fallback stderr handler in the CLI.
        logger = logging.getLogger("molvis")
        quiet = logging.NullHandler()
        logger.addHandler(quiet)
        try:
            message = send()
            # Frame the whole structure: a one-shot image has no user to
            # zoom out when the default view clips it.
            scene.fit()
            _write_png(output, scene.snapshot(timeout=_SNAPSHOT_TIMEOUT_S))
        except (OSError, RuntimeError, ValueError) as exc:
            print(f"molvis: {_render_error(exc)}", file=sys.stderr)
            return 1
        finally:
            logger.removeHandler(quiet)
            scene.close()
        print(message, file=log)
        return 0

    # Live: say where the page is, try to open it, and send nothing until it
    # attaches — a frame sent first would give up after a few seconds.
    _attend(scene, no_browser=args.no_browser)
    print(send(), file=log)
    print("molvis: viewer is live — press Ctrl+C to close", file=log)
    scene.wait()
    return 0


def _cmd_render(args: argparse.Namespace) -> int:
    """Handle ``molvis render SPEC``: every panel in one headless page."""
    from .render import RenderSpecError, load_spec, render

    path: Path = args.spec.expanduser()
    try:
        spec = load_spec(path)
    except (OSError, RenderSpecError) as exc:
        print(f"molvis: {exc}", file=sys.stderr)
        return 1
    transport = mv.WebSocketTransport(
        open_browser=False,
        headless=True,
        viewport=(spec.width, spec.height),
        surface="canvas",
        appearance=spec.theme,
    )
    scene = mv.Molvis(name=args.name, transport=transport, gui=False)
    try:
        report = render(
            spec,
            scene,
            lambda p: _load_single_frame(p, args.atom_style),
            timeout=_SNAPSHOT_TIMEOUT_S,
        )
    except (RenderSpecError, ValueError) as exc:
        print(f"molvis: {exc}", file=sys.stderr)
        return 1
    finally:
        scene.close()
    print(json.dumps(report, indent=2))
    return 0


def _serve_preview(
    viewer: Any, transport: Any, send: Callable[[], None], label: str, log: TextIO
) -> int:
    """``--preview``: a read-only page a report can frame. Print the page
    address, then send the content to every page that attaches, so a reload
    or a later visit shows it again. One page at a time. Runs until Ctrl+C."""
    print(f"molvis: the page is at {viewer.page_url}", flush=True)
    try:
        while True:
            viewer.wait_for_page()
            try:
                send()
            except Exception as exc:  # noqa: BLE001 — the page went away mid-send; the next one is sent again
                print(
                    f"molvis: could not send {label} to the page: {_render_error(exc)}",
                    file=log,
                    flush=True,
                )
            transport.wait_for_disconnection()
    except KeyboardInterrupt:
        pass
    finally:
        viewer.close()
    return 0


def _attend(viewer: object, *, no_browser: bool) -> None:
    """The live default for ``stage`` and ``sketch``: say where the page is,
    try to open it, then wait — without a deadline — until it attaches."""
    url = viewer.page_url  # type: ignore[attr-defined]
    print(f"molvis: the page is at {url}", flush=True)
    if not no_browser:
        try:
            opened = webbrowser.open(url)
        except Exception:  # noqa: BLE001 — no browser here; the address above still works
            opened = False
        if not opened:
            print(
                "molvis: could not open a browser; open the address above by hand",
                flush=True,
            )
    print("molvis: waiting for the page to connect…", flush=True)
    viewer.wait_for_page()  # type: ignore[attr-defined]


def _sketch_output(value: str) -> str:
    """Argparse type: a ``.png`` or ``.svg`` path."""
    if Path(value).suffix.lower() not in {".png", ".svg"}:
        raise argparse.ArgumentTypeError("sketch --output accepts a .png or .svg path")
    return value


def _cmd_sketch(args: argparse.Namespace) -> int:
    """Handle ``molvis sketch <file | SMILES>``."""
    source: str = args.molecule
    path = Path(source).expanduser()
    # Reject unsupported or empty files before waiting for a browser.
    try:
        if path.is_file():
            ext = path.suffix.lower() or _vasp_extension(path)
            if ext in _BINARY_TRAJECTORIES:
                raise ValueError(_MISSING_ELEMENTS)
            if ext not in _READERS and ext not in _LAMMPS_DATA_EXT:
                raise ValueError(
                    f"unsupported file type. Supported: {_STRUCTURE_EXTENSIONS}"
                )
            if path.stat().st_size == 0:
                raise ValueError("empty file")
    except (OSError, ValueError) as exc:
        print(f"molvis: {path.name}: {exc}", file=sys.stderr)
        return 1
    output: str | None = args.output
    preview: bool = getattr(args, "preview", False)
    if preview:
        if output is not None:
            print(
                "molvis: --preview serves a page; it does not go with --output",
                file=sys.stderr,
            )
            return 1
        try:
            frame = (
                _load_single_frame(path, args.atom_style) if path.is_file() else None
            )
        except Exception as exc:  # noqa: BLE001 — molpy readers raise format-specific errors
            print(
                f"molvis: cannot sketch {source}: {_render_error(exc)}", file=sys.stderr
            )
            return 1
        transport = mv.WebSocketTransport(
            dist=resolve_sketch_dist(),
            open_browser=False,
            event_bus=None,
            surface="preview",
            appearance=args.theme,
            title=path.name if frame is not None else source,
            session=args.name or "default",
            headless=False,
            viewport=(args.width, args.height),
        )
        board = mv.Sketch(
            args.name, transport=transport, width=args.width, height=args.height
        )

        def send() -> None:
            if frame is not None:
                board.load_molecule(frame)
            else:
                board.load_smiles(source)
            board.fit()

        return _serve_preview(board, transport, send, source, sys.stderr)

    board = mv.Sketch(
        args.name, width=args.width, height=args.height, headless=output is not None
    )
    try:
        if output is None:
            _attend(board, no_browser=args.no_browser)
        if path.is_file():
            board.load_molecule(_load_single_frame(path, args.atom_style))
            label = path.name
        else:
            board.load_smiles(source)
            label = source
        board.fit()
        if output is not None:
            target = Path(output).expanduser()
            if target.suffix.lower() == ".svg":
                board.export_svg(target, width=args.width, height=args.height)
            else:
                png = board.export_png(width=args.width, height=args.height)
                _write_png(output, png)
            print(f"molvis: wrote {target}", flush=True)
            board.close()
            return 0
    except Exception as exc:  # noqa: BLE001 — a reader, parser or page failure, reported plainly
        print(f"molvis: cannot sketch {source}: {_render_error(exc)}", file=sys.stderr)
        board.close()
        return 1
    print(f"molvis: sketched {label} — press Ctrl+C to close", flush=True)
    board.wait()
    return 0


def _print_cell(reply: dict[str, object]) -> int:
    """Print one kernel reply the way a notebook cell prints, and return an exit code."""
    stdout = reply.get("stdout") or ""
    stderr = reply.get("stderr") or ""
    if stdout:
        sys.stdout.write(str(stdout))
        if not str(stdout).endswith("\n"):
            sys.stdout.write("\n")
    result = reply.get("result")
    if result is not None:
        print(result)
    for label in ("error_before_exec", "error_in_exec"):
        text = reply.get(label)
        if text:
            sys.stderr.write(str(text))
            if not str(text).endswith("\n"):
                sys.stderr.write("\n")
    if stderr:
        sys.stderr.write(str(stderr))
        if not str(stderr).endswith("\n"):
            sys.stderr.write("\n")
    return 0 if reply.get("success") else 1


def _kernel_call(payload: dict[str, object], *, timeout: float | None = None) -> int:
    """Send *payload* to the running kernel. Exit 2 when no kernel is listening."""
    from molvis.kernel_pipe import KernelClient, KernelError, KernelUnavailable

    try:
        client = KernelClient()
        reply = (
            client.call(payload)
            if timeout is None
            else client.call(payload, timeout=timeout)
        )
    except KernelUnavailable as exc:
        print(f"molvis: {exc}", file=sys.stderr)
        return 2
    except KernelError as exc:
        print(f"molvis: {exc}", file=sys.stderr)
        return 1
    if payload.get("op") == "sessions":
        import json

        print(json.dumps(reply.get("result"), indent=2, ensure_ascii=False))
        return 0 if reply.get("success") else 1
    if payload.get("op") == "close":
        if reply.get("success"):
            result = reply.get("result")
            if isinstance(result, dict):
                print(f"molvis: closed {result.get('surface')} {result.get('name')}")
                return 0
        elif not reply.get("error_in_exec") and not reply.get("error_before_exec"):
            stderr = str(reply.get("stderr") or "")
            if stderr:
                sys.stderr.write(stderr)
                if not stderr.endswith("\n"):
                    sys.stderr.write("\n")
            return 1
    return _print_cell(reply)


def _cmd_serve(_args: argparse.Namespace) -> int:
    """Run an IPython shell and accept ``exec`` / ``sessions`` / ``close``."""
    from molvis.kernel_pipe import KernelError, KernelPipe, kernel_file

    pipe = KernelPipe()
    path = kernel_file()

    def ready() -> None:
        print(f"molvis: kernel {path}", flush=True)
        print(
            "molvis: send a cell with `molvis exec`. Ctrl+C stops the kernel.",
            flush=True,
        )

    try:
        pipe.serve(path, on_ready=ready)
    except (KernelError, OSError) as exc:
        print(f"molvis: {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        pipe.stop()
    return 0


def _exec_timeout(value: str) -> float:
    from threading import TIMEOUT_MAX

    seconds = float(value)
    if not 0 <= seconds <= TIMEOUT_MAX:
        raise argparse.ArgumentTypeError("expected a non-negative timeout in seconds")
    return seconds


def _cmd_exec(args: argparse.Namespace) -> int:
    """Run one cell in the kernel started by ``molvis serve``."""
    code = sys.stdin.read() if args.code == "-" else args.code
    return _kernel_call({"op": "exec", "code": code}, timeout=args.timeout)


def _cmd_sessions(_args: argparse.Namespace) -> int:
    """Print both viewer registries from the kernel."""
    return _kernel_call({"op": "sessions"}, timeout=2.0)


def _cmd_close(args: argparse.Namespace) -> int:
    """Close one viewer. ``surface`` is null when the flag is omitted."""
    return _kernel_call({"op": "close", "name": args.name, "surface": args.surface})


def _add_stage_arguments(parser: argparse.ArgumentParser) -> None:
    """Flags shared by ``molvis stage`` and the suppressed ``open`` alias."""
    parser.add_argument("file", type=Path, help="path to the file to open")
    parser.add_argument(
        "--style",
        choices=_STYLES,
        default="ball-and-stick",
        help="rendering style (default: ball-and-stick)",
    )
    parser.add_argument(
        "--atom-style",
        default="full",
        help="LAMMPS atom_style for .data files (default: full)",
    )
    parser.add_argument(
        "-t",
        "--trajectory",
        action="store_true",
        help="read the file as a trajectory (all frames)",
    )
    parser.add_argument(
        "--every",
        type=int,
        default=0,
        help=(
            "for .mrec stores: keep every Nth frame; 0 (default) auto-strides "
            f"large stores down to ≤{_MREC_TARGET_FRAMES} frames"
        ),
    )
    parser.add_argument(
        "--follow",
        action="store_true",
        help=(
            "for a LAMMPS dump a simulation is still writing: draw every whole "
            "frame now, then each new one as it is written, until the page "
            "closes or Ctrl+C. The file need not exist yet"
        ),
    )
    parser.add_argument(
        "--interval",
        type=float,
        default=DEFAULT_INTERVAL_S,
        metavar="SECONDS",
        help=f"--follow: seconds between looks at the file (default: {DEFAULT_INTERVAL_S:g})",
    )
    parser.add_argument(
        "--name",
        default=None,
        help="stage name passed to mv.Stage(name=...) (default: default)",
    )
    browser = parser.add_mutually_exclusive_group()
    browser.add_argument(
        "--no-browser",
        action="store_true",
        help="start the server but do not open a browser; print the URL",
    )
    browser.add_argument(
        "--output",
        type=_png_output,
        metavar="PATH",
        help=(
            "render in headless Chromium (no display needed), write a PNG and "
            "exit. PATH may be -. Not with --no-browser. Needs the "
            "molcrafts-molvis[headless] extra"
        ),
    )
    parser.add_argument(
        "--width",
        type=_positive_int,
        default=1200,
        help="--output image width in pixels (default: 1200)",
    )
    parser.add_argument(
        "--height",
        type=_positive_int,
        default=800,
        help="--output image height in pixels (default: 800)",
    )


def _add_preview_arguments(parser: argparse.ArgumentParser) -> None:
    """``--preview`` and ``--theme``, shared by ``stage`` and ``sketch``."""
    parser.add_argument(
        "--preview",
        action="store_true",
        help=(
            "serve a read-only page for a report to frame: reset view and "
            "download, nothing that changes the content. The page shows the "
            "content again after a reload; runs until Ctrl+C. Opens no browser"
        ),
    )
    parser.add_argument(
        "--theme",
        choices=("light", "dark"),
        default=None,
        help="page theme (default: the page's own)",
    )


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="molvis",
        description=(
            "Interactive molecular visualization from the terminal. "
            "One kernel serves every viewer. "
            "`molvis stage` opens a 3D file; `molvis sketch` draws a molecule on "
            "the 2D board; `molvis open` is the same command as stage and still works."
        ),
    )
    sub = parser.add_subparsers(
        dest="command",
        metavar="{serve,exec,sessions,close,stage,sketch,render}",
    )

    stage_p = sub.add_parser(
        "stage",
        help="open a structure or trajectory in the 3D stage",
        description=(
            "Open a structure or trajectory in the 3D stage. With no --output, "
            "open the browser and block until the tab closes or Ctrl+C. With "
            "--output, render in headless Chromium, write one PNG and exit "
            "without opening a tab; no display is needed. Reads the "
            "file with molpy and pushes it through the stage (draw_frame, "
            "set_trajectory, or add_mesh). "
            f"{_VASP_HELP} DCD, TRR and XTC open as trajectories without -t. "
            f"Supported: {_supported_extensions()}"
        ),
    )
    _add_stage_arguments(stage_p)
    _add_preview_arguments(stage_p)
    stage_p.set_defaults(func=_cmd_open)

    sketch_p = sub.add_parser(
        "sketch",
        help="draw a molecule on the 2D formula board",
        description=(
            "Draw one molecule on the 2D formula board, the board beside the 3D "
            "stage. MOLECULE is a file molpy reads or a SMILES string (bonding "
            "descriptors such as [<] mark ports). With no --output, open the "
            "board in the browser and block until the tab closes or Ctrl+C. "
            "With --output, render in headless Chromium, write one PNG or SVG "
            "and exit. In Python the same board is mv.Sketch."
            f" {_VASP_HELP} Supported: {_STRUCTURE_EXTENSIONS}"
        ),
    )
    sketch_p.add_argument(
        "molecule", metavar="MOLECULE", help="a structure file, or a SMILES string"
    )
    sketch_p.add_argument(
        "--name", default=None, help="board name passed to mv.Sketch (default: default)"
    )
    sketch_p.add_argument(
        "--atom-style",
        default="full",
        help="LAMMPS atom_style for .data files (default: full)",
    )
    sketch_browser = sketch_p.add_mutually_exclusive_group()
    sketch_browser.add_argument(
        "--no-browser",
        action="store_true",
        help="start the board but do not open a browser; print the URL",
    )
    sketch_browser.add_argument(
        "--output",
        type=_sketch_output,
        metavar="PATH",
        help="render headless, write a .png or .svg and exit. Needs the molcrafts-molvis[headless] extra",
    )
    sketch_p.add_argument(
        "--width",
        type=_positive_int,
        default=1200,
        help="image width in pixels (default: 1200)",
    )
    sketch_p.add_argument(
        "--height",
        type=_positive_int,
        default=800,
        help="image height in pixels (default: 800)",
    )
    _add_preview_arguments(sketch_p)
    sketch_p.set_defaults(func=_cmd_sketch)

    render_p = sub.add_parser(
        "render",
        help="render figure panels from a JSON spec, headless",
        description=(
            "Render every panel of a JSON spec in one headless Chromium page and "
            "write one PNG per panel: structure file, view, per-atom colors, "
            "labels, size, scale, crop and theme. Panels share the canvas and, "
            "with same_scale, the magnification. Prints a JSON report. The spec "
            "format is documented in molvis.render. Needs the "
            "molcrafts-molvis[headless] extra."
            f" {_VASP_HELP} Panel structures: {_STRUCTURE_EXTENSIONS}"
        ),
    )
    render_p.add_argument("spec", type=Path, metavar="SPEC", help="the JSON spec")
    render_p.add_argument(
        "--atom-style",
        default="full",
        help="LAMMPS atom_style for .data files (default: full)",
    )
    render_p.add_argument("--name", default=None, help="stage name (default: default)")
    render_p.set_defaults(func=_cmd_render)

    open_p = sub.add_parser(
        "open",
        help=argparse.SUPPRESS,
        description=(
            "Open a structure or trajectory in the 3D stage. "
            "`open` is an alias of `molvis stage` and still works. "
            f"{_VASP_HELP} "
            f"Supported: {_supported_extensions()}"
        ),
    )
    _add_stage_arguments(open_p)
    open_p.set_defaults(func=_cmd_open)

    serve_p = sub.add_parser(
        "serve",
        help="keep the notebook kernel alive for molvis exec",
        description=(
            "Run one IPython shell in this process. Cells arrive through "
            "`molvis exec` and run with InteractiveShell.run_cell. "
            "Construct a viewer in a cell with mv.Stage(name=...) or "
            "mv.Sketch(name=...), the same calls a notebook uses. "
            "One kernel serves both. This command does not open a board "
            "by itself. Ctrl+C stops the kernel."
        ),
    )
    serve_p.set_defaults(func=_cmd_serve)

    exec_p = sub.add_parser(
        "exec",
        help="run one notebook cell in the kernel",
        description=(
            "Send one cell to the kernel from `molvis serve`. "
            "One kernel holds every viewer. "
            "The cell runs with InteractiveShell.run_cell, so names "
            "bound here are still there on the next exec. "
            "A cell may bind a Stage, a Sketch, or both. "
            "A file one-shot is `molvis stage`; `molvis open` still works."
        ),
    )
    exec_p.add_argument(
        "code",
        help="Python source for one cell, or '-' to read the cell from stdin",
    )
    exec_p.add_argument(
        "--timeout",
        type=_exec_timeout,
        metavar="SECONDS",
        help="wait for the reply (default: 300 seconds, 0 waits indefinitely). "
        "Timing out leaves the cell running.",
    )
    exec_p.set_defaults(func=_cmd_exec)

    sessions_p = sub.add_parser(
        "sessions",
        help="list viewers registered in the kernel",
        description=(
            "Print both registries from the running kernel as one JSON object "
            '{"stage": [...], "sketch": [...]}. Each sketch row includes '
            '"surface". Stage rows are Stage.session_summary() with '
            '"surface": "stage" added by the pipe. An empty registry is an '
            "empty array. The two name tables are not merged."
        ),
    )
    sessions_p.set_defaults(func=_cmd_sessions)

    close_p = sub.add_parser(
        "close",
        help="close one viewer in the kernel",
        description=(
            "Close one viewer in the running kernel. The kernel process keeps "
            "running. --name is required. When that name exists on exactly one "
            "of Stage or Sketch, that one is closed. When it exists on both, "
            "the command exits 1 and closes neither until --surface is set. "
            "--surface is strict: a miss is an error even if the other surface "
            "has the name. There is no fallback."
        ),
    )
    close_p.add_argument(
        "--name",
        required=True,
        help="viewer name passed to mv.Stage or mv.Sketch",
    )
    close_p.add_argument(
        "--surface",
        choices=("stage", "sketch"),
        default=None,
        help="which registry. Required only when the name is on both",
    )
    close_p.set_defaults(func=_cmd_close)

    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """Console-script entry point. Returns a process exit code."""
    # A live viewer prints its address and then blocks: line-buffer the
    # output so a pipe or a log file sees each line as it is printed.
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            reconfigure(line_buffering=True)
    tokens = sys.argv[1:] if argv is None else list(argv)
    if tokens and tokens[0] == "open":
        print(
            "molvis: 'open' is an alias of 'molvis stage' and still works",
            file=sys.stderr,
        )
    parser = _build_parser()
    args = parser.parse_args(None if argv is None else tokens)
    func = getattr(args, "func", None)
    if func is None:
        parser.print_help()
        return 1
    return func(args)


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
