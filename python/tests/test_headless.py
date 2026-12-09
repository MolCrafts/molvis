"""Unit tests for molvis.headless.HeadlessBrowser.

Playwright is replaced by a fake: nothing here launches a browser.
"""

from __future__ import annotations

import sys
import threading
from typing import Any

import pytest
from molvis.headless import (
    GPU_ARGS,
    SOFTWARE_GL_ARGS,
    HeadlessBrowser,
    HeadlessBrowserUnavailable,
)


class _Page:
    def __init__(self, record: dict[str, Any]) -> None:
        self.record = record

    def on(self, event: str, handler: Any) -> None:
        self.record.setdefault("events", []).append(event)

    def goto(self, url: str, wait_until: str) -> None:
        self.record["url"] = url
        self.record["wait_until"] = wait_until

    def wait_for_timeout(self, ms: float) -> None:
        threading.Event().wait(ms / 1000)

    def evaluate(self, script: str) -> Any:
        # The page's WebGL renderer string, as the probe reads it.
        assert "UNMASKED_RENDERER_WEBGL" in script
        return self.record.get("renderer", "ANGLE (Apple, ANGLE Metal Renderer: Apple M2)")


class _Browser:
    def __init__(self, record: dict[str, Any]) -> None:
        self.record = record

    def new_page(self, **kwargs: Any) -> _Page:
        self.record["page"] = kwargs
        return _Page(self.record)

    def close(self) -> None:
        self.record["closed"] = True


def _fake_playwright(record: dict[str, Any], launch_error: Exception | None = None) -> Any:
    class _Chromium:
        def launch(self, **kwargs: Any) -> _Browser:
            record["launch"] = kwargs
            if launch_error is not None:
                raise launch_error
            return _Browser(record)

    class _Playwright:
        chromium = _Chromium()

    class _Context:
        def __enter__(self) -> _Playwright:
            return _Playwright()

        def __exit__(self, *exc: object) -> None:
            record["stopped"] = True

    return lambda: _Context()


def _patch(monkeypatch: pytest.MonkeyPatch, factory: Any) -> None:
    monkeypatch.setattr(HeadlessBrowser, "_import_playwright", staticmethod(lambda: factory))


@pytest.fixture(autouse=True)
def _no_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("MOLVIS_CHROMIUM", raising=False)
    monkeypatch.delenv("MOLVIS_HEADLESS_GPU", raising=False)


def test_opens_the_page_on_the_gpu_and_closes(monkeypatch: pytest.MonkeyPatch) -> None:
    record: dict[str, Any] = {}
    _patch(monkeypatch, _fake_playwright(record))
    browser = HeadlessBrowser(width=640, height=480)
    browser.open("http://localhost:1/?ws_url=x")
    assert browser.is_open
    assert record["url"] == "http://localhost:1/?ws_url=x"
    assert record["page"]["viewport"] == {"width": 640, "height": 480}
    assert record["launch"]["headless"] is True
    assert record["launch"]["executable_path"] is None
    # The full browser's headless mode can reach the GPU; the headless
    # shell cannot. SwiftShader stays allowed as Chromium's own fallback.
    assert record["launch"]["channel"] == "chromium"
    assert record["launch"]["args"] == list(GPU_ARGS)
    assert "--use-angle=swiftshader" not in GPU_ARGS
    assert "--enable-unsafe-swiftshader" in GPU_ARGS
    assert browser.renderer == "ANGLE (Apple, ANGLE Metal Renderer: Apple M2)"
    assert browser.uses_gpu is True
    browser.close()
    assert record["closed"] is True
    assert record["stopped"] is True
    assert not browser.is_open


def test_molvis_chromium_names_the_executable(monkeypatch: pytest.MonkeyPatch) -> None:
    record: dict[str, Any] = {}
    _patch(monkeypatch, _fake_playwright(record))
    monkeypatch.setenv("MOLVIS_CHROMIUM", "/opt/chrome/chrome")
    browser = HeadlessBrowser()
    browser.open("http://localhost:1/")
    browser.close()
    assert record["launch"]["executable_path"] == "/opt/chrome/chrome"


