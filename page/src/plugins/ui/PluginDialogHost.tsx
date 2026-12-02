import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  makeStyles,
  Tooltip,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";

import type { Molvis } from "@molcrafts/molvis-stage";

import type React from "react";

import { closePluginDialog } from "@/plugins/contributions/dialog_host";
import { useOpenPluginDialogId, usePluginDialogs } from "@/plugins/hooks";

const useStyles = makeStyles({
  md: { maxWidth: "32rem" },
  lg: { maxWidth: "48rem" },
  xl: { maxWidth: "64rem" },
  full: { width: "96vw", maxWidth: "90rem", height: "90vh" },
});

export interface PluginDialogHostProps {
  app: Molvis | null;
}

/**
 * Renders the currently open plugin dialog contribution.
 * Plugins never mount their own overlay — they register content only.
 */
export const PluginDialogHost: React.FC<PluginDialogHostProps> = ({ app }) => {
  const openId = useOpenPluginDialogId();
  const dialogs = usePluginDialogs();
  const active = openId ? dialogs.find((d) => d.id === openId) : undefined;
  const open = Boolean(active);

  const Body = active?.render;

  const styles = useStyles();
  if (!active || !Body) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(_, data) => {
        if (!data.open) closePluginDialog();
      }}
    >
      <DialogSurface className={styles[active.size ?? "lg"]}>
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
            {active.title}
          </DialogTitle>
          <DialogContent>
            <Body app={app} close={closePluginDialog} />
          </DialogContent>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};
