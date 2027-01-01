"""
The single transport for every MolVis host.

:class:`WebSocketTransport` runs a local HTTP + WebSocket server inside a
background asyncio loop. The bundled `dist/` is served on ``/`` and a
WebSocket endpoint lives at ``/ws``. A host (page tab, notebook cell host
script, VSCode webview …) loads the page bundle and dials back via
``?ws_url=ws://…/ws&token=…&session=…`` (standalone) or the inline
embed flow (notebook).

Handshake
---------

    client → server  {"type":"hello", "token":"…", "session":"…"}
    server → client  {"type":"ready"}              ✓
                     ws.close(1008, "auth")         ✗ token mismatch

After ``ready``, both ends speak JSON-RPC 2.0 with the binary-frame codec
from :mod:`._codec`. The first request after ``ready`` is the connect
request (:meth:`WebSocketTransport.set_connect_request`), when one is set. Requests carry ``id``; notifications (frontend events)
omit ``id`` and are routed to the attached :class:`~molvis.events.EventBus`.
"""

from __future__ import annotations

import asyncio
import json
import logging
import mimetypes
import os
import pathlib
import re
import secrets
import struct
import threading
import urllib.parse
import webbrowser
from collections import OrderedDict
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass
from importlib.resources import files
from queue import Empty, Queue
from typing import TYPE_CHECKING, Any

from ..types import JsonRPCRequest
from ..wire import WireError, resolve_buffers
from ._codec import decode_binary_frame, encode_binary_frame
from ._jupyter_env import resolve_endpoints

if TYPE_CHECKING:
    from ..events import EventBus
    from ..headless import HeadlessBrowser

logger = logging.getLogger("molvis")

#: Answers one frontend request: ``(params, buffers) -> (result, buffers)``.
RequestHandler = Callable[[dict[str, Any], list[Any]], tuple[Any, list[Any]]]

#: Builds the request sent after every handshake: ``() -> (method, params, buffers)``.
ConnectRequest = Callable[[], tuple[str, dict[str, Any], list[Any]]]

# Limit unanswered background commands and timeouts even if a page stops replying.
_MAX_REPLY_HISTORY = 4096

#: Default seconds to wait **per attempt** for a browser to attach (or for
#: the hello frame after TCP accept). Closing a tab is normal; RPC must not
#: hang forever — agents and scripts need a finite failure.
DEFAULT_HANDSHAKE_TIMEOUT_S = 2.0

#: How many times :meth:`WebSocketTransport.send_request` re-waits for a
#: browser when the tab is closed / not yet open. Total wait ≈
#: ``handshake_retries * handshake_timeout``.
DEFAULT_HANDSHAKE_RETRIES = 5

#: Largest WebSocket message either side may send. A snapshot reply carries a
#: base64 PNG, and a scale-2 render of a dense periodic box passes the
#: ``websockets`` default of 1 MiB; over the limit the library closes the
#: connection (1009), so the bound has to fit the biggest image we ask for.
MAX_MESSAGE_BYTES = 256 * 2**20

#: Seconds a headless browser this transport launched may take to load the
#: page bundle (WASM included) and finish the hello handshake. Much longer
#: than :data:`DEFAULT_HANDSHAKE_TIMEOUT_S`: a cold Chromium start on a busy
#: login node is slow, and there is no human waiting to open a tab instead.
HEADLESS_CONNECT_TIMEOUT_S = 90.0

__all__ = ["PageEndpoints", "WebSocketTransport", "resolve_dist"]


mimetypes.add_type("application/wasm", ".wasm")

_SCRIPT_SRC_RE = re.compile(
    r"<script\b[^>]*\bsrc=[\"']([^\"']+)[\"']",
    re.IGNORECASE,
)


def _cors_headers(extra: dict[str, str] | None = None) -> Any:
    """Headers that let a notebook webview (different origin) fetch us.

    VSCode notebook webviews run on `vscode-webview://…`; their service
    worker enforces CORS on `fetch(...)` (incl. WebAssembly streaming
    instantiation). Without these headers, the WASM chunk load fails
    even though the kernel is serving the bytes correctly.
    """
    from websockets.datastructures import Headers

    base = {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, OPTIONS",
        "Access-Control-Allow-Headers": "*",
        "Cross-Origin-Resource-Policy": "cross-origin",
    }
    if extra:
        base.update(extra)
    return Headers(base)


def resolve_dist() -> pathlib.Path:
    """Resolve the directory containing the pre-built page app.

    Default is the package resource ``molvis/dist/`` 

    ``MOLVIS_DIST`` overrides the default, useful when pointing at a
    freshly-built local ``page/dist/`` or a ``npm run dev:python`` watch
    tree during development.
    """
    override = os.environ.get("MOLVIS_DIST")
    if override:
        return pathlib.Path(override).expanduser().resolve()
    resource = files("molvis").joinpath("dist")
    return pathlib.Path(str(resource))


