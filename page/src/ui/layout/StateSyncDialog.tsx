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
} from "@fluentui/react-components";
import { DismissRegular, SpinnerIosRegular } from "@fluentui/react-icons";

import type React from "react";

import { ViewerOperationState } from "@/components/viewer/ViewerOperationState";
import type { BackendStateSyncFeedback } from "@/hooks/useBackendStateSync";

const useStyles = makeStyles({
  dialogSurface: { maxWidth: "28rem" },
  loader2: {
    animationName: { to: { transform: "rotate(360deg)" } },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});

export interface StateSyncDialogProps {
  open: boolean;
  /** In-dialog apply progress/error only (tips go to the bottom status bar). */
  feedback: BackendStateSyncFeedback | null;
  onKeepLocal(): void;
  onApplyBackend(): void;
}

/**
 * Shown only when the canvas already has a structure or a modifier and
 * Python hands over a scene. Two choices: keep the canvas, or replace it.
 */
export const StateSyncDialog: React.FC<StateSyncDialogProps> = ({
  open,
  feedback,
  onKeepLocal,
  onApplyBackend,
}) => {
  const styles = useStyles();

  const applying = feedback?.phase === "running";

  return (
    <Dialog
      open={open}
      onOpenChange={(_, { open: next }) => {
        if (!next && !applying) onKeepLocal();
      }}
    >
      <DialogSurface className={styles.dialogSurface}>
        <DialogBody>
          <DialogTitle
            action={
              <Tooltip content="Close dialog" relationship="label">
                <DialogTrigger action="close" disableButtonEnhancement>
                  <Button appearance="subtle" icon={<DismissRegular />} />
                </DialogTrigger>
              </Tooltip>
            }
          >
            Replace the scene?
          </DialogTitle>
          <DialogContent>
            <p>Keep this canvas, or use Python's.</p>
            {feedback && feedback.phase !== "success" && (
              <ViewerOperationState {...feedback} />
            )}
          </DialogContent>
          <DialogActions>
            <Button
              onClick={onKeepLocal}
              disabled={applying}
              appearance="secondary"
              size="small"
            >
              Keep
            </Button>
            <Button
              onClick={onApplyBackend}
              disabled={applying}
              aria-busy={applying}
              appearance="primary"
              size="small"
            >
              {applying && <SpinnerIosRegular className={styles.loader2} />}
              {applying ? "Replacing…" : "Replace"}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};
