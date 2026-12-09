"""Wire-format contract: dtypes come from molrs, never from the values."""

from __future__ import annotations

import json

import molpy as mp
import numpy as np
import pytest
from molpy.core import MetaValue, keys
from molvis.wire import (
    BUFFER_REF_MARKER,
    WireError,
    canonical_dtype,
    decode_box,
    decode_frame,
    encode_box,
    encode_frame,
)


def roundtrip(frame):
    payload, buffers = encode_frame(frame)
    return decode_frame(payload, [bytes(b) for b in buffers])


class TestCanonicalDtype:
    def test_reads_coordinates_as_float_from_the_molrs_registry(self):
        for key in keys.COORDS:
            assert canonical_dtype(key) == "f64"

    def test_reads_relation_endpoints_as_unsigned(self):
        # molrs 0.14 stores identity / relation endpoints as Idx = u64.
        for key in keys.ENDPOINTS:
            assert canonical_dtype(key) == "u64"

    def test_reads_labels_as_strings(self):
        assert canonical_dtype(keys.ELEMENT) == "string"
        # `type` is the force-field label; element is the IUPAC symbol.
        assert canonical_dtype(keys.TYPE) == "string"
        # symbol may be absent on older key tables; only assert when present.
        symbol = getattr(keys, "SYMBOL", None)
        if symbol is not None:
            assert canonical_dtype(symbol) == "string"

    def test_unregistered_field_has_no_canonical_dtype(self):
        # Matches molrs: a field not in the registry takes the dtype of its
        # first write rather than being coerced.
        assert canonical_dtype("my_custom_descriptor") is None

    def test_key_objects_look_up_the_same_as_strings(self):
        # molrs.core.keys.Key == str, but hashes differently; lookup must use the name.
        assert canonical_dtype(keys.X) == canonical_dtype("x") == "f64"
        assert canonical_dtype(keys.ATOMI) == canonical_dtype("atomi") == "u64"


class TestEncodeFrame:
    def test_integer_metadata_roundtrips_through_json_exactly(self):
        payload, buffers = encode_frame(
            {
                "blocks": {},
                "meta": {"step": 500, "count": 2**64 - 1, "offset": -(2**63)},
            }
        )
        assert payload["meta"]["count"] == {"dtype": "u64", "data": str(2**64 - 1)}
        restored = decode_frame(json.loads(json.dumps(payload)), buffers)
        assert restored.meta["step"] == 500
        assert restored.meta["count"] == 2**64 - 1
        assert restored.meta["offset"] == -(2**63)

    def test_refuses_integer_metadata_outside_native_range(self):
        for value in [-(2**63) - 1, 2**64]:
            with pytest.raises(WireError, match="meta.step"):
                encode_frame({"blocks": {}, "meta": {"step": value}})

    def test_rejects_malformed_or_out_of_range_integer_metadata(self):
        for value in [
            {"dtype": "i64", "data": str(2**63)},
            {"dtype": "u64", "data": str(2**64)},
            {"dtype": "u64", "data": "-1"},
            {"dtype": "i64", "data": "1.5"},
            {"dtype": "i64", "data": "0x10"},
            {"dtype": "i64", "data": 42},
            {"dtype": "other", "data": "42"},
        ]:
            with pytest.raises(WireError, match="meta.step"):
                decode_frame({"blocks": {}, "meta": {"step": value}})

    def test_whole_number_coordinates_stay_float(self):
        # The regression the wire format exists to kill: these used to be
        # sniffed as u32 in the browser and the atoms vanished.
        payload, _ = encode_frame(
            mp.Frame(blocks={"atoms": {"x": [0, 0, 0], "y": [0, 1, 2], "z": [0, 0, 0]}})
        )
        columns = payload["blocks"]["atoms"]["columns"]
        assert {columns[axis]["dtype"] for axis in ("x", "y", "z")} == {"f64"}

    def test_bond_endpoints_are_u64_whatever_numpy_they_arrived_as(self):
        # A raw mapping, not a Frame: molrs's Block rejects exotic integer
        # widths at construction, so this is the only way a caller can hand us
        # an int64/uint64 endpoint column.
        payload, _ = encode_frame(
            {
                "blocks": {
                    "bonds": {
                        "atomi": np.array([0, 1], dtype=np.int64),
                        "atomj": np.array([1, 2], dtype=np.uint64),
                        "atomk": [2, 3],
                    }
                }
            }
        )
        columns = payload["blocks"]["bonds"]["columns"]
        assert {column["dtype"] for column in columns.values()} == {"u64"}

    def test_emits_every_block_and_column(self):
        payload, _ = encode_frame(
            mp.Frame(
                blocks={
                    "atoms": {"x": [0.0], "charge": [-0.5], "mol_id": [3]},
                    "residues": {"res_name": ["ALA"]},
                }
            )
        )
        assert set(payload["blocks"]) == {"atoms", "residues"}
        assert set(payload["blocks"]["atoms"]["columns"]) == {"x", "charge", "mol_id"}

    def test_numeric_columns_become_buffer_references(self):
        payload, buffers = encode_frame(
            mp.Frame(blocks={"atoms": {"x": [1.0, 2.0], "element": ["C", "O"]}})
        )
        columns = payload["blocks"]["atoms"]["columns"]
        assert columns["x"]["data"][BUFFER_REF_MARKER] is True
        assert len(buffers) == 1
        # Strings have no TypedArray, so they ride inline.
        assert columns["element"]["data"] == ["C", "O"]

    def test_inline_mode_keeps_arrays_for_the_in_process_transport(self):
        payload, buffers = encode_frame(
            mp.Frame(blocks={"atoms": {"x": [1.0, 2.0]}}), inline=True
        )
        assert buffers == []
        data = payload["blocks"]["atoms"]["columns"]["x"]["data"]
        assert isinstance(data, np.ndarray)
        assert data.dtype == np.float64


