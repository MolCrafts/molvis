"""Tests for the state-sync handler on ``Molvis``.

The handler fires when the frontend sends an ``event.request_state_sync``
notification after a fresh WS handshake. It serializes the Python-side
mirror (pipeline + frames + boxes) and pushes it back over a
``scene.apply_state`` RPC so the reloaded page can rebuild the same
scene the old page had.
"""

from __future__ import annotations

import threading
from typing import Any

import molpy as mp
import numpy as np
import pytest
from molvis import Molvis, MolvisRPCError, WebSocketTransport
from molvis.commands import ModifierInfo
from molvis.wire import resolve_buffers


@pytest.fixture(autouse=True)
def _reset_registry() -> None:
    Molvis._scene_registry.clear()
    yield
    Molvis._scene_registry.clear()


class _Page:
    def __init__(self):
        self.calls = []
        self.replies = {}
        self.pending = []
        self.defer = False

    def send_request(
        self,
        method,
        params,
        *,
        buffers=None,
        wait_for_response=False,
        timeout=10.0,
        _on_response=None,
    ):
        self.calls.append({"method": method, "params": params, "buffers": buffers})
        reply = self.replies.get(method, {"result": {"success": True}})
        if isinstance(reply, Exception):
            raise reply
        if wait_for_response:
            return reply
        if _on_response:
            if self.defer:
                self.pending.append(_on_response)
            else:
                _on_response(reply)

    def reload(self, scene):
        self.calls.clear()
        scene._send_state_sync_snapshot()
        return [c["method"] for c in self.calls]


def _water_frame() -> mp.Frame:
    atoms = {
        "element": np.array(["O", "H", "H"]),
        "x": np.array([0.0, 0.96, -0.24], dtype=np.float64),
        "y": np.array([0.0, 0.0, 0.93], dtype=np.float64),
        "z": np.array([0.0, 0.0, 0.0], dtype=np.float64),
    }
    return mp.Frame(blocks={"atoms": atoms})


def test_empty_payload_when_nothing_pushed() -> None:
    page = _Page()
    scene = Molvis(name="sync-empty", transport=page)
    calls = page.calls

    scene._send_state_sync_snapshot()

    assert len(calls) == 1
    assert calls[0]["method"] == "scene.apply_state"
    assert calls[0]["params"] == {
        "pipeline": [],
        "frames": None,
    }


def test_payload_carries_pipeline_and_frames() -> None:
    page = _Page()
    scene = Molvis(name="sync-populated", transport=page)
    scene.set_trajectory([_water_frame()])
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
    calls = page.calls
    calls.clear()

    scene._send_state_sync_snapshot()

    assert len(calls) == 1
    params = calls[0]["params"]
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


def test_event_bus_dispatch_triggers_send(monkeypatch: pytest.MonkeyPatch) -> None:
    scene = Molvis(name="sync-event")
    scene._mirror_pipeline = [
        ModifierInfo(
            id="m1",
            name="Slice",
            category="Geometry",
            enabled=True,
            selection_scope_id=None,
            source_owner_id=None,
        )
    ]

    ready = threading.Event()
    captured: list[dict[str, Any]] = []

    def stub(method, params, *, buffers=None, wait_for_response=False, timeout=10.0):
        captured.append({"method": method, "params": params})
        ready.set()

    scene._transport.send_request = stub  # type: ignore[method-assign]

    # Dispatch the notification as the transport would when the frontend
    # pushes ``event.request_state_sync`` on a fresh WS handshake.
    scene._events.dispatch("event.request_state_sync", {})

    assert ready.wait(timeout=2.0), "state-sync handler did not fire"
    assert captured[0]["method"] == "scene.apply_state"
    assert [p["id"] for p in captured[0]["params"]["pipeline"]] == ["m1"]


