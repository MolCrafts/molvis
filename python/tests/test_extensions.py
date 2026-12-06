"""Python extensions are found through the ``molvis.extensions`` entry points.

A package declares, in its ``pyproject.toml``::

    [project.entry-points."molvis.extensions"]
    height = "molvis_height:setup"

and every new stage calls ``setup(stage)``, so the extension can add Python
modifiers, subscribe to events or send commands.
"""

from __future__ import annotations

import sys
import types
from importlib.metadata import EntryPoint

import pytest
from molvis import Molvis, extensions


class FakeTransport:
    """Accepts every command; the stage needs nothing else here."""

    def send_request(self, method, params, *, buffers=None, wait_for_response=False, timeout=10.0):
        return {"jsonrpc": "2.0", "id": 1, "result": {}}

    def stop(self) -> None:
        pass


@pytest.fixture(autouse=True)
def _fresh_registry():
    Molvis._scene_registry.clear()
    yield
    Molvis._scene_registry.clear()


def _install(monkeypatch: pytest.MonkeyPatch, **attrs: object) -> list[EntryPoint]:
    """Install a module ``_molvis_ext_fixture`` and one entry point per attr."""
    module = types.ModuleType("_molvis_ext_fixture")
    for name, value in attrs.items():
        setattr(module, name, value)
    monkeypatch.setitem(sys.modules, module.__name__, module)
    points = [
        EntryPoint(name=name, value=f"{module.__name__}:{name}", group="molvis.extensions")
        for name in attrs
    ]
    monkeypatch.setattr(
        extensions,
        "entry_points",
        lambda *, group: [p for p in points if p.group == group],
    )
    return points


def _stage(**kwargs: object) -> Molvis:
    return Molvis(name="ext", transport=FakeTransport(), serve_page=False, **kwargs)


def test_every_new_stage_runs_the_installed_extensions(monkeypatch) -> None:
    seen: list[str] = []
    _install(
        monkeypatch,
        zeta=lambda stage: seen.append(f"zeta:{stage.name}"),
        alpha=lambda stage: seen.append(f"alpha:{stage.name}"),
    )
    stage = _stage()
    # In name order, so the order does not depend on install order.
    assert seen == ["alpha:ext", "zeta:ext"]
    assert stage.extensions == ["alpha", "zeta"]
    # A reused stage is not set up again.
    assert Molvis(name="ext") is stage
    assert len(seen) == 2


def test_extensions_false_skips_them(monkeypatch) -> None:
    seen: list[str] = []
    _install(monkeypatch, alpha=lambda stage: seen.append("alpha"))
    stage = _stage(extensions=False)
    assert seen == []
    assert stage.extensions == []


def test_a_broken_extension_fails_loudly_naming_itself(monkeypatch) -> None:
    def setup(stage: Molvis) -> None:
        raise ValueError("needs a GPU")

    _install(monkeypatch, gpu=setup)
    with pytest.raises(extensions.ExtensionError, match=r"'gpu'.*needs a GPU"):
        _stage()
    # The half-built stage is not left in the registry.
    assert "ext" not in Molvis._scene_registry


def test_an_entry_point_must_name_a_callable(monkeypatch) -> None:
    _install(monkeypatch, notes="just a string")
    with pytest.raises(extensions.ExtensionError, match=r"'notes'.*setup\(stage\)"):
        _stage()


def test_discover_lists_installed_extensions(monkeypatch) -> None:
    _install(monkeypatch, beta=lambda stage: None, alpha=lambda stage: None)
    assert [point.name for point in extensions.discover()] == ["alpha", "beta"]
