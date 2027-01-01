"""Pipe a stream of PNG frames into ffmpeg to produce a video file."""

from __future__ import annotations

import shutil
import struct
import subprocess
from collections.abc import Iterable
from contextlib import suppress
from pathlib import Path
from tempfile import TemporaryFile

__all__ = ["FfmpegNotFoundError", "write_video"]


class FfmpegNotFoundError(RuntimeError):
    """Raised when neither system nor bundled FFmpeg is available."""


def _find_ffmpeg_executable() -> str | None:
    """Resolve a system FFmpeg or the binary supplied by imageio-ffmpeg."""
    if executable := shutil.which("ffmpeg"):
        return executable

    try:
        from imageio_ffmpeg import get_ffmpeg_exe
    except ImportError:
        return None

    try:
        executable = get_ffmpeg_exe()
    except RuntimeError:
        return None
    return executable if Path(executable).is_file() else None


def _is_complete_png(png: bytes) -> bool:
    """Check one PNG's chunk boundaries without decoding the image."""
    if png[:8] != b"\x89PNG\r\n\x1a\n":
        return False
    offset = 8
    has_data = False
    while offset + 12 <= len(png):
        size, tag = struct.unpack_from(">I4s", png, offset)
        if offset == 8 and (tag != b"IHDR" or size != 13):
            return False
        offset += size + 12  # Length, type, data and CRC.
        if tag == b"IEND":
            return has_data and size == 0 and offset == len(png)
        if tag == b"IDAT" and size:
            has_data = True
    return False


def write_video(
    frames: Iterable[bytes],
    path: str | Path,
    *,
    fps: int = 30,
    codec: str = "libx264",
    crf: int = 18,
    pix_fmt: str = "yuv420p",
    extra_args: list[str] | None = None,
) -> Path:
    """Encode ``frames`` (PNG bytes) into a video at ``path`` via ffmpeg.

    Defaults produce a browser-playable mp4 (``yuv420p`` + ``+faststart``).
    The function streams frames into ffmpeg's stdin, so memory usage stays
    bounded regardless of trajectory length.

    Args:
        frames: Iterable of PNG byte payloads (e.g. ``viewer.snapshot()``).
        path: Output file path; parent directory must exist.
        fps: Output frame rate.
        codec: ffmpeg ``-c:v`` codec name.
        crf: Constant Rate Factor (lower = higher quality, 18 is visually
            lossless for libx264).
        pix_fmt: Pixel format. ``yuv420p`` is required for QuickTime /
            browser playback.
        extra_args: Additional ffmpeg arguments inserted before the output
            path (e.g. ``["-vf", "scale=1920:1080"]``).

    Returns:
        Resolved absolute path of the written file.

    Raises:
        FfmpegNotFoundError: If neither system nor bundled FFmpeg is available.
        RuntimeError: If a frame is incomplete, FFmpeg closes its input early
            or encoding fails.
    """
    executable = _find_ffmpeg_executable()
    if executable is None:
        raise FfmpegNotFoundError(
            "ffmpeg is unavailable. Install the MolVis video extra "
            "(`pip install molcrafts-molvis[video]`) or install ffmpeg on "
            "PATH before calling write_video()."
        )
    out = Path(path).expanduser().resolve()
    out.parent.mkdir(parents=True, exist_ok=True)

    cmd = [
        executable,
        "-y",
        "-loglevel",
        "error",
        "-xerror",  # Fail on a corrupt frame even if other frames decode.
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "-r",
        str(fps),
        "-i",
        "-",
        "-c:v",
        codec,
        "-crf",
        str(crf),
        "-pix_fmt",
        pix_fmt,
        "-movflags",
        "+faststart",
        *(extra_args or []),
        str(out),
    ]

    # A stderr pipe can fill while we're still writing frames to stdin.
    with TemporaryFile() as stderr:
        proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stderr=stderr)
        assert proc.stdin is not None
        pipe_closed = False
        invalid_frame = None
        try:
            for index, png in enumerate(frames, start=1):
                # image2pipe sees a byte stream, so only we can check item boundaries.
                if not _is_complete_png(png):
                    invalid_frame = index
                    break
                try:
                    proc.stdin.write(png)
                except OSError:
                    pipe_closed = True
                    break
            try:
                proc.stdin.close()
            except OSError:
                # A buffered write may first fail when close flushes it.
                pipe_closed = True

            # Allow final diagnostics on input errors without limiting valid encodes.
            input_failed = pipe_closed or invalid_frame is not None
            try:
                rc = proc.wait(timeout=5 if input_failed else None)
            except subprocess.TimeoutExpired:
                proc.kill()
                rc = proc.wait()
        except BaseException:
            # Stop the reader before flushing, preserving the producer's error.
            proc.kill()
            with suppress(OSError):
                proc.stdin.close()
            proc.wait()
            raise

        if rc != 0 or input_failed:
            stderr.seek(max(0, stderr.tell() - 64 * 1024))
            detail = stderr.read().decode("utf-8", errors="replace").strip()
            reason = "ffmpeg closed its input early" if pipe_closed else "ffmpeg exited"
            if invalid_frame is not None:
                reason = f"Frame {invalid_frame} must contain one complete PNG. {reason}"
            raise RuntimeError(f"{reason} with status {rc}\n{detail}")

    return out
