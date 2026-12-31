"""Structure and trajectory input for the MolVis command line."""

from __future__ import annotations

import json
from pathlib import Path
from unittest.mock import Mock

import molpy as mp
import pytest
from molvis import cli
from molvis.cli import _load_mrec_trajectory, _mrec_stride_indices

_POSCAR = """Salt
1
4 0 0
0 4 0
0 0 4
Na Cl
1 1
Direct
0 0 0
0.5 0.5 0.5
"""
_CHGCAR = _POSCAR + "\n2 2 2\n1 2 3 4 5 6 7 8\n"
_CUBE = """Density
Two atoms
2 0 0 0
2 1 0 0
2 0 1 0
2 0 0 1
8 0 0 0 0
1 0 1 0 0
1 2 3 4 5 6 7 8
"""


@pytest.fixture
def stage(monkeypatch):
    scene = Mock()
    monkeypatch.setattr(cli.mv, "WebSocketTransport", Mock())
    monkeypatch.setattr(cli.mv, "Molvis", Mock(return_value=scene))
    return scene


@pytest.mark.parametrize(
    ("name", "contents"),
    [
        ("salt.poscar", _POSCAR),
        ("POSCAR", _POSCAR),
        ("CONTCAR", _POSCAR),
        ("CONTCAR_relaxed", _POSCAR),
        ("salt.contcar", _POSCAR),
        ("salt.vasp", _POSCAR),
        ("salt.chgcar", _CHGCAR),
        ("CHGCAR", _CHGCAR),
        ("CHGCAR_sum", _CHGCAR),
        ("density.CUBE", _CUBE),
        ("density.cub", _CUBE),
    ],
)
def test_stage_structure(tmp_path, stage, name, contents):
    path = tmp_path / name
    path.write_text(contents)
    assert cli.main(["stage", str(path), "--no-browser"]) == 0
    (frame,) = stage.set_trajectory.call_args.args[0]
    assert frame["atoms"].n_rows == 2
    if contents == _CUBE:
        assert frame["atoms"]["atomic_number"].tolist() == [8, 1]
        assert frame["grid"].n_rows == 8
    else:
        assert frame["atoms"]["element"].tolist() == ["Na", "Cl"]
        assert frame["atoms"]["x"].tolist() == [0, 2]
        if contents == _CHGCAR:
            assert frame["grid"].n_rows == 8


@pytest.mark.parametrize("suffix", [".cif", ".mmcif", ".sdf", ".mol"])
def test_stage_first_record(tmp_path, stage, suffix):
    path = tmp_path / ("salt" + suffix)
    crystal = mp.builder.Lattice.rocksalt(5.64, "Na", "Cl").crystal((1, 1, 1))
    if suffix in (".cif", ".mmcif"):
        mp.io.write_cif(path, crystal)
    else:
        mp.io.write_sdf(path, crystal)
        path.write_bytes(path.read_bytes() * 2)
    assert cli.main(["stage", str(path), "--no-browser"]) == 0
    (frame,) = stage.set_trajectory.call_args.args[0]
    assert frame["atoms"].n_rows == 8


@pytest.fixture(
    params=[
        ("dcd", mp.io.dcd.DcdWriter),
        ("trr", mp.io.trr.TrrWriter),
        ("xtc", mp.io.xtc.XtcWriter),
    ],
    ids=["dcd", "trr", "xtc"],
)
def trajectory(tmp_path, request):
    fmt, writer = request.param
    path = tmp_path / f"run.{fmt}"
    with writer(path) as stream:
        for x in (0.0, 2.0):
            stream.write(
                mp.Frame({"atoms": {"x": [x, 1.0], "y": [0.0, 0.0], "z": [1.0, 2.0]}})
            )
    return path


def test_stage_binary_trajectory_without_flag(stage, trajectory):
    assert cli.main(["stage", str(trajectory), "--no-browser"]) == 0
    frames = stage.set_trajectory.call_args.args[0]
    assert [frame["atoms"].n_rows for frame in frames] == [2, 2]
    assert [frame["atoms"]["x"][0] for frame in frames] == pytest.approx([0, 2])
    assert "element" not in frames[0]["atoms"]


def test_sketch_explains_missing_elements(trajectory, monkeypatch, capsys):
    board = Mock()
    monkeypatch.setattr(cli.mv, "Sketch", board)
    assert cli.main(["sketch", str(trajectory), "--no-browser"]) == 1
    (line,) = capsys.readouterr().err.splitlines()
    assert trajectory.name in line and "element" in line
    board.assert_not_called()


