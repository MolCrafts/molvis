"""Unit tests for molvis.demo step runner and %%mv.demo magic stripping."""

from __future__ import annotations

import asyncio
import importlib

import pytest
from molvis import interrupt


def _load_demo():
    """Import molvis.demo. See the note in test_control.import_control_module —
    the old by-path loader installed a fake `molvis` into sys.modules and broke
    every module imported after it."""
    return importlib.import_module("molvis.demo")


demo_mod = _load_demo()
run_demo = demo_mod.run_demo
strip_demo_magic = demo_mod.strip_demo_magic
demo_cell_transform = demo_mod.demo_cell_transform


def test_strip_demo_magic_absent():
    body, delay = strip_demo_magic("print(1)\n")
    assert delay is None
    assert body == "print(1)\n"


def test_strip_demo_magic_default_delay():
    body, delay = strip_demo_magic("%%mv.demo\nx = 1\n")
    assert delay == 0.2
    assert body == "x = 1\n"


def test_strip_demo_magic_delay_kw():
    body, delay = strip_demo_magic("%%mv.demo delay=0.5\nprint(1)\n")
    assert delay == 0.5
    assert "print(1)" in body


def test_strip_demo_magic_rejects_unclear_option():
    import pytest

    with pytest.raises(ValueError, match="delay"):
        strip_demo_magic("%%mv.demo rate=3\ny = 2\n")


@pytest.mark.parametrize("value", ["abc", "-1", "nan", "inf", ""])
def test_invalid_delay_quotes_the_magic_line(value):
    magic = f"%%mv.demo delay={value}"
    with pytest.raises(ValueError) as exc:
        demo_cell_transform([magic + "\n", "pass\n"])
    assert repr(magic) in str(exc.value)


@pytest.mark.parametrize("delay", [-1, float("nan"), float("inf")])
def test_run_demo_rejects_invalid_delay_before_execution(delay):
    ns = {}
    with pytest.raises(ValueError, match="delay"):
        asyncio.run(run_demo("started = True", ns, delay=delay))
    assert "started" not in ns


def test_demo_helpers_produce_plain_python_results():
    source = """
def expand(counts):
    atoms = []
    for symbol, count in counts:
        while count:
            atoms.append(symbol)
            count -= 1
    return atoms

class Water:
    atoms = []
    for symbol in expand([("H", 2), ("O", 1)]):
        atoms.append(symbol)

    def heavy_atoms(self, copies):
        while copies:
            copies -= 1
            for symbol in self.atoms:
                if symbol == "H":
                    continue
                yield symbol

indices = lambda atoms: [f"{symbol}{i}" for i, symbol in enumerate(atoms)]
result = indices(Water().heavy_atoms(2))
"""
    ns = {}
    asyncio.run(run_demo(source, ns, delay=0))
    assert ns["result"] == ["O0", "O1"]


def test_run_demo_executes_statements_in_order(monkeypatch):
    seen: list[int] = []

    async def _instant(_dt):
        return None

    monkeypatch.setattr(asyncio, "sleep", _instant)

    ns: dict = {"seen": seen}
    asyncio.run(
        run_demo(
            "seen.append(1)\nseen.append(2)\nseen.append(3)\n",
            ns,
            delay=0.1,
        )
    )
    assert seen == [1, 2, 3]


def test_run_demo_awaits_coroutines(monkeypatch):
    order: list[str] = []

    async def step():
        order.append("step")

    async def _instant(_dt):
        order.append("sleep")

    monkeypatch.setattr(asyncio, "sleep", _instant)

    ns = {"step": step, "order": order}
    asyncio.run(run_demo("await step()\norder.append('done')\n", ns, delay=0.01))
    assert order[0] == "step"
    assert order[-1] == "done"


