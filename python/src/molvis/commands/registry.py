"""The frontend's command registry, as generated bindings.

``registry.json`` beside this module is ``commands.describeAll()`` from the
stage package, written by ``npm run gen:python-commands``; a stage test
fails while the committed copy is stale. It is the only list of what Python
may send: :func:`check_call` refuses an unknown method, an unknown param or
a missing required one before the request leaves, so a drift between the two
sides fails in Python's own tests instead of as ``-32601`` in a notebook.
Value checks stay with the frontend, which owns them.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from importlib.resources import files
from typing import Any

__all__ = ["COMMANDS", "CommandCallError", "CommandSchema", "check_call"]


class CommandCallError(ValueError):
    """A request the frontend's command registry would refuse."""


@dataclass(frozen=True)
class CommandSchema:
    """One frontend command: its name, what it does and its params."""

    name: str
    title: str
    description: str
    #: Param name → JSON Schema of the value.
    params: Mapping[str, Any]
    required: tuple[str, ...]
    #: Plugin-style commands take any params.
    open_params: bool
    shortcut: str | None = None


def _load() -> dict[str, CommandSchema]:
    raw = json.loads(files(__package__).joinpath("registry.json").read_text("utf-8"))
    commands: dict[str, CommandSchema] = {}
    for entry in raw["commands"]:
        schema = entry["params"]
        commands[entry["name"]] = CommandSchema(
            name=entry["name"],
            title=entry["title"],
            description=entry["description"],
            params=schema.get("properties", {}),
            required=tuple(schema.get("required", ())),
            open_params="properties" not in schema,
            shortcut=entry.get("shortcut"),
        )
    return commands


#: Every frontend command by name.
COMMANDS: Mapping[str, CommandSchema] = _load()


#: Plugin commands register at runtime and check their own params.
PLUGIN_PREFIX = "plugin."


def check_call(method: str, params: Mapping[str, Any]) -> None:
    """Raise :class:`CommandCallError` unless *method* takes *params*.

    A ``plugin.*`` method passes: a plugin registers it when it loads, so
    no generated binding can list it.
    """
    if method.startswith(PLUGIN_PREFIX):
        return
    command = COMMANDS.get(method)
    if command is None:
        raise CommandCallError(
            f"no frontend command '{method}'; see molvis.commands.registry.COMMANDS"
        )
    if command.open_params:
        return
    problems = [f"{key}: unknown parameter" for key in params if key not in command.params]
    problems += [f"{key}: required" for key in command.required if key not in params]
    if problems:
        raise CommandCallError(f"{method}: {'; '.join(problems)}")