@dataclass(frozen=True)
class PageEndpoints:
    """Resolved viewer endpoints for one session.

    Attributes
    ----------
    base_url
        Where page assets are served from. Trailing slash. Used to
        build absolute ``<script src>`` and ``<link href>`` URLs.
    ws_url
        WebSocket URL the page dials for JSON-RPC traffic.
    session
        Session label echoed in the hello frame.
    token
        Pre-shared token validated during handshake.
    scripts
        Absolute URLs of ``<script>`` files in load order.
    standalone_url
        Convenience URL for opening the standalone page directly in a
        browser tab — equivalent to ``base_url`` plus the
        ``ws_url``/``token``/``session`` query params consumed by
        :func:`page/src/lib/mount-opts.readMountOptsFromUrl`.
    """

    base_url: str
    ws_url: str
    session: str
    token: str
    scripts: tuple[str, ...]
    standalone_url: str


class WebSocketTransport:
    """Transport that hosts the page bundle and drives it over a WebSocket.

    Parameters
    ----------
    page_base_url
        External base URL the page is served from (e.g. a CDN). When
        ``None`` (default), the transport also serves the bundled
        ``dist/`` on its own HTTP port. Trailing slash optional.
    host, port
        Host/port the WS server binds to. ``port=0`` (default) asks the
        OS to pick a free port.
    token
        Shared secret embedded in the standalone URL and checked during
        the hello handshake. Auto-generated if ``None``.
    open_browser
        If ``True`` (default), call :func:`webbrowser.open` on the
        standalone URL when ``start()`` is called. Notebook hosts pass
        ``False``.
    dist
        Override the local static asset directory. Ignored when
        ``page_base_url`` is given.
    event_bus
        :class:`~molvis.events.EventBus` to dispatch frontend-pushed
        JSON-RPC notifications into. Usually set by :class:`Stage`.
    surface
        Page chrome preset: ``"full"`` (default), ``"preview"`` (header and
        its buttons, no side rails or status toast), or ``"canvas"`` (no
        chrome). Standalone URL gets ``&surface=`` when it is not ``"full"``.
    title
        What the page shows, e.g. a file name. The preview header shows it;
        the standalone URL gets ``&title=``.
    handshake_timeout
        Seconds to wait **per attempt** for the browser hello handshake —
        both on the server side (after a TCP accept, before a hello
        frame arrives) and on the client side (``send_request`` blocking
        until a browser is attached). Defaults to
        :data:`DEFAULT_HANDSHAKE_TIMEOUT_S` (2s). Pass ``None`` only when
        you deliberately want an infinite wait (interactive notebooks that
        open a tab later). Closing a tab clears the connection; the next
        RPC re-waits with retries, then raises — it never hangs forever.
    handshake_retries
        How many times ``send_request`` re-waits for a browser when none
        is attached (default :data:`DEFAULT_HANDSHAKE_RETRIES` = 5). Total
        client-side wait ≈ ``retries * handshake_timeout``. Ignored when
        ``handshake_timeout`` is ``None``.
    serve_page
        When ``True`` (default), HTTP requests to paths other than
        ``/ws`` serve the bundled ``dist/`` — useful for notebook
        hosts and the VSCode webview. Pass ``False`` for WS-only mode
        where the frontend is hosted elsewhere (e.g. an
        already-open ``npm run dev:page`` tab) and only the
        ``ws://…?token=…&session=…`` URL is shared.
    plugins
        Optional list of page plugin sources (``owner/repo[@tag]`` or
        HTTPS URL). Injected into the standalone URL and notebook
        ``MolvisApp.mount`` opts so the page loads them on start.
    headless
        Who loads the page when no display is available
        (see :class:`~molvis.headless.HeadlessBrowser`):

        * ``False`` (default) — never start a browser of our own; an RPC
          with no page attached raises :class:`TimeoutError` as before.
        * ``True`` — :meth:`start` launches headless Chromium on the
          standalone URL instead of :func:`webbrowser.open`.
        * ``None`` — fallback: a headless browser is launched only when no
          page has attached by the time an RPC would otherwise time out, or
          when :func:`webbrowser.open` reports there is no browser to open.

        Needs ``serve_page=True``: a WS-only transport has no page to load.
    viewport
        ``(width, height)`` of the headless page in CSS pixels. Ignored
        unless this transport launches a headless browser.
    """

    def __init__(
        self,
        *,
        page_base_url: str | None = None,
        host: str = "localhost",
        port: int = 0,
        token: str | None = None,
        open_browser: bool = True,
        dist: pathlib.Path | None = None,
        event_bus: EventBus | None = None,
        surface: str = "full",
        appearance: str | None = None,
        background: str | None = None,
        title: str | None = None,
        handshake_timeout: float | None = DEFAULT_HANDSHAKE_TIMEOUT_S,
        handshake_retries: int = DEFAULT_HANDSHAKE_RETRIES,
        serve_page: bool = True,
        plugins: list[str] | None = None,
        session: str = "default",
        headless: bool | None = False,
        viewport: tuple[int, int] = (1200, 800),
    ) -> None:
        self._page_base_url = page_base_url.rstrip("/") + "/" if page_base_url else None
        self._host = host
        self._port = port
        self._token = token or secrets.token_urlsafe(24)
        self._open_browser = open_browser
        self._dist = dist or resolve_dist()
        self._event_bus = event_bus
        if surface not in ("full", "preview", "canvas"):
            raise ValueError(
                f"surface must be 'full', 'preview', or 'canvas', got {surface!r}"
            )
        self._surface = surface
        self._appearance = appearance
        self._title = title
        self._background = background
        if handshake_timeout is not None and handshake_timeout <= 0:
            raise ValueError(
                f"handshake_timeout must be positive or None, got {handshake_timeout!r}"
            )
        if handshake_retries < 1:
            raise ValueError(
                f"handshake_retries must be >= 1, got {handshake_retries!r}"
            )
        self._handshake_timeout = handshake_timeout
        self._handshake_retries = handshake_retries
        self._serve_page = serve_page
        # Plugin sources (owner/repo[@tag] or HTTPS URL) injected into the
        # page mount opts / standalone URL. Empty list means none.
        self._plugins: list[str] = list(plugins or [])
        # Session label for open_browser + connection_url defaults (Stage name).
        self._session_label = session or "default"
        if headless is not False and not serve_page:
            raise ValueError(
                "headless needs serve_page=True: a WS-only transport has no page "
                "for a headless browser to load"
            )
        self._headless = headless
        self._viewport = (int(viewport[0]), int(viewport[1]))
        self._browser: HeadlessBrowser | None = None

        self._response_lock = threading.Lock()
        self._request_counter = 0
        self._responses: dict[int, Queue[dict[str, Any] | _Closed]] = {}
        # The frontend's own requests (a remote modifier's frame), answered
        # one at a time off the socket thread so a slow handler never stalls
        # the replies and events queued behind it.
        self._handlers: dict[str, RequestHandler] = {}
        self._request_pool: ThreadPoolExecutor | None = None
        self._connect_request: ConnectRequest | None = None
        self._on_connect_reply: Callable[[dict[str, Any]], None] | None = None
        # Request id -> (method, timed out). Never retain frame payloads here.
        self._reply_history: OrderedDict[int, tuple[str, bool]] = OrderedDict()
        # What to do with the reply to a request nobody waits for.
        self._completions: dict[int, Callable[[dict[str, Any]], None]] = {}

        self._ready_event = threading.Event()
        self._connected_event = threading.Event()
        self._disconnected_event = threading.Event()
        self._started = False

        self._thread: threading.Thread | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._ws: Any | None = None
        self._ws_server: Any | None = None
        self._bound_port: int = 0
        self._bound_session: str = ""

        self._asset_scripts: tuple[str, ...] = ()

    # ------------------------------------------------------------------
    # Read-only properties
    # ------------------------------------------------------------------

    @property
    def port(self) -> int:
        return self._bound_port

    @property
    def token(self) -> str:
        return self._token

    @property
    def connected(self) -> bool:
        return self._connected_event.is_set()

    @property
    def headless(self) -> bool | None:
        """The ``headless`` policy this transport was built with."""
        return self._headless

    @property
    def headless_browser(self) -> HeadlessBrowser | None:
        """The headless browser this transport launched, if it launched one."""
        return self._browser

    def set_session_name(self, session: str) -> None:
        """Align open/page URLs with the Stage name (e.g. molmcp session id)."""
        self._session_label = session or "default"

    def set_connect_request(
        self,
        build: ConnectRequest | None,
        on_reply: Callable[[dict[str, Any]], None] | None = None,
    ) -> None:
        """Send ``build()`` to every page right after its handshake.

        The request leaves before the connection counts as established, so
        it reaches the page ahead of any command that was waiting for a
        browser. Nothing waits for the reply; *on_reply* gets it on the
        socket thread and must not block.
        """
        self._connect_request = build
        self._on_connect_reply = on_reply

    def attach_event_bus(self, event_bus: EventBus) -> EventBus:
        """Return the active bus, keeping any listeners registered before attachment."""
        if self._event_bus is None:
            self._event_bus = event_bus
        return self._event_bus

    # ------------------------------------------------------------------
    # URL helpers
    # ------------------------------------------------------------------

    def page_endpoints(self, *, session: str) -> PageEndpoints:
        """Compose viewer endpoints for ``session``.

        Pulls the env-aware base + WS URLs from
        :func:`~molvis.transport._jupyter_env.resolve_endpoints` (when
        no external ``page_base_url`` was set), reads the asset list
        from ``index.html``, and returns a :class:`PageEndpoints`.

        Raises
        ------
        RuntimeError
            ``start()`` has not been called yet.
        """
        if self._bound_port == 0:
            raise RuntimeError("Call start() before requesting page endpoints")
        if self._page_base_url is not None:
            base = self._page_base_url
            ws = f"ws://{self._host}:{self._bound_port}/ws"
        else:
            base, ws = resolve_endpoints(self._host, self._bound_port)

        scripts = tuple(self._absolute(base, s) for s in self._asset_scripts)

        sep = "&" if "?" in base else "?"
        params: dict[str, str] = {
            "ws_url": ws,
            "token": self._token,
            "session": session,
        }
        if self._surface != "full":
            params["surface"] = self._surface
        if self._appearance:
            params["theme"] = self._appearance
        if self._background:
            params["background"] = self._background
        if self._title:
            params["title"] = self._title
        if self._plugins:
            # Comma-separated list; page `readMountOptsFromUrl` splits it.
            params["plugins"] = ",".join(self._plugins)
        query = urllib.parse.urlencode(params)
        standalone_url = f"{base}{sep}{query}"

        return PageEndpoints(
            base_url=base,
            ws_url=ws,
            session=session,
            token=self._token,
            scripts=scripts,
            standalone_url=standalone_url,
        )

    @property
    def plugins(self) -> list[str]:
        """Plugin sources forwarded to the page on mount / standalone URL."""
        return list(self._plugins)

    def connection_url(self, *, session: str | None = None) -> str:
        """Return a single pasteable ``ws://…`` URL with token + session.

        The user pastes this one string into the page's Settings → Backend
        dialog; the frontend extracts ``token`` and ``session`` from the
        query component before opening the socket. Prefer this over
        :meth:`page_endpoints` when the frontend is already open in a
        browser (e.g. a long-running ``npm run dev:page``).

        *session* defaults to the label set at construction /
        :meth:`set_session_name` (Stage name), not a hardcoded ``default``.

        Raises
        ------
        RuntimeError
            ``start()`` has not been called yet.
        """
        if self._bound_port == 0:
            raise RuntimeError("Call start() before requesting a connection URL")
        label = session if session is not None else self._session_label
        query = urllib.parse.urlencode({"token": self._token, "session": label})
        return f"ws://{self._host}:{self._bound_port}/ws?{query}"

    @staticmethod
    def _absolute(base: str, asset_path: str) -> str:
        """Join an asset path from ``index.html`` with the resolved base."""
        if asset_path.startswith(("http://", "https://", "//")):
            return asset_path
        return base + asset_path.lstrip("/")

    # ------------------------------------------------------------------
    # Lifecycle
    # ------------------------------------------------------------------

    def start(self) -> int:
        if self._started:
            return self._bound_port
        self._started = True

        self._load_asset_manifest()

        self._thread = threading.Thread(
            target=self._run_loop,
            name="molvis-transport",
            daemon=True,
        )
        self._thread.start()
        if not self._ready_event.wait(timeout=10):
            raise RuntimeError("WebSocketTransport failed to start within 10 seconds")
        logger.info(
            "MolVis transport listening on ws://%s:%d/ws",
            self._host,
            self._bound_port,
        )
        if self._headless is True:
            self._launch_headless_browser()
        elif self._open_browser:
            opened = False
            try:
                opened = webbrowser.open(
                    self.page_endpoints(session=self._session_label).standalone_url
                )
            except Exception:  # pragma: no cover — best-effort UX
                logger.exception("webbrowser.open failed")
            if not opened and self._headless is None:
                # No display, no browser registered: nobody will ever open
                # the tab, so do not make the first RPC wait to find out.
                logger.info("No browser to open; starting a headless browser")
                self._launch_headless_browser()
        return self._bound_port

    def stop(self) -> None:
        pool, self._request_pool = self._request_pool, None
        if pool is not None:
            pool.shutdown(wait=False, cancel_futures=True)
        browser, self._browser = self._browser, None
        if browser is not None:
            browser.close()
        loop = self._loop
        if loop is None:
            self._started = False
            return

        async def _shutdown() -> None:
            if self._ws_server is not None:
                self._ws_server.close()
                await self._ws_server.wait_closed()
            loop.stop()

        asyncio.run_coroutine_threadsafe(_shutdown(), loop)

        if self._thread is not None:
            self._thread.join(timeout=5)
            self._thread = None
        self._loop = None
        self._ws = None
        self._started = False

    def wait_for_connection(self, timeout: float | None = None) -> None:
        """Block until a browser finishes the hello handshake.

        Parameters
        ----------
        timeout
            Maximum seconds to wait. ``None`` (default) waits
            indefinitely — appropriate when the user may open the
            browser tab at any time. Pass a concrete number to fail
            fast when the browser is expected to be ready already.
        """
        if timeout is None:
            self._connected_event.wait()
            return
        if not self._connected_event.wait(timeout=timeout):
            raise TimeoutError(
                f"No browser session within {timeout}s. "
                "The page may not have loaded or the token may be wrong."
            )

    def wait_for_disconnection(self, timeout: float | None = None) -> bool:
        return self._disconnected_event.wait(timeout=timeout)

    # ------------------------------------------------------------------
    # Asset manifest
    # ------------------------------------------------------------------

    def _load_asset_manifest(self) -> None:
        """Parse ``index.html`` once to discover the hashed asset URLs.

        Falls back to empty lists if the file is missing or malformed —
        the standalone URL still works (it loads index.html directly).
        """
        index_path = self._dist / "index.html"
        if not index_path.is_file():
            logger.debug("index.html not found at %s", index_path)
            return
        try:
            text = index_path.read_text(encoding="utf-8")
        except OSError:
            logger.debug("Failed reading %s", index_path)
            return
        self._asset_scripts = tuple(_SCRIPT_SRC_RE.findall(text))
        logger.debug("Asset manifest: %d scripts", len(self._asset_scripts))

    # ------------------------------------------------------------------
    # Outbound — main thread → browser
    # ------------------------------------------------------------------

    def _browser_wait_hint(self) -> str:
        """Human hint for TimeoutError when no tab is attached."""
        session = self._bound_session or self._session_label or "default"
        try:
            url = self.page_endpoints(session=session).standalone_url
        except RuntimeError:  # endpoints need a bound port
            url = self.connection_url(session=session)
        return (
            f"Viewer tab is not connected (closed or never opened). "
            f"Re-open: {url}"
        )

    def _wait_until_browser_connected(self) -> None:
        """Block until a browser is attached, with finite retries by default.

        Closing the tab clears the connection flag — that is normal. The next
        RPC call waits ``handshake_retries`` × ``handshake_timeout`` then
        raises :class:`TimeoutError`. Pass ``handshake_timeout=None`` for the
        old infinite wait (interactive notebooks only).
        """
        if self._connected_event.is_set():
            return
        if self._browser is not None:
            self._wait_for_headless_page()
            return

        timeout = self._handshake_timeout
        if timeout is None:
            # Explicit infinite wait — documented opt-in only.
            self._connected_event.wait()
            return

        retries = self._handshake_retries
        for attempt in range(1, retries + 1):
            if self._connected_event.wait(timeout=timeout):
                return
            logger.info(
                "No browser after attempt %d/%d (%.3gs each)",
                attempt,
                retries,
                timeout,
            )

        if self._headless is None:
            logger.info("No page connected; starting a headless browser")
            self._launch_headless_browser()
            self._wait_for_headless_page()
            return

        total = timeout * retries
        raise TimeoutError(
            f"No browser connected after {retries} attempt(s) "
            f"({timeout:g}s each, {total:g}s total). "
            f"{self._browser_wait_hint()}"
        )

    def _launch_headless_browser(self) -> None:
        """Open the standalone page in headless Chromium (once).

        Raises:
            HeadlessBrowserUnavailable: Playwright or Chromium is missing;
                the message names the install commands.
        """
        if self._browser is not None:
            return
        from ..headless import HeadlessBrowser

        width, height = self._viewport
        browser = HeadlessBrowser(width=width, height=height)
        browser.open(self.page_endpoints(session=self._session_label).standalone_url)
        self._browser = browser

    def _wait_for_headless_page(self) -> None:
        """Wait for the headless page to finish the hello handshake.

        Polls so a browser that dies while loading is reported as itself,
        not as a timeout.
        """
        browser = self._browser
        assert browser is not None
        waited = 0.0
        step = 0.25
        while waited < HEADLESS_CONNECT_TIMEOUT_S:
            if self._connected_event.wait(timeout=step):
                return
            browser.check()
            waited += step
        recent = "\n  ".join(browser.console[-10:]) or "(no console output)"
        raise TimeoutError(
            f"Headless page did not connect within {HEADLESS_CONNECT_TIMEOUT_S:g}s. "
            f"Last page console lines:\n  {recent}"
        )

    def send_request(
        self,
        method: str,
        params: dict[str, Any],
        *,
        buffers: list[Any] | None = None,
        wait_for_response: bool = False,
        timeout: float = 10.0,
        _on_response: Callable[[dict[str, Any]], None] | None = None,
    ) -> dict[str, Any] | None:
        self._wait_until_browser_connected()

        ws, loop = self._ws, self._loop
        if ws is None or loop is None:
            raise RuntimeError(
                "WebSocket transport is not connected. "
                f"{self._browser_wait_hint()}"
            )

        request_id, message = self._encode_request(method, params, buffers)
        # Register before scheduling the send: a fast reply can beat future.result().
        response_queue: Queue[dict[str, Any] | _Closed] | None = None
        with self._response_lock:
            if self._ws is not ws:
                raise ConnectionError(
                    f"Frontend disconnected before sending '{method}'"
                )
            if wait_for_response:
                response_queue = Queue(maxsize=1)
                self._responses[request_id] = response_queue
            else:
                self._remember_request(request_id, method)
                if _on_response is not None:
                    self._completions[request_id] = _on_response

        try:
            future = asyncio.run_coroutine_threadsafe(ws.send(message), loop)
            future.result(timeout=timeout)
            if response_queue is None:
                return None
            response = response_queue.get(timeout=timeout)
        except Empty:
            with self._response_lock:
                if self._responses.pop(request_id, None) is not None:
                    self._remember_request(request_id, method, timed_out=True)
                    raise TimeoutError(
                        f"No response from frontend for '{method}' after {timeout}s"
                    ) from None
                # A reply or disconnect won the lock as the wait expired.
                response = response_queue.get_nowait()
        except BaseException as exc:
            with self._response_lock:
                self._completions.pop(request_id, None)
                pending = (
                    self._responses.pop(request_id, None)
                    if wait_for_response
                    else self._reply_history.pop(request_id, None)
                )
                if isinstance(exc, TimeoutError) and pending is not None:
                    self._remember_request(request_id, method, timed_out=True)
            raise

        if isinstance(response, _Closed):
            raise ConnectionError(
                f"Frontend connection closed while waiting for '{method}': {response.reason}"
            )
        return response

    def _encode_request(
        self, method: str, params: dict[str, Any], buffers: list[Any] | None
    ) -> tuple[int, str | bytes]:
        """Number a JSON-RPC request and encode it as one WebSocket message.

        Params arrive already wire-encoded: dense columns are buffer
        references into ``buffers``. Re-encoding here is what used to give the
        same Frame two different dtypes depending on which path built it.
        """
        with self._response_lock:
            self._request_counter += 1
            request_id = self._request_counter
        request = asdict(JsonRPCRequest(jsonrpc="2.0", method=method, params=params, id=request_id))
        payload_buffers = list(buffers or [])
        if payload_buffers:
            return request_id, encode_binary_frame(request, payload_buffers)
        return request_id, json.dumps(request)

    def _remember_request(
        self, request_id: int, method: str, *, timed_out: bool = False
    ) -> None:
        """Track a reply without a waiter, under _response_lock."""
        self._reply_history[request_id] = (method, timed_out)
        if len(self._reply_history) > _MAX_REPLY_HISTORY:
            forgotten, _ = self._reply_history.popitem(last=False)
            self._completions.pop(forgotten, None)

    def _fail_pending(self, reason: str) -> None:
        """Wake every request still waiting for a reply: none will come."""
        with self._response_lock:
            self._reply_history.clear()
            self._completions.clear()
            for queue in self._responses.values():
                queue.put_nowait(_Closed(reason))
            self._responses.clear()

    # ------------------------------------------------------------------
    # Inbound — browser → main thread
    # ------------------------------------------------------------------

    def _dispatch_inbound(self, message: Any) -> None:
        if isinstance(message, bytes):
            try:
                json_payload, buffers = decode_binary_frame(message)
            except (struct.error, ValueError) as exc:
                logger.warning("Failed to decode binary frame: %s", exc)
                return
        elif isinstance(message, str):
            try:
                json_payload = json.loads(message)
            except json.JSONDecodeError as exc:
                logger.debug("Ignoring non-JSON text message: %s", exc)
                return
            buffers = []
        else:
            logger.debug("Ignoring unexpected WS message type: %s", type(message))
            return

        if not isinstance(json_payload, dict):
            logger.debug("Ignoring non-object JSON payload")
            return

        # JSON-RPC notification: has method, no id.
        if "method" in json_payload and "id" not in json_payload:
            self._dispatch_notification(json_payload, buffers)
            return

        # The frontend's request: has method and id.
        if "method" in json_payload:
            self._dispatch_request(json_payload, buffers)
            return

        # Otherwise treat as response.
        self._dispatch_response(json_payload, buffers)

    def handle(self, method: str, handler: RequestHandler) -> None:
        """Answer the frontend's *method* requests with *handler*.

        *handler* takes the raw ``params`` and binary buffers and returns
        ``(result, buffers)``; an exception it raises becomes the JSON-RPC
        error the frontend sees. Requests run one at a time on a worker
        thread.
        """
        self._handlers[method] = handler

    def _dispatch_request(self, payload: dict[str, Any], buffers: list[Any]) -> None:
        request_id = payload.get("id")
        method = payload.get("method")
        handler = self._handlers.get(method) if isinstance(method, str) else None
        if handler is None:
            self._send_reply(
                {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "error": {
                        "code": -32601,
                        "message": f"the controller does not serve '{method}'",
                    },
                },
                [],
            )
            return
        params = payload.get("params")
        params = params if isinstance(params, dict) else {}

        def run() -> None:
            try:
                result, reply_buffers = handler(params, buffers)
                reply: dict[str, Any] = {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": result,
                }
            except Exception as exc:
                logger.exception("Request '%s' from the frontend failed", method)
                reply = {
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "error": {
                        "code": -32000,
                        "message": f"{type(exc).__name__}: {exc}",
                    },
                }
                reply_buffers = []
            self._send_reply(reply, reply_buffers)

        if self._request_pool is None:
            self._request_pool = ThreadPoolExecutor(
                max_workers=1, thread_name_prefix="molvis-requests"
            )
        self._request_pool.submit(run)

    def _send_reply(self, reply: dict[str, Any], buffers: list[Any]) -> None:
        ws, loop = self._ws, self._loop
        if ws is None or loop is None:
            logger.warning(
                "Dropping reply %s: the frontend disconnected", reply.get("id")
            )
            return
        message: bytes | str = (
            encode_binary_frame(reply, buffers) if buffers else json.dumps(reply)
        )
        asyncio.run_coroutine_threadsafe(ws.send(message), loop)

    def _dispatch_notification(
        self, payload: dict[str, Any], buffers: list[Any]
    ) -> None:
        bus = self._event_bus
        if bus is None:
            return
        method = payload.get("method")
        if not isinstance(method, str):
            return
        raw_params = payload.get("params") or {}
        try:
            params = resolve_buffers(raw_params, buffers)
        except WireError as exc:
            logger.warning("Failed to decode notification '%s': %s", method, exc)
            return
        try:
            bus.dispatch(method, params if isinstance(params, dict) else {})
        except Exception:
            logger.exception("Event bus raised while dispatching '%s'", method)

    def _dispatch_response(self, payload: dict[str, Any], buffers: list[Any]) -> None:
        try:
            # Resolve buffer references using each column's declared dtype, so
            # callers see plain arrays and never have to carry the buffer list.
            decoded = resolve_buffers(payload, buffers)
        except WireError as exc:
            logger.warning("Failed to decode response: %s", exc)
            return
        if not isinstance(decoded, dict):
            return
        request_id = decoded.get("id")
        if request_id is None:
            logger.debug("Dropping response without request id")
            return
        # Accept numeric strings, but never match true or 1.5 to request 1.
        if isinstance(request_id, str):
            try:
                request_id = int(request_id)
            except ValueError:
                pass
        if type(request_id) not in (int, float):
            logger.debug("Ignoring response for unknown request id %s", request_id)
            return
        with self._response_lock:
            queue = self._responses.pop(request_id, None)
            if queue is not None:
                queue.put_nowait(decoded)
                return
            entry = self._reply_history.pop(request_id, None)
            complete = self._completions.pop(request_id, None)

        if complete is not None:
            try:
                complete(decoded)
            except Exception:
                logger.exception("Failed to process reply to request %s", request_id)
        if entry is None:
            logger.debug("Ignoring response for unknown request id %s", request_id)
            return
        method, timed_out = entry
        if timed_out:
            logger.debug(
                "Late response for request id %s ('%s' timed out)", request_id, method
            )
            return
        error = decoded.get("error")
        if not isinstance(error, dict):
            return
        code = error.get("code", -32603)
        message = error.get("message", "Unknown frontend error")
        logger.warning("RPC error on '%s': [%s] %s", method, code, message)
        if self._event_bus is not None:
            self._event_bus.dispatch(
                "command_failed", {"method": method, "code": code, "message": message}
            )

    # ------------------------------------------------------------------
    # asyncio event loop in background thread
    # ------------------------------------------------------------------

    def _run_loop(self) -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        self._loop = loop
        try:
            loop.run_until_complete(self._start_server())
            loop.run_forever()
        except Exception:  # pragma: no cover — defensive
            logger.exception("MolVis transport event loop crashed")
        finally:
            loop.run_until_complete(loop.shutdown_asyncgens())
            loop.close()

    async def _start_server(self) -> None:
        try:
            import websockets
            from websockets.asyncio.server import serve
        except ImportError as exc:  # pragma: no cover — install-time guard
            raise ImportError(
                "The 'websockets' package is required. "
                "Install with: pip install 'websockets>=15.0'"
            ) from exc

        async def handler(ws: Any) -> None:
            if self._connected_event.is_set():
                await ws.close(1013, "session already bound")
                return

            # Reset the disconnect event so a re-connect (e.g. React
            # StrictMode's dev double-mount) does not leave stale state
            # that would trip the next wait_for_disconnection().
            self._disconnected_event.clear()
            self._ws = ws
            try:
                await self._handshake(ws)
                if self._connect_request is not None:
                    method, params, buffers = self._connect_request()
                    request_id, message = self._encode_request(method, params, buffers)
                    with self._response_lock:
                        self._remember_request(request_id, method)
                        if self._on_connect_reply is not None:
                            self._completions[request_id] = self._on_connect_reply
                    await ws.send(message)
                self._connected_event.set()
                async for message in ws:
                    self._dispatch_inbound(message)
            except websockets.exceptions.ConnectionClosed:
                logger.warning("Frontend connection closed: %s", _close_reason(ws))
            except _HandshakeError as err:
                logger.warning("Rejecting WS connection: %s", err)
                try:
                    await ws.close(err.code, err.reason)
                except Exception:
                    logger.debug("Could not close the rejected WebSocket", exc_info=True)
            finally:
                self._ws = None
                self._connected_event.clear()
                self._fail_pending(_close_reason(ws))
                self._disconnected_event.set()

        async def process_request(connection: Any, request: Any) -> Any:
            from websockets.datastructures import Headers
            from websockets.http11 import Response

            path = request.path.split("?", 1)[0]
            if path == "/ws":
                return None
            if self._page_base_url is not None or not self._serve_page:
                return Response(404, "Not Found", Headers())
            return self._serve_static(path, Response)

        ws_server = await serve(
            handler,
            self._host,
            self._port,
            process_request=process_request,
            max_size=MAX_MESSAGE_BYTES,
        )
        self._ws_server = ws_server
        for sock in ws_server.sockets:
            self._bound_port = sock.getsockname()[1]
            break
        self._ready_event.set()

    async def _handshake(self, ws: Any) -> None:
        """Wait for the client hello, validate the token, respond ready."""
        try:
            if self._handshake_timeout is None:
                raw = await ws.recv()
            else:
                raw = await asyncio.wait_for(ws.recv(), timeout=self._handshake_timeout)
        except TimeoutError as exc:
            raise _HandshakeError(1008, "handshake timeout") from exc
        if not isinstance(raw, str):
            raise _HandshakeError(1003, "expected text hello frame")
        try:
            hello = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise _HandshakeError(1003, "malformed hello") from exc
        if not isinstance(hello, dict) or hello.get("type") != "hello":
            raise _HandshakeError(1008, "first message must be hello")
        token = str(hello.get("token") or "")
        if not secrets.compare_digest(token, self._token):
            raise _HandshakeError(1008, "auth")
        self._bound_session = str(hello.get("session") or "default")
        await ws.send(json.dumps({"type": "ready"}))

    # ------------------------------------------------------------------
    # Static file serving (only when page_base_url is None)
    # ------------------------------------------------------------------

    def _serve_static(self, path: str, response_cls: type) -> Any:
        if path == "/" or path == "":
            path = "/index.html"

        try:
            requested = (self._dist / path.lstrip("/")).resolve()
            if not requested.is_relative_to(self._dist.resolve()):
                return response_cls(403, "Forbidden", _cors_headers())
        except (ValueError, OSError):
            return response_cls(400, "Bad Request", _cors_headers())

        if not requested.is_file():
            index = self._dist / "index.html"
            if index.is_file():
                requested = index
            else:
                return response_cls(404, "Not Found", _cors_headers())

        content_type, _ = mimetypes.guess_type(str(requested))
        if content_type is None:
            content_type = "application/octet-stream"
        try:
            body = requested.read_bytes()
        except OSError:
            return response_cls(500, "Internal Server Error", _cors_headers())

        headers = _cors_headers(
            {
                "Content-Type": content_type,
                "Content-Length": str(len(body)),
                "Cache-Control": "no-cache",
            }
        )
        return response_cls(200, "OK", headers, body)


def _close_reason(ws: Any) -> str:
    """The close frame as ``code (reason)``, whichever side sent it."""
    code = ws.close_code
    if code is None:
        return "connection lost without a close frame"
    return f"{code} ({ws.close_reason or 'no reason'})"


@dataclass(frozen=True)
class _Closed:
    """Put in a pending request's queue when the connection ends first."""

    reason: str


class _HandshakeError(Exception):
    """Raised inside the WS handler when the hello frame is invalid."""

    def __init__(self, code: int, reason: str) -> None:
        super().__init__(reason)
        self.code = code
        self.reason = reason