class TestEncodeFrameRejectsLossyValues:
    def test_negative_endpoint_raises_instead_of_wrapping(self):
        # A raw mapping can still carry a negative before molrs sees it; the
        # wire cast must refuse rather than wrap into a huge u32. Constructing
        # a real Frame already rejects this at schema-adopt time.
        with pytest.raises(WireError, match=r"atomi.*u64"):
            encode_frame({"blocks": {"bonds": {"atomi": [-1], "atomj": [0]}}})

    def test_fractional_value_in_an_integer_field_raises(self):
        # `id` is uint in the Frame schema; a fractional value cannot cast.
        with pytest.raises(WireError, match="fractional|u64|uint"):
            encode_frame({"blocks": {"atoms": {"id": [1.5]}}})

    def test_out_of_range_integer_id_raises(self):
        # `id` is Idx = u64; a value that does not fit the carrier must raise.
        with pytest.raises(WireError, match=r"u64"):
            encode_frame({"blocks": {"atoms": {"id": [-1]}}})


class TestEncodeFrameNaming:
    def test_never_renames_a_column(self):
        # `symbol` and `element` are distinct fields in molrs keys.rs; the old
        # browser decoder collapsed one into the other.
        payload, _ = encode_frame(
            {"blocks": {"atoms": {"symbol": ["Fe1"], "element": ["Fe"]}}}
        )
        assert set(payload["blocks"]["atoms"]["columns"]) == {"symbol", "element"}

    def test_never_requires_a_column(self):
        # No x/y/z, no element — a caller may send whatever blocks it has.
        payload, _ = encode_frame({"blocks": {"atoms": {"charge": [0.1, 0.2]}}})
        assert set(payload["blocks"]["atoms"]["columns"]) == {"charge"}


