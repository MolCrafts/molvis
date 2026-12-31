"""Unit tests for molvis.cli mrec load helpers."""

from __future__ import annotations

import logging
from pathlib import Path
from unittest.mock import Mock

import molpy as mp
import pytest
from molvis import cli
from molvis.cli import _load_mrec_trajectory, _mrec_stride_indices
from molvis.headless import INSTALL_HINT


def test_stride_keeps_last_frame() -> None:
    assert _mrec_stride_indices(5, every=2) == [0, 2, 4]
    assert _mrec_stride_indices(1, every=2) == [0]


def test_auto_stride_caps_at_target(monkeypatch) -> None:
    monkeypatch.setattr(cli, "_MREC_TARGET_FRAMES", 4)
    indices = _mrec_stride_indices(10, every=0)
    assert indices[0] == 0
    assert indices[-1] == 9
    assert len(indices) <= 5


def test_supported_extensions_include_mrec_not_bare_zarr() -> None:
    exts = cli._supported_extensions().split()
    assert ".mrec" in exts
    assert ".mrec.zip" not in exts
    assert ".zarr" not in exts


class _FakeTraj:
    def __init__(self, counts: list[int], steps: list[int]) -> None:
        self._counts = counts
        self.step = steps

    def __len__(self) -> int:
        return len(self._counts)

    def __getitem__(self, i: int) -> mp.Frame:
        n = self._counts[i]
        return mp.Frame({"atoms": {"x": [float(v) for v in range(n)]}})


def _install_mrec(monkeypatch, *, secs, traj=None, frame=None) -> None:

    class Record:
        def __init__(self, _path):
            pass

        def sections(self):
            return secs

        def frame(self):
            return frame

    monkeypatch.setattr(mp.io.mrec, "MrecFile", Record)
    monkeypatch.setattr(mp.io.mrec, "MrecReader", lambda _path: traj)


def test_load_trajectory_section_strides(monkeypatch) -> None:
    traj = _FakeTraj([3, 5, 4, 6, 2], [0, 1, 2, 3, 4])
    _install_mrec(monkeypatch, secs={"trajectory"}, traj=traj)
    frames, steps, overlay = _load_mrec_trajectory(Path("growth.mrec"), every=2)
    assert overlay is None
    assert steps == [0, 2, 4]
    assert [f["atoms"].n_rows for f in frames] == [3, 4, 2]


def test_load_frame_section_is_one_frame(monkeypatch) -> None:
    _install_mrec(
        monkeypatch,
        secs={"frame"},
        frame=mp.Frame({"atoms": {"x": [1.0, 2.0]}}),
    )
    frames, steps, overlay = _load_mrec_trajectory(Path("final.mrec"))
    assert len(frames) == 1
    assert frames[0]["atoms"].n_rows == 2
    assert steps is None
    assert overlay is None


def test_missing_sections_raise(monkeypatch) -> None:
    _install_mrec(monkeypatch, secs=set())
    with pytest.raises(ValueError, match="no frame or trajectory"):
        _load_mrec_trajectory(Path("empty.mrec"))


@pytest.fixture
def stage_output(tmp_path, monkeypatch):
    xyz = tmp_path / "water.xyz"
    xyz.write_text("3\nwater\nO 0 0 0\nH 0.957 0 0\nH -0.240 0.927 0\n")
    transport = Mock(spec=cli.mv.WebSocketTransport)
    transport.send_request.return_value = {"result": {"data": "iVBORw=="}}
    monkeypatch.setattr(cli.mv, "WebSocketTransport", lambda **kwargs: transport)
    yield ["stage", str(xyz), "--name", "shot", "--output"], transport
    if "shot" in cli.mv.Stage.list_scenes():
        cli.mv.Stage.get_scene("shot").close()


