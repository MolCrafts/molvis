import { commandForKey, commands, type Molvis } from "@molcrafts/molvis-stage";
import { useEffect } from "react";

/** Whether a key event lands in a text field (which keeps its own keys). */
export function isEditingText(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.matches("input, textarea, select") ||
      target.closest('[contenteditable="true"]') !== null)
  );
}

/**
 * Run the registry command bound to each key chord (`Mod+S`, `Mod+Z`, …),
 * from anywhere in the page but a text field. A bound chord is always
 * claimed — the browser's own Save never opens — and runs only while its
 * command is available.
 */
export function useCommandShortcuts(app: Molvis | null): void {
  useEffect(() => {
    if (!app) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isEditingText(e.target)) return;
      const name = commandForKey(commands, e);
      if (!name) return;
      e.preventDefault();
      e.stopPropagation();
      if (commands.get(name).available?.(app) === false) return;
      void Promise.resolve(app.execute(name, {})).catch((err: unknown) =>
        app.events.emit("status-message", {
          text: `${commands.get(name).title} failed`,
          detail: err instanceof Error ? err.message : String(err),
          type: "error",
        }),
      );
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [app]);
}