class TestRoundTrip:
    def test_preserves_dtypes_and_values(self):
        frame = roundtrip(
            mp.Frame(
                blocks={
                    "atoms": {
                        "x": [0.0, 1.5],
                        "element": ["C", "O"],
                        "charge": [-0.5, 0.5],
                    },
                    "bonds": {"atomi": [0], "atomj": [1], "order": [2]},
                }
            )
        )
        assert frame["atoms"]["x"].dtype == np.float64
        assert frame["atoms"]["x"].tolist() == [0.0, 1.5]
        assert frame["atoms"]["element"].tolist() == ["C", "O"]
        assert frame["bonds"]["atomi"].dtype == np.uint64
        assert frame["bonds"]["order"].tolist() == [2.0]

    def test_preserves_a_custom_block_and_column(self):
        frame = roundtrip({"blocks": {"forces": {"fx": [1.0], "fy": [2.0]}}})
        assert set(frame["forces"].keys()) == {"fx", "fy"}

    def test_preserves_numeric_frame_metadata_without_stringifying(self):
        payload, buffers = encode_frame(
            {"blocks": {"atoms": {"x": [0.0]}}, "metadata": {"energy": -12.25}}
        )
        assert payload["meta"] == {"energy": -12.25}
        frame = decode_frame(payload, [bytes(b) for b in buffers])
        # molrs Frame exposes typed meta; older builds used .metadata.
        meta = getattr(frame, "meta", None) or getattr(frame, "metadata", {})
        energy = meta["energy"]
        if hasattr(energy, "value"):
            energy = energy.value
            if hasattr(energy, "value"):
                energy = energy.value
        assert float(energy) == pytest.approx(-12.25)

    def test_string_and_json_metadata_round_trip_tagged(self):
        # molrs-wasm stores both by JS type (setMeta: string → string,
        # array/object → json), so each comes back with the dtype it left with.
        payload, buffers = encode_frame(
            {
                "blocks": {"atoms": {"x": [0.0]}},
                "metadata": {"note": "run-42", "symops": ("x,y,z",)},
            }
        )
        assert payload["meta"] == {
            "note": {"dtype": "string", "data": "run-42"},
            "symops": {"dtype": "json", "data": ["x,y,z"]},
        }
        frame = decode_frame(payload, [bytes(b) for b in buffers])
        assert frame.meta["note"] == "run-42"
        assert list(frame.meta["symops"]) == ["x,y,z"]

    def test_a_crystal_read_from_cif_keeps_its_p1_statement(self, tmp_path):
        # The browser's Boundary step attaches to a frame stating P1.
        crystal = mp.builder.Lattice.rocksalt(5.64, "Na", "Cl").crystal((1, 1, 1))
        path = tmp_path / "salt.cif"
        mp.io.write_cif(path, crystal)
        payload, _ = encode_frame(mp.io.read_cif(path))
        assert payload["meta"]["symops"] == {"dtype": "json", "data": ["x,y,z"]}

    def test_metadata_the_wire_cannot_carry_is_left_out_with_a_warning(self):
        # A non-finite number, alone or in a document, and three booleans
        # (the page would store them as bool3): left out, the frame still sent.
        meta = {"nan": float("nan"), "doc": [float("nan")], "flags": [True, False, True], "ok": 1.5}
        with pytest.warns(UserWarning) as caught:
            payload, _ = encode_frame({"blocks": {}, "meta": meta})
        assert payload["meta"] == {"ok": 1.5}
        assert {str(w.message).split("'")[1] for w in caught} == {"nan", "doc", "flags"}

    def test_a_json_scalar_travels_as_that_scalar(self):
        # setMeta would store a JSON string as a string: send it as one, so it
        # returns with the dtype it was sent with.
        payload, _ = encode_frame(
            {"blocks": {}, "meta": {"label": MetaValue("json", "abc"), "n": MetaValue("json", 3)}}
        )
        assert payload["meta"]["label"] == {"dtype": "string", "data": "abc"}
        assert payload["meta"]["n"] == {"dtype": "i64", "data": "3"}

    def test_rejects_malformed_tagged_string_or_json_metadata(self):
        for value in ({"dtype": "string", "data": 3}, {"dtype": "json"}):
            with pytest.raises(WireError, match="meta.note"):
                decode_frame({"blocks": {}, "meta": {"note": value}})


class TestMolrsSchemaValidation:
    """Frame schema judgment is the molrs Validator's."""

    def test_bond_endpoint_out_of_range_uses_molrs_validator(self):
        # The report text comes from molrs Validator — we only wrap it.
        with pytest.raises(WireError, match=r"atomi|out of range"):
            encode_frame(
                mp.Frame(
                    blocks={
                        "atoms": {"x": [0.0]},
                        "bonds": {"atomi": [5], "atomj": [0]},
                    }
                )
            )

    def test_missing_required_bond_endpoints_uses_molrs_validator(self):
        with pytest.raises(WireError, match=r"required column|atomi"):
            encode_frame(mp.Frame(blocks={"bonds": {"order": [1.0]}}))


