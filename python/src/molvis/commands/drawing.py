"""Drawing and visualization commands for MolVis."""

from __future__ import annotations

import logging
import re
from collections.abc import Mapping, Sequence
from typing import TYPE_CHECKING, Any, Literal

import molpy as mp
from molpy.core import keys

from ..interrupt import check as check_interrupt
from ..structure import frame_arg, frame_payload
from .catalog import FrontendCommands

_HEX_COLOR = re.compile(r"#[0-9A-Fa-f]{6}")
_HEX_BACKGROUND = re.compile(r"#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?")

if TYPE_CHECKING:
    from ..scene import Molvis

logger = logging.getLogger("molvis")

RepresentationStyle = Literal[
    "ball-and-stick",
    "flat",
    "ball-and-tube",
    "tube",
    "metal-tube",
    "wireframe",
    "bubble",
    "spacefill",
    "skeletal",
    "graph",
]

ColorTheme = Literal["tab10", "ovito"]

#: Catalog of complete visual preset ids (same order as stage ``VISUAL_PRESETS``).
STYLE: tuple[str, ...] = (
    "ball-and-stick",
    "flat",
    "ball-and-tube",
    "tube",
    "metal-tube",
    "wireframe",
    "bubble",
    "spacefill",
    "skeletal",
    "graph",
)

#: Catalog of **color-palette** theme ids accepted by ``view.set_theme``
#: (atom/bond colours only — not viewport background).
THEME: tuple[str, ...] = ("tab10", "ovito")
#: Catalog of **element** colour tables accepted by ``view.set_element_palette``
#: (``ovito`` is the default; ``vesta`` is VESTA's crystal palette).
ELEMENT_PALETTE: tuple[str, ...] = ("ovito", "cpk", "vivid", "vesta")
REPRESENTATION: tuple[str, ...] = tuple(value for value in STYLE if value != "flat")
MATERIAL: tuple[str, ...] = ("matte", "glossy", "illustrative", "unlit")

__all__ = [
    "ELEMENT_PALETTE",
    "MATERIAL",
    "REPRESENTATION",
    "STYLE",
    "THEME",
    "ColorTheme",
    "DrawingCommandsMixin",
    "RepresentationStyle",
]


