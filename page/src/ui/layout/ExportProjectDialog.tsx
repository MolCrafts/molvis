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
  Field,
  Input,
  makeStyles,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  DismissRegular,
  FolderOpenDownRegular,
  SpinnerIosRegular,
} from "@fluentui/react-icons";

import {
  downloadProjectJson,
  type Molvis,
  serializeProjectJson,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useState } from "react";

import { ViewerOperationState } from "@/components/viewer/ViewerOperationState";
import { useViewerOperation } from "@/hooks/useViewerOperation";

const useStyles = makeStyles({
  dialogSurface: { maxWidth: "28rem" },
  text: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: "1.6",
    color: tokens.colorNeutralForeground2,
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
    paddingBlock: tokens.spacingVerticalS,
  },
  input: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  loader2: {
    animationName: { to: { transform: "rotate(360deg)" } },
    animationDuration: "0.8s",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
});

interface ExportProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  app: Molvis | null;
}

const EXPORT_COPY = {
  running: "Building project file…",
  success: "Project download started",
  error: "Project export failed",
};

export const ExportProjectDialog: React.FC<ExportProjectDialogProps> = ({
  app,
  open,
  onOpenChange,
}) => {
  const styles = useStyles();

  const [filename, setFilename] = useState("scene.molvis.json");
  const [embed, setEmbed] = useState(false);
  // Sources loaded from a URL or a host path are saved by reference.
  const referenced =
    app?.objects.objects.some((object) =>
      object.pipeline.sources().some((source) => source.reference !== null),
    ) ?? false;
  const {
    feedback,
    running: isExporting,
    run: runExport,
    reset: resetExport,
  } = useViewerOperation();

  const handleOpen = (next: boolean) => {
    onOpenChange(next);
    if (next) resetExport();
  };

  const handleExport = () => {
    if (!app || isExporting || !filename.trim()) return;
    void runExport(async () => {
      const stem = filename.replace(/\.json$/i, "").replace(/\.molvis$/i, "");
      const json = await serializeProjectJson(app, {
        title: stem || "scene",
        embed,
      });
      downloadProjectJson(
        json,
        filename.endsWith(".json") ? filename : `${filename}.json`,
      );
    }, EXPORT_COPY);
  };

  return (
    <Dialog open={open} onOpenChange={(_, { open }) => handleOpen(open)}>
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
            Export project
          </DialogTitle>
          <DialogContent>
            <p className={styles.text}>
              Saves every object's data and pipeline, the view, overlays,
              measurements and plugin state. Molecular data comes only from data
              sources — save the scene first if you have unsaved canvas edits.
            </p>
            <Field className={styles.content} label="Filename">
              <Input
                appearance="underline"
                id="project-filename"
                value={filename}
                onChange={(e) => {
                  setFilename(e.target.value);
                  resetExport();
                }}
                className={styles.input}
              />
            </Field>
            {referenced && (
              <Checkbox
                checked={embed}
                onChange={(_, data) => setEmbed(data.checked === true)}
                label="Include data loaded from URLs and paths, so the project opens on its own"
              />
            )}
            {feedback && <ViewerOperationState {...feedback} />}
          </DialogContent>
          <DialogActions>
            <DialogTrigger action="close" disableButtonEnhancement>
              <Button>Cancel</Button>
            </DialogTrigger>
            <Button
              disabled={!app || isExporting || !filename.trim()}
              onClick={handleExport}
              appearance="primary"
              size="small"
            >
              {isExporting ? (
                <SpinnerIosRegular className={styles.loader2} />
              ) : (
                <FolderOpenDownRegular />
              )}
              Download .molvis.json
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};
