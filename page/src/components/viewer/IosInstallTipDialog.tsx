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
  tokens,
} from "@fluentui/react-components";

import { iosAddToHomeHint } from "@/lib/platform";

const useStyles = makeStyles({
  instructions: { display: "grid", gap: tokens.spacingVerticalS },
});

interface IosInstallTipDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * iOS has no beforeinstallprompt — explain Add to Home Screen and its limits.
 */
export function IosInstallTipDialog({
  open,
  onOpenChange,
}: IosInstallTipDialogProps): React.ReactElement {
  const styles = useStyles();
  return (
    <Dialog open={open} onOpenChange={(_, data) => onOpenChange(data.open)}>
      <DialogSurface>
        <DialogBody>
          <DialogTitle>Add MolVis to Home Screen</DialogTitle>
          <DialogContent className={styles.instructions}>
            <p>{iosAddToHomeHint()}</p>
            <p>Use Open file to load a structure.</p>
          </DialogContent>
          <DialogActions>
            <DialogTrigger disableButtonEnhancement>
              <Button>Got it</Button>
            </DialogTrigger>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
