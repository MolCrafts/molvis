"""Zensical/Python-Markdown formatters for MolVis web components."""

from __future__ import annotations

import re
from collections.abc import Mapping
from html import escape
from typing import Any

from .palettes import normalize_hex_color

try:
    from pymdownx.superfences import SuperFencesException
except ImportError:  # The formatters can also be called without Markdown installed.
    _FenceError = ValueError
else:

    class _FenceError(ValueError, SuperFencesException):
        """SuperFences silently renders ordinary formatter errors as code."""


BINARY_FORMATS = {"dcd", "trr", "xtc"}
FORMATS = BINARY_FORMATS | {
    "pdb",
    "xyz",
    "cif",
    "lammps",
    "lammps-dump",
    "sdf",
    "cube",
    "chgcar",
    "gro",
    "mol2",
    "poscar",
}
CONTROLS = {
    "view",
    "trajectory",
    "mode",
    "info",
    "performance",
    "context-menu",
}
MODES = {"view", "select", "edit", "manipulate", "measure"}
REPRESENTATIONS = {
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
}
ATTRIBUTES = {
    "src",
    "format",
    "controls",
    "modes",
    "mode",
    "representation",
    "background",
    "width",
    "height",
}
GALLERY_ATTRIBUTES = {
    "src",
    "format",
    "representations",
    "background",
    "rotation-speed",
}

_CSS_NUMBER = re.compile(
    r"(?P<number>[+-]?(?:\d*\.)?\d+(?:e[+-]?\d+)?)"
    r"(?P<unit>%|px|cm|mm|q|in|pc|pt|r?(?:em|ex|cap|ch|ic|lh)|"
    r"(?:[sld]?v|cq)(?:w|h|i|b|min|max))?",
    re.ASCII,
)
_CSS_TOKEN = re.compile(
    _CSS_NUMBER.pattern + r"|(?:calc|min|max|clamp)?\(|(?P<add>(?<=\s)[+-](?=\s))|\S",
    re.ASCII,
)


def _valid_css_length(value: str) -> bool:
    value = value.strip().lower()
    if literal := _CSS_NUMBER.fullmatch(value):
        # Check the mantissa directly so a tiny nonzero value cannot underflow.
        if not re.search("[1-9]", literal["number"].partition("e")[0]):
            return True
        return bool(literal["unit"]) and not value.startswith("-")

    if not value.startswith(("calc(", "min(", "max(", "clamp(")):
        return False

    # Track lengths (including percentages) versus scalars without evaluating
    # viewport-dependent expressions. CSS requires whitespace around binary +/-.
    tokens = list(_CSS_TOKEN.finditer(value))
    tokens.reverse()

    def operand() -> bool:
        token = tokens.pop()
        if token["number"]:
            return bool(token["unit"])
        if not token[0].endswith("("):
            raise ValueError
        is_length = expression()
        count = 1
        while tokens[-1][0] == ",":
            tokens.pop()
            if expression() != is_length:
                raise ValueError
            count += 1
        if tokens.pop()[0] != ")":
            raise ValueError
        if token[0] in ("(", "calc(") and count != 1:
            raise ValueError
        if token[0] == "clamp(" and count != 3:
            raise ValueError
        return is_length

    def product() -> bool:
        is_length = operand()
        while tokens[-1][0] in ("*", "/"):
            operator = tokens.pop()[0]
            if operand():
                if is_length or operator == "/":
                    raise ValueError
                is_length = True
        return is_length

    def expression() -> bool:
        is_length = product()
        while tokens[-1]["add"]:
            tokens.pop()
            if product() != is_length:
                raise ValueError
        return is_length

    try:
        return operand() and not tokens
    except (IndexError, ValueError, RecursionError):
        return False


def _tokens(value: str) -> set[str]:
    return {item for item in value.split() if item}


def _validate_common(
    fence: str, source: str, attrs: Mapping[str, str], allowed: set[str]
) -> None:
    unknown = set(attrs) - allowed
    if unknown:
        raise _FenceError(
            f"Unknown {fence} fence attribute(s): {', '.join(sorted(unknown))}"
        )

    src = attrs.get("src", "").strip()
    inline = bool(source.strip())
    if src and inline:
        raise _FenceError(
            f"A {fence} fence accepts either src or inline source, not both"
        )
    if not src and not inline:
        raise _FenceError(f"A {fence} fence requires src or inline molecular source")

    format_name = attrs.get("format", "").strip()
    if inline and not format_name:
        raise _FenceError(f"An inline {fence} fence requires format")
    if format_name and format_name not in FORMATS:
        raise _FenceError(f"Unsupported molvis format: {format_name}")
    if inline and format_name in BINARY_FORMATS:
        raise _FenceError(f"{format_name} is a binary format, use src for {fence}")

    if "background" in attrs:
        try:
            normalize_hex_color(attrs["background"])
        except ValueError as error:
            raise _FenceError(f"Invalid {fence} background: {error}") from error


