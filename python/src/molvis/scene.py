"""
:class:`Stage` is the one user-facing viewer class.

A :class:`Stage` instance owns a :class:`~molvis.transport.Transport`
and drives the shared frontend (page bundle) over JSON-RPC 2.0 + binary
buffers. The same class works from every Python host context, detected
automatically via :mod:`molvis.runtime`:

* **Plain script / Python REPL / IPython terminal**
  (:attr:`~molvis.runtime.DisplaySurface.BROWSER`) — ``mv.Stage()``
  starts a local WebSocket server, opens the page in the default
  browser, and returns. Commands block on the handshake the first time
  they fire.
* **Jupyter notebook / JupyterLab / Colab / VSCode notebook**
  (:attr:`~molvis.runtime.DisplaySurface.INLINE`) —
  ``scene = mv.Stage(); scene`` displays the page inline in the cell
  output by loading the page bundle's hashed ``<script>`` tags into
  ``document.head`` and calling ``window.MolvisApp.mount(cell_div,
  opts)`` against a fresh Shadow DOM root. Subsequent chained calls
  like ``scene.mark_atom(0)`` update the *already-mounted* viewer over
  the WebSocket and print a lightweight status line in the cell —
  nothing is re-mounted. Call :meth:`Stage.show` to force a fresh
  in-cell mount when you want to display the scene in a new cell.
* **Explicit CDN** — pass
  ``transport=mv.WebSocketTransport(page_base_url="…")`` to point the
  page at an externally-hosted bundle. Runtime detection still picks
  the display surface.
* **Headless**
  (:attr:`~molvis.runtime.DisplaySurface.HEADLESS`) — set
  ``MOLVIS_HEADLESS=1``, run on Linux with no display, or pass
  ``headless=True``. No tab is opened: molvis loads the page in headless
  Chromium (:class:`~molvis.headless.HeadlessBrowser`, the
  ``molcrafts-molvis[headless]`` extra) and every command — including
  :meth:`snapshot` — runs against it. ``headless=False`` restores the old
  behaviour of waiting for a page connected by hand via
  :attr:`connection_url`.

All host logic lives in the transport and :mod:`molvis.runtime`;
``Stage`` itself is transport-agnostic.
"""

from __future__ import annotations

import html
import inspect
import json
import logging
import secrets
import threading
import time
import weakref
from collections import defaultdict, deque
from collections.abc import Iterable
from copy import deepcopy
from dataclasses import dataclass
from itertools import count
from typing import TYPE_CHECKING, Any, ClassVar, Final, Self

from .commands import (
    DrawingCommandsMixin,
    FrameCommandsMixin,
    ModifierInfo,
    OverlayCommandsMixin,
    PipelineCommandsMixin,
    RemoteModifierMixin,
    SelectionCommandsMixin,
    SnapshotCommandsMixin,
)
from .commands.registry import check_call
from .control import ControlMixin
from .errors import MolvisRPCError
from .events import EventBus, EventHandle, Selection, ViewerState
from .extensions import ExtensionError, set_up_stage
from .palettes import normalize_hex_color
from .runtime import (
    Appearance,
    DisplaySurface,
    RuntimeEnv,
    detect_runtime,
)
from .runtime import (
    display_surface as _detect_display_surface,
)
from .transport import Transport

if TYPE_CHECKING:
    from collections.abc import Callable

    from .transport import PageEndpoints

logger = logging.getLogger("molvis")

__all__ = ["Stage"]


_REPLAY_METHODS = {
    "view.set_style",
    "view.set_representation",
    "view.set_material",
    "view.set_theme",
    "view.set_element_palette",
    "view.set_element_colors",
    "view.set_background",
    "view.color_atoms",
    "scene.set_frame_labels",
    "pipeline.set_params",
    "scene.set_trajectory",
    "scene.clear",
    "scene.new_frame",
}


@dataclass(frozen=True)
class _Replay:
    order: int
    method: str
    params: dict[str, Any]
    buffers: list[bytes] | None = None

    def remap_modifier(self, ids: dict[str, str]) -> _Replay:
        """Translate both ends of a Draw surface link in the same ID space."""
        params = {**self.params, "id": ids[self.params["id"]]}
        record = params["params"]
        producer = record.get("producerId")
        if isinstance(producer, str) and producer in ids:
            params["params"] = {**record, "producerId": ids[producer]}
        return _Replay(self.order, self.method, params, self.buffers)


class _AtomColors:
    """Confirmed assignments for one Atom Colors pipeline row."""

    def __init__(self) -> None:
        self.rows: dict[int, tuple[int, str | None]] = {}
        self.reset_order = 0

    def discard_through(self, order: int) -> None:
        self.rows = {i: v for i, v in self.rows.items() if v[0] > order}

    def record(
        self, order: int, assignments: Iterable[tuple[int, str | None]], *, reset: bool
    ) -> None:
        if order <= self.reset_order:
            return
        if reset:
            self.reset_order = order
            self.discard_through(order)
        for index, color in assignments:
            if self.rows.get(index, (0, None))[0] <= order:
                self.rows[index] = (order, color)

    def commands(self, target: str | None) -> Iterable[_Replay]:
        if not self.rows:
            return
        order = max(v[0] for v in self.rows.values())
        if target is not None:
            colors = [[i, c] for i, (_, c) in self.rows.items() if c is not None]
            params = {"id": target, "params": {"colors": colors}}
            yield _Replay(order, "pipeline.set_params", params)
            return

        # view.color_atoms always writes the first table in pipeline order.
        groups: dict[str, list[int]] = {}
        for index, (_, color) in self.rows.items():
            if color is not None:
                groups.setdefault(color, []).append(index)
        for i, (color, indices) in enumerate(groups.items()):
            params = {
                "indices": indices,
                "color": color,
                "reset": i == 0 and self.reset_order > 0,
            }
            yield _Replay(order, "view.color_atoms", params)


class _Unset:
    """Sentinel for parameters the caller did not pass."""

    _singleton: _Unset | None = None

    def __new__(cls) -> Self:
        if cls._singleton is None:
            cls._singleton = super().__new__(cls)
        return cls._singleton

    def __repr__(self) -> str:
        return "<unset>"

    def __bool__(self) -> bool:
        return False


_UNSET: Final[_Unset] = _Unset()


