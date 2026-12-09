"""Python functions as pipeline steps.

A remote step lives in the frontend's pipeline like any modifier, but its
work happens here: for every frame the pipeline sends ``modifier.apply``
with the frame on the binary wire, the registered function runs on a
molpy :class:`~molpy.Frame`, and the frame it returns continues down the
pipeline. The frontend keeps each reply per frame and input, and fails the
step visibly when the function raises or outlasts its timeout.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

import molpy as mp

from ..wire import decode_frame, encode_frame

if TYPE_CHECKING:
    from ..scene import Molvis

__all__ = ["PythonModifier", "RemoteModifierMixin"]

#: ``fn(frame, frame_index) -> frame``; ``frame_index`` is ``None`` off a
#: trajectory.
PythonModifier = Callable[[mp.Frame, int | None], mp.Frame]


class RemoteModifierMixin:
    """``add_python_modifier`` and the ``python_modifier`` decorator."""

    _python_modifiers: dict[str, PythonModifier]

    def add_python_modifier(
        self: Molvis,
        fn: PythonModifier,
        *,
        name: str | None = None,
        timeout: float = 10.0,
    ) -> str:
        """Append a pipeline step computed by *fn*; returns its modifier id.

        *fn* receives each frame the step sees and its trajectory index, and
        returns the frame to pass on — typically the same frame with a new
        per-atom column, which a later step can colour by. A frame taking
        longer than *timeout* seconds fails the step. Remove the step with
        :meth:`remove_modifier`.
        """
        serve = getattr(self._transport, "handle", None)
        if serve is None:
            raise TypeError(
                "Python modifiers need a transport that answers frontend "
                "requests (WebSocketTransport)"
            )
        remote_id = f"{fn.__name__}-{uuid.uuid4().hex[:8]}"
        self._python_modifiers[remote_id] = fn
        serve("modifier.apply", self._apply_python_modifier)
        try:
            reply = self.send_cmd(
                "pipeline.add_remote_modifier",
                {
                    "remote_id": remote_id,
                    "name": name or fn.__name__,
                    "timeout_ms": max(1, round(timeout * 1000)),
                },
                wait_for_response=True,
            )
        except Exception:
            del self._python_modifiers[remote_id]
            raise
        return str(reply["id"]) if isinstance(reply, dict) else ""

    def python_modifier(
        self: Molvis, *, name: str | None = None, timeout: float = 10.0
    ) -> Callable[[PythonModifier], PythonModifier]:
        """Decorator form of :meth:`add_python_modifier`.

        The function comes back unchanged, carrying the step's id as
        ``modifier_id``::

            @stage.python_modifier(name="Height")
            def height(frame, frame_index):
                frame["atoms"]["height"] = frame["atoms"]["z"]
                return frame

            stage.remove_modifier(height.modifier_id)
        """

        def register(fn: PythonModifier) -> PythonModifier:
            modifier_id = self.add_python_modifier(fn, name=name, timeout=timeout)
            setattr(fn, "modifier_id", modifier_id)  # noqa: B010
            return fn

        return register

    def _apply_python_modifier(
        self, params: dict[str, Any], buffers: list[Any]
    ) -> tuple[dict[str, Any], list[Any]]:
        remote_id = params.get("modifier")
        fn = self._python_modifiers.get(str(remote_id))
        if fn is None:
            raise LookupError(f"no Python modifier '{remote_id}'")
        frame = decode_frame(params.get("frame"), buffers)
        index = params.get("frame_index")
        try:
            out = fn(frame, index if isinstance(index, int) else None)
        except Exception as exc:
            raise RuntimeError(
                f"Python modifier '{fn.__name__}' failed: {exc}"
            ) from exc
        if not isinstance(out, mp.Frame):
            raise TypeError(
                f"Python modifier '{fn.__name__}' must return a molpy Frame, "
                f"got {type(out).__name__}"
            )
        payload, out_buffers = encode_frame(out)
        return {"frame": payload}, out_buffers
