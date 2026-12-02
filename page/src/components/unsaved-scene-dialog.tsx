import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  makeStyles,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";

import type { Molvis } from "@molcrafts/molvis-stage";

const useStyles = makeStyles({
  dialogSurface: {
    maxWidth: "28rem",
    gap: tokens.spacingHorizontalM,
    padding: tokens.spacingHorizontalL,
  },
  text: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  grid: {
    display: "grid",
    width: "100%",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalSNudge,
  },
  grid2: {
    display: "grid",
    width: "100%",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalSNudge,
  },
  button: { width: "100%" },
});

/** True when the working tree has edits not yet committed to molrs HEAD. */
export function sceneHasUnsavedEdits(app: Molvis | null): boolean {
  return app?.world.sceneIndex.hasUnsavedChanges ?? false;
}

interface UnsavedSceneDialogProps {
  open: boolean;
  title?: string;
  description?: string;
  busy?: boolean;
  onCancel: () => void;
  onSave: () => void;
  /**
   * When set, shows a three-way wipe gate (Save / Don’t save / Cancel).
   * Omit for commit-required flows (Save / Cancel only) — never silent
   * commit; the user must choose Save or Cancel.
   */
  onDiscard?: () => void;
  /** Primary button label. Defaults to "Save". */
  saveLabel?: string;
}

/**
 * Gate for actions that need a decision about uncommitted working-tree edits.
 *
 * - With {@link onDiscard}: destructive wipe (load replace, reset, …).
 * - Without {@link onDiscard}: commit-required (optimize, …) — Save or Cancel.
 */
export const UnsavedSceneDialog: React.FC<UnsavedSceneDialogProps> = ({
  open,
  title = "Unsaved scene edits",
  description = "The canvas has unsaved changes. Save (Ctrl+S) keeps them; Don’t save discards them.",
  busy = false,
  onCancel,
  onSave,
  onDiscard,
  saveLabel = "Save",
}) => {
  const styles = useStyles();

  const threeWay = onDiscard !== undefined;
  return (
    <Dialog
      open={open}
      onOpenChange={(_, { open: next }) => {
        if (!next && !busy) onCancel();
      }}
    >
      <DialogSurface className={styles.dialogSurface} aria-busy={busy}>
        <DialogBody>
          <DialogTitle
            action={
              busy ? undefined : (
                <Tooltip content="Close dialog" relationship="label">
                  <DialogTrigger action="close" disableButtonEnhancement>
                    <Button appearance="subtle" icon={<DismissRegular />} />
                  </DialogTrigger>
                </Tooltip>
              )
            }
          >
            {title}
          </DialogTitle>
          <DialogContent>
            <p className={styles.text}>{description}</p>
          </DialogContent>
          <DialogActions>
            <div className={threeWay ? styles.grid : styles.grid2}>
              <Button
                className={styles.button}
                disabled={busy}
                onClick={onSave}
                appearance="primary"
                size="small"
              >
                {saveLabel}
              </Button>
              {threeWay && (
                <Button
                  className={styles.button}
                  disabled={busy}
                  onClick={onDiscard}
                  appearance="primary"
                  size="small"
                >
                  Don’t save
                </Button>
              )}
              <Button
                className={styles.button}
                disabled={busy}
                onClick={onCancel}
                appearance="primary"
                size="small"
              >
                Cancel
              </Button>
            </div>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};
