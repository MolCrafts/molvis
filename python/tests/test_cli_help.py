"""Help text and one-shot output for ``molvis stage`` / ``molvis open``."""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from molvis import cli
from molvis.control import ControlMixin


def _help(argv: list[str]) -> tuple[str, str]:
    stdout = io.StringIO()
    stderr = io.StringIO()
    with pytest.raises(SystemExit) as caught, pytest.MonkeyPatch.context() as patch:
        patch.setattr("sys.stdout", stdout)
        patch.setattr("sys.stderr", stderr)
        cli.main(argv)
    assert caught.value.code == 0
    return stdout.getvalue(), stderr.getvalue()


def test_top_level_help_names_stage_sketch_and_one_kernel() -> None:
    out, err = _help(["--help"])
    text = out + err
    assert "stage" in text
    assert "one kernel" in text.lower() or "One kernel" in text
    assert "place-bond" not in text
    assert "sketch-draw" not in text
    assert "{serve,exec,sessions,close,stage,sketch,render}" in text


def test_open_help_is_an_alias_and_exits_0(capsys: pytest.CaptureFixture[str]) -> None:
    with pytest.raises(SystemExit) as caught:
        cli.main(["open", "--help"])
    assert caught.value.code == 0
    captured = capsys.readouterr()
    assert (
        "molvis: 'open' is an alias of 'molvis stage' and still works" in captured.err
    )
    assert "still works" in captured.out
    assert "--output" in captured.out
    assert "--smiles" not in captured.out
    assert "--no-gui" not in captured.out


def _flat(text: str) -> str:
    return " ".join(text.split())


def test_serve_help_names_both_viewers() -> None:
    out, err = _help(["serve", "--help"])
    text = _flat(out + err)
    assert "mv.Stage" in text
    assert "mv.Sketch" in text
    assert "One kernel serves both" in text


def test_sessions_and_close_help_name_both_registries() -> None:
    sessions, _ = _help(["sessions", "--help"])
    assert '{"stage"' in _flat(sessions)
    assert "sketch" in sessions
    close = _flat(_help(["close", "--help"])[0])
    assert "--surface" in close
    assert "{stage,sketch}" in close
    assert "closes neither" in close
    assert "mv.Sketch" in close


def test_exec_help_allows_a_stage_and_a_sketch() -> None:
    out, _ = _help(["exec", "--help"])
    assert "Sketch" in out
    assert "Stage" in out


def test_stage_help_lists_output_and_omits_sketch_flags(
    capsys: pytest.CaptureFixture[str],
) -> None:
    with pytest.raises(SystemExit) as caught:
        cli.main(["stage", "--help"])
    assert caught.value.code == 0
    captured = capsys.readouterr()
    assert captured.err == ""
    text = captured.out
    assert "--output" in text
    assert "--style" in text
    assert "--trajectory" in text
    assert "--smiles" not in text
    assert "--no-gui" not in text
    assert ".stl" in text


@pytest.mark.parametrize("command", ["stage", "open", "sketch", "render"])
def test_help_lists_accepted_inputs(command: str) -> None:
    text = _flat(_help([command, "--help"])[0])
    expected = {
        ".pdb",
        ".ent",
        ".xyz",
        ".extxyz",
        ".gro",
        ".mol2",
        ".xsf",
        ".data",
        ".lmp",
        ".lammps",
        ".lammpsdata",
        ".cif",
        ".mmcif",
        ".sdf",
        ".mol",
        ".poscar",
        ".contcar",
        ".vasp",
        ".cube",
        ".cub",
        ".chgcar",
    }
    if command in {"stage", "open"}:
        expected.update(
            {".lammpstrj", ".dump", ".dcd", ".trr", ".xtc", ".mrec", ".stl"}
        )
    extensions = {word for word in text.split() if word.startswith(".")}
    assert extensions - {".png", ".svg"} == expected
    assert "POSCAR CONTCAR CHGCAR" in text