def _validate(source: str, attrs: Mapping[str, str]) -> None:
    _validate_common("molvis", source, attrs, ATTRIBUTES)

    for name in ("width", "height"):
        if name in attrs and not _valid_css_length(attrs[name]):
            raise _FenceError(
                f"Invalid molvis {name} {attrs[name]!r}, expected a CSS length or percentage"
            )

    controls = _tokens(attrs.get("controls", "view trajectory"))
    invalid_controls = controls - CONTROLS
    if invalid_controls:
        raise _FenceError(
            f"Unknown molvis control(s): {', '.join(sorted(invalid_controls))}"
        )

    modes = _tokens(attrs.get("modes", "view"))
    invalid_modes = modes - MODES
    if invalid_modes:
        raise _FenceError(f"Unknown molvis mode(s): {', '.join(sorted(invalid_modes))}")
    if "view" not in modes:
        raise _FenceError('molvis fence modes must include "view"')

    mode = attrs.get("mode", "view")
    if mode not in modes:
        raise _FenceError(f'Initial molvis mode "{mode}" is not included in modes')

    representation = attrs.get("representation", "ball-and-stick")
    if representation not in REPRESENTATIONS:
        raise _FenceError(f"Unknown molvis representation: {representation}")


def _validate_gallery(source: str, attrs: Mapping[str, str]) -> None:
    _validate_common("molvis-gallery", source, attrs, GALLERY_ATTRIBUTES)

    representations = _tokens(attrs.get("representations", ""))
    invalid_representations = representations - REPRESENTATIONS
    if invalid_representations:
        raise _FenceError(
            "Unknown molvis representation(s): "
            + ", ".join(sorted(invalid_representations))
        )

    rotation_speed = attrs.get("rotation-speed", "0.08")
    try:
        speed = float(rotation_speed)
    except ValueError as error:
        raise _FenceError("molvis-gallery rotation-speed must be a number") from error
    if speed < 0:
        raise _FenceError("molvis-gallery rotation-speed must be non-negative")


def molvis_fence(
    source: str,
    language: str,
    css_class: str,
    options: Mapping[str, str],
    md: Any,
    **kwargs: Any,
) -> str:
    """Turn a file URL or inline molecular text into a ``molvis-viewer`` element.

    Rendering remains entirely browser-side. This formatter only validates and
    escapes author input, then emits the same element available to raw HTML.
    """

    del language, options, md
    attrs = {str(key): str(value) for key, value in kwargs.get("attrs", {}).items()}
    _validate(source, attrs)
    return _render_fence("molvis-viewer", source, attrs, css_class, kwargs)


def molvis_gallery_fence(
    source: str,
    language: str,
    css_class: str,
    options: Mapping[str, str],
    md: Any,
    **kwargs: Any,
) -> str:
    """Emit a read-only multi-canvas style gallery from one molecular source.

    Authors use only a fenced block. The generated component creates one
    BabylonJS engine and a separate scene/canvas view for every requested
    representation.
    """

    del language, options, md
    attrs = {str(key): str(value) for key, value in kwargs.get("attrs", {}).items()}
    _validate_gallery(source, attrs)
    return _render_fence("molvis-style-gallery", source, attrs, css_class, kwargs)


def _render_fence(
    tag: str,
    source: str,
    attrs: Mapping[str, str],
    css_class: str,
    kwargs: Mapping[str, Any],
) -> str:
    rendered_attrs = [
        f'{key}="{escape(value, quote=True)}"' for key, value in attrs.items()
    ]
    classes = [css_class, *kwargs.get("classes", [])]
    classes = [value for value in classes if value]
    if classes:
        rendered_attrs.append(f'class="{escape(" ".join(classes), quote=True)}"')
    if id_value := kwargs.get("id_value"):
        rendered_attrs.append(f'id="{escape(str(id_value), quote=True)}"')

    attributes = " ".join(rendered_attrs)
    if source.strip():
        content = (
            f"<template data-molvis-source>{escape(source, quote=False)}</template>"
        )
    else:
        content = ""
    return f"<{tag} {attributes}>{content}</{tag}>"
