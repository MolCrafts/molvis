import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  makeStyles,
  mergeClasses,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { ArrowMinimizeRegular, OpenRegular } from "@fluentui/react-icons";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { saveBlob } from "@molcrafts/molvis-core/save-file";
import {
  type MoleculeData,
  type SketchBoardState,
  SketchComposer,
} from "@molcrafts/molvis-sketch";
import { SketchEditor } from "@molcrafts/molvis-sketch-viewer/editor";

import {
  forwardRef,
  type ReactNode,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

const useStyles = makeStyles({
  column: {
    display: "flex",
    height: "100%",
    minHeight: "0px",
    width: "100%",
    minWidth: "0px",
    flex: "1",
    flexDirection: "column",
  },
  button: { "& svg": { flexShrink: "0" } },
  column2: {
    display: "flex",
    minHeight: "0px",
    width: "100%",
    minWidth: "0px",
    flex: "1",
    flexDirection: "column",
    overflow: "hidden",
  },
  overlay: {
    visibility: "hidden",
    pointerEvents: "none",
    position: "absolute",
    height: "0px",
    minHeight: "0px",
    overflow: "hidden",
    padding: 0,
  },
  dialogBody: {
    flex: 1,
    minHeight: 0,
    gridTemplateRows: "auto minmax(0, 1fr)",
  },
  dialogSurface: {
    display: "flex",
    height: "min(92vh, 900px)",
    width: "min(94vw, 1400px)",
    maxWidth: "none",
    flexDirection: "column",
    gap: 0,
    overflow: "hidden",
    padding: tokens.spacingHorizontalM,
    "@media (min-width: 640px)": { maxWidth: "none" },
  },
});

export interface MolvisSketchRef {
  getMoleculeData(): MoleculeData | null;
  toFrame(): Frame | null;
  getState(): SketchBoardState | null;
  toSvg(): string | null;
  toPng(): Promise<Blob | null>;
}

export interface MolvisSketchProps {
  minHeight?: number;
  disabled?: boolean;
  /**
   * Host-only icon actions injected into the sketch common rail `extraSlot`
   * (layout slot — never overlaid on top of chem tools). e.g. generate-3D.
   */
  extraActions?: ReactNode;
  /** Host-specific file sink. Browser downloads are used when omitted. */
  onExportFile?: (blob: Blob, filename: string) => void | Promise<void>;
  /** Whether the editor can move into a page-level modal. Default true. */
  allowPopout?: boolean;
  className?: string;
}

/**
 * React host for `@molcrafts/molvis-sketch` {@link SketchComposer}.
 *
 * - Chrome lives in sketch (`gui: true`); page does not reimplement rails.
 * - The composer inherits its engine theme properties from the page.
 * - Pop-out / generate-3D: portal into `composer.extraSlot` (common rail end).
 * - Pop-out reparents a stable shell node (no remount). Shell is moved **back
 *   to the inline anchor before** the dialog unmounts so React never discards
 *   the board with the portal content.
 */
export const MolvisSketch = forwardRef<MolvisSketchRef, MolvisSketchProps>(
  (
    {
      minHeight = 240,
      disabled = false,
      extraActions,
      onExportFile,
      allowPopout = true,
      className,
    },
    ref,
  ) => {
    const styles = useStyles();

    const inlineAnchorRef = useRef<HTMLDivElement>(null);
    const onExportFileRef = useRef(onExportFile);
    onExportFileRef.current = onExportFile;

    // Imperative shell so pop-out can reparent without React unmounting the board.
    const shellRef = useRef<HTMLDivElement | null>(null);
    if (shellRef.current === null && typeof document !== "undefined") {
      const shell = document.createElement("div");
      shell.className = styles.column;
      shellRef.current = shell;
    }

    const [composer] = useState(
      () =>
        new SketchComposer({
          gui: true,
          mode: "edit",
          onExportFile: (blob, filename) =>
            onExportFileRef.current
              ? onExportFileRef.current(blob, filename)
              : saveBlob(blob, filename),
        }),
    );
    const [poppedOut, setPoppedOut] = useState(false);
    const [extraSlot, setExtraSlot] = useState<HTMLElement | null>(null);

    useImperativeHandle(
      ref,
      () => ({
        getMoleculeData() {
          const data = composer.board.getMoleculeData();
          if (data.atoms.length === 0) return null;
          return data;
        },
        toFrame() {
          if (composer.board.getMoleculeData().atoms.length === 0) return null;
          return composer.board.toFrame();
        },
        getState() {
          return composer.board.getState();
        },
        toSvg() {
          if (!composer.board.hasContent()) return null;
          return composer.board.toSvg();
        },
        async toPng() {
          if (!composer.board.hasContent()) return null;
          return composer.board.toPng();
        },
      }),
      [composer],
    );

    useEffect(() => {
      const shell = shellRef.current;
      if (!shell) return;
      const editor = new SketchEditor(composer);
      editor.mount(shell);
      setExtraSlot(composer.extraSlot);
      return () => {
        void editor.destroy();
        composer.unmount();
        setExtraSlot(null);
      };
    }, [composer]);

    /** The composer observes its own stage when the shell changes parents. */
    const reparentShell = useCallback((target: HTMLElement | null) => {
      const shell = shellRef.current;
      if (!shell || !target) return;
      if (shell.parentElement !== target) {
        target.appendChild(shell);
      }
    }, []);

    // Inline parking when not popped out (also after return).
    useLayoutEffect(() => {
      if (poppedOut) return;
      reparentShell(inlineAnchorRef.current);
    }, [poppedOut, reparentShell]);

    /**
     * Close path: move shell back to the inline anchor *before* React tears
     * down DialogContent (which would remove shell from the document tree).
     */
    const handleOpenChange = useCallback(
      (open: boolean) => {
        if (!open) {
          reparentShell(inlineAnchorRef.current);
        }
        setPoppedOut(open);
      },
      [reparentShell],
    );

    useEffect(() => {
      composer.setDisabled(disabled);
    }, [composer, disabled]);

    const hostActions =
      extraSlot &&
      (allowPopout || extraActions) &&
      createPortal(
        <>
          {allowPopout && !poppedOut && (
            <Tooltip content="Pop out sketch" relationship="label">
              <Button
                disabled={disabled}
                className={styles.button}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  handleOpenChange(true);
                }}
                onPointerDown={(event) => event.stopPropagation()}
                appearance="subtle"
                size="small"
              >
                <OpenRegular />
              </Button>
            </Tooltip>
          )}
          {extraActions}
        </>,
        extraSlot,
      );

    return (
      <>
        {hostActions}
        <div
          ref={inlineAnchorRef}
          className={mergeClasses(
            styles.column2,
            // Keep in layout tree for reparent target; hide only visually when
            // the board lives in the dialog.
            poppedOut && styles.overlay,
            className,
          )}
          style={{ minHeight: poppedOut ? 0 : minHeight }}
          aria-hidden={poppedOut || undefined}
        />
        <Dialog
          open={poppedOut}
          onOpenChange={(_, data) => handleOpenChange(data.open)}
        >
          <DialogSurface
            aria-label="2D molecule sketch"
            className={styles.dialogSurface}
          >
            <DialogBody className={styles.dialogBody}>
              <DialogTitle
                action={
                  <Tooltip
                    content="Return sketch to panel"
                    relationship="label"
                  >
                    <DialogTrigger action="close">
                      <Button
                        appearance="subtle"
                        size="small"
                        icon={<ArrowMinimizeRegular />}
                      />
                    </DialogTrigger>
                  </Tooltip>
                }
              >
                2D molecule sketch
              </DialogTitle>
              <DialogContent className={styles.column2}>
                <div ref={reparentShell} className={styles.column2} />
              </DialogContent>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      </>
    );
  },
);

MolvisSketch.displayName = "MolvisSketch";