class Stage(
    ControlMixin,
    DrawingCommandsMixin,
    SelectionCommandsMixin,
    FrameCommandsMixin,
    SnapshotCommandsMixin,
    OverlayCommandsMixin,
    PipelineCommandsMixin,
    RemoteModifierMixin,
):
    """A MolVis viewer driven by JSON-RPC (WebSocket or in-process).

    Parameters
    ----------
    name
        Human-readable session name. Instantiating twice with the same
        name returns the cached instance — but only when the requested
        config is compatible. Passing a different ``gui``, ``width``,
        ``height``, or ``transport`` than the cached scene raises
        :class:`ValueError`. Use :meth:`replace` to swap the cached
        scene for a new configuration, or pass a different ``name``.
    transport
        A :class:`~molvis.transport.Transport` implementation. When
        ``None``, a :class:`~molvis.transport.WebSocketTransport` is
        created with ``open_browser`` set to ``True`` outside Jupyter
        and ``False`` inside a notebook kernel.
    width, height
        Cell-host viewport size in CSS pixels (notebook) and a default
        sizing hint for the standalone host.
    gui
        When ``True`` (default), render the full page shell
        (TopBar / LeftSidebar / RightSidebar / TimelineControl) on top
        of the 3D canvas. Set to ``False`` to hide every overlay and
        render only the canvas — useful for embedding the viewer as a
        pure display surface driven entirely from Python. Defaults to
        ``False`` when the page is headless.
    headless
        ``True`` renders in a headless Chromium molvis starts itself (no
        display needed); ``None`` opens a normal tab and falls back to
        headless Chromium only when no page attaches; ``False`` never
        starts a browser of its own. Omitted, it follows the display
        surface: ``True`` when headless, ``None`` in a script or REPL,
        ``False`` in a notebook. The headless page is ``width`` x
        ``height`` CSS pixels, which is the size of :meth:`snapshot`.
    extensions
        Run the installed ``molvis.extensions`` entry points' ``setup(stage)``
        (default). ``False`` starts the stage without any; see
        :mod:`molvis.extensions`.

    Example
    -------
        >>> import molvis as mv
        >>> viewer = mv.Stage()             # canvas inline, full UI in a tab
        >>> ui = mv.Stage(name="app", gui=True)          # page chrome, always
        >>> canvas = mv.Stage(name="bare", gui=False)    # canvas, always
        >>> viewer.draw_frame(frame)
        >>> viewer.on("selection_changed",
        ...           lambda ev: print(ev["atom_ids"]))
        >>> viewer.selection
        Selection(atom_ids=(), bond_ids=())

        # The two viewers above share the same Python process but each
        # owns its own port, transport, and browser session — they are
        # *not* aliased even though one used the implicit "default" name.
        >>> mv.Stage(gui=False)            # raises: cached gui=True
        Traceback (most recent call last):
        ValueError: Stage(name='default') already exists ...
        >>> mv.Stage.replace(gui=False)    # close and recreate
    """

    _scene_registry: ClassVar[dict[str, Stage]] = {}
    _instances: ClassVar[weakref.WeakSet[Stage]] = weakref.WeakSet()
    _DEFAULT_NAME = "default"

    def __new__(
        cls,
        name: str | None = None,
        *,
        transport: Transport | None = None,
        width: int | _Unset = _UNSET,
        height: int | _Unset = _UNSET,
        gui: bool | _Unset = _UNSET,
        serve_page: bool | _Unset = _UNSET,
        display_surface: DisplaySurface | _Unset = _UNSET,
        appearance: Appearance | str | None = None,
        background: str | None = None,
        plugins: list[str] | None = None,
        headless: bool | None | _Unset = _UNSET,
        extensions: bool = True,
    ) -> Self:
        scene_name = name or cls._DEFAULT_NAME
        existing = cls._scene_registry.get(scene_name)
        if existing is None:
            return super().__new__(cls)

        existing._reject_param_conflict(
            transport=transport,
            width=width,
            height=height,
            gui=gui,
            serve_page=serve_page,
            display_surface=display_surface,
            appearance=appearance,
            background=background,
            headless=headless,
        )
        return existing

    def __init__(
        self,
        name: str | None = None,
        *,
        transport: Transport | None = None,
        width: int | _Unset = _UNSET,
        height: int | _Unset = _UNSET,
        gui: bool | _Unset = _UNSET,
        serve_page: bool | _Unset = _UNSET,
        display_surface: DisplaySurface | _Unset = _UNSET,
        appearance: Appearance | str | None = None,
        background: str | None = None,
        plugins: list[str] | None = None,
        headless: bool | None | _Unset = _UNSET,
        extensions: bool = True,
    ) -> None:
        if getattr(self, "_initialised", False):
            # Reuse path: the registry already holds this instance.
            return
        self._initialised = True

        self.name: str = name or self._DEFAULT_NAME
        self.width: int = 1200 if isinstance(width, _Unset) else width
        self.height: int = 800 if isinstance(height, _Unset) else height
        self.serve_page: bool = True if isinstance(serve_page, _Unset) else serve_page
        #: Light/dark chrome. ``None`` follows the host's stored preference.
        #: Distinct from :meth:`set_theme`, which picks a *palette*
        #: (``tab10`` / ``ovito``) for the molecules.
        self.appearance: Appearance | None = (
            None if appearance is None else Appearance(str(appearance).lower())
        )
        #: Canvas clear colour as ``#RRGGBB`` / ``#RRGGBBAA``. ``None`` keeps
        #: whatever Babylon renders by default.
        self.background: str | None = (
            None if background is None else normalize_hex_color(background)
        )
        # Page plugins (owner/repo[@tag] or URL) injected on mount.
        self._plugins: list[str] = list(plugins or [])
        self._created_at: float = time.time()

        # Runtime context frozen at construction time. Tracking the
        # surface lets the scene make the same UX decisions every time
        # it's asked (``__init__``, ``_repr_mimebundle_``, ``show()``)
        # without re-probing ``IPython.get_ipython()`` on every call.
        # An explicit ``display_surface=`` wins over auto-detection —
        # handy for tests, CI, and users in a notebook host who want
        # the viewer to pop out into a browser tab instead of inline.
        self._runtime: RuntimeEnv = detect_runtime()
        self._display_surface: DisplaySurface = (
            display_surface
            if not isinstance(display_surface, _Unset)
            else _detect_display_surface()
        )
        self._has_displayed_inline: bool = False

        #: Headless-browser policy handed to the default transport. ``True``
        #: renders in headless Chromium, ``None`` falls back to it when no
        #: page attaches, ``False`` never starts one. See :meth:`_resolve_headless`.
        self.headless: bool | None = self._resolve_headless(headless, transport)

        # `gui` defaults per surface, so it is resolved after detection.
        # A notebook cell is a stage, not an application: inline mounts the
        # bare canvas and the page chrome is opt-in (`gui=True`). A browser
        # tab has nothing else in it, so there the page is the default. A
        # headless page is only ever read back as pixels, so it is bare too.
        self.gui: bool = (
            gui
            if not isinstance(gui, _Unset)
            else self._display_surface is not DisplaySurface.INLINE
            and self.headless is not True
        )

        self._events = EventBus()
        self._python_modifiers = {}

        # Lazy import: the module itself needs no ``websockets`` (Pyodide has
        # none); only starting its server does.
        from .transport.websocket import WebSocketTransport

        if transport is None:
            # Browser pop-up is only appropriate when we (a) are serving
            # the page and (b) are not already embedding inline. Inline
            # hosts mount the bundle straight into the cell output; a
            # second standalone tab would duplicate the display.
            want_browser = (
                self.serve_page and self._display_surface is DisplaySurface.BROWSER
            )
            transport = WebSocketTransport(
                open_browser=want_browser,
                serve_page=self.serve_page,
                event_bus=self._events,
                surface="full" if self.gui else "canvas",
                appearance=None if self.appearance is None else self.appearance.value,
                background=self.background,
                plugins=self._plugins,
                session=self.name,
                headless=self.headless,
                viewport=(self.width, self.height),
            )
        else:
            attach = getattr(transport, "attach_event_bus", None)
            if callable(attach):
                active_bus = attach(self._events)
                if isinstance(active_bus, EventBus):
                    self._events = active_bus
            # Align page/ws session query with Stage.name (molmcp session id).
            set_session = getattr(transport, "set_session_name", None)
            if callable(set_session):
                set_session(self.name)

        self._state = self._events.state
        self._transport: Transport = transport

        # Mirror of what this scene has pushed to the frontend. Every new
        # page gets it as a `scene.apply_state` request right after the
        # handshake, ahead of any queued command, so a reloaded page rebuilds
        # the scene the old page had; the look follows once the page confirms
        # it. Only confirmed commands enter this mirror.
        self._mirror_pipeline: list[ModifierInfo] = []
        self._mirror_trajectory: list[dict[str, Any]] | None = None
        self._mirror_buffers: list[bytes] = []
        self._mirror_settings: dict[tuple[str, str], _Replay] = {}
        self._mirror_colors: dict[str | None, _AtomColors] = {}
        self._mirror_labels: dict[str, _Replay] = {}
        self._command_order = count(1)
        self._scene_reset = self._pipeline_reset = 0
        self._mirror_lock = threading.RLock()
        self._pending_look: tuple[list[_Replay], list[ModifierInfo]] = ([], [])
        # Session atom ids returned by scene.draw_atom / draw_frame (edit
        # working tree). draw_bond maps progressive 0-based indices through this.
        self._atom_ids: list[int] = []
        self._has_unawaited_frame = False

        # Only a WebSocket page has a handshake to sync after; an in-process
        # page shares this process and needs no snapshot.
        if isinstance(transport, WebSocketTransport):
            transport.set_connect_request(
                self._state_sync_request, self._handle_state_applied
            )

        Stage._scene_registry[self.name] = self
        Stage._instances.add(self)
        #: The ``molvis.extensions`` entry points that set this stage up.
        self.extensions: list[str] = []
        if extensions:
            try:
                self.extensions = set_up_stage(self)
            except ExtensionError:
                Stage._scene_registry.pop(self.name, None)
                raise
        logger.debug(
            "Stage '%s' created (gui=%s, %dx%d)",
            self.name,
            self.gui,
            self.width,
            self.height,
        )

        if not self.serve_page:
            # Start now so `connection_url` is available, and emit it so
            # the user can paste it into the page's Settings → Backend
            # dialog before any RPC fires.
            self._ensure_started()
            url = self.connection_url
            if url:
                logger.info("")
                logger.info("  >>> Paste into MolVis Settings → Backend:")
                logger.info("      %s", url)
                logger.info("")

    def __repr__(self) -> str:
        status = "connected" if self.connected else "idle"
        return (
            f"Stage(name={self.name!r}, {self.width}x{self.height}, "
            f"gui={self.gui}, {status})"
        )

    def _resolve_headless(
        self, headless: bool | None | _Unset, transport: Transport | None
    ) -> bool | None:
        """Pick the headless-browser policy for the default transport.

        An explicit ``headless`` wins. Otherwise it follows the display
        surface: a headless surface (``MOLVIS_HEADLESS=1``, or Linux with no
        display) renders in headless Chromium; a script/REPL opens a real tab
        and falls back to headless Chromium only when no page ever attaches;
        a notebook mounts inline and never starts a browser of its own. A
        caller-supplied transport or ``serve_page=False`` leaves no page for
        molvis to load, so the policy is ``False`` there.

        Raises:
            ValueError: ``headless=True`` with no page molvis could load.
        """
        if transport is not None or not self.serve_page:
            if headless is True:
                raise ValueError(
                    "headless=True needs the default transport with serve_page=True; "
                    "pass WebSocketTransport(headless=True) to a custom transport"
                )
            return False
        if not isinstance(headless, _Unset):
            return headless
        if self._display_surface is DisplaySurface.HEADLESS:
            return True
        if self._display_surface is DisplaySurface.BROWSER:
            return None
        return False

    def _reject_param_conflict(
        self,
        *,
        transport: Transport | None,
        width: int | _Unset,
        height: int | _Unset,
        gui: bool | _Unset,
        serve_page: bool | _Unset,
        display_surface: DisplaySurface | _Unset,
        appearance: Appearance | str | None = None,
        background: str | None = None,
        headless: bool | None | _Unset = _UNSET,
    ) -> None:
        """Raise if the cached scene does not match the requested config.

        We only validate parameters the caller passed explicitly — omitted
        kwargs are treated as "give me whatever is cached".
        """
        if transport is not None and transport is not self._transport:
            raise ValueError(
                f"Stage(name={self.name!r}) already exists with a "
                "different transport; refusing to attach a new one. "
                f"Use Stage.replace({self.name!r}, transport=...) to "
                f"swap, or Stage.get_scene({self.name!r}) to fetch the "
                "existing one."
            )
        mismatches: list[str] = []
        if not isinstance(gui, _Unset) and gui != self.gui:
            mismatches.append(f"gui: cached={self.gui!r}, requested={gui!r}")
        if not isinstance(width, _Unset) and width != self.width:
            mismatches.append(f"width: cached={self.width!r}, requested={width!r}")
        if not isinstance(height, _Unset) and height != self.height:
            mismatches.append(f"height: cached={self.height!r}, requested={height!r}")
        if appearance is not None and Appearance(str(appearance).lower()) != self.appearance:
            mismatches.append(
                f"appearance: cached={self.appearance!r}, requested={appearance!r}"
            )
        if background is not None and normalize_hex_color(background) != self.background:
            mismatches.append(
                f"background: cached={self.background!r}, requested={background!r}"
            )
        if not isinstance(headless, _Unset) and headless != self.headless:
            mismatches.append(
                f"headless: cached={self.headless!r}, requested={headless!r}"
            )
        if not isinstance(serve_page, _Unset) and serve_page != self.serve_page:
            mismatches.append(
                f"serve_page: cached={self.serve_page!r}, requested={serve_page!r}"
            )
        if (
            not isinstance(display_surface, _Unset)
            and display_surface != self._display_surface
        ):
            mismatches.append(
                f"display_surface: cached={self._display_surface!r}, "
                f"requested={display_surface!r}"
            )
        if not mismatches:
            return
        details = "\n  ".join(mismatches)
        raise ValueError(
            f"Stage(name={self.name!r}) already exists with a different "
            f"configuration:\n  {details}\n"
            "Choose one of:\n"
            f"  - pass a different name=  to open a new viewer\n"
            f"  - Stage.replace({self.name!r}, ...)  to close & recreate\n"
            f"  - Stage.get_scene({self.name!r})     to fetch the existing one"
        )

    @classmethod
    def from_inprocess(
        cls,
        invoke: Any,
        *,
        name: str | None = None,
        gui: bool = True,
    ) -> Stage:
        """Stage wired to an in-process RPC invoker (Pyodide page plugin).

        An alternate constructor rather than a free helper function:
        construction belongs to the type being constructed.

        Args:
            invoke: ``(method, params) -> result | Promise``, supplied by the
                page plugin as ``molvis_rpc.call``.
            name: Scene registry name. Defaults to the same name a bare
                ``Stage()`` uses, so the two return one instance.
            gui: Passed through; the page chrome is already the host shell.

        Returns:
            The stage. Keep the reference — commands are methods on it.
        """
        from .runtime import DisplaySurface
        from .transport.inprocess import InProcessTransport

        return cls(
            name=name or cls._DEFAULT_NAME,
            transport=InProcessTransport(invoke),
            serve_page=False,
            display_surface=DisplaySurface.HEADLESS,
            gui=gui,
        )

    # ------------------------------------------------------------------
    # Registry
    # ------------------------------------------------------------------

    @classmethod
    def get_scene(cls, name: str) -> Stage:
        try:
            return cls._scene_registry[name]
        except KeyError as exc:
            available = list(cls._scene_registry.keys())
            raise KeyError(
                f"Scene '{name}' not found. Available scenes: {available}"
            ) from exc

    @classmethod
    def list_scenes(cls) -> list[str]:
        return list(cls._scene_registry.keys())

    @classmethod
    def get_instance_count(cls) -> int:
        return len(cls._instances)

    @classmethod
    def list_instances(cls) -> list[Stage]:
        return list(cls._instances)

    @classmethod
    def has_scene(cls, name: str) -> bool:
        """Return ``True`` when a scene with this *name* is registered."""
        return name in cls._scene_registry

    @classmethod
    def replace(cls, name: str | None = None, **kwargs: Any) -> Stage:
        """Close any existing scene with this name and create a new one.

        Use this when you want to change ``gui``, ``width``, ``height``,
        or the ``transport`` of an already-running viewer — those cannot
        be mutated in place because the transport URL and the page mount
        opts are baked in at construction time.
        """
        scene_name = name or cls._DEFAULT_NAME
        existing = cls._scene_registry.get(scene_name)
        if existing is not None:
            existing.close()
        return cls(name=scene_name, **kwargs)

    @classmethod
    def close_all(cls) -> None:
        """Close every registered scene and clear the registry."""
        for scene in list(cls._scene_registry.values()):
            try:
                scene.close()
            except Exception:
                logger.exception("Failed to close scene '%s'", scene.name)
        cls._scene_registry.clear()

    @classmethod
    def session_summary(cls) -> list[dict[str, Any]]:
        """Return one dict per registered scene for debugging / display."""
        return [scene.session_info for scene in cls._scene_registry.values()]

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------

    def close(self) -> Stage:
        """Stop the transport and drop this instance from the registry.

        Returns ``self`` for chaining (further commands will re-start only if
        the transport supports it — usually this is terminal).
        """
        stop = getattr(self._transport, "stop", None)
        if callable(stop):
            try:
                stop()
            except Exception:
                logger.exception("Transport.stop raised for '%s'", self.name)
        Stage._scene_registry.pop(self.name, None)
        self._initialised = False
        logger.debug("Stage '%s' closed", self.name)
        return self

    def wait(self, timeout: float | None = None) -> Stage:
        """Block the calling thread until the browser closes or Ctrl+C.

        Scripts that push data and then want to keep the viewer alive for
        interactive use can call ``scene.wait()`` as their last line —
        it replaces the ``threading.Event().wait()`` + ``try/except
        KeyboardInterrupt`` + ``finally: scene.close()`` pattern with a
        single call. On either exit path the transport is torn down and
        the scene is dropped from the registry.

        Parameters
        ----------
        timeout
            Maximum seconds to block. ``None`` (default) waits
            indefinitely.
        """
        wait_for_disconnect = getattr(self._transport, "wait_for_disconnection", None)
        try:
            if callable(wait_for_disconnect):
                wait_for_disconnect(timeout)
            else:
                threading.Event().wait(timeout=timeout)
        except KeyboardInterrupt:
            pass
        finally:
            self.close()
        return self

    @property
    def connected(self) -> bool:
        """Whether the transport currently holds a live browser session."""
        return bool(getattr(self._transport, "connected", False))

    @property
    def session_info(self) -> dict[str, Any]:
        """Snapshot of viewer identity and connection state."""
        port = getattr(self._transport, "port", 0)
        return {
            "name": self.name,
            "gui": self.gui,
            "width": self.width,
            "height": self.height,
            "connected": self.connected,
            "port": port,
            "created_at": self._created_at,
            "runtime": self._runtime.value,
            "display_surface": self._display_surface.value,
        }

    @property
    def runtime_env(self) -> RuntimeEnv:
        """The Python runtime that hosted this scene at construction."""
        return self._runtime

    @property
    def display_surface(self) -> DisplaySurface:
        """Where this scene will render — inline, browser, or headless."""
        return self._display_surface

    @property
    def page_url(self) -> str:
        """The ``http://`` page a person opens to see this scene.

        Not :attr:`connection_url`, which is the page's WebSocket and does
        not load in a browser. Starts the transport when needed; an empty
        string when the transport composes no page (a test fake).
        """
        self._ensure_started()
        endpoints = getattr(self._transport, "page_endpoints", None)
        if not callable(endpoints):
            return ""
        return str(endpoints(session=self.name).standalone_url)

    def wait_for_page(self, timeout: float | None = None) -> Stage:
        """Block until a browser page attaches to this scene.

        ``None`` (the default) waits without a deadline — a person may open
        :attr:`page_url` at any time. A live viewer waits here before it
        sends its first frame.

        Raises:
            TimeoutError: *timeout* passed with no page attached.
        """
        self._ensure_started()
        wait = getattr(self._transport, "wait_for_connection", None)
        if callable(wait):
            wait(timeout)
        return self

    @property
    def connection_url(self) -> str:
        """Pasteable ``ws://…?token=…&session=…`` URL for this scene.

        Starts the transport if needed. Returns an empty string when the
        attached transport does not expose a ``connection_url`` helper
        (e.g. a custom test fake).
        """
        self._ensure_started()
        fn = getattr(self._transport, "connection_url", None)
        if not callable(fn):
            return ""
        return fn(session=self.name)

    def _ensure_started(self) -> None:
        start = getattr(self._transport, "start", None)
        if callable(start):
            start()

    def _ensure_inline_mount(self) -> None:
        """Publish the inline viewer before an RPC that needs one.

        In an inline host the viewer is mounted by
        :meth:`_repr_mimebundle_` — that is, only when the scene is
        *displayed*. A cell that builds a scene and drives it without
        displaying it::

            stage = mv.Stage()
            stage.draw_frame(frame)     # nothing has mounted a viewer

        would otherwise block on a handshake with a browser nothing ever
        opened, and fail with ``No browser connected after 5 attempt(s)``.
        Publishing the mimebundle here makes the viewer appear as this
        cell's output and connect, which is what the notebook user meant.

        The bundle is published directly rather than through
        ``display(self)``: building it flips ``_has_displayed_inline``
        ourselves, so this runs at most once per scene no matter how the
        host's formatter happens to treat the object. Later commands
        render the compact status line, as before.
        """
        if self._has_displayed_inline:
            return
        if self._display_surface is not DisplaySurface.INLINE:
            return
        try:
            from IPython.display import publish_display_data
        except ImportError:  # pragma: no cover — inline implies IPython
            return
        publish_display_data(self._repr_mimebundle_())

    # ------------------------------------------------------------------
    # Command channel (used by every command mixin)
    # ------------------------------------------------------------------

    def send_cmd(
        self,
        method: str,
        params: dict[str, Any],
        buffers: list[Any] | None = None,
        wait_for_response: bool = False,
        timeout: float = 10.0,
    ) -> Any:
        """Send a JSON-RPC request to the frontend.

        Raises
        ------
        CommandCallError
            *method* is no frontend command, or *params* names an unknown
            param or leaves out a required one (checked before sending).
        TimeoutError
            The transport never received a response.
        MolvisRPCError
            The frontend returned an error envelope.
        InterruptRequested
            Host interrupt flag is set (cooperative cancel between RPCs).
        """
        # Cooperative interrupt: stop starting new RPCs once the host
        # pressed Interrupt (demo loops, style tours, …).
        from .interrupt import check as _check_interrupt

        _check_interrupt()
        check_call(method, params)
        self._ensure_started()
        self._ensure_inline_mount()
        pending = None
        options: dict[str, Any] = {}
        if method in _REPLAY_METHODS:
            # Keep wire data, never thread-bound MolPy frames. Freeze the
            # buffers before a nonwaiting caller can reuse its arrays.
            pending = _Replay(
                next(self._command_order),
                method,
                deepcopy(params),
                [bytes(buf) for buf in buffers] if buffers else None,
            )
            # The optional hook belongs to the WebSocket transport. Existing
            # custom transports may only implement the public protocol.
            if (
                not wait_for_response
                and "_on_response"
                in inspect.signature(self._transport.send_request).parameters
            ):
                options["_on_response"] = lambda reply: self._confirm(pending, reply)
        # Keep indices if interrupted before dispatch. Once sent, a reset can
        # reuse atom IDs even if its reply never arrives.
        if method == "scene.clear" or (
            method == "scene.new_frame"
            and params.get("clear") is not False
        ):
            self._atom_ids = []
            self._has_unawaited_frame = False
        response = self._transport.send_request(
            method,
            params,
            buffers=buffers,
            wait_for_response=wait_for_response,
            timeout=timeout,
            **options,
        )
        if pending is not None and response is not None:
            self._confirm(pending, response)
        if not wait_for_response:
            return self
        return self._rpc_result(method, response)

    @staticmethod
    def _rpc_result(method: str, response: Any) -> Any:
        if isinstance(response, dict) and "error" in response:
            error = response["error"] or {}
            logger.error(
                "RPC error on '%s': [%s] %s",
                method,
                error.get("code", -32603),
                error.get("message", "Unknown frontend error"),
            )
            raise MolvisRPCError(
                method=method,
                code=int(error.get("code", -32603)),
                message=str(error.get("message", "Unknown frontend error")),
                data=error.get("data"),
                request_id=response.get("id"),
            )
        if isinstance(response, dict) and "result" in response:
            return response["result"]
        return response

    # ------------------------------------------------------------------
    # Events + cached state (see molvis.events)
    # ------------------------------------------------------------------

    def on(
        self,
        event: str,
        callback: Callable[[dict[str, Any]], None],
    ) -> EventHandle:
        """Subscribe to a frontend event. See :class:`~molvis.events.EventBus`."""
        return self._events.on(event, callback)

    def subscribe(self, *events: str) -> list[str]:
        """Also receive *events* (names, or prefixes ending in ``*``).

        ``camera_changed`` is off until subscribed; ``events.list`` names
        them all. Returns every event this session now receives.
        """
        reply = self.send_cmd(
            "events.subscribe", {"events": list(events)}, wait_for_response=True
        )
        return list(reply.get("events", [])) if isinstance(reply, dict) else []

    def unsubscribe(self, *events: str) -> list[str]:
        """Stop *events*; returns every event this session still receives."""
        reply = self.send_cmd(
            "events.unsubscribe", {"events": list(events)}, wait_for_response=True
        )
        return list(reply.get("events", [])) if isinstance(reply, dict) else []

    def wait_for(
        self,
        event: str,
        *,
        timeout: float = 30.0,
        predicate: Callable[[dict[str, Any]], bool] | None = None,
    ) -> dict[str, Any]:
        """Block until an event matching *event* (and *predicate*) fires."""
        return self._events.wait_for(event, timeout=timeout, predicate=predicate)

    def refresh_state(self, *, timeout: float = 10.0) -> ViewerState:
        """Force a roundtrip to rebuild the local cache from the canvas."""
        snapshot = self.send_cmd(
            "state.get", {}, wait_for_response=True, timeout=timeout
        )
        if isinstance(snapshot, dict):
            self._events.prime_state(snapshot)
        return self._events.snapshot()

    @property
    def selection(self) -> Selection:
        return self._state.selection

    @property
    def current_mode(self) -> str:
        return self._state.mode

    @property
    def current_frame(self) -> int:
        return self._state.frame_index

    @property
    def n_frames(self) -> int:
        return self._state.total_frames

    @property
    def can_undo(self) -> bool:
        """Whether the canvas has a scene edit to undo."""
        return self._state.can_undo

    @property
    def can_redo(self) -> bool:
        """Whether the canvas has an undone edit to apply again."""
        return self._state.can_redo

    @property
    def events(self) -> EventBus:
        return self._events

    # ------------------------------------------------------------------
    # Mirror state (for reconnect replay)
    # ------------------------------------------------------------------

    def _record_pipeline(self, entries: Iterable[ModifierInfo]) -> None:
        """Replace the pipeline mirror with ``entries`` (frontend order)."""
        with self._mirror_lock:
            self._mirror_pipeline = list(entries)
            live = {m.id for m in self._mirror_pipeline}
            # Before the first pipeline.list the view command may have
            # installed a table that has no row in the mirror yet.
            implicit = self._mirror_colors.pop(None, None)
            self._mirror_colors = {
                m.id: self._mirror_colors[m.id]
                for m in self._mirror_pipeline
                if m.name == "Atom Colors" and m.id in self._mirror_colors
            }
            first = self._first_color_id()
            if implicit and first is not None:
                self._mirror_colors[first] = implicit
            for method, target in list(self._mirror_settings):
                if method == "pipeline.set_params" and target not in live:
                    del self._mirror_settings[method, target]

    def _clear_mirror(
        self, *, pipeline_only: bool = False, order: int | None = None
    ) -> None:
        """Drop content older than a confirmed reset, preserving global style."""
        with self._mirror_lock:
            if order is None:
                order = next(self._command_order)
            if order > self._pipeline_reset:
                self._pipeline_reset = order
                self._mirror_pipeline = []
                self._mirror_settings = {
                    key: cmd
                    for key, cmd in self._mirror_settings.items()
                    if cmd.method != "pipeline.set_params" or cmd.order > order
                }
                for target, table in list(self._mirror_colors.items()):
                    table.discard_through(order)
                    if not table.rows and table.reset_order <= order:
                        del self._mirror_colors[target]
            if not pipeline_only and order > self._scene_reset:
                self._scene_reset = order
                self._mirror_trajectory = None
                self._mirror_buffers = []
                self._mirror_labels = {
                    key: cmd
                    for key, cmd in self._mirror_labels.items()
                    if cmd.order > order
                }

    def _first_color_id(self) -> str | None:
        return next(
            (m.id for m in self._mirror_pipeline if m.name == "Atom Colors"), None
        )

    def _confirm(self, cmd: _Replay, reply: dict[str, Any]) -> None:
        """Commit successful changes, ignoring replies superseded since send."""
        if "error" in reply:
            return
        result = reply.get("result", reply)
        if not isinstance(result, dict):
            result = {}
        if result.get("success") is False:
            return

        method, params, order = cmd.method, cmd.params, cmd.order
        with self._mirror_lock:
            if method in (
                "scene.clear",
                "scene.new_frame",
                "scene.set_trajectory",
            ):
                if order <= self._scene_reset or params.get("clear") is False:
                    return
                self._clear_mirror(order=order)
                if method == "scene.set_trajectory":
                    self._mirror_trajectory = params["frames"]
                    self._mirror_buffers = cmd.buffers or []
            elif method == "scene.set_frame_labels":
                if order > self._scene_reset:
                    self._record_labels(cmd)
            elif method == "view.color_atoms":
                if order <= self._pipeline_reset:
                    return
                target = result.get("id") or self._first_color_id()
                self._mirror_colors.setdefault(target, _AtomColors()).record(
                    order,
                    ((i, params["color"]) for i in params["indices"]),
                    reset=params.get("reset", False),
                )
            else:
                self._record_setting(cmd, result)

    def _record_labels(self, cmd: _Replay) -> None:
        # The router writes metadata one column at a time. Keep only the
        # referenced buffer, even when one of many keys changes.
        for name, column in (cmd.params.get("labels") or {}).items():
            previous = self._mirror_labels.get(name)
            if previous and previous.order >= cmd.order:
                continue
            buffers = None
            data = column["data"]
            if cmd.buffers and isinstance(data, dict):
                buffers = [cmd.buffers[data["index"]]]
                column = {**column, "data": {**data, "index": 0}}
            self._mirror_labels[name] = _Replay(cmd.order, cmd.method, column, buffers)

    def _record_setting(self, cmd: _Replay, result: dict[str, Any]) -> None:
        method, params, order = cmd.method, cmd.params, cmd.order
        key = (method, params.get("target", params.get("id", "")))
        previous = self._mirror_settings.get(key)
        if previous and previous.order >= order:
            return
        if method == "pipeline.set_params":
            if order <= self._pipeline_reset:
                return
            # Use the complete accepted record, including nested defaults.
            if "params" in result:
                params["params"] = deepcopy(result["params"])
            if "colors" in params["params"] and any(
                m.id == params["id"] and m.name == "Atom Colors"
                for m in self._mirror_pipeline
            ):
                table = self._mirror_colors.setdefault(params["id"], _AtomColors())
                table.record(order, params["params"]["colors"], reset=True)
                return
        elif method == "view.set_element_colors":
            if "colors" in result:
                params.update(colors=dict(result["colors"]), replace=True)
            elif previous and not params.get("replace"):
                colors = {**previous.params["colors"], **params["colors"]}
                params.update(
                    colors={k: v for k, v in colors.items() if v}, replace=True
                )
        elif method == "view.set_style" and params.get("style") is None:
            # Keep each tweak independently. A preset resets all three
            # fields, while a geometry-only change resets just the radii.
            for field in ("outline", "atoms", "bonds"):
                value = params.get(field)
                if field != "outline":
                    value = (value or {}).get("radius")
                if value is not None:
                    old = self._mirror_settings.get((method, field))
                    if old is None or old.order < order:
                        self._mirror_settings[method, field] = cmd
            return
        self._mirror_settings[key] = cmd

    def _style_commands(self) -> list[_Replay]:
        """Fold tweaks into the preset unless a later geometry needs them."""
        style = "view.set_style"
        preset = self._mirror_settings.get((style, ""))
        geometry = self._mirror_settings.get(("view.set_representation", ""))
        base_order = preset.order if preset else 0
        commands = []
        if geometry and geometry.order > base_order:
            commands.append(geometry)
        else:
            geometry = None

        tweaks = {}
        for field in ("outline", "atoms", "bonds"):
            change = self._mirror_settings.get((style, field))
            if change is None or change.order <= base_order:
                continue
            if field != "outline" and geometry and geometry.order > change.order:
                continue
            tweaks[field] = change.params[field]
        if tweaks and geometry:
            commands.append(_Replay(geometry.order, style, tweaks))
        if preset:
            params = preset.params if geometry else {**preset.params, **tweaks}
            commands.append(_Replay(base_order, style, params))
        elif tweaks and not geometry:
            commands.append(_Replay(0, style, tweaks))
        return commands

    def _build_state_payload(self) -> tuple[dict[str, Any], list[bytes]]:
        """Reuse the encoded trajectory sent by set_trajectory, including boxes."""
        with self._mirror_lock:
            pipeline = [
                {
                    "id": m.id,
                    "name": m.name,
                    "category": m.category,
                    "enabled": m.enabled,
                    "selection_scope_id": m.selection_scope_id,
                    "source_owner_id": m.source_owner_id,
                    **({"kind": m.kind} if m.kind else {}),
                    "capabilities": [],
                }
                for m in self._mirror_pipeline
            ]
            return {
                "pipeline": pipeline,
                "frames": self._mirror_trajectory,
            }, self._mirror_buffers

    def _replay_commands(self) -> list[_Replay]:
        from .commands.frame import _rebase_buffer_refs

        commands = self._style_commands()
        commands.extend(
            cmd
            for cmd in self._mirror_settings.values()
            if cmd.method not in ("view.set_style", "view.set_representation")
        )
        first = self._first_color_id()
        for target, table in self._mirror_colors.items():
            explicit = first is not None and target != first
            commands.extend(table.commands(target if explicit else None))

        if self._mirror_labels:
            labels = {}
            buffers: list[bytes] = []
            for name, cmd in self._mirror_labels.items():
                labels[name] = _rebase_buffer_refs(cmd.params, len(buffers))
                buffers.extend(cmd.buffers or [])
            order = max(label.order for label in self._mirror_labels.values())
            commands.append(
                _Replay(order, "scene.set_frame_labels", {"labels": labels}, buffers)
            )
        return sorted(commands, key=lambda cmd: cmd.order)

    def _state_sync_request(self) -> tuple[str, dict[str, Any], list[Any]]:
        """The ``scene.apply_state`` request a freshly connected page receives.

        The look to restore is read with the snapshot it belongs to;
        :meth:`_handle_state_applied` sends it once the page replies.
        """
        with self._mirror_lock:
            payload, buffers = self._build_state_payload()
            self._pending_look = (self._replay_commands(), self._mirror_pipeline)
        return "scene.apply_state", payload, buffers

    def _handle_state_applied(self, reply: dict[str, Any]) -> None:
        """Send the look from its own thread: this runs on the socket thread,
        where waiting for a reply would deadlock."""
        threading.Thread(
            target=self._replay_look,
            args=(reply,),
            name=f"molvis-state-sync-{self.name}",
            daemon=True,
        ).start()

    def _replay_look(self, reply: dict[str, Any]) -> None:
        """Restore styles, colours, labels and modifier params on a new page.

        A command the page refuses is logged and skipped. The replies never
        go back through :meth:`send_cmd`: a transient failure on this
        connection must not change the next snapshot.
        """
        with self._mirror_lock:
            commands, pipeline = self._pending_look
            first_color_id = next(
                (m.id for m in pipeline if m.name == "Atom Colors"), None
            )
            owner = next(iter(self._mirror_colors), None)
            implicit = (
                self._mirror_colors.get(owner) if first_color_id is None else None
            )
        # A refused snapshot leaves the page's unrelated pipeline in place.
        # Never adopt its IDs or send it our parameters.
        applied = False
        try:
            result = self._rpc_result("scene.apply_state", reply)
            if isinstance(result, dict) and result.get("success") is False:
                raise RuntimeError("Page refused the scene snapshot")
            applied = True
        except Exception:
            logger.exception("Failed to replay scene.apply_state on reconnect")

        lookup_failed = False
        ids = None
        for cmd in commands:
            try:
                params = cmd.params
                needs_id = cmd.method == "pipeline.set_params"
                if needs_id or (
                    cmd.method == "view.color_atoms" and first_color_id is not None
                ):
                    if not applied:
                        continue
                    # Retry a failed lookup for the next addressed modifier.
                    # The first colour table can proceed without another wait.
                    if pipeline and ids is None and (needs_id or not lookup_failed):
                        try:
                            ids = self._restored_modifier_ids(pipeline)
                        except Exception:
                            lookup_failed = True
                            logger.exception("Modifier lookup failed on pipeline.list")
                    if needs_id:
                        if ids is None or params["id"] not in ids:
                            continue
                        params = cmd.remap_modifier(ids).params
                    elif ids is not None and first_color_id not in ids:
                        # Only a successful lookup can establish that the
                        # row is gone. Otherwise color_atoms needs no ID.
                        continue
                result = self._rpc_result(
                    cmd.method,
                    self._transport.send_request(
                        cmd.method, params, buffers=cmd.buffers, wait_for_response=True
                    ),
                )
                if (
                    cmd.method == "view.color_atoms"
                    and applied
                    and implicit
                    and isinstance(result, dict)
                    and result.get("id")
                ):
                    # A view command can create its own row before the first
                    # pipeline.list. Its reply identifies the rebuilt owner.
                    with self._mirror_lock:
                        if self._mirror_colors.get(owner) is implicit:
                            del self._mirror_colors[owner]
                            self._mirror_colors[result["id"]] = implicit
            except Exception:
                logger.exception("Failed to replay %s on reconnect", cmd.method)

    def _restored_modifier_ids(self, pipeline: list[ModifierInfo]) -> dict[str, str]:
        """Stage rebuilds modifiers in order but assigns fresh IDs on insert."""
        from .commands.pipeline import _to_modifier_info

        method = "pipeline.list"
        reply = self._transport.send_request(method, {}, wait_for_response=True)
        result = self._rpc_result(method, reply)
        if result.get("success") is False:
            raise RuntimeError("Page refused pipeline.list")
        restored = [_to_modifier_info(row) for row in result["modifiers"]]
        by_name: dict[str, deque[str]] = defaultdict(deque)
        for row in restored:
            by_name[row.name].append(row.id)
        ids = {m.id: by_name[m.name].popleft() for m in pipeline if by_name[m.name]}
        with self._mirror_lock:
            if self._mirror_pipeline is pipeline:
                if self._first_color_id() is not None:
                    self._mirror_colors = {
                        ids[old]: table
                        for old, table in self._mirror_colors.items()
                        if old in ids
                    }
                self._mirror_pipeline = restored
                method = "pipeline.set_params"
                # Rebuild the keys together. A skipped modifier's old ID
                # may already belong to a different row on the new page.
                updates = {}
                for (name, old), cmd in self._mirror_settings.items():
                    if name != method:
                        updates[name, old] = cmd
                    elif old in ids:
                        updates[method, ids[old]] = cmd.remap_modifier(ids)
                self._mirror_settings = updates
        return ids

    # ------------------------------------------------------------------
    # Jupyter rich display — inline mount via the page bundle's ESM
    # ------------------------------------------------------------------

    def _repr_mimebundle_(
        self,
        include: Iterable[str] | None = None,
        exclude: Iterable[str] | None = None,
        **_kwargs: Any,
    ) -> dict[str, Any]:
        """Return a Jupyter mimebundle sized to the current host.

        Behaviour depends on :attr:`display_surface`:

        - :attr:`~molvis.runtime.DisplaySurface.INLINE` — first call
          emits a ``text/html`` bundle that mounts the viewer inline
          (a ``<div>`` + a loader ``<script>`` that ``await``\\ s the
          page bundle and calls ``window.MolvisApp.mount``). All
          subsequent calls short-circuit to a compact status
          ``<span>`` so chained commands don't clone the viewer across
          cells — the real update has already flowed over the
          WebSocket to the already-mounted viewer. Call
          :meth:`show` to opt back into a fresh mount.
        - :attr:`~molvis.runtime.DisplaySurface.BROWSER` /
          :attr:`~molvis.runtime.DisplaySurface.HEADLESS` — only
          ``text/plain`` is returned. The viewer lives in an external
          browser tab or nowhere at all, so there is no HTML to inline.

        Use ``include`` / ``exclude`` (matching ``IPython.display``
        conventions) to filter which MIME types are returned — handy
        for tests and for hosts that need to force ``text/plain``.
        """
        bundle: dict[str, Any] = {"text/plain": repr(self)}

        if self._display_surface is DisplaySurface.INLINE:
            endpoints_fn = getattr(self._transport, "page_endpoints", None)
            if callable(endpoints_fn):
                self._ensure_started()
                endpoints = endpoints_fn(session=self.name)
                if self._has_displayed_inline:
                    bundle["text/html"] = self._render_inline_status()
                else:
                    bundle["text/html"] = self._render_inline_mount(endpoints)
                    self._has_displayed_inline = True

        if include is not None:
            keep = set(include)
            bundle = {k: v for k, v in bundle.items() if k in keep}
        if exclude is not None:
            drop = set(exclude)
            bundle = {k: v for k, v in bundle.items() if k not in drop}
        return bundle

    def show(self) -> Stage:
        """Force a fresh in-cell mount next time the scene is displayed.

        Only meaningful in inline hosts (Jupyter, Colab, VSCode
        notebook). After the first ``scene._repr_mimebundle_`` call,
        subsequent chained commands ``return self`` but render a
        lightweight status line instead of re-mounting. Call
        ``scene.show()`` to opt back into a full mount — typically at
        the end of a cell where you want to see the viewer afresh:

            >>> scene.draw_frame(new_frame)   # status line only
            >>> scene.show()                   # re-mounts in this cell

        On non-inline hosts this is a no-op that still returns ``self``
        for method chaining.
        """
        self._has_displayed_inline = False
        return self

    def _render_inline_mount(self, endpoints: PageEndpoints) -> str:
        """Build the cell HTML — a div + a loader script."""
        nonce = secrets.token_hex(4)
        cell_id = f"molvis-cell-{nonce}"
        opts: dict[str, object] = {
            "wsUrl": endpoints.ws_url,
            "token": endpoints.token,
            "session": endpoints.session,
            "surface": "full" if self.gui else "canvas",
        }
        if self.appearance is not None:
            opts["theme"] = self.appearance.value
        if self.background is not None:
            opts["background"] = self.background
        if self._plugins:
            opts["plugins"] = list(self._plugins)
        loader = _BOOTSTRAP_LOADER.format(
            cell_id=json.dumps(cell_id),
            asset_base=json.dumps(endpoints.base_url),
            scripts=json.dumps(list(endpoints.scripts)),
            opts=json.dumps(opts),
        )
        cell_id_attr = html.escape(cell_id, quote=True)
        return (
            f'<div id="{cell_id_attr}" class="molvis-cell" '
            f'style="width:{int(self.width)}px;height:{int(self.height)}px;'
            f'display:block"></div>'
            f"<script>{loader}</script>"
        )

    def _render_inline_status(self) -> str:
        """Return a compact status span for already-mounted inline scenes.

        Rendered in place of a fresh mount when a chained call like
        ``scene.mark_atom(0)`` returns ``self`` to the notebook host.
        The real scene update has already flowed through the
        WebSocket; this span just acknowledges the command without
        duplicating the viewer. The visual treatment mirrors the
        sidebar status lines (muted, monospace, trailing dot).
        """
        status = "connected" if self.connected else "idle"
        label = html.escape(
            f"MolVis '{self.name}' · {status} · viewer mounted above",
            quote=True,
        )
        return (
            '<span class="molvis-status" '
            'style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;'
            "font-size:10px;color:#6b7280;letter-spacing:0.02em;"
            'display:inline-block;padding:2px 6px;">'
            f"{label}"
            "</span>"
        )


