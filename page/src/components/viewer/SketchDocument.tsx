import {
  Button,
  makeStyles,
  Spinner,
  tokens,
} from "@fluentui/react-components";
import { saveBlob } from "@molcrafts/molvis-core/save-file";
import { SketchComposer } from "@molcrafts/molvis-sketch";
import {
  BoardEndpoint,
  type LinkState,
  SketchStageLink,
  StageEndpoint,
} from "@molcrafts/molvis-sketch-viewer/link";
import type { Molvis } from "@molcrafts/molvis-stage";
import { ErrorBar } from "@molcrafts/ui/react-error";
import { useEffect, useRef, useState } from "react";

const useStyles = makeStyles({
  column: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    width: "100%",
    minHeight: 0,
    minWidth: 0,
  },
  status: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    paddingInline: tokens.spacingHorizontalM,
    paddingBlock: tokens.spacingVerticalXS,
  },
  board: { flex: 1, minHeight: 0, minWidth: 0, display: "flex" },
  error: {
    display: "flex",
    alignItems: "start",
    gap: tokens.spacingHorizontalS,
    padding: tokens.spacingHorizontalXS,
  },
});

export interface SketchDocumentProps {
  /** The workbench's stage, whose scene the drawing is kept in step with. */
  app: Molvis | null;
}

/**
 * The 2D sketch as a workbench document, kept in step with the 3D scene:
 * a drawing enters the scene's pipeline flat and without hydrogens, and the
 * pipeline's steps (add hydrogens, conformer, optimize) make the 3D
 * structure; an edit in 3D comes back to the drawing. Opened beside a scene
 * that already holds atoms, the drawing first takes on that scene.
 */
export function SketchDocument({ app }: SketchDocumentProps) {
  const styles = useStyles();
  const host = useRef<HTMLDivElement>(null);
  const [composer] = useState(
    () =>
      new SketchComposer({ gui: true, mode: "edit", onExportFile: saveBlob }),
  );
  const [state, setState] = useState<LinkState>({ kind: "ready" });
  const [link, setLink] = useState<SketchStageLink | null>(null);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    composer.mount(element);
    return () => composer.unmount();
  }, [composer]);

  useEffect(() => {
    if (!app) return;
    const board = composer.board;
    const next = new SketchStageLink(
      new BoardEndpoint(board),
      new StageEndpoint(app, () => board.getMoleculeData()),
      setState,
    );
    setLink(next);
    void next.start({
      from: app.world.sceneIndex.atomCount > 0 ? "stage" : "sketch",
    });
    return () => {
      void next.stop();
      setLink(null);
    };
  }, [app, composer]);

  return (
    <div className={styles.column}>
      {state.kind === "syncing" && (
        <div className={styles.status} role="status">
          <Spinner size="extra-tiny" />
          {state.target === "stage"
            ? "Updating the 3D structure…"
            : "Updating the drawing…"}
        </div>
      )}
      {state.kind === "error" && (
        <div className={styles.error}>
          <ErrorBar
            sentence={
              state.source === "sketch"
                ? "Could not update the 3D structure from the drawing."
                : "Could not update the drawing from the 3D structure."
            }
            detail={state.message}
          />
          {link && (
            <Button
              size="small"
              onClick={() => void link.syncFrom(state.source)}
            >
              Try again
            </Button>
          )}
        </div>
      )}
      <div ref={host} className={styles.board} />
    </div>
  );
}
