"""``Molvis.capture`` options on the wire; the capture itself is the stage's."""

from __future__ import annotations

import base64
from typing import Any

import pytest
from molvis import Molvis


@pytest.fixture(autouse=True)
def _reset_registry():
    Molvis._scene_registry.clear()
    yield
    Molvis._scene_registry.clear()


def _stub(scene: Molvis) -> list[dict[str, Any]]:
    sent: list[dict[str, Any]] = []

    def send_cmd(method, params, buffers=None, wait_for_response=False, timeout=10.0):
        sent.append({"method": method, "params": params})
        return {"data": base64.b64encode(b"png").decode(), "crop": None, "scale": 1.0}

    scene.send_cmd = send_cmd  # type: ignore[method-assign]
    return sent


def test_samples_reach_the_stage_only_when_given() -> None:
    scene = Molvis(name="snapshot-samples")
    sent = _stub(scene)

    scene.capture(axes=False, samples=32)
    scene.capture(axes=False)

    assert sent[0]["method"] == "snapshot.take"
    assert sent[0]["params"]["samples"] == 32
    assert "samples" not in sent[1]["params"]


def test_snapshot_forwards_samples() -> None:
    scene = Molvis(name="snapshot-forward")
    sent = _stub(scene)

    assert scene.snapshot(axes=False, samples=8) == b"png"
    assert sent[0]["params"]["samples"] == 8