# ---------------------------------------------------------------------------
# Inline embedding bootstrap (executes inside the notebook page)
# ---------------------------------------------------------------------------

# A self-contained IIFE that loads the page bundle's chunked scripts in
# order, then calls ``window.MolvisApp.mount(el, opts)``. Multiple cells
# share a global load promise so each chunk is fetched once per page.
#
# @molcrafts/molrs is built with wasm-pack --target bundler only. The bundle
# imports and starts the WASM module itself; there is no web-target ``init()``
# startup path. We still poll briefly because chunk loading and app bootstrap
# are separate from script network completion in notebook/webview hosts.
_BOOTSTRAP_LOADER = """\
(function() {{
  var cellId = {cell_id};
  var assetBase = {asset_base};
  var scripts = {scripts};
  var opts = {opts};
  var APP_READY_TIMEOUT_MS = 15000;
  function loadScript(src) {{
    return new Promise(function(resolve, reject) {{
      var existing = document.querySelector('script[data-molvis="' + src + '"]');
      if (existing) {{
        if (existing.dataset.molvisLoaded === "true") {{ resolve(); return; }}
        existing.addEventListener("load", function() {{ resolve(); }});
        existing.addEventListener("error", function() {{
          reject(new Error("Failed to load " + src));
        }});
        return;
      }}
      var s = document.createElement("script");
      s.src = src;
      // Page bundle is native ESM (rsbuild output.module) — module scripts
      // resolve their own imports, so injection order no longer matters.
      s.type = "module";
      s.async = false;
      s.dataset.molvis = src;
      s.addEventListener("load", function() {{
        s.dataset.molvisLoaded = "true";
        resolve();
      }});
      s.addEventListener("error", function() {{
        reject(new Error("Failed to load " + src));
      }});
      document.head.appendChild(s);
    }});
  }}
  function ensureLoaded() {{
    // Already mounted in this page (another cell got there first).
    if (window.MolvisApp && typeof window.MolvisApp.mount === "function") {{
      return Promise.resolve();
    }}
    // Cache per-script-set so a fresh build / fresh port does not reuse
    // a stale (often failed) promise from a previous kernel.
    var key = scripts.join("|");
    var cache = window.__molvisLoadPromises || (window.__molvisLoadPromises = {{}});
    if (cache[key]) return cache[key];
    var p = Promise.resolve();
    scripts.forEach(function(src) {{
      p = p.then(function() {{ return loadScript(src); }});
    }});
    // Drop the entry on failure so the next mount attempt can retry.
    cache[key] = p.catch(function(err) {{
      delete cache[key];
      throw err;
    }});
    return cache[key];
  }}
  function waitForApp(timeoutMs) {{
    return new Promise(function(resolve, reject) {{
      var deadline = Date.now() + timeoutMs;
      (function check() {{
        if (window.MolvisApp && typeof window.MolvisApp.mount === "function") {{
          resolve();
          return;
        }}
        if (Date.now() >= deadline) {{
          reject(new Error(
            "window.MolvisApp.mount not available within " + timeoutMs + "ms"
          ));
          return;
        }}
        setTimeout(check, 30);
      }})();
    }});
  }}
  function mount() {{
    var el = document.getElementById(cellId);
    if (!el) return;
    try {{ window.MolvisApp.mount(el, opts); }}
    catch (err) {{
      el.textContent = "Failed to mount MolVis: " + (err && err.message ? err.message : err);
    }}
  }}
  ensureLoaded()
    .then(function() {{ return waitForApp(APP_READY_TIMEOUT_MS); }})
    .then(mount)
    .catch(function(err) {{
      var el = document.getElementById(cellId);
      if (el) el.textContent = "Failed to bootstrap MolVis: " + (err && err.message ? err.message : err);
    }});
}})();
"""