def test_confirmed_look_and_binary_labels_on_reload():
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_trajectory([_water_frame(), _water_frame()])
    scene.set_style("graph").set_style("flat")
    scene.set_material("atom", "matte").set_material("atom", "glossy")
    scene.set_material("bond", "unlit")
    scene.set_representation("spacefill").set_theme("tab10")
    scene.set_element_palette("vesta")
    scene.set_element_colors({"H": "#111111", "O": "#333333"})
    scene.set_element_colors({"H": None, "O": "#ff0000"})
    scene.set_background("#000000").set_background("#ffffff")
    scene.color_atoms([0, 1], "#123456").color_atoms([1, 2], "#abcdef", reset=True)
    scene.color_atoms([1], None)
    scene.set_frame_labels({"time": [1, 2], "energy": [0, 0]})
    values = np.array([1.234567890123, -3.0])
    scene.set_frame_labels({"energy": values})
    values[:] = 0

    assert page.reload(scene) == [
        "scene.apply_state",
        "view.set_style",
        "view.set_material",
        "view.set_material",
        "view.set_representation",
        "view.set_theme",
        "view.set_element_palette",
        "view.set_element_colors",
        "view.set_background",
        "view.color_atoms",
        "scene.set_frame_labels",
    ]
    params = [c["params"] for c in page.calls]
    assert len(params[0]["frames"]) == 2
    assert params[1]["style"] == "flat"
    assert params[2:10] == [
        {"target": "atom", "preset": "glossy"},
        {"target": "bond", "preset": "unlit"},
        {"representation": "spacefill"},
        {"theme": "tab10"},
        {"palette": "vesta"},
        {"colors": {"O": "#ff0000"}, "replace": True},
        {"color": "#ffffff"},
        {"indices": [2], "color": "#abcdef", "reset": True},
    ]
    labels = resolve_buffers(params[-1]["labels"], page.calls[-1]["buffers"])
    assert labels["time"]["data"].tolist() == [1, 2]
    assert labels["energy"]["data"].tolist() == [1.234567890123, -3.0]


def test_style_tweaks_preserve_the_preset_and_later_material():
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_representation("graph").set_style("flat", atom_radius=0.4)
    scene.set_material("bond", "matte").set_style(outline=False)
    assert page.reload(scene) == [
        "scene.apply_state",
        "view.set_style",
        "view.set_material",
    ]
    assert page.calls[1]["params"] == {
        "style": "flat",
        "outline": False,
        "atoms": {"radius": 0.4},
        "bonds": {"radius": None},
    }
    scene.set_representation("bubble").set_style(atom_radius=0.5)
    scene.set_representation("graph").set_style(bond_radius=0.1)
    assert page.reload(scene) == [
        "scene.apply_state",
        "view.set_style",
        "view.set_material",
        "view.set_representation",
        "view.set_style",
    ]
    assert page.calls[3]["params"] == {"representation": "graph"}
    assert page.calls[4]["params"] == {"outline": False, "bonds": {"radius": 0.1}}


def test_clear_pipeline_keeps_frames_and_clear_keeps_global_style():
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_trajectory([_water_frame()]).set_style("flat")
    scene.set_frame_labels({"energy": [0.125]})
    scene.clear_pipeline()
    assert page.reload(scene) == [
        "scene.apply_state",
        "view.set_style",
        "scene.set_frame_labels",
    ]
    assert page.calls[0]["params"]["pipeline"] == []
    assert len(page.calls[0]["params"]["frames"]) == 1
    scene.color_atoms([0], "#ffffff").clear()
    assert page.reload(scene) == ["scene.apply_state", "view.set_style"]
    assert page.calls[0]["params"]["frames"] is None


