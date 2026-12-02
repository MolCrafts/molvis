import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  makeStyles,
  mergeClasses,
  shorthands,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowClockwiseRegular,
  ArrowExpandRegular,
  DismissRegular,
} from "@fluentui/react-icons";

import { ErrorBar } from "@molcrafts/ui/react-error";
import type React from "react";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ViewerOperationState } from "@/components/viewer/ViewerOperationState";
import { usePointerDrag } from "@/hooks/usePointerDrag";
import { ResultCommands } from "./ResultSection";

const useStyles = makeStyles({
  // A scoped attribute selector keeps the chart box sized to its parent after Vega injects its stylesheet.
  chartHost: {
    backgroundColor: tokens.colorNeutralForegroundStaticInverted,
    border: `1px solid ${tokens.colorNeutralStroke2}`,
    "&[data-molvis-chart-host]": {
      position: "absolute",
      inset: 0,
      display: "block",
      width: "auto",
      height: "auto",
      minWidth: 0,
      minHeight: 0,
      overflow: "hidden",
      boxSizing: "border-box",
    },
  },
  content: {
    position: "relative",
    height: "100%",
    width: "100%",
    minHeight: "0px",
    minWidth: "0px",
    overflow: "hidden",
  },
  row: {
    position: "absolute",
    inset: "0px",
    zIndex: "10",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: tokens.colorNeutralBackground1,
    padding: tokens.spacingHorizontalS,
  },
  content2: {
    position: "relative",
    aspectRatio: "1.25",
    minHeight: "14rem",
    width: "100%",
  },
  dialogSurface: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalS,
    overflow: "hidden",
    padding: tokens.spacingHorizontalM,
    "@media (min-width: 640px)": { maxWidth: "none" },
  },
  content3: {
    position: "relative",
    minHeight: "0px",
    width: "100%",
    flex: "1",
  },
  dialogBody: {
    flex: 1,
    minHeight: 0,
    gridTemplateRows: "auto minmax(0, 1fr)",
  },
  dialogContent: { display: "flex", flexDirection: "column", minHeight: 0 },
  chartMount: { height: "100%", minHeight: "0px" },
  hr: {
    position: "absolute",
    top: "12px",
    right: "0px",
    bottom: "12px",
    width: "8px",
    cursor: "ew-resize",
    touchAction: "none",
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("0px"),
  },
  hr2: {
    position: "absolute",
    right: "12px",
    bottom: "0px",
    left: "12px",
    height: "8px",
    cursor: "ns-resize",
    touchAction: "none",
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("0px"),
  },
  button: {
    position: "absolute",
    right: "0px",
    bottom: "0px",
    height: "16px",
    width: "16px",
    cursor: "nwse-resize",
    touchAction: "none",
    backgroundColor: "transparent",
    padding: 0,
    ":hover": { backgroundColor: "transparent" },
  },
  overlay: {
    pointerEvents: "none",
    position: "absolute",
    right: "4px",
    bottom: "8px",
    display: "block",
    height: "1px",
    width: "12px",
    transformOrigin: "100% 100%",
    rotate: "calc(45deg * -1)",
    backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralForeground2} 60%, transparent)`,
  },
  overlay2: {
    pointerEvents: "none",
    position: "absolute",
    right: "4px",
    bottom: "4px",
    display: "block",
    height: "1px",
    width: "8px",
    transformOrigin: "100% 100%",
    rotate: "calc(45deg * -1)",
    backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralForeground2} 60%, transparent)`,
  },
});

/**
 * Imperative chart lifecycle used by {@link AnalysisChart}.
 * Each mount of the host (inline or modal) calls `mount` once and
 * `dispose` on teardown — charts that hold Vega views must not share
 * a container across both hosts.
 */
export interface AnalysisChartController {
  mount: (el: HTMLElement) => {
    ready: () => Promise<void>;
    dispose: () => void;
  };
}

interface AnalysisChartProps {
  /** Build the chart into `el`; return a dispose handle. */
  controller: AnalysisChartController;
  /** Re-mount key — change when data/config identity changes. */
  chartKey: string | number;
  title?: string;
  /** Fixed height class for the inline host. Default fills a tall sidebar slot. */
  className?: string;
}

const MODAL_DEFAULT = { w: 720, h: 520 };
const MODAL_MIN = { w: 360, h: 280 };

