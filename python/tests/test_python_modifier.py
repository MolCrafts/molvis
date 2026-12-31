"""A Python function as a pipeline step.

``stage.add_python_modifier`` registers the function and appends a remote
step (``pipeline.add_remote_modifier``); the frontend then sends every frame
as a ``modifier.apply`` request over the same socket, and the frame the
function returns travels back on the binary Frame wire.
"""

from __future__ import annotations

import json
import threading
from typing import Any

import molpy as mp
import numpy as np
import pytest
from molvis import Stage
from molvis.transport import WebSocketTransport
from molvis.transport._codec import decode_binary_frame, encode_binary_frame
from molvis.wire import decode_frame, encode_frame


def _frame(xs: list[float]) -> mp.Frame:
    n = len(xs)
    return mp.Frame(
        blocks={
            "atoms": {
                "x": np.asarray(xs, dtype=np.float64),
                "y": np.zeros(n),
                "z": np.zeros(n),
                "element": np.asarray(["C"] * n),
            }
        }
    )


def _apply_request(request_id: int, remote_id: str, frame: mp.Frame) -> bytes:
    payload, buffers = encode_frame(frame)
    return encode_binary_frame(
        {
            "jsonrpc": "2.0",
            "id": request_id,
            "method": "modifier.apply",
            "params": {"modifier": remote_id, "frame_index": 3, "frame": payload},
        },
        buffers,
    )


def _reply(message: Any) -> tuple[dict[str, Any], list[Any]]:
    if isinstance(message, bytes):
        return decode_binary_frame(message)
    return json.loads(message), []


@pytest.fixture
def frontend_session():
    """A Stage on a real socket and a scripted frontend driven by the test."""
    from websockets.sync.client import connect

    Stage._scene_registry.clear()
    transport = WebSocketTransport(
        open_browser=False, serve_page=False, handshake_retries=50
    )
    transport.start()
    scene = Stage(name="python-modifier", transport=transport, serve_page=False)
    try:
        with connect(transport.connection_url(), max_size=None, proxy=None) as ws:
            ws.send(
                json.dumps({"type": "hello", "token": transport.token, "session": "s"})
            )
            assert json.loads(ws.recv())["type"] == "ready"
            # A page's first request is the scene's state sync, ahead of any command.
            assert json.loads(ws.recv())["method"] == "scene.apply_state"
            yield scene, ws
    finally:
        transport.stop()
        Stage._scene_registry.clear()


def _answer_add(ws: Any, added: dict[str, Any]) -> None:
    """Answer the next request (the step's addition) like the frontend."""
    request = json.loads(ws.recv())
    added.update(request)
    ws.send(
        json.dumps(
            {
                "jsonrpc": "2.0",
                "id": request["id"],
                "result": {"id": "Alpha", "modifier": {"id": "Alpha"}},
            }
        )
    )


def test_a_python_function_computes_a_pipeline_step(frontend_session) -> None:
    scene, ws = frontend_session
    added: dict[str, Any] = {}
    frontend = threading.Thread(target=_answer_add, args=(ws, added), daemon=True)
    frontend.start()

    @scene.python_modifier(name="Distance from origin")
    def distance(frame: mp.Frame, frame_index: int | None) -> mp.Frame:
        atoms = frame["atoms"]
        atoms["score"] = np.abs(np.asarray(atoms["x"])) + (frame_index or 0)
        return frame

    frontend.join(timeout=5.0)
    assert added["method"] == "pipeline.add_remote_modifier"
    remote_id = added["params"]["remote_id"]
    assert added["params"]["name"] == "Distance from origin"
    assert distance.modifier_id == "Alpha"

    ws.send(_apply_request(7, remote_id, _frame([-1.0, 2.0])))
    reply, buffers = _reply(ws.recv(timeout=10.0))
    assert reply["id"] == 7, reply
    out = decode_frame(reply["result"]["frame"], buffers)
    assert np.asarray(out["atoms"]["score"]).tolist() == [4.0, 5.0]


def test_a_failing_function_answers_with_its_error(frontend_session) -> None:
    scene, ws = frontend_session
    added: dict[str, Any] = {}
    frontend = threading.Thread(target=_answer_add, args=(ws, added), daemon=True)
    frontend.start()

    def broken(frame: mp.Frame, frame_index: int | None) -> mp.Frame:
        raise ValueError("no charges on this frame")

    scene.add_python_modifier(broken)
    frontend.join(timeout=5.0)

    ws.send(_apply_request(8, added["params"]["remote_id"], _frame([0.0])))
    reply, _ = _reply(ws.recv(timeout=10.0))
    assert reply["id"] == 8
    assert "no charges on this frame" in reply["error"]["message"]
    assert "broken" in reply["error"]["message"]

    ws.send(_apply_request(9, "nobody", _frame([0.0])))
    reply, _ = _reply(ws.recv(timeout=10.0))
    assert "no Python modifier 'nobody'" in reply["error"]["message"]