def test_rejected_replacements_keep_the_confirmed_look():
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_trajectory([_water_frame()]).set_style("flat")
    scene.set_frame_labels({"temperature": [300]})
    error = {"error": {"code": -32602, "message": "refused"}}
    page.replies = {
        method: error
        for method in (
            "view.set_style",
            "scene.set_frame_labels",
            "scene.clear",
            "scene.set_trajectory",
        )
    }
    with pytest.raises(MolvisRPCError, match="refused"):
        scene.set_style("graph")
    scene.set_frame_labels({"temperature": [300, 310]})
    scene.clear().set_trajectory([_water_frame(), _water_frame()])
    page.replies.clear()
    assert page.reload(scene) == [
        "scene.apply_state",
        "view.set_style",
        "scene.set_frame_labels",
    ]
    assert len(page.calls[0]["params"]["frames"]) == 1
    assert page.calls[1]["params"]["style"] == "flat"
    assert np.frombuffer(page.calls[2]["buffers"][0]).tolist() == [300]


def test_late_replies_cannot_overwrite_newer_labels_or_undo_clear():
    page = _Page()
    page.defer = True
    scene = Molvis(transport=page)
    scene.set_frame_labels({"t": [1]})
    scene.set_frame_labels({"t": [2]})
    assert page.reload(scene) == ["scene.apply_state"]
    page.pending.pop()({"result": {}})
    page.pending.pop()({"result": {}})
    assert page.reload(scene) == ["scene.apply_state", "scene.set_frame_labels"]
    assert np.frombuffer(page.calls[1]["buffers"][0]).tolist() == [2]
    scene.set_frame_labels({"t": [3]})
    scene.clear(wait=True)
    page.pending.pop()({"result": {}})
    assert page.reload(scene) == ["scene.apply_state"]


@pytest.mark.parametrize(
    "failure", [TimeoutError("offline"), {"error": {"message": "bad style"}}]
)
def test_replay_failure_does_not_stop_later_commands(failure, caplog):
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_style("graph").set_background("#ffffff")
    page.replies["view.set_style"] = failure
    assert page.reload(scene) == [
        "scene.apply_state",
        "view.set_style",
        "view.set_background",
    ]
    assert "Failed to replay view.set_style" in caplog.text
    page.replies.clear()
    assert page.reload(scene) == [
        "scene.apply_state",
        "view.set_style",
        "view.set_background",
    ]


def test_modifier_replays_the_accepted_record_against_the_rebuilt_id():
    page = _Page()
    scene = Molvis(transport=page)
    rows = [{"id": "Alpha", "name": "Slice"}, {"id": "Bravo", "name": "Slice"}]
    page.replies["pipeline.list"] = {"result": {"modifiers": rows}}
    modifier = scene.get_modifier("Bravo")
    page.replies["pipeline.set_params"] = {
        "result": {"params": {"distance": 5, "width": 3}}
    }
    modifier.set_params(distance=5, ignored=True)
    rows[0]["id"], rows[1]["id"] = "Delta", "Echo"
    assert page.reload(scene) == [
        "scene.apply_state",
        "pipeline.list",
        "pipeline.set_params",
    ]
    assert page.calls[-1]["params"] == {
        "id": "Echo",
        "params": {"distance": 5, "width": 3},
    }
    rows.pop()
    scene.list_modifiers()
    assert page.reload(scene) == ["scene.apply_state"]


def test_websocket_matches_nonwaiting_replies_and_drops_disconnected_requests(
    monkeypatch,
):
    from unittest.mock import Mock

    transport = WebSocketTransport(open_browser=False)
    transport._connected_event.set()
    transport._ws = Mock()
    transport._loop = Mock()
    monkeypatch.setattr(transport, "start", lambda: None)
    monkeypatch.setattr("asyncio.run_coroutine_threadsafe", Mock())
    scene = Molvis(transport=transport)
    scene.set_frame_labels({"t": [1]}).set_frame_labels({"t": [2]})
    transport._dispatch_response({"id": 2, "error": {"message": "refused"}}, [])
    transport._dispatch_response({"id": 1, "result": {}}, [])
    scene.set_frame_labels({"t": [3]})
    transport._fail_pending("closed")
    transport._dispatch_response({"id": 3, "result": {}}, [])
    page = _Page()
    scene._transport = page
    assert page.reload(scene) == ["scene.apply_state", "scene.set_frame_labels"]
    assert np.frombuffer(page.calls[-1]["buffers"][0]).tolist() == [1]


