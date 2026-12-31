from __future__ import annotations

import subprocess
from io import BytesIO
from pathlib import Path

import pytest
from molvis import video
from molvis.palettes import render_palette_preview


class EncoderInput(BytesIO):
    fail_write = False
    fail_close = False

    def write(self, data):
        if self.fail_write:
            raise BrokenPipeError
        return super().write(data)

    def close(self):
        super().close()
        if self.fail_close:
            raise BrokenPipeError


class FakeEncoder:
    def __init__(self):
        self.stdin = EncoderInput()
        self.diagnostics = b""
        self.status = 0
        self.stuck = False
        self.killed = False
        self.waited = False

    def start(self, cmd, *, stdin, stderr):
        assert stdin == subprocess.PIPE
        self.cmd = cmd
        if stderr == subprocess.PIPE:
            self.stderr = BytesIO(self.diagnostics)
        else:
            self.stderr = stderr
            self.stderr.write(self.diagnostics)
        return self

    def kill(self):
        self.killed = True

    def wait(self, timeout=None):
        assert self.stdin.closed
        if isinstance(self.stderr, BytesIO):
            unread = len(self.diagnostics) - self.stderr.tell()
            assert unread <= 64 * 1024, "wait would block on a full stderr pipe"
        if self.stuck and not self.killed:
            assert timeout is not None
            raise subprocess.TimeoutExpired("ffmpeg", timeout)
        self.waited = True
        return -9 if self.killed else self.status


@pytest.fixture
def encoder(monkeypatch):
    proc = FakeEncoder()
    monkeypatch.setattr(video, "_find_ffmpeg_executable", lambda: "ffmpeg")
    monkeypatch.setattr(subprocess, "Popen", proc.start)
    return proc


def test_write_video_raises_when_ffmpeg_missing(monkeypatch, tmp_path: Path):
    monkeypatch.setattr(video, "_find_ffmpeg_executable", lambda: None)

    with pytest.raises(video.FfmpegNotFoundError, match=r"molcrafts-molvis\[video\]"):
        video.write_video([b"\x89PNG\r\n\x1a\n"], tmp_path / "out.mp4")


def test_write_video_streams_frames(encoder, tmp_path):
    first = render_palette_preview([("H", "#FFFFFF")])
    second = render_palette_preview([("O", "#FF0000")])

    def frames():
        yield first
        assert encoder.stdin.getvalue() == first
        yield second
        assert encoder.stdin.getvalue() == first + second

    out = tmp_path / "movies" / "out.mp4"
    assert video.write_video(frames(), out) == out
    assert "-xerror" in encoder.cmd
    assert encoder.waited and not encoder.killed
    assert encoder.stdin.closed and encoder.stderr.closed


@pytest.mark.parametrize(
    "case",
    ["valid", "empty-first", "empty-middle", "empty-last", "split", "missing-iend"],
)
def test_write_video_requires_complete_png_per_frame(encoder, tmp_path, case):
    # image2pipe sees only concatenated bytes and may exit successfully even
    # when an individual payload disappears or the last PNG is incomplete.
    png = render_palette_preview([("H", "#FFFFFF")])
    frames = {
        "valid": [png, png, png],
        "empty-first": [b"", png, png],
        "empty-middle": [png, b"", png],
        "empty-last": [png, png, b""],
        "split": [png, png[:8], png[8:]],
        "missing-iend": [png, png, png[:-12]],
    }[case]
    out = tmp_path / "out.mp4"
    if case == "valid":
        assert video.write_video(iter(frames), out) == out
    else:
        with pytest.raises(RuntimeError):
            video.write_video(iter(frames), out)


def test_write_video_stops_at_first_invalid_payload(encoder, tmp_path):
    png = render_palette_preview([("H", "#FFFFFF")])

    def frames():
        yield png
        yield png + png
        pytest.fail("requested another frame after an invalid payload")

    with pytest.raises(RuntimeError, match="Frame 2 must contain one complete PNG"):
        video.write_video(frames(), tmp_path / "out.mp4")

    assert encoder.waited and encoder.stdin.closed and encoder.stderr.closed


@pytest.mark.parametrize(
    "frame", [b"bad frame", render_palette_preview([("H", "#FFFFFF")])]
)
def test_write_video_reports_large_stderr(encoder, tmp_path, frame):
    encoder.status = 7
    encoder.diagnostics = b"x" * 1_000_000 + b"\xffinvalid PNG"

    with pytest.raises(RuntimeError, match="status 7") as error:
        video.write_video([frame], tmp_path / "out.mp4")

    assert str(error.value).endswith("\ufffdinvalid PNG")
    assert len(str(error.value)) < len(encoder.diagnostics)
    assert encoder.waited and encoder.stderr.closed


@pytest.mark.parametrize("failure", ["write", "close", "stuck"])
def test_write_video_reports_closed_input(encoder, tmp_path, failure):
    encoder.diagnostics = b"unknown encoder"
    encoder.status = 0 if failure == "close" else 1
    encoder.stuck = failure == "stuck"

    encoder.stdin.fail_write = failure != "close"
    encoder.stdin.fail_close = failure != "write"

    def frames():
        yield render_palette_preview([("H", "#FFFFFF")])
        if failure != "close":
            pytest.fail("requested another frame after a broken pipe")

    with pytest.raises(RuntimeError, match="unknown encoder"):
        video.write_video(frames(), tmp_path / "out.mp4")

    assert encoder.waited and encoder.killed == encoder.stuck
    assert encoder.stdin.closed and encoder.stderr.closed


@pytest.mark.parametrize(
    "error", [ValueError("snapshot failed"), BrokenPipeError(), KeyboardInterrupt()]
)
def test_write_video_preserves_producer_error(encoder, tmp_path, error):
    encoder.stdin.fail_close = True

    def frames():
        yield render_palette_preview([("H", "#FFFFFF")])
        raise error

    with pytest.raises(type(error)) as caught:
        video.write_video(frames(), tmp_path / "out.mp4")

    assert caught.value is error
    assert encoder.killed and encoder.waited
    assert encoder.stdin.closed and encoder.stderr.closed
