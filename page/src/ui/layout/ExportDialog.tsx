import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Field,
  Input,
  makeStyles,
  Select,
  ToolbarButton,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowDownloadRegular,
  DismissRegular,
  SpinnerIosRegular,
} from "@fluentui/react-icons";

import type { Molvis } from "@molcrafts/molvis-stage";
import {
  defaultExtensionForFormat,
  exportFrame,
  FILE_FORMAT_REGISTRY,
  type FileFormat,
  inferFormatFromFilename,
  isWritableFormat,
} from "@molcrafts/molvis-stage/io";

import type React from "react";
import { useEffect, useMemo, useState } from "react";

import { ViewerOperationState } from "@/components/viewer/ViewerOperationState";
import { useViewerOperation } from "@/hooks/useViewerOperation";

const useStyles = makeStyles({
  dialogSurface: { maxWidth: "28rem" },
  grid: {
    display: "grid",
    gap: tokens.spacingHorizontalL,
    paddingBlock: tokens.spacingVerticalL,
  },
  grid2: {
    display: "grid",
    gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
    alignItems: "center",
    gap: tokens.spacingHorizontalL,
  },
  label: { textAlign: "right" },
  select: { gridColumn: "span 3 / span 3" },
  loader2: {
    marginRight: tokens.spacingHorizontalS,
    height: "16px",
    width: "16px",
    animationName: { to: { transform: "rotate(360deg)" } },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});

interface ExportDialogProps {
  disabled: boolean;
  app: Molvis | null;
}

const DEFAULT_FORMAT: FileFormat = "pdb";

/** Writable formats only — same set as the right-click Export submenu. */
const WRITABLE_FORMATS = FILE_FORMAT_REGISTRY.filter((d) => d.writable);

const swapExtension = (name: string, newExt: string): string => {
  const m = name.match(/^(.*?)(\.[^./\\]+)?$/);
  const stem = m?.[1] ?? name;
  return `${stem || "structure"}.${newExt}`;
};

const EXPORT_COPY = {
  running: "Preparing scene export…",
  success: "Download started",
  error: "Scene export failed",
};

export const ExportDialog: React.FC<ExportDialogProps> = ({
  app,
  disabled,
}) => {
  const styles = useStyles();

  const [open, setOpen] = useState(false);
  const [format, setFormat] = useState<FileFormat>(DEFAULT_FORMAT);
  const [filename, setFilename] = useState(
    () => `structure.${defaultExtensionForFormat(DEFAULT_FORMAT)}`,
  );
  const {
    feedback,
    running: isExporting,
    run: runExport,
    reset: resetExport,
  } = useViewerOperation();

  const formatOptions = useMemo(
    () =>
      WRITABLE_FORMATS.map((d) => ({
        format: d.format,
        label: `${d.label} (.${d.extensions[0]})`,
      })),
    [],
  );

  useEffect(() => {
    if (!app) return;
    const openDialog = (payload?: { format?: string }) => {
      // Honor the format chosen from the right-click Export submenu.
      if (payload?.format && isWritableFormat(payload.format)) {
        const next = payload.format;
        setFormat(next);
        setFilename((prev) =>
          swapExtension(prev, defaultExtensionForFormat(next)),
        );
      }
      resetExport();
      setOpen(true);
    };
    app.events.on("export-requested", openDialog);
    return () => app.events.off("export-requested", openDialog);
  }, [app, resetExport]);

  const onFormatChange = (value: string) => {
    if (!isWritableFormat(value)) return;
    setFormat(value);
    setFilename((current) =>
      swapExtension(current, defaultExtensionForFormat(value)),
    );
    resetExport();
  };

  const onFilenameChange = (value: string) => {
    setFilename(value);
    resetExport();
    const inferred = inferFormatFromFilename(value);
    if (inferred && isWritableFormat(inferred) && inferred !== format) {
      setFormat(inferred);
    }
  };

  const handleExport = () => {
    if (!app || isExporting || !filename.trim()) return;
    void runExport(
      () => {
        // The loaded frame carries the box and the columns the scene does
        // not stage (charges, residues); export keeps them.
        const payload = exportFrame(app.world.sceneIndex, {
          format,
          filename,
          sourceFrame: app.frame ?? undefined,
        });

        if (!payload.content) {
          throw new Error("Export payload is empty");
        }

        // content is string (text formats) or Uint8Array (DCD/TRR/XTC); both
        // are valid BlobParts.
        const blob = new Blob([payload.content as BlobPart], {
          type: payload.mime,
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = payload.suggestedName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      },
      { ...EXPORT_COPY, successDetail: filename },
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(_, { open: next }) => {
        if (isExporting) return;
        setOpen(next);
        if (!next) resetExport();
      }}
    >
      <Tooltip content="Export" relationship="label">
        <DialogTrigger disableButtonEnhancement>
          <ToolbarButton
            aria-label="Export"
            disabled={disabled}
            icon={<ArrowDownloadRegular />}
          />
        </DialogTrigger>
      </Tooltip>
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
            Export scene
          </DialogTitle>
          <DialogContent>
            <div className={styles.grid}>
              <Field
                className={styles.grid2}
                label={{ children: "Format", className: styles.label }}
              >
                <Select
                  appearance="underline"
                  value={format}
                  disabled={isExporting}
                  onChange={(_, { value }) => onFormatChange(value)}
                  id="export-format"
                  className={styles.select}
                  aria-label="Export format"
                >
                  {formatOptions.map((opt) => (
                    <option key={opt.format} value={opt.format}>
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field
                className={styles.grid2}
                label={{ children: "File name", className: styles.label }}
              >
                <Input
                  appearance="underline"
                  id="filename"
                  value={filename}
                  disabled={isExporting}
                  onChange={(e) => onFilenameChange(e.target.value)}
                  className={styles.select}
                  spellCheck={false}
                />
              </Field>
              {!app ? (
                <ViewerOperationState
                  phase="disabled"
                  message="Export is not available yet"
                  detail="Wait for the molecular viewer to finish loading."
                />
              ) : !filename.trim() ? (
                <ViewerOperationState
                  phase="empty"
                  message="Enter a file name"
                  detail="Pick a format above, or type an extension."
                />
              ) : (
                feedback && <ViewerOperationState {...feedback} />
              )}
            </div>
          </DialogContent>
          <DialogActions>
            <DialogTrigger action="close" disableButtonEnhancement>
              <Button>Cancel</Button>
            </DialogTrigger>
            <Button
              onClick={handleExport}
              disabled={isExporting || !app || !filename.trim()}
              aria-busy={isExporting}
              appearance="primary"
              size="small"
            >
              {isExporting && <SpinnerIosRegular className={styles.loader2} />}
              {isExporting
                ? "Exporting…"
                : feedback?.phase === "error"
                  ? "Retry export"
                  : feedback?.phase === "success"
                    ? "Export again"
                    : "Export"}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};
