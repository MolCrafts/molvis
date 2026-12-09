"""A headless Chromium that loads a MolVis page so nothing needs a display.

Every MolVis render happens in a real browser: the stage is WebGL, the sketch
is a 2D canvas. On a machine with no display — a coding agent's terminal, CI,
an HPC login node — there is nobody to open the page, so a command would wait
for a browser that never comes. :class:`HeadlessBrowser` is that browser: it
launches Chromium without a window, points it at the page URL the transport
serves, and keeps the page open until :meth:`close`. The page then dials back
over the WebSocket like any tab, and every RPC — including
``snapshot.take`` and the sketch exports — works unchanged.

Playwright drives the browser. It is an optional dependency::

    pip install 'molcrafts-molvis[headless]'
    python -m playwright install chromium

``MOLVIS_CHROMIUM`` names a Chromium/Chrome executable to use instead of the
one Playwright downloads (a site-installed browser on a cluster, say).

WebGL uses the GPU when there is one and needs none when there is not:
Chromium starts in the full browser's headless mode, which can reach the GPU,
and falls back to SwiftShader, its software rasterizer, on a node without
one. :attr:`HeadlessBrowser.renderer` names the renderer the page got.
``gpu=True`` (or ``MOLVIS_HEADLESS_GPU=1``) refuses a software renderer;
``gpu=False`` (``MOLVIS_HEADLESS_GPU=0``) always renders on SwiftShader.

Threading
---------

Playwright's sync API is bound to the thread that started it, and refuses to
run on a thread that already has an asyncio loop (a notebook kernel's main
thread does). The browser therefore lives on its own daemon thread, which
launches it, loads the page, and then blocks until :meth:`close` asks it to
shut down. Nothing else calls into Playwright, so no cross-thread hand-off is
ever needed.
"""

from __future__ import annotations

import atexit
import logging
import os
import threading
from typing import Any, Literal

logger = logging.getLogger("molvis")

__all__ = ["HeadlessBrowser", "HeadlessBrowserUnavailable"]

#: Shown whenever Playwright or its browser is missing.
INSTALL_HINT = (
    "Headless rendering needs Playwright and a Chromium build:\n"
    "    pip install 'molcrafts-molvis[headless]'\n"
    "    python -m playwright install chromium\n"
    "or set MOLVIS_CHROMIUM to an installed Chrome/Chromium executable."
)

#: Chromium flags for WebGL on the GPU when one is usable. SwiftShader stays
#: allowed (recent builds only fall back to it when
#: ``--enable-unsafe-swiftshader`` is passed), so a node without a GPU still
#: renders.
GPU_ARGS = (
    "--enable-gpu",
    "--ignore-gpu-blocklist",
    "--enable-unsafe-swiftshader",
)

#: Chromium flags that render WebGL on SwiftShader, Chromium's software GL.
SOFTWARE_GL_ARGS = (
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
)

#: Renderer strings of software rasterizers, never a GPU.
SOFTWARE_RENDERERS = ("swiftshader", "llvmpipe", "softpipe", "software", "basic render")

#: Reads the page's WebGL renderer, unmasked where the browser allows it.
RENDERER_PROBE = """() => {
  const gl = document.createElement("canvas").getContext("webgl2")
    ?? document.createElement("canvas").getContext("webgl");
  if (!gl) return null;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
}"""

#: ``gpu`` modes: use one when there is one, require one, or never use one.
GpuMode = Literal["auto"] | bool

#: Seconds allowed for Chromium to launch and start loading the page.
LAUNCH_TIMEOUT_S = 60.0


class HeadlessBrowserUnavailable(RuntimeError):
    """Playwright or its Chromium build is missing, or Chromium failed to start."""