@pytest.mark.parametrize(
    ("method", "error"),
    [
        ("start", cli.mv.HeadlessBrowserUnavailable(f"No Playwright.\n{INSTALL_HINT}")),
        ("scene.set_trajectory", TimeoutError("Page never connected")),
        ("view.set_style", ConnectionError("Page disconnected")),
        ("snapshot.take", TimeoutError("No snapshot")),
    ],
)
def test_stage_output_failure_closes_scene(stage_output, method, error, capsys):
    args, transport = stage_output

    def send(method_name, *args, **kwargs):
        if method_name == method:
            raise error
        return {"result": {}}

    if method == "start":
        transport.start.side_effect = error
    else:
        transport.send_request.side_effect = send

    assert cli.main([*args, "-"]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == f"molvis: {error}\n"
    transport.stop.assert_called_once()
    assert "shot" not in cli.mv.Stage.list_scenes()


def test_stage_rejected_rpc_has_one_diagnostic(stage_output, monkeypatch, capsys):
    args, transport = stage_output
    # Exercise logging's fallback to stderr without pytest's root log handlers.
    monkeypatch.setattr(logging.getLogger("molvis"), "propagate", False)

    def send(method, *args, **kwargs):
        if method == "camera.fit":
            return {"error": {"code": -1, "message": "Denied"}}
        return {"result": {}}

    transport.send_request.side_effect = send
    assert cli.main([*args, "-"]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == "molvis: camera.fit failed (-1): Denied\n"
    transport.stop.assert_called_once()


def test_stage_output_missing_folder(stage_output, tmp_path, capsys):
    args, transport = stage_output
    target = tmp_path / "missing" / "shot.png"
    assert cli.main([*args, str(target)]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err.startswith("molvis: ")
    assert captured.err.count("molvis: ") == 1
    assert "No such file or directory" in captured.err
    assert str(target) in captured.err
    assert not target.exists()
    transport.stop.assert_called_once()


def test_stage_replaces_png_after_success(stage_output, tmp_path, capsys):
    args, transport = stage_output
    target = tmp_path / "shot.png"
    target.write_bytes(b"previous image")
    target.chmod(0o600)
    mode = target.stat().st_mode
    assert cli.main([*args, str(target)]) == 0
    captured = capsys.readouterr()
    assert captured.out == "molvis: opened water.xyz\n"
    assert captured.err == ""
    assert target.read_bytes() == b"\x89PNG"
    assert target.stat().st_mode == mode
    transport.stop.assert_called_once()


@pytest.mark.parametrize("command", ["stage", "sketch"])
def test_png_write_failure_preserves_existing_file(
    command, stage_output, tmp_path, monkeypatch, capsys
):
    args, transport = stage_output
    if command == "sketch":
        args = ["sketch", "CCO", "--output"]
        board = Mock(spec=cli.mv.Sketch)
        board.export_png.return_value = b"\x89PNG"
        monkeypatch.setattr(cli.mv, "Sketch", lambda *args, **kwargs: board)

    target = tmp_path / "shot.png"
    target.write_bytes(b"previous image")
    before = set(tmp_path.iterdir())

    def disk_full(path, data):
        with path.open("wb") as stream:
            stream.write(data[:2])
            raise OSError("No space left on device")

    monkeypatch.setattr(Path, "write_bytes", disk_full)
    assert cli.main([*args, str(target)]) == 1
    captured = capsys.readouterr()
    assert captured.err.startswith("molvis: ")
    assert "No space left on device" in captured.err
    assert target.read_bytes() == b"previous image"
    assert set(tmp_path.iterdir()) == before
    if command == "sketch":
        board.close.assert_called_once()
    else:
        transport.stop.assert_called_once()


def test_sketch_preview_unreadable_file(tmp_path, monkeypatch, capsys):
    path = tmp_path / "water.xyz"
    path.touch()
    monkeypatch.setattr(
        cli, "_load_single_frame", Mock(side_effect=PermissionError("Denied"))
    )
    assert cli.main(["sketch", str(path), "--preview"]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err == f"molvis: cannot sketch {path}: Denied\n"


@pytest.mark.parametrize("component", ["missing", "file", "directory"])
def test_stage_output_checks_path_before_parent_traversal(
    stage_output, tmp_path, capsys, component
):
    args, transport = stage_output
    parent = tmp_path / component
    if component == "file":
        parent.touch()
    elif component == "directory":
        parent.mkdir()
    shot = tmp_path / "shot.png"
    shot.write_bytes(b"previous image")

    status = cli.main([*args, str(parent / ".." / shot.name)])
    captured = capsys.readouterr()
    transport.stop.assert_called_once()
    if component == "directory":
        assert status == 0
        assert shot.read_bytes() == b"\x89PNG"
        assert captured.out == "molvis: opened water.xyz\n"
        assert captured.err == ""
    else:
        assert (status, shot.read_bytes()) == (1, b"previous image")
        assert captured.out == ""
        assert captured.err.startswith("molvis: ")
        assert captured.err.count("molvis: ") == 1
        assert component in captured.err
        assert "Traceback" not in captured.err


@pytest.mark.parametrize("flag", ["--follow", "--preview"])
def test_stage_output_dash_keeps_conflicts_off_stdout(stage_output, flag, capsys):
    args, transport = stage_output
    assert cli.main([*args, "-", flag]) == 1
    captured = capsys.readouterr()
    assert captured.out == ""
    assert captured.err.startswith("molvis: ")
    assert flag in captured.err and "--output" in captured.err
    transport.start.assert_not_called()


@pytest.mark.parametrize("command", ["stage", "sketch"])
@pytest.mark.parametrize(
    ("error", "reason"), [(TimeoutError(), "time"), (ConnectionError(), "connect")]
)
def test_headless_reports_reason_for_empty_transport_errors(
    command, error, reason, stage_output, tmp_path, monkeypatch, capsys
):
    args, transport = stage_output
    transport.send_request.side_effect = error
    target = tmp_path / "shot.png"
    if command == "sketch":
        board = cli.mv.Sketch("shot", transport=transport)
        monkeypatch.setattr(cli.mv, "Sketch", lambda *args, **kwargs: board)
        argv = ["sketch", "CCO", "--output", str(target)]
    else:
        argv = [*args, "-"]

    assert cli.main(argv) == 1
    captured = capsys.readouterr()
    transport.stop.assert_called_once()
    assert not target.exists()
    assert captured.out == ""
    assert captured.err.startswith("molvis: ")
    assert captured.err.count("molvis: ") == 1
    assert "Traceback" not in captured.err
    assert reason in captured.err.lower()


@pytest.mark.parametrize("component", ["missing", "file", "directory"])
def test_stage_output_checks_parent_traversal_in_png_symlink(
    stage_output, tmp_path, capsys, component
):
    args, transport = stage_output
    if component == "file":
        (tmp_path / component).touch()
    elif component == "directory":
        (tmp_path / component).mkdir()
    shot = tmp_path / "shot.png"
    shot.write_bytes(b"previous image")
    link = tmp_path / "latest.png"
    link.symlink_to(Path(component) / ".." / shot.name)

    status = cli.main([*args, str(link)])
    captured = capsys.readouterr()
    transport.stop.assert_called_once()
    assert link.is_symlink()
    if component == "directory":
        assert status == 0
        assert captured.err == ""
        assert link.read_bytes() == b"\x89PNG"
    else:
        assert (status, shot.read_bytes()) == (1, b"previous image")
        assert captured.out == ""
        assert captured.err.startswith("molvis: ")
        assert captured.err.count("molvis: ") == 1
        assert "Traceback" not in captured.err