def triclinic_box() -> mp.Box:
    return mp.Box(
        mp.core.Cell.lengths_tilts(
            np.array([10.0, 20.0, 30.0]), np.array([1.0, 2.0, 3.0])
        )
    )


class TestBox:
    def test_round_trips_a_triclinic_cell(self):
        box = triclinic_box()
        restored = decode_box(encode_box(box))
        assert np.allclose(restored.matrix, box.matrix)
        assert np.allclose(restored.origin, box.origin)

    def test_h_is_the_row_major_flattening_of_the_lattice_matrix(self):
        # molrs documents Box.h as "lattice vectors as columns"; the wire
        # carries that matrix row-major, which is what molrs new Box() expects.
        box = triclinic_box()
        assert np.allclose(encode_box(box)["h"], box.matrix.reshape(-1, order="C"))

    def test_pbc_survives(self):
        box = mp.Box(
            mp.core.Cell.matrix(np.eye(3) * 10), pbc=np.asarray([True, False, True])
        )
        restored = decode_box(encode_box(box))
        assert np.asarray(restored.pbc).tolist() == [True, False, True]

    def test_frame_carries_its_own_box(self):
        frame = mp.Frame(blocks={"atoms": {"x": [0.0]}})
        frame.box = mp.Box(mp.core.Cell.lengths([10.0, 10.0, 10.0]))
        assert roundtrip(frame).box is not None


class TestDecodeRejectsBadPayloads:
    def test_unknown_dtype_tag(self):
        with pytest.raises(WireError, match="unknown dtype"):
            decode_frame(
                {"blocks": {"atoms": {"columns": {"x": {"dtype": "f32", "data": [0]}}}}}
            )

    def test_dangling_buffer_reference(self):
        with pytest.raises(WireError, match="out of range"):
            decode_frame(
                {
                    "blocks": {
                        "atoms": {
                            "columns": {
                                "x": {
                                    "dtype": "f64",
                                    "data": {BUFFER_REF_MARKER: True, "index": 7},
                                }
                            }
                        }
                    }
                }
            )

    def test_missing_blocks(self):
        with pytest.raises(WireError, match="blocks"):
            decode_frame({})