class DrawingCommandsMixin:
    """Drawing commands for :class:`~molvis.scene.Molvis`.

    **Edit working tree.** ``draw_atom`` / ``draw_bond`` / ``draw_frame`` go
    through the same command path as Edit mode (``DrawAtomCommand`` /
    ``DrawBondCommand`` / ``PlaceMoleculeCommand``). They mutate the live
    scene mesh pool only — **molrs HEAD is unchanged until**
    :meth:`commit` (Ctrl+S in the UI).

    Only :meth:`clear` (or ``new_frame(clear=True)``) wipes the canvas.
    Multi-frame trajectories: seek the frame you want first; draws never
    switch frames for you.

    Structure-bearing methods take the Frame / Atomistic / molgraph as the
    **first** argument after ``self``. :func:`~molvis.structure.frame_arg`
    coerces it; :func:`~molvis.structure.frame_payload` serializes it through
    :mod:`molvis.wire`, which states every column's dtype explicitly.

    Column names are molrs's (:mod:`molrs.core.keys`) — this layer never invents or
    renames one.

    Class attributes :attr:`STYLE` and :attr:`THEME` list every supported
    representation / color theme so callers can iterate::

        for style in stage.STYLE:
            for theme in stage.THEME:
                stage.set_style(style)
                stage.set_theme(theme)
    """

    #: Iterable of representation style ids (see :data:`STYLE`).
    STYLE: tuple[str, ...] = STYLE
    #: Iterable of color theme ids (see :data:`THEME`).
    THEME: tuple[str, ...] = THEME
    #: Iterable of element palette ids (see :data:`ELEMENT_PALETTE`).
    ELEMENT_PALETTE: tuple[str, ...] = ELEMENT_PALETTE
    REPRESENTATION: tuple[str, ...] = REPRESENTATION
    MATERIAL: tuple[str, ...] = MATERIAL

    # Later replies cannot fill a gap in this stage's drawing order.
    _has_unawaited_frame: bool = False

    def _reset_bond_indices(self: Molvis) -> None:
        # A pending interrupt stops send_cmd before the viewer sees the reset.
        check_interrupt()
        # The viewer can clear and reuse IDs even if its reply is lost.
        self._atom_ids = []
        self._has_unawaited_frame = False

    def new_frame(
        self: Molvis,
        name: str | None = None,
        clear: bool = True,
        *,
        wait: bool = False,
    ) -> Molvis:
        """Create a new frame and set it as current.

        When ``clear=True`` (default) this is an explicit wipe of scene
        content (same family as :meth:`clear`). Fire-and-forget by default;
        pass ``wait=True`` to block on the frontend ACK and refresh the
        modifier pipeline mirror.
        """
        if clear:
            self._reset_bond_indices()
        self.send_cmd(
            FrontendCommands.NEW_FRAME.method,
            {"name": name, "clear": clear},
            wait_for_response=wait,
        )
        if clear:
            self._clear_mirror()
        if wait:
            self.list_modifiers()
        return self

    @frame_arg
    def draw_frame(self: Molvis, frame: Any, *, wait: bool = False) -> Molvis:
        """Place a molecular frame into the edit working tree.

        Same path as Edit-mode molecule stamp (``PlaceMoleculeCommand``).
        Does **not** write molrs HEAD — call :meth:`commit` to save.

        Fire-and-forget by default so an agent ``exec`` cannot stall the
        MCP plane waiting for a canvas ACK. Pass ``wait=True`` to block,
        collect session atom ids, and refresh the modifier pipeline mirror.
        Use ``wait=True`` for every frame if you plan to call :meth:`draw_bond`.

        Parameters
        ----------
        frame
            First argument: ``Frame``, Atomistic/molgraph (``to_frame``), or a
            frame mapping with ``blocks``. Its box, when it has one, travels
            with it — there is no separate box argument: it becomes the
            scene's simulation cell (shown at once, undone with the
            placement, kept by :meth:`commit`).
        wait
            Block on the frontend ACK (default ``False``).
        """
        payload, buffers = frame_payload(frame)
        result = self.send_cmd(
            FrontendCommands.DRAW_FRAME.method,
            {"frame": payload},
            buffers=buffers,
            wait_for_response=wait,
        )
        if wait:
            atom_ids = _as_int_list((result or {}).get("atomIds"))
            if atom_ids:
                self._atom_ids.extend(atom_ids)
            self.list_modifiers()
        else:
            self._has_unawaited_frame = True
        return self

    @frame_arg
    def draw_atomistic(
        self: Molvis,
        atomistic: Any,
        *,
        atom_fields: list[str] | None = None,
        wait: bool = False,
    ) -> Molvis:
        """Place an Atomistic / molgraph via :meth:`draw_frame`.

        Prefer the explicit :meth:`draw_frame` + :meth:`commit` pair for
        structures that should become pipeline HEAD.
        """
        return self.draw_frame(atomistic, wait=wait)

    def draw_box(self: Molvis, box: mp.Box) -> Molvis:
        """Make *box* the scene's simulation cell on its own.

        The cell is kept by :meth:`commit`. Prefer setting ``frame.box`` and
        calling :meth:`draw_frame`; a box attached to the frame stays in step
        with the coordinates it belongs to.
        """
        from ..wire import encode_box

        self.send_cmd(
            FrontendCommands.DRAW_BOX.method,
            {"box": encode_box(box)},
            wait_for_response=True,
        )
        return self

    def draw_atoms(
        self: Molvis,
        atoms: mp.Frame | Any,
        *,
        wait: bool = False,
    ) -> Molvis:
        """Place *atoms* into the edit working tree (same as :meth:`draw_frame`).

        Takes a Frame (or anything :func:`coerce_to_frame` accepts). Does not
        clear prior content — use :meth:`clear` first when you want a wipe.
        Call :meth:`commit` to write HEAD.
        """
        return self.draw_frame(atoms, wait=wait)

    def draw_atom(
        self: Molvis,
        atom: Any | None = None,
        /,
        **fields: Any,
    ) -> Molvis:
        """Place one atom in the edit working tree (``DrawAtomCommand``).

        Accepts either keyword fields or a single mapping (e.g. a molrs
        Block row ``atoms[i]``)::

            stage.draw_atom(x=0, y=0, z=0, element="C")
            stage.draw_atom(atoms[i])           # mapping row
            stage.draw_atom(**atoms[i])         # same, unpacked

        Fields must include molrs coordinates ``x``, ``y``, ``z`` and
        ``element`` (or ``symbol``). Indices for a later :meth:`draw_bond`
        follow the order of :meth:`draw_atom` / :meth:`draw_frame` calls
        in this session (0-based progressive indices).

        Does **not** write molrs HEAD — call :meth:`commit` (Ctrl+S).
        """
        if atom is not None:
            if fields:
                raise TypeError(
                    "draw_atom accepts either a row mapping or keyword fields, not both"
                )
            if not isinstance(atom, dict):
                # Mapping-like (e.g. UserDict) without being a dict
                try:
                    fields = dict(atom)
                except (TypeError, ValueError) as exc:
                    raise TypeError(
                        "draw_atom positional arg must be a mapping of "
                        f"field → value; got {type(atom)!r}"
                    ) from exc
            else:
                fields = atom

        # molrs.core.keys.Key equals str but does not hash as str.
        fields = {str(k): v for k, v in fields.items()}
        missing = [axis for axis in keys.COORDS if str(axis) not in fields]
        if missing:
            raise TypeError(
                f"draw_atom needs coordinates {keys.COORDS}; missing {missing}"
            )
        element = fields.get("element", fields.get("symbol"))
        if element is None or element == "":
            raise TypeError("draw_atom needs 'element' (or 'symbol')")
        params: dict[str, Any] = {
            "x": float(fields["x"]),
            "y": float(fields["y"]),
            "z": float(fields["z"]),
            "element": str(element),
        }
        result = self.send_cmd(
            FrontendCommands.DRAW_ATOM.method,
            params,
            wait_for_response=True,
        )
        atom_id = (result or {}).get("atomId")
        if isinstance(atom_id, int):
            self._atom_ids.append(atom_id)
        return self

    def draw_bond(self: Molvis, atomi: int, atomj: int, /, **fields: Any) -> Molvis:
        """Place one bond in the edit working tree (``DrawBondCommand``).

        Indices refer to the order of prior :meth:`draw_atom` /
        :meth:`draw_frame` placements in this session (0-based). Both
        endpoints must already exist. Each frame must have been drawn with
        ``wait=True`` since the last :meth:`clear` or clearing :meth:`new_frame`.
        Does **not** write HEAD — call :meth:`commit`.
        """
        if self._has_unawaited_frame:
            raise RuntimeError(
                "draw_bond cannot resolve atom indices because a frame was not awaited. "
                "Call clear() or new_frame(), then redraw with draw_frame(..., wait=True)."
            )
        i, j = int(atomi), int(atomj)
        n = len(self._atom_ids)
        if not (0 <= i < n and 0 <= j < n):
            raise IndexError(
                f"draw_bond({i}, {j}): need both atoms drawn first "
                f"(have {n} session atom(s))"
            )
        params: dict[str, Any] = {
            "atomi": self._atom_ids[i],
            "atomj": self._atom_ids[j],
        }
        if "order" in fields:
            params["order"] = fields["order"]
        self.send_cmd(
            FrontendCommands.DRAW_BOND.method,
            params,
            wait_for_response=True,
        )
        return self

    def commit(self: Molvis) -> Molvis:
        """Commit the edit working tree into molrs HEAD (same as Ctrl+S)."""
        self.send_cmd(
            FrontendCommands.COMMIT.method,
            {},
            wait_for_response=True,
        )
        self.list_modifiers()
        return self

    def clear(self: Molvis, *, wait: bool = False) -> Molvis:
        """Clear all content from the canvas (the only full wipe).

        Fire-and-forget by default. Pass ``wait=True`` to block on the
        frontend ACK.
        """
        self._reset_bond_indices()
        self.send_cmd(FrontendCommands.CLEAR.method, {}, wait_for_response=wait)
        self._clear_mirror()
        return self

    def color_atoms(
        self: Molvis,
        indices: Sequence[int],
        color: str | None,
        *,
        reset: bool = False,
    ) -> Molvis:
        """Give atoms an explicit color, by row index of the drawn frame.

        The atoms themselves change color: no halo, no overlay. Atoms not
        named keep the color their element (or the pipeline) gives them.
        Later calls add to earlier ones; ``color=None`` hands atoms back to
        their element color, and ``reset=True`` forgets earlier calls first.

        Parameters
        ----------
        indices
            Row indices into the atoms block of the drawn frame.
        color
            ``"#RRGGBB"``, or ``None`` to drop the explicit color.
        reset
            Forget every earlier explicit color first (default ``False``).

        Examples
        --------
        ::

            stage.color_atoms([0, 3], "#0072B2")
            stage.color_atoms(stale, "#E69F00")
        """
        ids = [int(i) for i in indices]
        if any(i < 0 for i in ids):
            raise ValueError("indices must be non-negative")
        if color is not None and not _HEX_COLOR.fullmatch(color):
            raise ValueError(f"color must be '#RRGGBB' or None, got {color!r}")
        self.send_cmd(
            FrontendCommands.COLOR_ATOMS.method,
            {"indices": ids, "color": color, "reset": reset},
            wait_for_response=True,
        )
        return self

    def set_style(
        self: Molvis,
        style: RepresentationStyle | None = None,
        *,
        atom_radius: float | None = None,
        bond_radius: float | None = None,
        outline: bool | None = None,
    ) -> Molvis:
        """Apply a legacy visual preset, including geometry, shading and outlines.

        Color themes are :meth:`set_theme` — keep the two concerns separate.

        Parameters
        ----------
        style
            Representation id from :attr:`STYLE` (e.g. ``"spacefill"``).
            Optional when only radii / outline are changing.
        atom_radius, bond_radius, outline
            Optional representation tweaks.

        Examples
        --------
        ::

            stage.set_style("spacefill")
            stage.set_style("graph", outline=False)
            for style in stage.STYLE:
                stage.set_style(style)
        """
        if (
            style is None
            and atom_radius is None
            and bond_radius is None
            and outline is None
        ):
            raise TypeError(
                "set_style needs style and/or atom_radius/bond_radius/outline"
            )
        if style is not None and style not in STYLE:
            raise ValueError(f"unknown style {style!r}; expected one of {list(STYLE)}")
        self.send_cmd(
            FrontendCommands.SET_STYLE.method,
            {
                "style": style,
                "outline": outline,
                "atoms": {"radius": atom_radius},
                "bonds": {"radius": bond_radius},
            },
            wait_for_response=True,
        )
        return self

    def set_representation(self: Molvis, representation: str) -> Molvis:
        """Change geometry while preserving material, colors and scene effects.

        Accepted IDs are listed on :attr:`REPRESENTATION`. For the complete
        flat look, use ``set_style("flat")``; flat is not a geometry.
        """
        if representation not in REPRESENTATION:
            raise ValueError(
                f"unknown representation {representation!r}; expected {list(REPRESENTATION)}"
            )
        self.send_cmd(
            FrontendCommands.SET_REPRESENTATION.method,
            {"representation": representation},
            wait_for_response=True,
        )
        return self

    def set_material(
        self: Molvis,
        target: Literal["atom", "bond"],
        preset: str | None = None,
        *,
        shading: Literal["lit", "illustrative", "flat"] | None = None,
        specular: float | None = None,
        specular_power: float | None = None,
    ) -> Molvis:
        """Set one surface without changing geometry, data colors or lighting.

        Choose matte, glossy, illustrative or unlit, optionally overriding
        high-light parameters. Without a preset, supply all three fields.
        Numeric/material validation is owned by the frontend and errors are
        returned synchronously through the existing command response path.

        Example: ``stage.set_material("atom", "glossy", specular=0.2)``.
        """
        if target not in ("atom", "bond"):
            raise ValueError("material target must be 'atom' or 'bond'")
        values = {
            "preset": preset,
            "shading": shading,
            "specular": specular,
            "specularPower": specular_power,
        }
        self.send_cmd(
            FrontendCommands.SET_MATERIAL.method,
            {
                "target": target,
                **{key: value for key, value in values.items() if value is not None},
            },
            wait_for_response=True,
        )
        return self

    def set_theme(self: Molvis, theme: ColorTheme | str) -> Molvis:
        """Set the global **color palette** (atom/bond colours only).

        Accepted values are listed on :attr:`THEME`
        (``tab10`` / ``ovito``). This does **not** change the
        viewport background, selection chrome, or representation geometry —
        use the host/UI for background and :meth:`set_style` for geometry.

        Examples
        --------
        ::

            stage.set_theme("tab10")
            for theme in stage.THEME:
                stage.set_theme(theme)
        """
        name = str(theme).strip().lower()
        if name not in THEME:
            raise ValueError(f"unknown theme {theme!r}; expected one of {list(THEME)}")
        self.send_cmd(
            FrontendCommands.SET_THEME.method,
            {"theme": name},
            wait_for_response=True,
        )
        return self

    def set_element_palette(self: Molvis, palette: str) -> Molvis:
        """Set the **element** colour table atoms are drawn in.

        Accepted values are listed on :attr:`ELEMENT_PALETTE`: ``ovito``
        (default), ``cpk``, ``vivid`` and ``vesta`` (VESTA's colours, e.g. Li
        green, O red, Zr bright green). Coordination polyhedra take the colour
        of their central atom, so they follow the palette. Independent of
        :meth:`set_theme`, which picks the categorical palette for types and
        clusters.

        Examples
        --------
        ::

            stage.set_element_palette("vesta")
        """
        name = str(palette).strip().lower()
        if name not in ELEMENT_PALETTE:
            raise ValueError(
                f"unknown element palette {palette!r}; "
                f"expected one of {list(ELEMENT_PALETTE)}"
            )
        self.send_cmd(
            FrontendCommands.SET_ELEMENT_PALETTE.method,
            {"palette": name},
            wait_for_response=True,
        )
        return self

    def set_element_colors(
        self: Molvis,
        colors: Mapping[str, str | None],
        *,
        replace: bool = False,
    ) -> Molvis:
        """Override single **element** colours on top of the element palette.

        VESTA's per-element colour edit: ``colors`` maps element symbols to
        ``#rrggbb`` colours (``None`` drops an override, back to the
        palette's colour). Overrides merge with the ones already set and
        outlive :meth:`set_element_palette` switches; ``replace=True`` drops
        every override not in ``colors`` (``set_element_colors({},
        replace=True)`` clears them all). Atoms and the coordination
        polyhedra centred on them follow the override. Element symbols are
        checked by the page (an unknown one is refused with nothing changed).

        Examples
        --------
        ::

            stage.set_element_palette("vesta")
            stage.set_element_colors({"Zr": "#3b8fc4", "La": "#e0b04a"})
        """
        if not isinstance(colors, Mapping):
            raise TypeError(
                "colors must be a mapping like {'Zr': '#3b8fc4'}, "
                f"got {type(colors).__name__}"
            )
        patch: dict[str, str | None] = {}
        for element, color in colors.items():
            if not isinstance(element, str) or not element.strip():
                raise ValueError(f"element must be a symbol like 'Zr', got {element!r}")
            if color is None:
                patch[element.strip()] = None
                continue
            if not isinstance(color, str) or not _HEX_COLOR.fullmatch(color.strip()):
                raise ValueError(
                    f"color for {element!r} must be '#rrggbb' or None, got {color!r}"
                )
            patch[element.strip()] = color.strip().lower()
        self.send_cmd(
            FrontendCommands.SET_ELEMENT_COLORS.method,
            {"colors": patch, "replace": bool(replace)},
            wait_for_response=True,
        )
        return self

    def set_background(self: Molvis, color: str) -> Molvis:
        """Set the canvas colour, ``#rrggbb`` or ``#rrggbbaa``.

        VESTA draws crystals on white: ``stage.set_background("#ffffff")``.
        """
        if not isinstance(color, str) or not _HEX_BACKGROUND.fullmatch(color.strip()):
            raise ValueError(f"background must be '#rrggbb' or '#rrggbbaa', got {color!r}")
        self.send_cmd(
            FrontendCommands.SET_BACKGROUND.method,
            {"color": color.strip()},
            wait_for_response=True,
        )
        return self

    def set_view_mode(self: Molvis, mode: str) -> Molvis:
        """Set camera view mode."""
        self.send_cmd(FrontendCommands.SET_VIEW_MODE.method, {"mode": mode})
        return self


def _as_int_list(value: Any) -> list[int]:
    if value is None:
        return []
    if isinstance(value, (list, tuple)):
        return [int(v) for v in value]
    return []