def test_output_rejects_a_non_png_suffix() -> None:
    with pytest.raises(SystemExit) as caught:
        cli.main(["stage", "protein.pdb", "--output", "shot.jpg"])
    assert caught.value.code == 2


def test_output_and_no_browser_are_a_usage_error() -> None:
    with pytest.raises(SystemExit) as caught:
        cli.main(["stage", "protein.pdb", "--output", "shot.png", "--no-browser"])
    assert caught.value.code == 2


class _Scene:
    def __init__(self) -> None:
        self.waited = False
        self.closed = False
        self.frames: list[object] = []

    page_url = "http://127.0.0.1:1/stage"

    def wait_for_page(self, timeout: float | None = None) -> None:
        self.frames.append(("page", timeout))

    def set_trajectory(self, frames: list[object], wait: bool = False) -> None:
        self.frames.append(frames[0])

    def set_style(self, style: str | None = None, **_kwargs: object) -> None:
        self.style = style

    def fit(self) -> None:
        self.fitted = True

    def snapshot(self, timeout: float = 5.0) -> bytes:
        self.snapshot_timeout = timeout
        return b"\x89PNG-test"

    def close(self) -> None:
        self.closed = True

    def wait(self) -> None:
        self.waited = True


class _Transport:
    def __init__(self, *, open_browser: bool = True, **kwargs: object) -> None:
        self.open_browser = open_browser
        self.kwargs = kwargs


