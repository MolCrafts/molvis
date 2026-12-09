"""Drift gates for what both sides of the seam must agree on.

The command surface is not here: Python's bindings are generated from the
frontend registry (see ``molvis.commands.registry``). Each remaining gate was
a live divergence before the wire refactor:

* ``core/src/keys.ts`` transcribes ``molrs.core.keys``, which nothing checked.
* The wire dtype tags are written out in both languages.

These tests read the TypeScript sources directly, so they run offline with no
browser and no build step.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from molpy.core import keys as molrs_keys

REPO = Path(__file__).resolve().parents[2]
KEYS_TS = REPO / "core" / "src" / "keys.ts"
WIRE_TS = REPO / "stage" / "src" / "transport" / "rpc" / "wire.ts"

requires_ts = pytest.mark.skipif(
    not KEYS_TS.exists(), reason="TypeScript sources not present in this checkout"
)


def _ts_string_list(source: str, start: str, end: str) -> list[str]:
    """Read a TS array literal, resolving bare identifiers via the consts map.

    ``COORDS = [X, Y, Z]`` names constants rather than repeating the strings,
    so the values have to be looked up.
    """
    body = source.split(start, 1)[1].split(end, 1)[0]
    consts = _ts_consts(source)
    items: list[str] = []
    for token in re.findall(r'"([^"]+)"|([A-Z_][A-Z0-9_]*)', body):
        literal, name = token
        if literal:
            items.append(literal)
        elif name in consts:
            items.append(consts[name])
    return items


def _ts_consts(source: str) -> dict[str, str]:
    return dict(re.findall(r'export const (\w+) = "([^"]+)";', source))


@requires_ts
class TestKeysParity:
    """``core/src/keys.ts`` mirrors ``molrs.core.keys``; nothing else may define it."""

    def test_scalar_keys_match_molrs(self):
        ts = _ts_consts(KEYS_TS.read_text(encoding="utf-8"))
        mismatches = {
            name: (value, getattr(molrs_keys, name))
            for name, value in ts.items()
            if hasattr(molrs_keys, name) and getattr(molrs_keys, name) != value
        }
        assert not mismatches, (
            f"core/src/keys.ts disagrees with molrs.core.keys: {mismatches}. "
            "molrs is the source of truth; fix the TypeScript mirror."
        )

    def test_endpoint_order_matches_molrs(self):
        endpoints = _ts_string_list(
            KEYS_TS.read_text(encoding="utf-8"), "export const ENDPOINTS = [", "] as const"
        )
        assert endpoints == list(molrs_keys.ENDPOINTS)

    def test_coordinate_order_matches_molrs(self):
        coords = _ts_string_list(
            KEYS_TS.read_text(encoding="utf-8"), "export const COORDS = [", "] as const"
        )
        assert coords == list(molrs_keys.COORDS)

    def test_every_mirrored_key_exists_in_molrs(self):
        ts = _ts_consts(KEYS_TS.read_text(encoding="utf-8"))
        # Block names are molvis's, not molrs's — see the note in keys.ts.
        block_names = {"ATOMS_BLOCK", "BONDS_BLOCK"}
        unknown = sorted(set(ts) - block_names - set(dir(molrs_keys)))
        assert not unknown, (
            f"core/src/keys.ts invents names molrs does not define: {unknown}"
        )


@requires_ts
class TestWireDtypeParity:
    def test_both_sides_agree_on_the_dtype_tags(self):
        from molvis.wire import _NUMPY_BY_DTYPE

        ts_source = WIRE_TS.read_text(encoding="utf-8")
        declaration = re.search(
            r"export type WireDType =([^;]+);", ts_source, re.DOTALL
        )
        assert declaration is not None, "failed to find WireDType in wire.ts"
        ts_dtypes = set(re.findall(r'"([^"]+)"', declaration.group(1)))

        python_dtypes = set(_NUMPY_BY_DTYPE) | {"string"}
        assert ts_dtypes == python_dtypes

    def test_buffer_marker_matches(self):
        from molvis.wire import BUFFER_REF_MARKER

        ts_marker = re.search(
            r'BUFFER_REF_MARKER = "([^"]+)"', WIRE_TS.read_text(encoding="utf-8")
        )
        assert ts_marker is not None
        assert BUFFER_REF_MARKER == ts_marker.group(1)