function ChartMount({
  controller,
  chartKey,
  label,
  className,
}: {
  controller: AnalysisChartController;
  chartKey: string | number;
  label: string;
  className?: string;
}) {
  const styles = useStyles();

  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [mountError, setMountError] = useState<string | null>(null);

  useEffect(() => {
    const el = host;
    if (!el) return;

    setReady(false);
    setMountError(null);
    // Clear any prior SVG before remount (dispose should already do this).
    // `chartKey` is recorded so identity changes force a full remount.

    el.replaceChildren();
    let handle: ReturnType<AnalysisChartController["mount"]>;
    try {
      handle = controller.mount(el);
    } catch (error) {
      setMountError(
        error instanceof Error ? error.message || error.name : String(error),
      );
      return;
    }

    let disposed = false;
    void handle
      .ready()
      .then(() => {
        if (disposed) return;
        setReady(true);
      })
      .catch((error) => {
        if (disposed) return;
        setReady(false);
        setMountError(
          error instanceof Error ? error.message || error.name : String(error),
        );
      });

    return () => {
      disposed = true;
      handle.dispose();
      el.replaceChildren();
    };
  }, [host, controller]);

  return (
    <div
      aria-busy={!ready && mountError === null}
      className={mergeClasses(
        // Layout box for the rail / modal. molplot measures this host via
        // getBoundingClientRect + ResizeObserver — it must track the panel,
        // not shrink-wrap the SVG (see host styles below).
        styles.content,
        className,
      )}
    >
      <div
        key={JSON.stringify([chartKey, attempt])}
        ref={setHost}
        role="img"
        aria-label={label}
        data-molvis-chart-host=""
        className={styles.chartHost}
      />
      {!ready && (
        <div className={styles.row}>
          {mountError !== null ? (
            <>
              <Tooltip relationship="label" content="Refresh chart">
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<ArrowClockwiseRegular />}
                  onClick={() => setAttempt((value) => value + 1)}
                />
              </Tooltip>
              <ErrorBar
                sentence="Chart could not render."
                detail={mountError}
              />
            </>
          ) : (
            <ViewerOperationState phase="loading" message="Rendering chart…" />
          )}
        </div>
      )}
    </div>
  );
}

type ResizeEdge = "e" | "s" | "se";

/**
 * Shared analysis-panel chart host:
 * - fills its container (callers size the outer box)
 * - optional pop-out modal with a larger remount of the same chart
 * - modal is drag-resizable from edges / SE corner
 */