def test_missing_playwright_names_the_install_command(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setitem(sys.modules, "playwright.sync_api", None)
    with pytest.raises(HeadlessBrowserUnavailable, match=r"molcrafts-molvis\[headless\]"):
        HeadlessBrowser().open("http://localhost:1/")


def test_missing_chromium_names_playwright_install(monkeypatch: pytest.MonkeyPatch) -> None:
    error = RuntimeError("BrowserType.launch: Executable doesn't exist at /x/chrome")
    _patch(monkeypatch, _fake_playwright({}, launch_error=error))
    with pytest.raises(HeadlessBrowserUnavailable, match="playwright install chromium"):
        HeadlessBrowser().open("http://localhost:1/")


def test_other_launch_failures_keep_their_message(monkeypatch: pytest.MonkeyPatch) -> None:
    _patch(monkeypatch, _fake_playwright({}, launch_error=RuntimeError("no libnss3")))
    with pytest.raises(HeadlessBrowserUnavailable, match="no libnss3"):
        HeadlessBrowser().open("http://localhost:1/")


def test_rejects_an_empty_viewport_and_a_second_open(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(ValueError, match="viewport"):
        HeadlessBrowser(width=0)
    _patch(monkeypatch, _fake_playwright({}))
    browser = HeadlessBrowser()
    browser.open("http://localhost:1/")
    try:
        with pytest.raises(RuntimeError, match="twice"):
            browser.open("http://localhost:1/")
    finally:
        browser.close()


@pytest.mark.parametrize(
    "renderer",
    [
        "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)",
        "llvmpipe (LLVM 15.0.7, 256 bits)",
        None,
    ],
)
def test_without_a_gpu_auto_falls_back_to_software(
    monkeypatch: pytest.MonkeyPatch, renderer: str | None
) -> None:
    record: dict[str, Any] = {"renderer": renderer}
    _patch(monkeypatch, _fake_playwright(record))
    browser = HeadlessBrowser()
    browser.open("http://localhost:1/")
    try:
        assert browser.renderer == renderer
        assert browser.uses_gpu is False
    finally:
        browser.close()


def test_gpu_true_refuses_a_software_renderer(monkeypatch: pytest.MonkeyPatch) -> None:
    record: dict[str, Any] = {"renderer": "llvmpipe (LLVM 15.0.7, 256 bits)"}
    _patch(monkeypatch, _fake_playwright(record))
    with pytest.raises(HeadlessBrowserUnavailable, match=r"no GPU.*llvmpipe"):
        HeadlessBrowser(gpu=True).open("http://localhost:1/")
    assert record["closed"] is True


def test_gpu_false_renders_on_swiftshader(monkeypatch: pytest.MonkeyPatch) -> None:
    record: dict[str, Any] = {}
    _patch(monkeypatch, _fake_playwright(record))
    browser = HeadlessBrowser(gpu=False)
    browser.open("http://localhost:1/")
    browser.close()
    assert record["launch"]["args"] == list(SOFTWARE_GL_ARGS)
    assert "--use-angle=swiftshader" in SOFTWARE_GL_ARGS
    assert record["launch"].get("channel") is None


@pytest.mark.parametrize(("value", "expected"), [("0", False), ("1", True), ("auto", "auto")])
def test_molvis_headless_gpu_picks_the_mode(
    monkeypatch: pytest.MonkeyPatch, value: str, expected: object
) -> None:
    monkeypatch.setenv("MOLVIS_HEADLESS_GPU", value)
    assert HeadlessBrowser().gpu == expected


def test_molvis_headless_gpu_rejects_other_values(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("MOLVIS_HEADLESS_GPU", "maybe")
    with pytest.raises(ValueError, match="MOLVIS_HEADLESS_GPU"):
        HeadlessBrowser()


def test_an_explicit_executable_is_launched_as_is(monkeypatch: pytest.MonkeyPatch) -> None:
    record: dict[str, Any] = {}
    _patch(monkeypatch, _fake_playwright(record))
    browser = HeadlessBrowser(executable="/opt/chrome/chrome")
    browser.open("http://localhost:1/")
    browser.close()
    assert record["launch"]["executable_path"] == "/opt/chrome/chrome"
    assert record["launch"].get("channel") is None
