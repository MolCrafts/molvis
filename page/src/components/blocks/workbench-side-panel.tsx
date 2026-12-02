import { makeStyles, mergeClasses, tokens } from "@fluentui/react-components";

/**
 * One persistent side-panel state owner that changes presentation without
 * remounting its contents. Wide layouts align it over a resizable shell slot;
 * narrow layouts turn the same DOM subtree into a modal edge drawer.
 *
 * Escape never closes a side panel — the canvas owns Esc. Narrow drawers
 * close via the scrim or the rail handle.
 */

import * as React from "react";

const useStyles = makeStyles({
  column: {
    position: "absolute",
    insetBlock: "0px",
    width: "var(--molvis-rail-width)",
    zIndex: "10",
    display: "flex",
    minWidth: "0px",
    flexDirection: "column",
    overflow: "hidden",
    backgroundColor: tokens.colorNeutralBackground1,
  },
  content: {
    outlineStyle: "none",
    ":focus": { outlineStyle: "none" },
    ":focus-visible": { outlineStyle: "none" },
  },
  content2: { left: "0px" },
  content3: { right: "0px" },
  content4: {
    zIndex: "30",
    width: "min(100%, 22.5rem)",
    boxShadow: tokens.shadow16,
    transform: "none",
  },
  content5: { visibility: "hidden", pointerEvents: "none" },
});

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "[href]",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

export interface WorkbenchSidePanelProps {
  children: React.ReactNode;
  drawer: boolean;
  /**
   * Committed inline width (e.g. `"18%"`). Applied imperatively so live
   * resize can update the rail width via `panelRef` without React re-render
   * clobbering the drag position.
   */
  inlineWidth: string;
  label: string;
  open: boolean;
  panelRef: React.RefObject<HTMLElement | null>;
  side: "left" | "right";
}

export function WorkbenchSidePanel({
  children,
  drawer,
  inlineWidth,
  label,
  open,
  panelRef,
  side,
}: WorkbenchSidePanelProps): React.JSX.Element {
  const styles = useStyles();

  const restoreFocusRef = React.useRef<HTMLElement | null>(null);
  const wasModalOpenRef = React.useRef(false);
  const modalOpen = drawer && open;

  // Committed width only — never put width in JSX `style`, or every React
  // commit overwrites the live value written during drag by WorkbenchShell.
  React.useLayoutEffect(() => {
    const panel = panelRef.current;
    panel?.style.setProperty("--molvis-rail-width", inlineWidth);
  }, [inlineWidth, panelRef]);

  React.useEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    if (modalOpen) {
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-modal", "true");
    } else {
      panel.removeAttribute("role");
      panel.removeAttribute("aria-modal");
    }
  }, [modalOpen, panelRef]);

  React.useEffect(() => {
    if (modalOpen && !wasModalOpenRef.current) {
      restoreFocusRef.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      const frame = requestAnimationFrame(() => panelRef.current?.focus());
      wasModalOpenRef.current = true;
      return () => cancelAnimationFrame(frame);
    }

    if (!modalOpen && wasModalOpenRef.current) {
      const restoreTarget = restoreFocusRef.current;
      if (restoreTarget?.isConnected && restoreTarget.offsetParent !== null) {
        restoreTarget.focus();
      }
      restoreFocusRef.current = null;
      wasModalOpenRef.current = false;
    }
  }, [modalOpen, panelRef]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (!modalOpen || event.key !== "Tab") return;

    const focusable = Array.from(
      panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR) ?? [],
    ).filter((element) => element.offsetParent !== null);
    if (focusable.length === 0) {
      event.preventDefault();
      panelRef.current?.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <aside
      ref={panelRef}
      aria-hidden={!open}
      aria-label={label}
      inert={!open ? true : undefined}
      tabIndex={modalOpen ? -1 : undefined}
      onKeyDown={handleKeyDown}
      data-slot={side === "left" ? "workbench-left" : "workbench-right"}
      className={mergeClasses(
        styles.column,
        styles.content,
        side === "left" ? styles.content2 : styles.content3,
        drawer && styles.content4,
        !open && styles.content5,
      )}
    >
      <React.Activity mode={open ? "visible" : "hidden"}>
        {children}
      </React.Activity>
    </aside>
  );
}
