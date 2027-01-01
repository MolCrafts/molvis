"""Frontend errors reach either the waiting caller or command_failed."""

from __future__ import annotations

import asyncio
import json
import logging
from unittest.mock import Mock

import pytest
from molvis import EventBus, MolvisRPCError, Stage
from molvis.transport import WebSocketTransport, decode_binary_frame, websocket


@pytest.fixture
def connected(monkeypatch, request):
    """Capture the actual wire messages without starting a server or browser."""
    bus_setup = getattr(request, "param", None)
    transport = WebSocketTransport(
        open_browser=False, event_bus=EventBus() if bus_setup == "constructor" else None
    )
    if bus_setup == "attached":
        transport.attach_event_bus(EventBus())
    monkeypatch.setattr(transport, "start", lambda: 0)
    monkeypatch.setattr(transport, "_loop", Mock())
    monkeypatch.setattr(transport, "_ws", Mock())
    monkeypatch.setattr("asyncio.run_coroutine_threadsafe", Mock())
    transport._connected_event.set()
    scene = Stage(name="error-test", transport=transport)
    failures = []
    scene.on("command_failed", failures.append)
    yield scene, transport, failures
    Stage._scene_registry.pop(scene.name, None)


def _reject(transport, request, message="frontend exploded"):
    transport._dispatch_inbound(
        json.dumps(
            {
                "jsonrpc": "2.0",
                "id": request["id"],
                "error": {
                    "code": -32603,
                    "message": message,
                    "data": {"detail": "bad state"},
                },
            }
        )
    )


def test_send_cmd_raises_on_frontend_error(connected, caplog) -> None:
    scene, transport, failures = connected

    def answer(text):
        request = json.loads(text)
        _reject(transport, request)
        _reject(transport, request)

    transport._ws.send.side_effect = answer
    with pytest.raises(MolvisRPCError) as excinfo:
        scene.send_cmd("scene.seek_frame", {"index": 0}, wait_for_response=True)

    err = excinfo.value
    assert err.method == "scene.seek_frame"
    assert err.code == -32603
    assert err.data == {"detail": "bad state"}
    assert failures == []
    assert [record.levelno for record in caplog.records] == [logging.ERROR]


@pytest.mark.parametrize("connected", [None, "constructor", "attached"], indirect=True)
def test_background_replies_are_matched_once_by_id(connected, caplog) -> None:
    scene, transport, failures = connected
    assert scene.mark_atom(99) is scene
    scene.set_frame_labels({"step": [10, 20]})
    mark, labels = transport._ws.send.call_args_list
    mark_request = json.loads(mark.args[0])
    label_request, _ = decode_binary_frame(labels.args[0])
    for unknown in ("unknown", True, mark_request["id"] + 0.5):
        _reject(transport, {"id": unknown})
    transport._dispatch_response({"id": label_request["id"], "result": {}}, [])
    _reject(transport, label_request)
    assert not failures and not caplog.records

    _reject(transport, mark_request, "no atom with id 99")
    _reject(transport, mark_request)
    assert failures == [
        {"method": "overlay.mark_atom", "code": -32603, "message": "no atom with id 99"}
    ]
    (warning,) = caplog.records
    assert warning.name == "molvis" and warning.levelno == logging.WARNING
    for value in failures[0].values():
        assert str(value) in warning.getMessage()


def test_callback_failure_does_not_stop_later_replies(connected) -> None:
    scene, transport, failures = connected

    def broken(_event):
        raise ValueError("listener failed")

    scene.on("command_failed", broken)
    later = []
    scene.on("command_failed", later.append)
    transport._ws.send.side_effect = lambda text: _reject(transport, json.loads(text))
    scene.mark_atom(1)
    scene.set_frame_labels(None)
    assert [event["method"] for event in later] == [
        "overlay.mark_atom",
        "scene.set_frame_labels",
    ]
    assert later == failures


def test_cancelled_future_in_listener_does_not_stop_later_replies(connected) -> None:
    scene, transport, failures = connected
    scene.mark_atom(1)
    scene.set_frame_labels(None)
    requests = [json.loads(call.args[0]) for call in transport._ws.send.call_args_list]

    async def receive():
        # Only the listener's own work was cancelled, not the receive task.
        pending = asyncio.get_running_loop().create_future()
        pending.cancel()
        scene.on("command_failed", lambda _event: pending.result())
        for request in requests:
            _reject(transport, request)

    asyncio.run(receive())
    assert [event["method"] for event in failures] == [
        "overlay.mark_atom",
        "scene.set_frame_labels",
    ]


def test_late_and_unknown_errors_are_debug_only(connected, caplog) -> None:
    scene, transport, failures = connected
    with pytest.raises(TimeoutError, match="No response"):
        scene.send_cmd("state.get", {}, wait_for_response=True, timeout=0)
    request = json.loads(transport._ws.send.call_args.args[0])
    caplog.set_level(logging.DEBUG, logger="molvis")
    _reject(transport, request)
    _reject(transport, {"id": 999})
    late, unknown = caplog.records
    assert late.levelno == unknown.levelno == logging.DEBUG
    assert "timed out" in late.message and "state.get" in late.message
    assert "unknown" in unknown.message and "999" in unknown.message
    assert not failures


def test_unsent_command_is_forgotten(connected, caplog) -> None:
    scene, transport, failures = connected
    transport._ws.send.side_effect = ConnectionError("send failed")
    with pytest.raises(ConnectionError, match="send failed"):
        scene.mark_atom(1)
    _reject(transport, json.loads(transport._ws.send.call_args.args[0]))
    assert not failures and not caplog.records


def test_unanswered_requests_are_bounded_and_cleared_on_close(
    connected, monkeypatch
) -> None:
    scene, transport, failures = connected
    monkeypatch.setattr(websocket, "_MAX_REPLY_HISTORY", 2)
    scene.mark_atom(1)
    scene.mark_atom(2)
    scene.mark_atom(3)
    oldest, pending, newest = [
        json.loads(call.args[0]) for call in transport._ws.send.call_args_list
    ]
    _reject(transport, oldest, "evicted")
    _reject(transport, newest, "retained")
    transport._fail_pending("closed")
    _reject(transport, pending, "disconnected")
    assert [event["message"] for event in failures] == ["retained"]
