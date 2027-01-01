import {
  Button,
  Divider,
  Input,
  makeStyles,
  mergeClasses,
  tokens,
} from "@fluentui/react-components";
import { SearchRegular } from "@fluentui/react-icons";
import { isCtrlOrMeta } from "@molcrafts/molvis-core/platform";
import {
  commands,
  formatShortcut,
  type Molvis,
  paletteCommands,
} from "@molcrafts/molvis-stage";
import { extractMessage } from "@molcrafts/molvis-stage/io";
import type React from "react";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { builtinModes } from "@/components/viewer/mode-items";
import { PanelEmpty } from "@/components/viewer/PanelEmpty";
import { cacheGroups, clearGroups } from "@/lib/molvis-storage";
import { reportStatus } from "@/lib/status-report";
import { openBottomPanel } from "../contributions/bottom_panel_host";
import { openPluginDialog } from "../contributions/dialog_host";
import {
  dialogStore,
  modeTabStore,
  panelStore,
  toolbarActionStore,
} from "../contributions/ui";
import { usePluginRuntimeStates } from "../hooks";

const useStyles = makeStyles({
  control: {
    position: "absolute",
    left: "50%",
    transform: "translateX(-50%)",
    width: "min(300px, calc(100% - 48rem))",
    zIndex: 25,
    "@media(max-width: 860px)": {
      position: "relative",
      left: "auto",
      transform: "none",
      width: "auto",
      minWidth: "28px",
      flex: 1,
    },
  },
  input: { width: "100%" },
  popup: {
    position: "absolute",
    top: "100%",
    left: "50%",
    transform: "translateX(-50%)",
    width: "min(600px, 85vw)",
    backgroundColor: tokens.colorNeutralBackground1,
    boxShadow: tokens.shadow16,
    borderRadius: tokens.borderRadiusMedium,
    "@media(max-width: 860px)": {
      width: "min(100vw - 24px, 24rem)",
      left: "auto",
      transform: "none",
      position: "fixed",
      insetInline: "12px",
      // Just below the bar the palette sits in (measured when it opens: the
      // bar is as tall as its content).
      top: "var(--molvis-palette-top)",
    },
  },
  scrollArea: {
    maxHeight: "min(50vh, 360px)",
    overflowY: "auto",
    paddingBlock: tokens.spacingVerticalXS,
  },

  button: {
    height: "32px",
    width: "100%",
    justifyContent: "flex-start",
    gap: tokens.spacingHorizontalM,
    borderRadius: "0",
    paddingInline: tokens.spacingHorizontalM,
    paddingBlock: 0,
    textAlign: "left",
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    fontWeight: tokens.fontWeightRegular,
  },
  button2: {
    backgroundColor: tokens.colorNeutralBackground1Hover,
    color: tokens.colorNeutralForeground1,
  },
  button3: {
    color: `color-mix(in oklab, ${tokens.colorNeutralForeground1} 90%, transparent)`,
    ":hover": {
      backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground1Hover} 60%, transparent)`,
    },
  },
  label: {
    minWidth: "0px",
    flex: "1",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: tokens.fontWeightMedium,
  },
  recent: {
    display: "block",
    padding: tokens.spacingHorizontalS,
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase200,
  },
  keys: {
    display: "inline-flex",
    gap: tokens.spacingHorizontalXXS,
    "& kbd": {
      border: `1px solid ${tokens.colorNeutralStroke2}`,
      borderRadius: tokens.borderRadiusSmall,
      paddingInline: tokens.spacingHorizontalXS,
      fontFamily: tokens.fontFamilyBase,
    },
  },
  text2: {
    flexShrink: "0",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
});

/**
 * The palette must paint above plugin-supplied chrome, and plugins pick
 * their own z-indices with no host-imposed scale. Until the host publishes
 * one, this sits just below the int32 ceiling so nothing can outbid it by
 * accident.
 */

/**
 * Drop the host's cached files plus every cache the active plugins
 * declared — Python cells and scripts included, because the pyodide
 * plugin opts them in itself.
 */
async function clearCache(app: Molvis | null): Promise<void> {
  try {
    const groups = cacheGroups();
    const before = await Promise.all(groups.map((g) => g.describe()));
    await clearGroups(groups);
    const emptied = before.filter((d) => d !== "empty");
    app?.events.emit("status-message", {
      text:
        emptied.length === 0
          ? "Nothing cached to clear"
          : `Cleared ${emptied.join(", ")}`,
      type: "success",
    });
  } catch (err) {
    app?.events.emit("status-message", {
      text: "Could not clear the cache.",
      detail: commandErrorDetail(err),
      type: "error",
    });
  }
}

function commandErrorDetail(reason: unknown): string {
  const fallback = "Unknown error";
  try {
    // Plugins can supply non-string messages or getters that throw.
    return String(extractMessage(reason)).trim() || fallback;
  } catch {
    return fallback;
  }
}

export interface CommandPaletteProps {
  app: Molvis | null;
  /** A structure is loaded, so it can be exported. */
  canSave: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Switch viewer mode (built-in or plugin). */
  onModeChange?: (mode: string) => void;
  /** Restart the viewer in place. */
  onReload?: () => void;
  /** Open the reset dialog (it owns the destructive choice). */
  onReset?: () => void;
  onOpenFile: () => void;
}

interface PaletteItem {
  disabled?: boolean;
  id: string;
  label: string;
  detail?: string;
  shortcut?: string;
  category: string;
  run: () => unknown;
}

function scoreMatch(query: string, label: string, detail?: string): number {
  const q = query.trim().toLowerCase();
  if (!q) return 1;
  const hay = `${label} ${detail ?? ""}`.toLowerCase();
  if (hay === q) return 100;
  if (hay.startsWith(q)) return 80;
  if (hay.includes(q)) return 50;
  // subsequence
  let i = 0;
  for (const ch of hay) {
    if (ch === q[i]) i += 1;
    if (i >= q.length) return 20;
  }
  return 0;
}

function useStoreTick(subscribe: (l: () => void) => () => void): number {
  const [tick, setTick] = useState(0);
  useEffect(() => subscribe(() => setTick((t) => t + 1)), [subscribe]);
  return tick;
}

function buildPaletteItems(
  app: Molvis | null,
  onModeChange?: (mode: string) => void,
  onReload?: () => void,
  onReset?: () => void,
): PaletteItem[] {
  const items: PaletteItem[] = [];
  // Primary plugin discovery: commands with toolbar metadata.
  // A command that opens a dialog (opensDialog) or switches a mode (label
  // shares the mode tab name) is the single palette row — do not also list
  // that dialog/mode. That was producing two entries for every plugin action.
  const toolbarActions = toolbarActionStore.list();
  const dialogsOpenedByCommand = new Set(
    toolbarActions
      .map((a) => a.opensDialog)
      .filter((id): id is string => typeof id === "string" && id.length > 0),
  );

  for (const action of toolbarActions) {
    if (app && action.isVisible && !action.isVisible(app)) continue;
    items.push({
      id: `cmd:${action.id}`,
      label: action.label,
      detail: action.id,
      category: "Command",
      run: () => app && action.onClick(app, "propagate"),
    });
  }

  for (const d of dialogStore.list()) {
    if (dialogsOpenedByCommand.has(d.id)) continue;
    items.push({
      id: `dialog:${d.id}`,
      label: d.title,
      detail: d.id,
      category: "Dialog",
      run: () => openPluginDialog(d.id),
    });
  }

  // Plugin modes also live in the StructureInspector strip. Skip a mode
  // tab when any palette command already covers it (shared name / mode id).
  for (const tab of modeTabStore.list()) {
    const label = tab.label.toLowerCase();
    const covered = toolbarActions.some((a) => {
      const al = a.label.toLowerCase();
      return (
        a.id.includes(tab.mode) ||
        al.includes(label) ||
        label.includes(al.replace(/^mode:\s*/, ""))
      );
    });
    if (covered) continue;
    items.push({
      id: `mode:${tab.mode}`,
      label: `Mode: ${tab.label}`,
      detail: tab.mode,
      category: "Mode",
      run: () => onModeChange?.(tab.mode),
    });
  }

  for (const p of panelStore.list().filter((x) => x.position === "bottom")) {
    items.push({
      id: `panel:${p.id}`,
      label: `Panel: ${p.title}`,
      detail: p.id,
      category: "Panel",
      run: () => openBottomPanel(p.id),
    });
  }

  // The app's own commands: whatever the registry offers the palette, with
  // its shortcut, disabled while it cannot run.
  if (app) {
    for (const command of paletteCommands(commands, app)) {
      const group = command.name.split(".")[0];
      items.push({
        id: `command:${command.name}`,
        disabled: !command.available,
        label: command.title,
        detail: command.description,
        category: group[0].toUpperCase() + group.slice(1),
        shortcut: command.shortcut && formatShortcut(command.shortcut),
        run: () => app.execute(command.name, {}),
      });
    }
  }

  // Built-in host actions (always available).
  if (app) {
    items.push(
      ...builtinModes.map((mode) => ({
        id: `builtin:mode-${mode.value}`,
        label: `Mode: ${mode.label}`,
        category: "Mode",
        shortcut: mode.shortcut,
        run: () => onModeChange?.(mode.value),
      })),
      {
        id: "builtin:reload",
        label: "Reload MolVis",
        detail: "Restart the viewer without touching stored data",
        category: "Session",
        run: () => onReload?.(),
      },
      {
        id: "builtin:clear-cache",
        label: "Clear cache",
        detail: "Cached files plus plugin caches (Python cells, scripts)",
        category: "Session",
        run: () => clearCache(app),
      },
      {
        id: "builtin:reset",
        label: "Reset MolVis…",
        detail: "Choose what stored data to erase, then restart",
        category: "Session",
        run: () => onReset?.(),
      },
    );
  }

  return items;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({
  app,
  canSave,
  open,
  onOpenChange,
  onModeChange,
  onReload,
  onReset,
  onOpenFile,
}) => {
  const styles = useStyles();

  const [recent, setRecent] = useState<string[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [barBottom, setBarBottom] = useState(0);

  // Where the bar holding the search field ends, for the narrow layout's
  // fixed popup; kept current while the palette is open.
  useLayoutEffect(() => {
    if (!open) return;
    const control = containerRef.current;
    const bar = control?.closest("header") ?? control;
    if (!bar) return;
    const measure = () => setBarBottom(bar.getBoundingClientRect().bottom);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open]);

  // Re-render when any contribution store changes.
  const tickToolbar = useStoreTick((l) => toolbarActionStore.subscribe(l));
  const tickDialog = useStoreTick((l) => dialogStore.subscribe(l));
  const tickMode = useStoreTick((l) => modeTabStore.subscribe(l));
  const tickPanel = useStoreTick((l) => panelStore.subscribe(l));
  const storeTick = tickToolbar + tickDialog + tickMode + tickPanel;

  const plugins = usePluginRuntimeStates();
  const allItems = useMemo(() => {
    void storeTick; // recompute when contribution stores emit
    void open; // command availability (undo, save) is read on opening
    const items = buildPaletteItems(app, onModeChange, onReload, onReset);
    items.push({
      id: "builtin:open",
      label: "Open structure…",
      category: "File",
      run: onOpenFile,
    });
    if (app)
      items.push({
        id: "builtin:export",
        disabled: !canSave,
        label: "Export scene…",
        category: "File",
        run: () => app.events.emit("export-requested", {}),
      });
    return items;
  }, [
    app,
    onModeChange,
    onReload,
    onReset,
    onOpenFile,
    canSave,
    storeTick,
    open,
  ]);

  const filtered = useMemo(() => {
    const scored = allItems
      .map((item) => ({
        item,
        score: scoreMatch(query, item.label, item.detail),
      }))
      .filter((x) => x.score > 0)
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.item.category.localeCompare(b.item.category) ||
          a.item.label.localeCompare(b.item.label),
      );
    const sorted = scored.map((x) => x.item);
    if (query.trim()) return sorted;
    return [
      ...recent.flatMap((id) => sorted.filter((item) => item.id === id)),
      ...sorted.filter((item) => !recent.includes(item.id)),
    ];
  }, [allItems, query, recent]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    setActive(0);
    inputRef.current?.focus();
    const outside = (event: PointerEvent) => {
      if (
        containerRef.current &&
        !event.composedPath().includes(containerRef.current)
      )
        onOpenChange(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, onOpenChange]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(
      `[data-palette-index="${active}"]`,
    );
    el?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const runItem = useCallback(
    async (item: PaletteItem) => {
      if (item.disabled) return;
      onOpenChange(false);
      setRecent((ids) =>
        [item.id, ...ids.filter((id) => id !== item.id)].slice(0, 5),
      );
      try {
        await item.run();
      } catch (err) {
        const text = `Could not run “${item.label}”.`;
        const detail = commandErrorDetail(err);
        if (app)
          app.events.emit("status-message", { text, detail, type: "error" });
        else reportStatus(text, "error", undefined, detail);
      }
    },
    [app, onOpenChange],
  );

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onOpenChange(false);
        return;
      }
      if (e.composedPath()[0] !== inputRef.current) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActive((i) => Math.min(i + 1, Math.max(filtered.length - 1, 0)));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActive((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const item = filtered[active];
        if (item) runItem(item);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, filtered, active, onOpenChange, runItem]);

  return (
    <div ref={containerRef} className={styles.control}>
      <Input
        appearance="underline"
        size="small"
        ref={inputRef}
        contentBefore={<SearchRegular />}
        onClick={() => onOpenChange(true)}
        value={open ? query : ""}
        onChange={(e) => {
          onOpenChange(true);
          setQuery(e.target.value);
          setActive(0);
        }}
        placeholder="Search"
        className={styles.input}
        role="combobox"
        aria-label="Search commands"
        aria-expanded={open}
        aria-activedescendant={
          open && filtered[active] ? `palette-option-${active}` : undefined
        }
        aria-autocomplete="list"
        aria-controls={open ? "molvis-command-palette-list" : undefined}
      />
      {open && (
        <div
          className={styles.popup}
          style={{ "--molvis-palette-top": `${barBottom}px` } as CSSProperties}
        >
          {!query &&
            recent.some((id) => allItems.some((item) => item.id === id)) && (
              <span className={styles.recent}>Recent</span>
            )}
          <div
            id="molvis-command-palette-list"
            ref={listRef}
            role="listbox"
            aria-label="Commands"
            className={styles.scrollArea}
          >
            {filtered.length === 0 ? (
              <PanelEmpty
                onClear={() => {
                  setQuery("");
                  setActive(0);
                  inputRef.current?.focus();
                }}
              >
                No commands match “{query}”.
              </PanelEmpty>
            ) : (
              filtered.map((item, index) => (
                <div key={item.id}>
                  {!query &&
                    recent.length > 0 &&
                    index ===
                      recent.filter((id) =>
                        filtered.some((item) => item.id === id),
                      ).length && <Divider />}
                  <Button
                    key={item.id}
                    disabled={item.disabled}
                    role="option"
                    id={`palette-option-${index}`}
                    aria-selected={index === active}
                    data-palette-index={index}
                    className={mergeClasses(
                      styles.button,
                      index === active ? styles.button2 : styles.button3,
                    )}
                    onMouseEnter={() => setActive(index)}
                    onClick={() => runItem(item)}
                    appearance="subtle"
                    size="small"
                  >
                    <span className={styles.label}>
                      {item.label.includes(": ")
                        ? item.label
                        : `${item.category}: ${item.label}`}
                    </span>
                    <span className={styles.text2}>
                      {item.shortcut ? (
                        <span className={styles.keys}>
                          {item.shortcut.split("+").map((key) => (
                            <kbd key={key}>{key}</kbd>
                          ))}
                        </span>
                      ) : (
                        plugins.find(
                          (plugin) =>
                            plugin.id && item.detail?.startsWith(plugin.id),
                        )?.name
                      )}
                    </span>
                  </Button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/** Global hotkey: Ctrl/Cmd+Shift+P opens the command palette. */
export function useCommandPaletteHotkey(
  onOpen: () => void,
  enabled = true,
): void {
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const mod = isCtrlOrMeta(e);
      if (!mod || !e.shiftKey) return;
      if (e.key.toLowerCase() !== "p") return;
      // Avoid clashing with browser print when only Ctrl+P (no shift).
      e.preventDefault();
      e.stopPropagation();
      onOpen();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onOpen, enabled]);
}