@pytest.mark.parametrize("producer, draw", [("Delta", "Echo"), ("Charlie", "Delta")])
def test_reload_surface_params_follow_the_rebuilt_producer(producer, draw):
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_trajectory([_water_frame()])
    rows = [
        {"id": "Alpha", "name": "Session", "category": "Session"},
        {"id": "Bravo", "name": "Source", "category": "Data Source"},
        {"id": "Delta", "name": "Molecular surface"},
        {"id": "Echo", "name": "Draw surface", "source_owner_id": "Delta"},
        {"id": "Charlie", "name": "Particles"},
    ]
    page.replies["pipeline.list"] = {"result": {"modifiers": rows}}
    page.replies["pipeline.set_params"] = {
        "result": {"params": {"producerId": "Delta", "opacity": 0.4}}
    }
    scene.get_modifier("Draw surface").set_params(opacity=0.4)

    # Rebuilding in pipeline order can give the old producer ID to the draw.
    rows[2]["id"] = rows[3]["source_owner_id"] = producer
    rows[3]["id"] = draw
    rows[4]["id"] = "Charlie" if producer == "Delta" else "Echo"
    for _ in range(2):
        page.reload(scene)
        updates = [
            c["params"] for c in page.calls if c["method"] == "pipeline.set_params"
        ]
        assert updates == [
            {"id": draw, "params": {"producerId": producer, "opacity": 0.4}}
        ]


@pytest.mark.parametrize("remove", ["Atom Colors", "Slice", "refused"])
def test_reload_atom_colors_follow_modifier_removal(remove):
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_trajectory([_water_frame()])
    rows = [{"id": "Alpha", "name": "Atom Colors"}, {"id": "Bravo", "name": "Slice"}]
    page.replies["pipeline.list"] = {"result": {"modifiers": rows}}
    page.replies["view.color_atoms"] = {"result": {"id": "Alpha", "colored": 1}}
    scene.color_atoms([0], "#112233")
    scene.list_modifiers()
    if remove == "refused":
        page.replies["pipeline.remove_modifier"] = {"error": {"message": "refused"}}
        with pytest.raises(MolvisRPCError, match="refused"):
            scene.remove_modifier("Alpha")
    else:
        removed = rows.pop(0 if remove == "Atom Colors" else 1)
        page.replies["pipeline.remove_modifier"] = {
            "result": {"removed_ids": [removed["id"]]}
        }
        scene.remove_modifier(removed["id"])

    page.reload(scene)
    colors = [c["params"] for c in page.calls if c["method"] == "view.color_atoms"]
    if remove == "Atom Colors":
        assert colors == []
    else:
        assert colors == [{"indices": [0], "color": "#112233", "reset": False}]


@pytest.mark.parametrize(
    "indices, color, reset, expected",
    [
        ([1], None, False, {}),
        ([], None, True, {}),
        ([2], "#445566", True, {2: "#445566"}),
        ([2], "#445566", False, {1: "#ABCDEF", 2: "#445566"}),
    ],
)
def test_reload_atom_colors_and_params_share_one_table(indices, color, reset, expected):
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_trajectory([_water_frame()])
    rows = [{"id": "Alpha", "name": "Atom Colors"}]
    page.replies["pipeline.list"] = {"result": {"modifiers": rows}}
    page.replies["view.color_atoms"] = {"result": {"id": "Alpha", "colored": 1}}
    scene.color_atoms([0], "#112233")
    accepted = {"colors": [[1, "#ABCDEF"]]}
    page.replies["pipeline.set_params"] = {"result": {"params": accepted}}
    scene.get_modifier("Atom Colors").set_params(**accepted)
    page.replies["view.color_atoms"] = {
        "result": {"id": "Alpha", "colored": len(expected)}
    }
    scene.color_atoms(indices, color, reset=reset)

    # Both RPCs write the same AtomColorModifier. Compare the visible result
    # regardless of which RPCs the controller uses to restore the table.
    page.reload(scene)
    colors = {}
    for call in page.calls:
        params = call["params"]
        if call["method"] == "pipeline.set_params":
            colors = dict(params["params"]["colors"])
        elif call["method"] == "view.color_atoms":
            if params.get("reset"):
                colors.clear()
            for index in params["indices"]:
                if params["color"] is None:
                    colors.pop(index, None)
                else:
                    colors[index] = params["color"]
    assert colors == expected