class HeadlessBrowser:
    """One headless Chromium page, alive from :meth:`open` until :meth:`close`.

    Parameters
    ----------
    width, height
        Page viewport in CSS pixels. A stage snapshot is canvas-sized, so this
        is the size of the PNG a canvas-only page produces.
    executable
        Chromium/Chrome executable. Defaults to ``MOLVIS_CHROMIUM``, then to
        the browser Playwright installed.
    gpu
        ``"auto"`` renders on the GPU when there is one and on SwiftShader
        otherwise; ``True`` fails when the page gets no GPU; ``False`` always
        renders on SwiftShader. Defaults to ``MOLVIS_HEADLESS_GPU`` (``auto``,
        ``1`` or ``0``), then ``"auto"``.
    """

    def __init__(
        self,
        *,
        width: int = 1200,
        height: int = 800,
        executable: str | None = None,
        gpu: GpuMode | None = None,
    ) -> None:
        if width <= 0 or height <= 0:
            raise ValueError(f"viewport must be positive, got {width}x{height}")
        self.width = width
        self.height = height
        self.executable = executable or os.environ.get("MOLVIS_CHROMIUM") or None
        self.gpu: GpuMode = _gpu_from_env() if gpu is None else gpu
        #: The page's WebGL renderer once open; ``None`` when unreadable.
        self.renderer: str | None = None
        self._thread: threading.Thread | None = None
        self._loaded = threading.Event()
        self._stop = threading.Event()
        self._error: BaseException | None = None
        self.console: list[str] = []

    @property
    def uses_gpu(self) -> bool:
        """Whether the page renders on a GPU rather than a software rasterizer."""
        renderer = (self.renderer or "").lower()
        return bool(renderer) and not any(name in renderer for name in SOFTWARE_RENDERERS)

    @property
    def is_open(self) -> bool:
        """Whether the browser thread is running and the page has loaded."""
        return (
            self._thread is not None
            and self._thread.is_alive()
            and self._loaded.is_set()
            and self._error is None
        )

    def open(self, url: str, *, timeout: float = LAUNCH_TIMEOUT_S) -> None:
        """Launch Chromium and start loading *url*. Returns once navigation began.

        Raises
        ------
        HeadlessBrowserUnavailable
            Playwright is not installed, its browser is missing, or Chromium
            could not start within *timeout* seconds.
        RuntimeError
            The browser is already open.
        """
        if self._thread is not None:
            raise RuntimeError("HeadlessBrowser.open called twice")
        sync_playwright = self._import_playwright()
        self._thread = threading.Thread(
            target=self._run,
            args=(sync_playwright, url),
            name="molvis-headless-browser",
            daemon=True,
        )
        self._thread.start()
        # A daemon thread dies mid-call at interpreter exit; close first so
        # Chromium and Playwright's driver are torn down, not orphaned.
        atexit.register(self.close)
        if not self._loaded.wait(timeout):
            self._stop.set()
            raise HeadlessBrowserUnavailable(
                f"headless Chromium did not load the page within {timeout:g}s"
            )
        if self._error is not None:
            raise HeadlessBrowserUnavailable(self._describe(self._error)) from self._error
        logger.info("MolVis headless browser opened %s", url)

    def check(self) -> None:
        """Raise when the browser thread failed after :meth:`open` returned."""
        if self._error is not None:
            raise HeadlessBrowserUnavailable(self._describe(self._error)) from self._error

    def close(self, timeout: float = 10.0) -> None:
        """Close the page and Chromium, and join the browser thread."""
        atexit.unregister(self.close)
        self._stop.set()
        thread = self._thread
        if thread is not None and thread is not threading.current_thread():
            thread.join(timeout)
        self._thread = None

    @staticmethod
    def _import_playwright() -> Any:
        try:
            from playwright.sync_api import sync_playwright
        except ImportError as exc:
            raise HeadlessBrowserUnavailable(
                f"Playwright is not installed.\n{INSTALL_HINT}"
            ) from exc
        return sync_playwright

    def _run(self, sync_playwright: Any, url: str) -> None:
        """Browser thread body: launch, load, park until close, tear down."""
        try:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(**self._launch_options())
                try:
                    page = browser.new_page(
                        viewport={"width": self.width, "height": self.height},
                        device_scale_factor=1,
                    )
                    page.on("console", self._record_console)
                    page.on("pageerror", self._record_page_error)
                    page.goto(url, wait_until="domcontentloaded")
                    self.renderer = page.evaluate(RENDERER_PROBE)
                    if self.gpu is True and not self.uses_gpu:
                        raise HeadlessBrowserUnavailable(
                            "headless Chromium found no GPU (WebGL renderer: "
                            f"{self.renderer}); pass gpu='auto' or set "
                            "MOLVIS_HEADLESS_GPU=auto to fall back to SwiftShader"
                        )
                    logger.info("MolVis headless page renders on %s", self.renderer)
                    self._loaded.set()
                    # Park on Playwright's own clock so its event loop keeps
                    # servicing the page while we wait for close().
                    while not self._stop.is_set():
                        page.wait_for_timeout(100)
                finally:
                    browser.close()
        except BaseException as exc:  # reported to the caller via open()/check()
            self._error = exc
            logger.debug("Headless browser thread failed", exc_info=True)
        finally:
            self._loaded.set()

    def _launch_options(self) -> dict[str, Any]:
        software = self.gpu is False
        options: dict[str, Any] = {
            "headless": True,
            "args": list(SOFTWARE_GL_ARGS if software else GPU_ARGS),
            "executable_path": self.executable,
        }
        # The full browser's headless mode reaches the GPU; Playwright's
        # default headless shell never does. An explicit executable is
        # launched as it is.
        if not software and self.executable is None:
            options["channel"] = "chromium"
        return options

    def _record_console(self, message: Any) -> None:
        line = f"{message.type}: {message.text}"
        self.console.append(line)
        logger.debug("headless page console %s", line)

    def _record_page_error(self, error: Any) -> None:
        line = f"pageerror: {error}"
        self.console.append(line)
        logger.warning("headless page error: %s", error)

    @staticmethod
    def _describe(error: BaseException) -> str:
        if isinstance(error, HeadlessBrowserUnavailable):
            return str(error)
        text = str(error).strip() or type(error).__name__
        if "Executable doesn't exist" in text or "playwright install" in text:
            return f"Chromium for Playwright is not installed.\n{INSTALL_HINT}"
        return f"headless Chromium failed: {text}\n{INSTALL_HINT}"


def _gpu_from_env() -> GpuMode:
    value = os.environ.get("MOLVIS_HEADLESS_GPU", "auto").strip().lower()
    modes: dict[str, GpuMode] = {"auto": "auto", "": "auto", "1": True, "0": False}
    if value not in modes:
        raise ValueError(f"MOLVIS_HEADLESS_GPU must be auto, 1 or 0, got {value!r}")
    return modes[value]