def test_output_png_snapshots_and_does_not_wait(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pdb = tmp_path / "protein.pdb"
    pdb.write_text("ATOM")
    shot = tmp_path / "shot.png"
    scene = _Scene()
    created: list[_Transport] = []

    def transport(*, open_browser: bool = True, **kwargs: object) -> _Transport:
        item = _Transport(open_browser=open_browser, **kwargs)
        created.append(item)
        return item

    stages: list[dict[str, object]] = []

    def stage(**kwargs: object) -> _Scene:
        stages.append(kwargs)
        return scene

    monkeypatch.setattr(cli, "_load_single_frame", lambda _path, _style: {"ok": True})
    monkeypatch.setattr(cli.mv, "WebSocketTransport", transport)
    monkeypatch.setattr(cli.mv, "Molvis", stage)

    code = cli.main(
        ["stage", str(pdb), "--output", str(shot), "--width", "640", "--height", "480"]
    )
    captured = capsys.readouterr()

    assert code == 0
    assert captured.err == ""
    assert created[0].open_browser is False
    # No tab is opened, so the page is rendered by a headless browser, canvas-only.
    assert created[0].kwargs["headless"] is True
    assert created[0].kwargs["viewport"] == (640, 480)
    assert created[0].kwargs["surface"] == "canvas"
    assert stages[0]["gui"] is False
    assert scene.fitted is True
    assert scene.snapshot_timeout > 5.0
    assert scene.closed is True
    assert scene.waited is False
    assert shot.read_bytes() == b"\x89PNG-test"


def test_open_alias_follows_stage_and_prints_the_alias(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pdb = tmp_path / "protein.pdb"
    pdb.write_text("ATOM")
    shot = tmp_path / "shot.png"
    scene = _Scene()
    monkeypatch.setattr(cli, "_load_single_frame", lambda _path, _style: {"ok": True})
    monkeypatch.setattr(cli.mv, "WebSocketTransport", lambda **_kwargs: _Transport())
    monkeypatch.setattr(cli.mv, "Molvis", lambda **_kwargs: scene)

    code = cli.main(["open", str(pdb), "--output", str(shot)])
    captured = capsys.readouterr()

    assert code == 0
    assert "alias of 'molvis stage'" in captured.err
    assert scene.closed is True
    assert scene.waited is False


def test_output_dash_writes_png_bytes_to_stdout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pdb = tmp_path / "protein.pdb"
    pdb.write_text("ATOM")
    scene = _Scene()

    class _Stdout:
        def __init__(self) -> None:
            self.buffer = io.BytesIO()

        def write(self, text: str) -> int:
            return len(text)

        def flush(self) -> None:
            return None

    stdout = _Stdout()
    monkeypatch.setattr(cli, "_load_single_frame", lambda _path, _style: {"ok": True})
    monkeypatch.setattr(cli.mv, "WebSocketTransport", lambda **_kwargs: _Transport())
    monkeypatch.setattr(cli.mv, "Molvis", lambda **_kwargs: scene)
    monkeypatch.setattr(cli.sys, "stdout", stdout)

    code = cli.main(["stage", str(pdb), "--output", "-"])

    assert code == 0
    assert stdout.buffer.getvalue() == b"\x89PNG-test"
    assert scene.waited is False


class _Host(ControlMixin):
    def __init__(self) -> None:
        self.calls: list[str] = []

    def send_cmd(
        self, method: str, _params: object, **_kwargs: object
    ) -> dict[str, object]:
        self.calls.append(method)
        return {}


def test_stage_fit_returns_the_main_camera() -> None:
    host = _Host()
    camera = host.fit()
    assert camera is host.camera
    assert host.calls == ["camera.fit"]
    again = host.fit()
    assert again is camera
    assert host.calls == ["camera.fit", "camera.fit"]


def test_interactive_stage_never_starts_a_headless_browser(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    pdb = tmp_path / "protein.pdb"
    pdb.write_text("ATOM")
    scene = _Scene()
    created: list[_Transport] = []

    def transport(**kwargs: object) -> _Transport:
        item = _Transport(**kwargs)  # type: ignore[arg-type]
        created.append(item)
        return item

    opened: list[str] = []
    monkeypatch.setattr(cli, "_load_single_frame", lambda _path, _style: {"ok": True})
    monkeypatch.setattr(cli.mv, "WebSocketTransport", transport)
    monkeypatch.setattr(cli.mv, "Molvis", lambda **_kwargs: scene)
    monkeypatch.setattr(cli.webbrowser, "open", lambda url: opened.append(url) or True)

    assert cli.main(["stage", str(pdb)]) == 0
    # The CLI, not the transport, opens the page, after printing its address;
    # the frame goes out only once the page is attached.
    assert created[0].open_browser is False
    assert created[0].kwargs["headless"] is False
    assert opened == ["http://127.0.0.1:1/stage"]
    assert scene.frames == [("page", None), {"ok": True}]
    assert scene.waited is True


def test_interactive_stage_prints_the_page_address_and_survives_no_browser(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pdb = tmp_path / "protein.pdb"
    pdb.write_text("ATOM")
    scene = _Scene()
    monkeypatch.setattr(cli, "_load_single_frame", lambda _path, _style: {"ok": True})
    monkeypatch.setattr(cli.mv, "WebSocketTransport", lambda **_kwargs: _Transport())
    monkeypatch.setattr(cli.mv, "Molvis", lambda **_kwargs: scene)
    monkeypatch.setattr(cli.webbrowser, "open", lambda url: False)

    assert cli.main(["stage", str(pdb)]) == 0
    out = capsys.readouterr().out
    assert "http://127.0.0.1:1/stage" in out
    assert "ws://" not in out
    assert scene.frames == [("page", None), {"ok": True}]


def test_output_size_must_be_positive() -> None:
    with pytest.raises(SystemExit) as caught:
        cli.main(["stage", "protein.pdb", "--output", "shot.png", "--width", "0"])
    assert caught.value.code == 2


# ── molvis sketch ────────────────────────────────────────────────────────────


class _Board:
    def __init__(self) -> None:
        self.loaded: list[tuple[str, object]] = []
        self.closed = False
        self.waited = False

    def wait_for_page(self, timeout: float | None = None) -> _Board:
        self.loaded.append(("page", timeout))
        return self

    def load_smiles(self, smiles: str) -> _Board:
        self.loaded.append(("smiles", smiles))
        return self

    def load_molecule(self, molecule: object) -> _Board:
        self.loaded.append(("molecule", molecule))
        return self

    def fit(self) -> _Board:
        return self

    def export_png(self, path: object = None, **kwargs: object) -> bytes:
        self.export = ("png", path, kwargs)
        if path is not None:
            Path(path).write_bytes(b"\x89PNG-sketch")
        return b"\x89PNG-sketch"

    def export_svg(self, path: object = None, **kwargs: object) -> str:
        self.export = ("svg", path, kwargs)
        if path is not None:
            Path(path).write_text("<svg/>")
        return "<svg/>"

    page_url = "http://127.0.0.1:1/sketch"

    def wait(self) -> None:
        self.waited = True

    def close(self) -> None:
        self.closed = True


def _boards(monkeypatch: pytest.MonkeyPatch) -> tuple[_Board, list[dict[str, object]]]:
    board = _Board()
    made: list[dict[str, object]] = []

    def sketch(name: object = None, **kwargs: object) -> _Board:
        made.append({"name": name, **kwargs})
        return board

    monkeypatch.setattr(cli.mv, "Sketch", sketch)
    return board, made


def test_sketch_help_takes_a_file_or_smiles() -> None:
    out, _ = _help(["sketch", "--help"])
    text = _flat(out)
    assert "SMILES" in text
    assert "--output" in text
    assert "2D" in text


def test_sketch_of_a_smiles_writes_a_png_headless(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    board, made = _boards(monkeypatch)
    shot = tmp_path / "trimer.png"
    code = cli.main(["sketch", "CCO", "--output", str(shot)])
    assert code == 0
    assert made[0]["headless"] is True
    assert board.loaded == [("smiles", "CCO")]
    assert shot.read_bytes() == b"\x89PNG-sketch"
    assert board.closed and not board.waited


def test_sketch_of_a_file_loads_it_with_molpy_and_writes_svg(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    board, _ = _boards(monkeypatch)
    pdb = tmp_path / "trimer.pdb"
    pdb.write_text("ATOM")
    monkeypatch.setattr(
        cli, "_load_single_frame", lambda _path, _style: {"frame": True}
    )
    out = tmp_path / "trimer.svg"
    code = cli.main(["sketch", str(pdb), "--output", str(out)])
    assert code == 0
    assert board.loaded == [("molecule", {"frame": True})]
    assert out.read_text() == "<svg/>"


def test_sketch_live_opens_the_board_and_waits(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    board, made = _boards(monkeypatch)
    opened: list[str] = []
    monkeypatch.setattr(cli.webbrowser, "open", lambda url: opened.append(url))
    code = cli.main(["sketch", "c1ccccc1", "--name", "benzene"])
    assert code == 0
    assert made[0]["name"] == "benzene"
    assert made[0]["headless"] is False
    assert opened == ["http://127.0.0.1:1/sketch"]
    # The page is waited for without a deadline before the molecule is sent.
    assert board.loaded == [("page", None), ("smiles", "c1ccccc1")]
    assert "http://127.0.0.1:1/sketch" in capsys.readouterr().out
    assert board.waited


def test_sketch_live_survives_a_browser_that_cannot_open(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    board, _ = _boards(monkeypatch)

    def refuse(url: str) -> bool:
        raise OSError("no browser here")

    monkeypatch.setattr(cli.webbrowser, "open", refuse)
    assert cli.main(["sketch", "CCO"]) == 0
    out = capsys.readouterr().out
    assert "http://127.0.0.1:1/sketch" in out
    assert board.loaded == [("page", None), ("smiles", "CCO")]


def test_sketch_no_browser_prints_the_url(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    board, _ = _boards(monkeypatch)
    monkeypatch.setattr(
        cli.webbrowser, "open", lambda url: pytest.fail("must not open")
    )
    assert cli.main(["sketch", "CCO", "--no-browser"]) == 0
    assert "http://127.0.0.1:1/sketch" in capsys.readouterr().out
    assert board.waited


def test_sketch_output_takes_png_or_svg_only() -> None:
    with pytest.raises(SystemExit) as caught:
        cli.main(["sketch", "CCO", "--output", "shot.jpg"])
    assert caught.value.code == 2


def test_sketch_reports_an_unreadable_molecule(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    board, _ = _boards(monkeypatch)

    def broken(smiles: str) -> _Board:
        raise ValueError("bad SMILES")

    board.load_smiles = broken  # type: ignore[method-assign]
    assert cli.main(["sketch", "C(((", "--output", "x.png"]) == 1
    assert "bad SMILES" in capsys.readouterr().err
    assert board.closed


# ── --preview ────────────────────────────────────────────────────────────────


class _ReloadingTransport:
    """A page attaches, leaves, attaches again; then Ctrl+C."""

    def __init__(self, **kwargs: object) -> None:
        self.kwargs = kwargs
        self.disconnects = 0

    def wait_for_disconnection(self, timeout: float | None = None) -> bool:
        self.disconnects += 1
        if self.disconnects >= 2:
            raise KeyboardInterrupt
        return True


class _PreviewScene(_Scene):
    def set_trajectory(self, frames: list[object], wait: bool = False) -> None:
        self.frames.append((frames[0], wait))


def test_stage_preview_resends_to_every_page_and_frames_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    pdb = tmp_path / "chain.pdb"
    pdb.write_text("ATOM")
    scene = _PreviewScene()
    made: list[_ReloadingTransport] = []

    def transport(**kwargs: object) -> _ReloadingTransport:
        made.append(_ReloadingTransport(**kwargs))
        return made[-1]

    monkeypatch.setattr(cli, "_load_single_frame", lambda _path, _style: {"ok": True})
    monkeypatch.setattr(cli.mv, "WebSocketTransport", transport)
    monkeypatch.setattr(cli.mv, "Molvis", lambda **_kwargs: scene)

    code = cli.main(["stage", str(pdb), "--preview", "--theme", "light"])

    assert code == 0
    assert made[0].kwargs["surface"] == "preview"
    assert made[0].kwargs["appearance"] == "light"
    assert made[0].kwargs["title"] == "chain.pdb"
    assert made[0].kwargs["open_browser"] is False
    # Two pages attached; each was sent the frame, drawn before it was framed.
    assert scene.frames == [
        ("page", None),
        ({"ok": True}, True),
        ("page", None),
        ({"ok": True}, True),
    ]
    assert scene.fitted is True
    assert scene.waited is False
    assert scene.closed is True
    assert "molvis: the page is at http://127.0.0.1:1/stage" in capsys.readouterr().out


def test_sketch_preview_resends_to_every_page(monkeypatch: pytest.MonkeyPatch) -> None:
    board, made = _boards(monkeypatch)
    transports: list[_ReloadingTransport] = []

    def transport(**kwargs: object) -> _ReloadingTransport:
        transports.append(_ReloadingTransport(**kwargs))
        return transports[-1]

    monkeypatch.setattr(cli.mv, "WebSocketTransport", transport)
    monkeypatch.setattr(cli, "resolve_sketch_dist", lambda: Path("/sketch_dist"))

    code = cli.main(["sketch", "CCO", "--preview", "--name", "unit"])

    assert code == 0
    assert transports[0].kwargs["surface"] == "preview"
    assert transports[0].kwargs["session"] == "unit"
    assert transports[0].kwargs["title"] == "CCO"
    assert made[0]["transport"] is transports[0]
    assert board.loaded == [
        ("page", None),
        ("smiles", "CCO"),
        ("page", None),
        ("smiles", "CCO"),
    ]
    assert board.closed is True


def test_preview_does_not_go_with_output(tmp_path: Path) -> None:
    pdb = tmp_path / "chain.pdb"
    pdb.write_text("ATOM")
    assert (
        cli.main(["stage", str(pdb), "--preview", "--output", str(tmp_path / "a.png")])
        == 1
    )