def test_reload_after_failed_apply_keeps_the_confirmed_pipeline(caplog):
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_trajectory([_water_frame()])
    rows = [
        {"id": "Alpha", "name": "Session", "category": "Session"},
        {"id": "Delta", "name": "Transparent"},
    ]
    page.replies["pipeline.list"] = {"result": {"modifiers": rows}}
    page.replies["pipeline.set_params"] = {"result": {"params": {"opacity": 0.5}}}
    scene.get_modifier("Transparent").set_params(opacity=0.5)
    scene.set_background("#112233")

    # The page rejected the snapshot and only has its live session.
    page.replies["scene.apply_state"] = {"error": {"message": "refused"}}
    rows.pop()
    assert page.reload(scene)[-1] == "view.set_background"
    assert "refused" in caplog.text

    del page.replies["scene.apply_state"]
    rows.append({"id": "Charlie", "name": "Transparent"})
    page.reload(scene)
    assert "Transparent" in [m["name"] for m in page.calls[0]["params"]["pipeline"]]
    updates = [c["params"] for c in page.calls if c["method"] == "pipeline.set_params"]
    assert updates == [{"id": "Charlie", "params": {"opacity": 0.5}}]


@pytest.mark.parametrize("removed", [None, "Alpha", "Bravo"])
def test_reload_keeps_atom_color_tables_on_distinct_modifiers(removed):
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_trajectory([_water_frame()])
    rows = [
        {"id": "Alpha", "name": "Atom Colors"},
        {"id": "Bravo", "name": "Atom Colors", "enabled": False},
    ]
    page.replies["pipeline.list"] = {"result": {"modifiers": rows}}
    tables = {"Alpha": [[0, "#112233"]], "Bravo": [[1, "#445566"]]}
    for target, pairs in tables.items():
        params = {"colors": pairs}
        page.replies["pipeline.set_params"] = {"result": {"params": params}}
        scene.get_modifier(target).set_params(**params)

    if removed:
        rows[:] = [row for row in rows if row["id"] != removed]
        page.replies["pipeline.remove_modifier"] = {"result": {"removed_ids": [removed]}}
        scene.remove_modifier(removed)

    # Stage assigns fresh IDs. view.color_atoms edits only the first table,
    # while pipeline.set_params addresses one row, including a disabled one.
    expected = {}
    for row, new_id in zip(rows, ["Charlie", "Delta"]):
        expected[new_id] = dict(tables[row["id"]])
        row["id"] = new_id
    page.reload(scene)
    actual = {key: {} for key in expected}
    for call in page.calls:
        params = call["params"]
        if call["method"] == "pipeline.set_params":
            actual[params["id"]] = dict(params["params"]["colors"])
        elif call["method"] == "view.color_atoms":
            first = actual[rows[0]["id"]]
            if params.get("reset"):
                first.clear()
            first.update(dict.fromkeys(params["indices"], params["color"]))
    assert actual == expected