class TestColumnFidelity:
    @pytest.mark.parametrize("inline", [False, True])
    @pytest.mark.parametrize(
        "dtype",
        [
            "int8",
            "int16",
            "int32",
            "int64",
            "uint8",
            "uint16",
            "uint32",
            "uint64",
            "float64",
            "bool",
        ],
    )
    def test_preserves_storage_dtype_and_column_dimensions(self, dtype, inline):
        values = np.array([[1, 0, 1], [0, 1, 0]], dtype=dtype)
        source = mp.Frame(
            blocks={"custom": {"vectors": values, "rows": np.arange(2, dtype=np.int32)}}
        )
        payload, buffers = encode_frame(source, inline=inline)
        assert "shape" not in payload["blocks"]["custom"]
        assert payload["blocks"]["custom"]["columns"]["vectors"]["shape"] == [2, 3]
        restored = decode_frame(payload, buffers)
        actual = restored["custom"]["vectors"]
        assert actual.dtype == values.dtype
        np.testing.assert_array_equal(actual, values)

    def test_keeps_grid_shape_independent_of_column_shape(self):
        source = mp.Frame(
            blocks={"grid": {"vectors": np.arange(6, dtype=np.float64).reshape(2, 3)}}
        )
        source["grid"].set_shape([1, 2])
        restored = roundtrip(source)
        assert restored["grid"].structural_shape == [1, 2]
        assert restored["grid"]["vectors"].shape == (2, 3)

    @pytest.mark.parametrize(
        "values",
        [
            np.array([1 + 2j]),
            np.array([None], dtype=object),
            np.array([2**53 + 1], dtype=np.uint64),
        ],
    )
    def test_rejects_lossy_casts(self, values):
        with pytest.raises(WireError):
            encode_frame({"blocks": {"atoms": {"x": values}}})

    def test_rejects_non_string_wire_values(self):
        with pytest.raises(WireError):
            decode_frame(
                {
                    "blocks": {
                        "custom": {
                            "columns": {"label": {"dtype": "string", "data": [None]}}
                        }
                    }
                }
            )

    def test_rejects_bad_column_shape_with_path(self):
        with pytest.raises(WireError, match="custom.vector"):
            decode_frame(
                {
                    "blocks": {
                        "custom": {
                            "columns": {
                                "vector": {
                                    "dtype": "f64",
                                    "data": [1, 2, 3],
                                    "shape": [2, 2],
                                }
                            }
                        }
                    }
                }
            )

    @pytest.mark.parametrize("declaration", ["validity", "precision", "target"])
    def test_rejects_unrepresentable_column_declarations(self, declaration):
        values = np.array(
            [1, 2], dtype=np.uint64 if declaration == "target" else np.float64
        )
        source = mp.Frame(blocks={"custom": {"v": values}})
        block = source["custom"]
        if declaration == "validity":
            block.set_validity("v", [True, False])
        elif declaration == "precision":
            block.set_precision("v", 0.01)
        else:
            block.set_target("v", "atoms")
        with pytest.raises(WireError, match="custom.v"):
            encode_frame(source)

    def test_a_mask_without_holes_travels_dense(self):
        source = mp.Frame(blocks={"custom": {"v": np.array([1.0, 2.0])}})
        source["custom"].set_validity("v", [True, True])
        restored = roundtrip(source)
        assert restored["custom"]["v"].tolist() == [1.0, 2.0]

    def test_drop_leaves_out_columns_with_holes_and_names_them(self):
        source = mp.Frame(
            blocks={"custom": {"v": np.array([1.0, 2.0]), "w": np.array([3.0, 4.0])}}
        )
        source["custom"].set_validity("v", [True, False])
        with pytest.warns(UserWarning, match="custom.v"):
            payload, _ = encode_frame(source, holes="drop")
        assert set(payload["blocks"]["custom"]["columns"]) == {"w"}

    def test_strings_round_trip_without_coercion(self):
        original = mp.Frame(blocks={"custom": {"labels": ["α", "water"]}})
        restored = roundtrip(original)
        assert restored["custom"]["labels"].tolist() == ["α", "water"]

    def test_rejects_shapes_unsupported_by_molpy(self):
        # molpy cannot insert an N-D string array yet; fail with its path.
        with pytest.raises(WireError, match="custom.labels"):
            decode_frame(
                {
                    "blocks": {
                        "custom": {
                            "columns": {
                                "labels": {
                                    "dtype": "string",
                                    "data": ["a", "b", "c", "d"],
                                    "shape": [2, 2],
                                }
                            }
                        }
                    }
                }
            )

    def test_rejects_u32_identity_instead_of_promoting(self):
        with pytest.raises(WireError, match="atoms.id"):
            decode_frame(
                {
                    "blocks": {
                        "atoms": {
                            "columns": {
                                "id": {"dtype": "u32", "data": [1, 2]},
                            }
                        }
                    }
                }
            )

    @pytest.mark.parametrize(
        "dtype,data",
        [("u8", [-1]), ("i8", [128]), ("i32", [1.5]), ("f64", [2**53 + 1])],
    )
    def test_rejects_lossy_inline_decode(self, dtype, data):
        with pytest.raises(WireError):
            decode_frame(
                {
                    "blocks": {
                        "custom": {"columns": {"v": {"dtype": dtype, "data": data}}}
                    }
                }
            )

    def test_rejects_modern_identity_dtype_coercion(self):
        with pytest.raises(WireError, match="atoms.id.*changed dtype"):
            decode_frame(
                {
                    "blocks": {
                        "atoms": {
                            "columns": {
                                "id": {"dtype": "u32", "data": [1, 2], "shape": [2]}
                            }
                        }
                    }
                }
            )

    def test_rejects_empty_bool_that_browser_cannot_reconstruct(self):
        with pytest.raises(WireError, match="custom.enabled.*empty bool"):
            encode_frame(
                mp.Frame(blocks={"custom": {"enabled": np.array([], dtype=bool)}})
            )

    def test_rejects_masked_mapping_values_before_numpy_discards_mask(self):
        with pytest.raises(WireError, match="nullable"):
            encode_frame(
                {
                    "blocks": {
                        "custom": {"v": np.ma.array([1.0, 2.0], mask=[False, True])}
                    }
                }
            )
