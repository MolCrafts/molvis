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

import type { PipelineEntry } from "@molcrafts/molvis-stage";

import type React from "react";

const useStyles = makeStyles({
  ul: {
    listStyleType: "disc",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
    paddingLeft: tokens.spacingHorizontalXXL,
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
  },
  li: { color: tokens.colorNeutralForeground2 },
});

interface DeleteConfirmDialogProps {
  open: boolean;
  modifier: PipelineEntry;
  descendants: PipelineEntry[];
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export const DeleteConfirmDialog: React.FC<DeleteConfirmDialogProps> = ({
  open,
  modifier,
  descendants,
  busy,
  onConfirm,
  onCancel,
}) => {
  const styles = useStyles();

  return (
    <Dialog
      open={open}
      onOpenChange={(_, { open: isOpen }) => !isOpen && onCancel()}
      modalType="alert"
    >
      <DialogSurface>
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
            Delete {modifier.name}?
          </DialogTitle>
          <DialogContent>
            <p>This will also delete the following dependent modifiers:</p>
            <ul className={styles.ul}>
              {descendants.map((desc) => (
                <li key={desc.id} className={styles.li}>
                  {desc.name}
                </li>
              ))}
            </ul>
          </DialogContent>
          <DialogActions>
            <Button
              disabled={busy}
              onClick={onCancel}
              appearance="secondary"
              size="small"
            >
              Cancel
            </Button>
            <Button
              disabled={busy}
              onClick={onConfirm}
              appearance="secondary"
              size="small"
            >
              {busy ? "Deleting…" : "Delete All"}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};