@pytest.mark.parametrize("plugin_available", [True, False])
def test_reload_preserves_matched_params_when_another_row_is_skipped(plugin_available):
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_trajectory([_water_frame()])
    rows = [
        {"id": "Alpha", "name": "Session", "category": "Session"},
        {"id": "Bravo", "name": "Source", "category": "Data Source"},
        {"id": "Charlie", "name": "Plugin transform"},
        {"id": "Delta", "name": "Transparent"},
        {"id": "Echo", "name": "Particles"},
    ]
    page.replies["pipeline.list"] = {"result": {"modifiers": rows}}
    page.replies["pipeline.set_params"] = {"result": {"params": {"opacity": 0.5}}}
    scene.get_modifier("Transparent").set_params(opacity=0.5)

    # Stage skips an unregistered factory. Its remaining rows get fresh IDs.
    if not plugin_available:
        rows.pop(2)
        rows[2]["id"] = "Charlie"
        rows[3]["id"] = "Delta"
    target = "Delta" if plugin_available else "Charlie"
    for _ in range(2):
        page.reload(scene)
        updates = [
            c["params"] for c in page.calls if c["method"] == "pipeline.set_params"
        ]
        assert updates == [{"id": target, "params": {"opacity": 0.5}}]
        scene.list_modifiers()


@pytest.mark.parametrize(
    "failure", [TimeoutError("list timed out"), {"error": {"message": "list refused"}}]
)
def test_reload_lookup_failure_still_sends_atom_colors(failure, caplog):
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_trajectory([_water_frame()])
    rows = [{"id": "Alpha", "name": "Transparent"}]
    page.replies["pipeline.list"] = {"result": {"modifiers": rows}}
    page.replies["pipeline.set_params"] = {"result": {"params": {"opacity": 0.5}}}
    scene.get_modifier("Transparent").set_params(opacity=0.5)
    rows.append({"id": "Bravo", "name": "Atom Colors"})
    page.replies["view.color_atoms"] = {"result": {"id": "Bravo", "colored": 1}}
    scene.color_atoms([0], "#112233")
    scene.list_modifiers()
    scene.set_background("#ffffff")

    # The snapshot succeeds. Only the ID lookup fails. The first colour
    # table needs no ID, so it can still be restored, like the background.
    page.replies["pipeline.list"] = failure
    methods = page.reload(scene)
    assert "list" in caplog.text
    assert "pipeline.set_params" not in methods
    assert "view.set_background" in methods
    colors = [c["params"] for c in page.calls if c["method"] == "view.color_atoms"]
    assert colors == [{"indices": [0], "color": "#112233", "reset": False}]


@pytest.mark.parametrize(
    "failure", [TimeoutError("list timed out"), {"error": {"message": "list refused"}}]
)
def test_reload_later_modifier_survives_one_failed_lookup(failure, monkeypatch):
    page = _Page()
    scene = Molvis(transport=page)
    scene.set_trajectory([_water_frame()])
    rows = [
        {"id": "Alpha", "name": "Transparent"},
        {"id": "Bravo", "name": "Transparent"},
    ]
    page.replies["pipeline.list"] = {"result": {"modifiers": rows}}
    for row, opacity in zip(rows, [0.2, 0.8]):
        page.replies["pipeline.set_params"] = {
            "result": {"params": {"opacity": opacity}}
        }
        scene.get_modifier(row["id"]).set_params(opacity=opacity)

    rows[0]["id"], rows[1]["id"] = "Charlie", "Delta"
    send = page.send_request

    def fail_first_lookup(method, params, **kwargs):
        if method != "pipeline.list":
            return send(method, params, **kwargs)
        monkeypatch.setattr(page, "send_request", send)
        with monkeypatch.context() as patch:
            patch.setitem(page.replies, method, failure)
            return send(method, params, **kwargs)

    monkeypatch.setattr(page, "send_request", fail_first_lookup)
    page.reload(scene)
    updates = [c["params"] for c in page.calls if c["method"] == "pipeline.set_params"]
    assert {"id": "Delta", "params": {"opacity": 0.8}} in updates
    assert all(update["id"] in {"Charlie", "Delta"} for update in updates)
