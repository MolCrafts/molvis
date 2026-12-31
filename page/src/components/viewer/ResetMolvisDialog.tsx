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
  MessageBar,
  MessageBarBody,
  makeStyles,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";

import type React from "react";
import { useEffect, useState } from "react";
import {
  type ClearFailure,
  clearGroups,
  describeGroups,
  type StorageGroup,
  type StorageTier,
  storageGroups,
} from "@/lib/molvis-storage";
import { formatStatusLine } from "@/lib/status-report";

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
  const [failures, setFailures] = useState<ClearFailure[]>([]);

  useEffect(() => {
    if (!open) return;
    setFailures([]);
    setDetails([]);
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
    try {
      const failed = await clearGroups(
        storageGroups().filter((g) => selected.has(g.id)),
      );
      if (failed.length) {
        const retry = new Set(failed.map(({ group }) => group.id));
        setFailures(failed);
        setSelected(retry);
        setDetails((rows) =>
          rows.map((row) =>
            selected.has(row.group.id) && !retry.has(row.group.id)
              ? { ...row, detail: "cleared" }
              : row,
          ),
        );
        return;
      }
    } finally {
      setBusy(false);
    }
    onOpenChange(false);
    onCleared();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(_, { open }) => {
        if (!busy) onOpenChange(open);
      }}
      modalType="alert"
    >
      <DialogSurface className={styles.dialogSurface}>
        <DialogBody>
          <DialogTitle
            action={
              <Tooltip content="Close dialog" relationship="label">
                <DialogTrigger action="close" disableButtonEnhancement>
                  <Button
                    disabled={busy}
                    appearance="subtle"
                    icon={<DismissRegular />}
                  />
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
            {failures.length > 0 && (
              <MessageBar intent="error" role="alert" layout="multiline">
                <MessageBarBody>
                  Could not clear the following groups. The viewer has not
                  restarted.
                  {failures.map(({ group, reason }) => (
                    <div key={group.id}>
                      {formatStatusLine(group.label, reason)}
                    </div>
                  ))}
                </MessageBarBody>
              </MessageBar>
            )}
            <div className={styles.column}>
              {details.map(({ group, detail }) => (
                <div key={group.id} className={styles.row}>
                  <Checkbox
                    id={`reset-${group.id}`}
                    checked={selected.has(group.id)}
                    disabled={busy}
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
              disabled={busy}
              appearance="subtle"
              size="small"
            >
              Cancel
            </Button>
            <Button
              onClick={() => void onConfirm()}
              disabled={busy || !details.length}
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
