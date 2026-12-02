import {
  Button,
  Checkbox,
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

import type React from "react";
import { useEffect, useState } from "react";
import {
  clearGroups,
  describeGroups,
  type StorageGroup,
  type StorageTier,
  storageGroups,
} from "@/lib/molvis-storage";

const useStyles = makeStyles({
  dialogSurface: { maxWidth: "32rem" },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalXS,
  },
  row: {
    display: "flex",
    alignItems: "flex-start",
    gap: tokens.spacingHorizontalS,
    borderRadius: tokens.borderRadiusMedium,
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalSNudge,
    ":hover": {
      backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground3} 40%, transparent)`,
    },
  },
  checkbox: { marginTop: tokens.spacingVerticalXXS },
  label: { minWidth: "0px", flex: "1", cursor: "pointer" },
  row2: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
  },
  content: {
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
  },
  text: {
    flexShrink: "0",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  text2: {
    display: "block",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
});

const TIER_NOTE: Record<StorageTier, string> = {
  cache: "Also removed by Clear cache.",
  config: "Preferences and installed plugins.",
};

export interface ResetMolvisDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after storage was cleared, so the caller can remount. */
  onCleared: () => void;
}

/**
 * Pick what to erase before resetting MolVis.
 *
 * Presented as a choice rather than a single "clear everything" button
 * because the groups are not equivalent: cached files regenerate, but
 * plugin data is authored content. Only the safe group is preselected —
 * losing a notebook must take a deliberate click.
 */
export const ResetMolvisDialog: React.FC<ResetMolvisDialogProps> = ({
  open,
  onOpenChange,
  onCleared,
}) => {
  const styles = useStyles();

  const [details, setDetails] = useState<
    Array<{ group: StorageGroup; detail: string }>
  >([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setBusy(false);
    const groups = storageGroups();
    setSelected(
      new Set(groups.filter((g) => g.tier === "cache").map((g) => g.id)),
    );
    let live = true;
    void describeGroups(groups).then((next) => {
      if (live) setDetails(next);
    });
    return () => {
      live = false;
    };
  }, [open]);

  const toggle = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const onConfirm = async () => {
    setBusy(true);
    await clearGroups(storageGroups().filter((g) => selected.has(g.id)));
    onOpenChange(false);
    onCleared();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(_, { open }) => onOpenChange(open)}
      modalType="alert"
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
            Reset MolVis
          </DialogTitle>
          <DialogContent>
            <p>
              Erase stored data, then restart the viewer. Nothing on disk is
              touched — only what MolVis saved in this browser.
            </p>
            <div className={styles.column}>
              {details.map(({ group, detail }) => (
                <div key={group.id} className={styles.row}>
                  <Checkbox
                    id={`reset-${group.id}`}
                    checked={selected.has(group.id)}
                    className={styles.checkbox}
                    onChange={() => toggle(group.id)}
                  />
                  <label htmlFor={`reset-${group.id}`} className={styles.label}>
                    <span className={styles.row2}>
                      <span className={styles.content}>{group.label}</span>
                      <span className={styles.text}>{detail}</span>
                    </span>
                    <span className={styles.text2}>
                      {TIER_NOTE[group.tier]}
                    </span>
                  </label>
                </div>
              ))}
            </div>
          </DialogContent>
          <DialogActions>
            <Button
              onClick={() => onOpenChange(false)}
              appearance="subtle"
              size="small"
            >
              Cancel
            </Button>
            <Button
              onClick={() => void onConfirm()}
              disabled={busy}
              appearance="secondary"
              size="small"
            >
              {busy ? "Resetting…" : "Reset and restart"}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};