def test_run_demo_paces_each_loop_iteration(monkeypatch):
    sleeps: list[float] = []

    async def _record(dt):
        sleeps.append(dt)

    monkeypatch.setattr(asyncio, "sleep", _record)
    ns = {"seen": []}
    asyncio.run(
        run_demo("for value in range(3):\n    seen.append(value)\n", ns, delay=0.25)
    )

    assert ns["seen"] == [0, 1, 2]
    # Three iterations, 0.25 s of pacing each.
    assert sum(sleeps) == pytest.approx(0.75)
    # Sliced, so Interrupt is noticed within ~50 ms — a single long sleep is
    # unresponsive under Pyodide (see `_interruptible_sleep`).
    assert max(sleeps) <= 0.05


def test_continue_paces_each_iteration_before_loop_else(monkeypatch):
    events = []

    async def record(_dt):
        events.append("pause")

    monkeypatch.setattr(asyncio, "sleep", record)
    source = """
for i in range(2):
    while i:
        i -= 1
        events.append("inner")
        continue
    else:
        events.append("outer")
    continue
else:
    events.append("done")
"""
    asyncio.run(run_demo(source, {"events": events}, delay=0.01))
    assert events == ["outer", "pause", "inner", "pause", "outer", "pause", "done"]


def test_awaited_helper_paces_async_for(monkeypatch):
    events = []

    async def values():
        for value in (1, 2):
            yield value

    async def record(_dt):
        events.append("pause")

    monkeypatch.setattr(asyncio, "sleep", record)
    source = """
async def display():
    async for value in values():
        events.append(value)
        if value == 1:
            continue
    else:
        events.append("done")
await display()
"""
    asyncio.run(run_demo(source, {"events": events, "values": values}, delay=0.01))
    assert events == ["pause", 1, "pause", 2, "pause", "done"]


def test_interrupt_stops_a_loop_that_always_continues():
    def request():
        asyncio.get_running_loop().call_soon(interrupt.request)

    ns = {"request": request, "seen": []}
    source = """
while len(seen) < 3:
    seen.append(1)
    request()
    continue
"""
    try:
        with pytest.raises(interrupt.InterruptRequested):
            asyncio.run(run_demo(source, ns, delay=0))
        assert ns["seen"] == [1]
    finally:
        interrupt.clear()


@pytest.mark.parametrize(
    "source",
    [
        "while True:\n    await cancel()\n    continue",
        "for i in range(2):\n    while i == 0:\n        await cancel()",
        """
async def show():
    async for i in values():
        await cancel()
await show()
""",
    ],
    ids=["while", "nested-for-while", "awaited-async-for"],
)
def test_cancelled_demo_does_not_wait_for_more_loop_delays(monkeypatch, source):
    sleeps = []
    real_sleep = asyncio.sleep

    async def record(dt):
        sleeps.append(dt)

    async def values():
        yield 1

    async def cancel():
        sleeps.clear()  # Ignore pauses between earlier statements.
        asyncio.current_task().cancel()
        await real_sleep(0)

    monkeypatch.setattr(asyncio, "sleep", record)
    ns = {"cancel": cancel, "values": values}
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(run_demo(source, ns, delay=0.01))
    assert sum(sleeps) == 0


def test_demo_cell_transform_rewrites_magic_to_awaited_call():
    out = demo_cell_transform(["%%mv.demo delay=0.5\n", "stage.set_style(s)\n"])

    assert len(out) == 1
    # Top-level await, not a cell magic: IPython's run_cell_magic never awaits.
    assert out[0].startswith("await ")
    assert "run_demo(" in out[0]
    assert "delay=0.5" in out[0]
    assert "stage.set_style(s)" in out[0]


def test_demo_cell_transform_leaves_ordinary_cells_untouched():
    lines = ["import molpy as mp\n", "print(mp)\n"]

    assert demo_cell_transform(lines) is lines


def test_demo_cell_transform_output_is_valid_python():
    import ast

    out = demo_cell_transform(["%%mv.demo\n", "for i in range(2):\n", "    print(i)\n"])

    # A body with a loop must survive quoting; compiling proves the rewrite is
    # not merely string-shaped. Top-level `await` needs the same flag the
    # notebook kernel uses.
    compile(out[0], "<cell>", "exec", ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
