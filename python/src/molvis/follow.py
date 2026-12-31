"""Follow a trajectory file that a running simulation is still writing.

    molvis stage run.lammpstrj --follow

:class:`TrajectoryFollower` hands out each frame of a growing LAMMPS dump
once, as soon as it is whole; ``molvis stage --follow`` appends them to the
viewer with :meth:`~molvis.scene.Molvis.append_frame` — whatever the file
holds is drawn, and the view advances as the run writes more.

When is a frame whole
---------------------

The writer flushes in buffer-sized pieces, so the file can end anywhere,
including in the middle of a number. Two rules keep a torn frame out:

- only the bytes up to the last newline are read, so a cut inside a line —
  ``z = 5.`` of ``5.678`` — never parses as a value;
- molpy's dump reader raises :class:`ValueError` on a frame with fewer atom
  rows than its header states; on the *last* frame that means "still being
  written" and it is retried at the next poll. On any earlier frame it is a
  corrupt file and is raised.

Each poll reads only the bytes after the frames already handed out: the
follower keeps the offset where the next frame starts (the line that opens
every frame, ``ITEM: TIMESTEP`` in a dump), so a long run costs each poll
its new frames, not the whole file. Parsing stays in molpy
(``molpy.io.lammps.LammpsDumpReader``): beyond lines, this module knows only
that opening line.

A rewritten file — a restarted run — raises :class:`TrajectoryRewritten`;
the frames already shown no longer describe it. It is told by the file
being replaced (another inode), becoming shorter than what was read, or its
opening bytes changing, so a restart that has already grown past the old
length between two polls is caught too.
"""

from __future__ import annotations

import os
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import molpy as mp

__all__ = ["FOLLOWED_SUFFIXES", "TrajectoryFollower", "TrajectoryRewritten"]

#: Seconds between polls of the file in ``molvis stage --follow``.
DEFAULT_INTERVAL_S = 2.0

#: The files ``molvis stage --follow`` reads: LAMMPS dumps.
FOLLOWED_SUFFIXES = (".dump", ".lammpstrj")

#: The line that opens every frame of a LAMMPS dump.
DUMP_FRAME_START = b"ITEM: TIMESTEP"

# Bytes of the file's start kept to tell a rewritten file from a grown one.
_HEAD_BYTES = 4096


class TrajectoryRewritten(RuntimeError):
    """The followed file was rewritten after frames of it were read."""


class TrajectoryFollower:
    """New, complete frames of a growing trajectory file, each handed out once.

    Args:
        path: The trajectory file. It may not exist yet.
        reader: Builds an indexed reader (``len`` and ``[i]``) from the bytes
            of whole frames. Defaults to molpy's LAMMPS dump reader.
        frame_start: The line that opens every frame of *reader*'s format.

    A yielded frame belongs to the caller's thread and is not kept here.
    """

    def __init__(
        self,
        path: Path,
        reader: Callable[[bytes], Any] = mp.io.lammps.LammpsDumpReader,
        frame_start: bytes = DUMP_FRAME_START,
    ) -> None:
        if not frame_start:
            raise ValueError("frame_start must be a non-empty line opening")
        self._path = Path(path)
        self._reader = reader
        self._frame_start = frame_start
        self._consumed = 0  # frames handed out
        self._offset = 0  # byte where the next frame starts
        self._read_to = 0  # file length seen, for detecting truncation
        self._checked_to = 0  # end of whole lines in the last finished poll
        self._identity: tuple[int, int] | None = None  # (device, inode)
        self._head = b""  # the file's first bytes, as first read

    @property
    def path(self) -> Path:
        return self._path

    @property
    def frames_read(self) -> int:
        """Frames handed out so far."""
        return self._consumed

    def poll(self) -> Iterator[Any]:
        """Yield whole frames oldest first, resuming where the caller stopped."""
        tail = self._new_whole_lines()
        if tail is None:
            return
        base = self._offset
        starts = self._frame_starts(tail)
        reader = self._reader(tail)
        total = len(reader)
        for index in range(total):
            try:
                frame = reader[index]
            except ValueError:
                if index == total - 1:
                    break  # the writer is still on this one
                raise
            self._consumed += 1
            # The next frame starts where this one's successor opens; past
            # the last whole frame, at the end of what was read.
            end = starts[index + 1] if index + 1 < len(starts) else len(tail)
            self._offset = base + end
            yield frame
            if self._offset != base + end:
                return  # another poll advanced while this one was suspended
        # Only a finished poll can rule out more frames in these lines.
        self._checked_to = base + len(tail)

    def _frame_starts(self, tail: bytes) -> list[int]:
        """Byte offsets in *tail* of the lines that open a frame."""
        starts = [0] if tail.startswith(self._frame_start) else []
        marker = b"\n" + self._frame_start
        found = tail.find(marker)
        while found != -1:
            starts.append(found + 1)
            found = tail.find(marker, found + 1)
        return starts

    def _new_whole_lines(self) -> bytes | None:
        """The whole lines after the frames handed out; ``None`` when nothing
        new is there. Raises :class:`TrajectoryRewritten` on a rewrite."""
        try:
            with self._path.open("rb") as fh:
                stat = os.fstat(fh.fileno())
                self._check_same_file(fh, (stat.st_dev, stat.st_ino), stat.st_size)
                if stat.st_size == self._checked_to:
                    return None
                fh.seek(self._offset)
                raw = fh.read()
        except FileNotFoundError:
            if self._identity is not None:
                raise TrajectoryRewritten(f"{self._path} was removed after it was read") from None
            return None
        self._read_to = self._offset + len(raw)
        tail = raw[: raw.rfind(b"\n") + 1]
        if not tail or self._offset + len(tail) == self._checked_to:
            return None  # only a partial line was added
        return tail

    def _check_same_file(self, fh: Any, identity: tuple[int, int], size: int) -> None:
        if size < self._read_to:
            self._rewritten(f"shrank from {self._read_to} to {size} bytes")
        if self._identity is not None and identity != self._identity:
            self._rewritten("was replaced by another file")
        self._identity = identity
        if len(self._head) < _HEAD_BYTES and size > len(self._head):
            head = fh.read(min(size, _HEAD_BYTES))
            if not head.startswith(self._head):
                self._rewritten("has a different start")
            self._head = head
        elif self._head:
            if fh.read(len(self._head)) != self._head:
                self._rewritten("has a different start")

    def _rewritten(self, why: str) -> None:
        raise TrajectoryRewritten(
            f"{self._path} {why}: it was rewritten (a restarted run?). Open it again."
        )
