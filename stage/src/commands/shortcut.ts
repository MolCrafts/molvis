import { getModifierName, isCtrlOrMeta } from "@molcrafts/molvis-core/platform";
import type { MolvisApp } from "../app";
import type { CommandRegistry } from "./registry";

/** The parts of a keyboard event a chord reads. */
export interface KeyChord {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

/**
 * Whether `event` is exactly `shortcut` (`Mod+Shift+Z`): every named
 * modifier held, none other, and the key itself (case ignored). `Mod` is
 * Command on macOS and Ctrl elsewhere.
 */
export function matchesShortcut(shortcut: string, event: KeyChord): boolean {
  const parts = shortcut.split("+");
  const keyName = parts[parts.length - 1].toLowerCase();
  const mods = new Set(parts.slice(0, -1));
  return (
    event.key.toLowerCase() === keyName &&
    isCtrlOrMeta(event) === mods.has("Mod") &&
    event.shiftKey === mods.has("Shift") &&
    event.altKey === mods.has("Alt")
  );
}

/** The command bound to `event`, or `null`. */
export function commandForKey(
  registry: CommandRegistry,
  event: KeyChord,
): string | null {
  for (const name of registry.list()) {
    const { shortcut } = registry.get(name);
    if (shortcut && matchesShortcut(shortcut, event)) return name;
  }
  return null;
}

/** `shortcut` as this platform writes it: `Mod` → `Cmd` or `Ctrl`. */
export function formatShortcut(shortcut: string): string {
  return shortcut.replace(/\bMod\b/, getModifierName());
}

/** A command as the palette lists it. */
export interface PaletteCommand {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly shortcut?: string;
  /** False while it cannot run (shown disabled). */
  readonly available: boolean;
}

/** Every palette command of `registry`, with whether it can run on `app`. */
export function paletteCommands(
  registry: CommandRegistry,
  app: MolvisApp,
): PaletteCommand[] {
  return registry
    .list()
    .map((name) => registry.get(name))
    .filter((spec) => spec.palette)
    .map((spec) => ({
      name: spec.name,
      title: spec.title,
      description: spec.description,
      shortcut: spec.shortcut,
      available: spec.available?.(app) ?? true,
    }));
}
