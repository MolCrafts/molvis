"""Tests for the state sync a freshly connected page receives.

Every page gets the Python-side mirror (pipeline + frames) as a
``scene.apply_state`` request right after its handshake, so a reloaded page
rebuilds the scene the old page had.
"""

from __future__ import annotations

import molpy as mp
import numpy as np
import pytest
from molvis import Molvis
from molvis.commands import ModifierInfo


@pytest.fixture(autouse=True)
def _reset_registry() -> None:
    Molvis._scene_registry.clear()
    yield
    Molvis._scene_registry.clear()


def _water_frame() -> mp.Frame:
    atoms = {
        "element": np.array(["O", "H", "H"]),
        "x": np.array([0.0, 0.96, -0.24], dtype=np.float64),
        "y": np.array([0.0, 0.0, 0.93], dtype=np.float64),
        "z": np.array([0.0, 0.0, 0.0], dtype=np.float64),
    }
    return mp.Frame(blocks={"atoms": atoms})


def test_empty_payload_when_nothing_pushed() -> None:
    scene = Molvis(name="sync-empty")

    method, params, buffers = scene._state_sync_request()

    assert method == "scene.apply_state"
    assert buffers == []
    assert params == {
        "pipeline": [],
        "frames": None,
    }


def test_payload_carries_pipeline_and_frames() -> None:
    scene = Molvis(name="sync-populated")
    scene._mirror_pipeline = [
        ModifierInfo(
            id="data-source-1",
            name="File Loader",
            category="Data Source",
            enabled=True,
            selection_scope_id=None,
            source_owner_id=None,
            kind="file",
        ),
        ModifierInfo(
            id="hide-h-2",
            name="Hide Hydrogens",
            category="Structure",
            enabled=False,
            selection_scope_id=None,
            source_owner_id=None,
        ),
    ]
    frame = _water_frame()
    scene._mirror_trajectory = [frame]

    method, params, buffers = scene._state_sync_request()

    assert method == "scene.apply_state"
    assert buffers
    assert [p["id"] for p in params["pipeline"]] == ["data-source-1", "hide-h-2"]
    assert params["pipeline"][1]["enabled"] is False
    assert isinstance(params["frames"], list) and len(params["frames"]) == 1
    assert "blocks" in params["frames"][0]
    # State sync goes through the same encoder as draw_frame, so the
    # columns state their dtypes here too.
    first_block = next(iter(params["frames"][0]["blocks"].values()))
    assert all("dtype" in c for c in first_block["columns"].values())
    # No parallel boxes array any more — each frame carries its own box.
    assert "boxes" not in params


def test_scene_registers_its_snapshot_as_the_connect_request() -> None:
    scene = Molvis(name="sync-connect")
    frame = _water_frame()
    scene._record_trajectory([frame])

    build = scene._transport._connect_request  # type: ignore[attr-defined]

    assert build is not None
    method, params, _ = build()
    assert method == "scene.apply_state"
    assert len(params["frames"]) == 1