export const AnalysisChart: React.FC<AnalysisChartProps> = ({
  controller,
  chartKey,
  title = "Chart",
  className,
}) => {
  const styles = useStyles();

  const commands = useContext(ResultCommands);
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState(MODAL_DEFAULT);
  /** Which edge is being dragged and the size the drag started from. */
  const dragRef = useRef<{
    edge: ResizeEdge;
    startW: number;
    startH: number;
  } | null>(null);

  const onOpenChange = useCallback((next: boolean) => {
    setOpen(next);
    if (next) setSize(MODAL_DEFAULT);
  }, []);

  const { onPointerDown: beginResize } = usePointerDrag({
    onMove: (event, origin) => {
      const drag = dragRef.current;
      if (!drag) return;
      const dx = event.clientX - origin.x;
      const dy = event.clientY - origin.y;
      const maxW = Math.min(window.innerWidth - 32, window.innerWidth * 0.96);
      const maxH = Math.min(window.innerHeight - 32, window.innerHeight * 0.92);
      setSize({
        w:
          drag.edge === "s"
            ? drag.startW
            : Math.min(maxW, Math.max(MODAL_MIN.w, drag.startW + dx)),
        h:
          drag.edge === "e"
            ? drag.startH
            : Math.min(maxH, Math.max(MODAL_MIN.h, drag.startH + dy)),
      });
    },
    onEnd: () => {
      dragRef.current = null;
    },
  });

  const onResizePointerDown = useCallback(
    (edge: ResizeEdge) => (event: React.PointerEvent) => {
      event.stopPropagation();
      dragRef.current = { edge, startW: size.w, startH: size.h };
      beginResize(event);
    },
    [beginResize, size.h, size.w],
  );

  const resizeByKeyboard = useCallback(
    (edge: ResizeEdge, event: React.KeyboardEvent) => {
      let dw = 0;
      let dh = 0;
      if (edge !== "s") {
        if (event.key === "ArrowRight") dw = 16;
        if (event.key === "ArrowLeft") dw = -16;
      }
      if (edge !== "e") {
        if (event.key === "ArrowDown") dh = 16;
        if (event.key === "ArrowUp") dh = -16;
      }
      if (dw === 0 && dh === 0) return;
      event.preventDefault();
      const maxW = Math.min(window.innerWidth - 32, window.innerWidth * 0.96);
      const maxH = Math.min(window.innerHeight - 32, window.innerHeight * 0.92);
      setSize((current) => ({
        w: Math.min(maxW, Math.max(MODAL_MIN.w, current.w + dw)),
        h: Math.min(maxH, Math.max(MODAL_MIN.h, current.h + dh)),
      }));
    },
    [],
  );

  return (
    <>
      <div
        className={mergeClasses(
          // Default inline footprint: full width, tall enough for readable axes.
          styles.content2,
          className,
        )}
      >
        <ChartMount
          controller={controller}
          chartKey={`inline-${chartKey}`}
          label={title}
        />
        {commands &&
          createPortal(
            <Tooltip content="Pop out chart" relationship="label">
              <Button
                appearance="subtle"
                size="small"
                icon={<ArrowExpandRegular />}
                onClick={() => setOpen(true)}
              />
            </Tooltip>,
            commands,
          )}
      </div>

      <Dialog open={open} onOpenChange={(_, { open }) => onOpenChange(open)}>
        <DialogSurface
          className={styles.dialogSurface}
          style={{
            width: size.w,
            height: size.h,
            maxWidth: "96vw",
            maxHeight: "92vh",
          }}
        >
          <DialogBody className={styles.dialogBody}>
            <DialogTitle
              action={
                <Tooltip content="Close chart" relationship="label">
                  <Button
                    type="button"
                    icon={<DismissRegular />}
                    onClick={() => setOpen(false)}
                    appearance="subtle"
                    size="small"
                  />
                </Tooltip>
              }
            >
              {title}
            </DialogTitle>
            <DialogContent className={styles.dialogContent}>
              <div className={styles.content3}>
                {open && (
                  <ChartMount
                    controller={controller}
                    // Size changes are handled by molplot's ResizeObserver — do
                    // not fold size into chartKey or every drag frame remounts.
                    chartKey={`modal-${chartKey}`}
                    label={title}
                    className={styles.chartMount}
                  />
                )}
              </div>
              {/* Resize handles — the ARIA window-splitter pattern: a focusable
              separator (an <hr> already carries that role) named by aria-label
              and reporting its extent through aria-valuemin/max/now. The value
              trio is the keyboard contract, not decoration — dropping it leaves
              arrow-key resizing silent. */}
              <hr
                aria-label="Resize chart width"
                aria-orientation="vertical"
                aria-valuemin={MODAL_MIN.w}
                aria-valuemax={
                  typeof window === "undefined"
                    ? 4096
                    : Math.round(window.innerWidth * 0.96)
                }
                aria-valuenow={size.w}
                tabIndex={0}
                className={styles.hr}
                onPointerDown={onResizePointerDown("e")}
                onKeyDown={(event) => resizeByKeyboard("e", event)}
              />
              <hr
                aria-label="Resize chart height"
                aria-orientation="horizontal"
                aria-valuemin={MODAL_MIN.h}
                aria-valuemax={
                  typeof window === "undefined"
                    ? 4096
                    : Math.round(window.innerHeight * 0.92)
                }
                aria-valuenow={size.h}
                tabIndex={0}
                className={styles.hr2}
                onPointerDown={onResizePointerDown("s")}
                onKeyDown={(event) => resizeByKeyboard("s", event)}
              />
              <Button
                aria-label="Resize chart width and height"
                className={styles.button}
                onPointerDown={onResizePointerDown("se")}
                onKeyDown={(event) => resizeByKeyboard("se", event)}
                appearance="subtle"
                size="small"
              >
                {/* Grip mark: two diagonal ticks at the SE corner */}
                <span className={styles.overlay} />
                <span className={styles.overlay2} />
              </Button>
            </DialogContent>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
};
