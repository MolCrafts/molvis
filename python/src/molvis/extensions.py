"""Python extensions, found through the ``molvis.extensions`` entry points.

An installed package extends every stage by declaring a setup function::

    [project.entry-points."molvis.extensions"]
    height = "molvis_height:setup"

``setup(stage)`` runs once per new stage, at the end of its construction,
in entry-point name order. It may add Python modifiers
(:meth:`~molvis.Molvis.add_python_modifier`), subscribe to events or send
commands. An extension that fails to load or raises stops the stage's
construction with an :class:`ExtensionError` naming it; pass
``extensions=False`` to the stage to start without any.
"""

from __future__ import annotations

from collections.abc import Callable
from importlib.metadata import EntryPoint, entry_points
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from .scene import Molvis

__all__ = ["ENTRY_POINT_GROUP", "ExtensionError", "discover", "set_up_stage"]

ENTRY_POINT_GROUP = "molvis.extensions"


class ExtensionError(RuntimeError):
    """An installed extension failed to load or to set a stage up."""


def discover() -> list[EntryPoint]:
    """The installed extensions' entry points, by name."""
    return sorted(entry_points(group=ENTRY_POINT_GROUP), key=lambda point: point.name)


def set_up_stage(stage: Molvis) -> list[str]:
    """Run every installed extension's ``setup(stage)``; returns their names."""
    names: list[str] = []
    for point in discover():
        setup = _load(point)
        try:
            setup(stage)
        except Exception as exc:
            raise ExtensionError(
                f"molvis extension '{point.name}' ({point.value}) failed to set "
                f"up stage '{stage.name}': {exc}"
            ) from exc
        names.append(point.name)
    return names


def _load(point: EntryPoint) -> Callable[[Molvis], object]:
    try:
        setup = point.load()
    except Exception as exc:
        raise ExtensionError(
            f"molvis extension '{point.name}' ({point.value}) failed to load: {exc}"
        ) from exc
    if not callable(setup):
        raise ExtensionError(
            f"molvis extension '{point.name}' ({point.value}) must name a "
            f"setup(stage) function, not {type(setup).__name__}"
        )
    return setup
