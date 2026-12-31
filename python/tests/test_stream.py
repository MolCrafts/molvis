"""Tests for the FrameStream relay with an in-memory producer."""

from __future__ import annotations

import asyncio
import threading
import time
from contextlib import asynccontextmanager
from typing import Any

import molpy as mp
import pytest
import websockets
from molvis import FrameStream, StreamError


class RecordingViewer:
    """Stands in for :class:`~molvis.scene.Molvis`; counts appended frames."""

    name = "stub"

    def __init__(self) -> None:
        self.frames = 0

    def append_frame(self, frame: Any, *, follow: bool = True) -> RecordingViewer:
        self.frames += 1
        return self

    def count(self) -> int:
        return self.frames


class TestConstruction:
    @pytest.mark.parametrize("url", ["localhost:8765", "http://x", "", "tcp://x"])
    def test_rejects_a_non_websocket_url(self, url) -> None:
        with pytest.raises(ValueError, match="ws://"):
            FrameStream(RecordingViewer(), url)

    def test_rejects_an_unknown_format(self) -> None:
        with pytest.raises(ValueError, match="msgpack"):
            FrameStream(RecordingViewer(), "ws://localhost:1", format="protobuf")

    @pytest.mark.parametrize("rate", [0, -1.0])
    def test_rejects_a_nonsense_rate(self, rate) -> None:
        with pytest.raises(ValueError, match="max_rate_hz"):
            FrameStream(RecordingViewer(), "ws://localhost:1", max_rate_hz=rate)

    def test_reads_nothing_before_start(self) -> None:
        viewer = RecordingViewer()
        stream = FrameStream(viewer, "ws://localhost:1")
        time.sleep(0.05)
        assert stream.connected is False
        assert viewer.count() == 0


class TestNotConnected:
    def test_send_command_before_connecting_raises(self) -> None:
        stream = FrameStream(RecordingViewer(), "ws://127.0.0.1:1")
        with pytest.raises(StreamError, match="not connected"):
            stream.send_command(mp.stream.ControlCommand.pause())


@pytest.fixture
def producer(monkeypatch):
    """Use one async payload iterator per connection, with bytes as test frames."""
    connections = []

    @asynccontextmanager
    async def connect(url):
        source = connections.pop(0)
        if isinstance(source, Exception):
            raise source
        yield source

    monkeypatch.setattr(websockets, "connect", connect)
    monkeypatch.setattr("molvis.stream.read_wire_frame", lambda data, fmt: data)
    return connections


async def messages(*payloads):
    for payload in payloads:
        yield payload


@pytest.mark.parametrize("pending", [(), (b"stale",)])
def test_restart_during_append_discards_pending_work(producer, pending):
    queued = threading.Event()
    appending = threading.Event()
    cancelled = threading.Event()
    drawn = []

    async def first():
        yield b"first"
        for payload in pending:
            yield payload
        queued.set()
        try:
            await asyncio.Future()
        finally:
            cancelled.set()

    class Viewer(RecordingViewer):
        def append_frame(self, frame, *, follow):
            drawn.append(frame)
            if frame == b"first":
                appending.set()
                assert cancelled.wait(5)

    producer.extend([first(), messages(b"new")])
    stream = FrameStream(Viewer(), "ws://producer", reconnect=False)
    stream.stop()
    stream.start()
    try:
        assert queued.wait(5)
        assert appending.wait(5)
    finally:
        stream.stop()
    stream.stop()
    assert drawn == [b"first"]

    with stream:
        assert stream.wait_for_frames(2, timeout=2) == 2
    assert drawn == [b"first", b"new"]


@pytest.mark.parametrize("reconnect", [False, True])
def test_restart_after_stop_timeout_keeps_newest_frame_last(producer, reconnect):
    appending = threading.Event()
    release = threading.Event()
    new_drawn = threading.Event()
    drawn = []

    async def live(*payloads):
        for payload in payloads:
            yield payload
        await asyncio.Future()

    class Viewer(RecordingViewer):
        def append_frame(self, frame, *, follow):
            if frame == b"old":
                appending.set()
                assert release.wait(5)
            drawn.append(frame)
            if frame == b"new":
                new_drawn.set()

    producer.extend([live(b"old", b"pending"), live(b"new")])
    stream = FrameStream(Viewer(), "ws://producer", reconnect=reconnect)
    stream.start()
    try:
        assert appending.wait(5)
        try:
            stream.stop(timeout=0)
            stream.start(timeout=1)
        except (StreamError, TimeoutError):
            # A reported timeout lets the caller finish stopping before retrying.
            release.set()
            stream.stop()
            stream.start()
        else:
            # Allow a serialized worker to proceed if it waits behind the old append.
            new_drawn.wait(1)
            release.set()
        assert stream.wait_for_frames(2, timeout=2) == 2
        assert drawn == [b"old", b"new"]
    finally:
        release.set()
        stream.stop()


def test_end_waits_for_the_last_append(producer):
    appending = threading.Event()
    sent = threading.Event()
    release = threading.Event()
    drawn = []

    async def burst():
        yield b"one"
        assert appending.wait(5)
        yield b"evicted"
        yield b"bad"
        yield b"two"
        sent.set()

    class Viewer(RecordingViewer):
        def append_frame(self, frame, *, follow):
            appending.set()
            assert release.wait(5)
            if frame == b"bad":
                raise ValueError("viewer rejected frame")
            drawn.append(frame)

    producer.append(burst())
    with FrameStream(
        Viewer(), "ws://producer", reconnect=False, queue_size=2
    ) as stream:
        try:
            assert sent.wait(5)
            with pytest.raises(TimeoutError):
                stream.wait_for_frames(2, timeout=0)
        finally:
            release.set()
        with pytest.raises(StreamError):
            stream.wait_for_frames(3, timeout=2)
        assert drawn == [b"one", b"two"]
        assert stream.last_error == "ValueError: viewer rejected frame"
        for timeout in (0, None):
            assert stream.wait_for_frames(2, timeout=timeout) == 2
            with pytest.raises(StreamError) as frames:
                stream.wait_for_frames(3, timeout=timeout)
            with pytest.raises(StreamError) as connection:
                stream.wait_for_connection(timeout=timeout)
            for error in (frames, connection):
                message = str(error.value)
                assert "4 received" in message
                assert "2 forwarded" in message
                assert "1 dropped" in message
                assert stream.last_error in message


def test_failed_connection_wakes_waiters(producer):
    producer.append(OSError("producer offline"))
    with FrameStream(RecordingViewer(), "ws://producer", reconnect=False) as stream:
        with pytest.raises(StreamError, match="producer offline"):
            stream.wait_for_connection(timeout=2)
        with pytest.raises(StreamError, match="producer offline"):
            stream.wait_for_frames(timeout=0)


def test_reconnect_keeps_waiting_after_close(producer, monkeypatch):
    monkeypatch.setattr("molvis.stream.RECONNECT_DELAY_S", 0)

    async def second():
        yield b"two"
        await asyncio.Future()

    producer.extend([messages(b"one"), OSError("offline"), second()])
    with FrameStream(RecordingViewer(), "ws://producer") as stream:
        assert stream.wait_for_frames(2, timeout=2) == 2
        stream.wait_for_connection(timeout=0)
        assert stream.connected
        with pytest.raises(TimeoutError, match="offline"):
            stream.wait_for_frames(3, timeout=0)