def test_sketch_loads_poscar(tmp_path, monkeypatch):
    path = tmp_path / "POSCAR"
    path.write_text(_POSCAR)
    board = Mock()
    monkeypatch.setattr(cli.mv, "Sketch", Mock(return_value=board))
    assert cli.main(["sketch", str(path), "--no-browser"]) == 0
    (frame,) = board.load_molecule.call_args.args
    assert frame["atoms"]["element"].tolist() == ["Na", "Cl"]


def test_render_reads_panel_structure(tmp_path, stage):
    path = tmp_path / "density.cube"
    path.write_text(_CUBE)
    spec = tmp_path / "spec.json"
    spec.write_text(
        json.dumps({"panels": [{"structure": path.name, "output": "out.png"}]})
    )
    stage.capture.return_value.png = b"PNG"
    stage.capture.return_value.crop = None
    stage.camera.get_pose.return_value.radius = 5.0
    assert cli.main(["render", str(spec)]) == 0
    (frame,) = stage.set_trajectory.call_args.args[0]
    assert frame["atoms"].n_rows == 2


@pytest.mark.parametrize("cut", [1, 8])
def test_truncated_second_frame(stage, trajectory, capsys, cut):
    trajectory.write_bytes(trajectory.read_bytes()[:-cut])
    assert cli.main(["stage", str(trajectory), "--no-browser"]) == 1
    output = capsys.readouterr()
    (line,) = (output.out + output.err).splitlines()
    assert trajectory.name in line
    stage.set_trajectory.assert_not_called()


def test_truncated_trr_header(stage, tmp_path, capsys):
    path = tmp_path / "partial.trr"
    path.write_bytes(b"\x00\x00\x07\xc9")
    assert cli.main(["stage", str(path), "--no-browser"]) == 1
    (line,) = capsys.readouterr().out.splitlines()
    assert path.name in line
    stage.set_trajectory.assert_not_called()


@pytest.mark.parametrize("extra", range(0, 84, 4))
def test_trr_magic_in_last_coordinate_and_partial_header(stage, tmp_path, extra):
    path = tmp_path / "tail.trr"
    data = bytearray()
    mp.io.write_trr(data, mp.Frame({"atoms": {"x": [1.0], "y": [2.0], "z": [0.0]}}))
    # The magic word is also a valid (subnormal) float in the final z field.
    data[-4:] = data[:4]
    path.write_bytes(data + data[:extra])
    status = cli.main(["stage", str(path), "--no-browser"])
    if extra:
        assert status == 1
        stage.set_trajectory.assert_not_called()
    else:
        assert status == 0
        stage.set_trajectory.assert_called_once()


@pytest.mark.parametrize(
    ("suffix", "writer"),
    [
        ("dcd", mp.io.dcd.DcdWriter),
        ("trr", mp.io.trr.TrrWriter),
        ("xtc", mp.io.xtc.XtcWriter),
    ],
)
@pytest.mark.parametrize("extra", [0, 1, 4, 8, 32])
def test_stage_binary_frame_boundary(stage, tmp_path, capsys, suffix, writer, extra):
    path = tmp_path / f"boundary.{suffix}"
    frame = mp.Frame({"atoms": {"x": [1.0], "y": [2.0], "z": [3.0]}})
    with writer(path) as stream:
        stream.write(frame)
    if extra:
        # Keep the original two-frame header (including DCD's frame count).
        # Even a whole number of XDR words can be only part of a TRR header.
        first_end = path.stat().st_size
        with writer(path) as stream:
            stream.write(frame)
            stream.write(frame)
        path.write_bytes(path.read_bytes()[: first_end + extra])

    status = cli.main(["stage", str(path), "--no-browser"])
    if not extra:
        assert status == 0
        (loaded,) = stage.set_trajectory.call_args.args[0]
        assert loaded["atoms"].n_rows == 1
    else:
        assert status == 1
        output = capsys.readouterr()
        (line,) = (output.out + output.err).splitlines()
        assert path.name in line
        stage.set_trajectory.assert_not_called()


@pytest.mark.parametrize(
    "name", ["unknown.what", "empty.cif", "empty.trr", "empty.dump"]
)
def test_bad_input_names_file_once(stage, tmp_path, name, capsys):
    path = tmp_path / name
    path.write_text("unknown" if name == "unknown.what" else "")
    assert cli.main(["stage", str(path), "--no-browser"]) == 1
    output = capsys.readouterr()
    (line,) = (output.out + output.err).splitlines()
    assert name in line
    stage.set_trajectory.assert_not_called()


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
