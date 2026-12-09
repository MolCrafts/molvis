"""The Python bindings are generated from the frontend's command registry.

``molvis/commands/registry.json`` is ``commands.describeAll()`` written by
``npm run gen:python-commands`` (a stage test fails while it is stale), and
every request Python sends is checked against it before it leaves.
"""

from __future__ import annotations

from typing import Any

import pytest
from molvis import Molvis
from molvis.commands.registry import COMMANDS, CommandCallError, check_call
from molvis.events import EventBus


class _RecordingTransport:
    def __init__(self) -> None:
        self.sent: list[str] = []

    def attach_event_bus(self, bus: EventBus) -> None:
        self.event_bus = bus

    def start(self) -> int:
        return 0

    def stop(self) -> None:
        return None

    def send_request(self, method: str, params: dict[str, Any], **kwargs: Any) -> Any:
        self.sent.append(method)
        return {"jsonrpc": "2.0", "id": 1, "result": {}}


@pytest.fixture
def scene_with_fake_transport():
    Molvis._scene_registry.clear()
    transport = _RecordingTransport()
    yield Molvis(name="registry-test", transport=transport), transport.sent
    Molvis._scene_registry.clear()


def test_bindings_cover_the_registry() -> None:
    assert "scene.draw_frame" in COMMANDS
    assert "rpc.describe" in COMMANDS
    assert COMMANDS["scene.seek_frame"].required == ("index",)


def test_a_valid_call_passes() -> None:
    check_call("scene.seek_frame", {"index": 3})
    check_call("camera.fit", {})


def test_unknown_method_is_refused() -> None:
    with pytest.raises(CommandCallError, match="no frontend command 'scene.teleport'"):
        check_call("scene.teleport", {})


def test_plugin_commands_pass_unchecked() -> None:
    check_call("plugin.demo.echo", {"anything": 1})


def test_unknown_and_missing_params_are_refused() -> None:
    with pytest.raises(CommandCallError, match="speed: unknown parameter"):
        check_call("scene.seek_frame", {"index": 0, "speed": 2})
    with pytest.raises(CommandCallError, match="index: required"):
        check_call("scene.seek_frame", {})


def test_send_cmd_checks_before_sending(scene_with_fake_transport) -> None:
    scene, sent = scene_with_fake_transport
    with pytest.raises(CommandCallError):
        scene.send_cmd("scene.teleport", {})
    assert sent == []


def test_undo_and_redo_go_over_rpc(scene_with_fake_transport) -> None:
    scene, sent = scene_with_fake_transport
    scene.undo()
    scene.redo()
    assert sent == ["history.undo", "history.redo"]


def test_subscribe_and_unsubscribe_go_over_rpc(scene_with_fake_transport) -> None:
    scene, sent = scene_with_fake_transport
    scene.subscribe("camera_changed")
    scene.unsubscribe("pipeline_*", "history_changed")
    assert sent == ["events.subscribe", "events.unsubscribe"]


def test_undo_state_follows_history_events(scene_with_fake_transport) -> None:
    scene, _ = scene_with_fake_transport
    scene.events.dispatch("event.history_changed", {"can_undo": True, "can_redo": True})
    assert (scene.can_undo, scene.can_redo) == (True, True)
