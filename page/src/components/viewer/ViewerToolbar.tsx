import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  makeStyles,
  Toolbar,
  ToolbarButton,
  ToolbarDivider,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowDownloadRegular,
  ArrowRedoRegular,
  ArrowUndoRegular,
  CameraRegular,
  FolderOpenRegular,
  FullScreenMaximizeRegular,
  MoreHorizontalRegular,
  PanelLeftRegular,
  PanelRightRegular,
  SaveRegular,
  TargetRegular,
} from "@fluentui/react-icons";
import { productMarkUrl } from "@molcrafts/molvis-core/native-chrome";
import { getModifierName, isCtrlOrMeta } from "@molcrafts/molvis-core/platform";
import type { Molvis } from "@molcrafts/molvis-stage";
import React from "react";
import { usePwaInstall } from "@/hooks/usePwaInstall";
import { reportStatus } from "@/lib/status-report";
import {
  CommandPalette,
  type CommandPaletteProps,
} from "@/plugins/ui/CommandPalette";
import { ExportDialog } from "@/ui/layout/ExportDialog";
import { ExportProjectDialog } from "@/ui/layout/ExportProjectDialog";
import { ScreenshotDialog } from "@/ui/layout/ScreenshotDialog";
import { SettingsDialog } from "@/ui/layout/SettingsDialog";
import { ThemeToggle } from "@/ui/layout/ThemeToggle";
import { IosInstallTipDialog } from "./IosInstallTipDialog";

const useStyles = makeStyles({
  bar: {
    display: "flex",
    height: "40px",
    flexShrink: 0,
    boxSizing: "border-box",
    position: "relative",
    backgroundColor: tokens.colorNeutralBackground3,
    alignItems: "center",
    justifyContent: "space-between",
    paddingInline: tokens.spacingHorizontalS,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  identity: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  commands: {
    minWidth: 0,
    padding: 0,
    gap: tokens.spacingHorizontalXS,
    "& button": { minWidth: "28px", height: "28px" },
  },
});

interface ViewerToolbarProps {
  search: Omit<
    CommandPaletteProps,
    "app" | "onOpenFile" | "canSave" | "canUndo" | "canRedo"
  >;
  onOpenFile: () => void;
  onOpenLink: () => void;
  hasStructure: boolean;
  computeOpen: boolean;
  toolsOpen: boolean;
  onToggleCompute?: () => void;
  onToggleTools?: () => void;
  bottomOpen: boolean;
  onToggleBottom?: () => void;
  app: Molvis | null;
  /** Enter "fullscreen" = hide all UI chrome, leaving only the 3D canvas. */
  onToggleFullscreen: () => void;
  /** Move secondary commands into More on narrow surfaces. */
  narrow?: boolean;
}

export const ViewerToolbar: React.FC<ViewerToolbarProps> = ({
  app,
  search,
  onOpenFile,
  onOpenLink,
  hasStructure,
  onToggleFullscreen,
  computeOpen,
  toolsOpen,
  onToggleCompute,
  onToggleTools,
  bottomOpen,
  onToggleBottom,
  narrow = false,
}) => {
  const styles = useStyles();
  const [clearOpen, setClearOpen] = React.useState(false);
  const [screenshotOpen, setScreenshotOpen] = React.useState(false);
  const [projectOpen, setProjectOpen] = React.useState(false);
  const [canUndo, setCanUndo] = React.useState(false);
  const [canRedo, setCanRedo] = React.useState(false);
  const { offer, install, showIosTip, dismissIosTip } = usePwaInstall();

  React.useEffect(() => {
    if (!app) return;

    setCanUndo(app.commandManager.canUndo());
    setCanRedo(app.commandManager.canRedo());

    const updateHistory = (state: { canUndo: boolean; canRedo: boolean }) => {
      setCanUndo(state.canUndo);
      setCanRedo(state.canRedo);
    };

    app.events.on("history-change", updateHistory);

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target;
      const isEditingText =
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.matches("input, textarea, select") ||
          target.closest('[contenteditable="true"]') !== null);
      if (e.defaultPrevented || isEditingText) return;

      const mod = isCtrlOrMeta(e);
      if (!mod) return;

      const key = e.key.toLowerCase();
      // Global save — any mode, even when focus is outside the canvas
      // (sidebar, dialog chrome). Mirrors Office: Save is not mode-gated.
      if (hasStructure && key === "s" && !e.shiftKey) {
        app.commitScene();
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (key === "z") {
        if (e.shiftKey) {
          app.commandManager.redo();
        } else {
          app.commandManager.undo();
        }
        e.preventDefault();
        e.stopPropagation();
      }
    };

    window.addEventListener("keydown", handleKeyDown);

    return () => {
      app.events.off("history-change", updateHistory);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [app, hasStructure]);

  const handleSave = () => {
    if (!app) return;
    app.commitScene();
  };

  const handleUndo = () => {
    if (app) app.commandManager.undo();
  };

  const handleRedo = () => {
    if (app) app.commandManager.redo();
  };

  const handleResetCamera = () => {
    if (app?.world) {
      app.world.fit();
    }
  };

  const handleReset = () => {
    if (app) app.reset();
  };

  const handleInstall = async () => {
    const result = await install();
    if (result === "accepted") reportStatus("MolVis installed", "success");
  };

  const mod = getModifierName();
  const saveLabel = `Save scene (${mod}+S)`;
  const installLabel =
    offer.kind === "ios-tip"
      ? "Add to Home Screen (iOS)"
      : "Install MolVis app";
  return (
    <header className={styles.bar}>
      <div className={styles.identity}>
        <Tooltip relationship="description" content="MolVis">
          <img
            src={productMarkUrl}
            alt="MolVis"
            width={20}
            height={20}
            draggable={false}
          />
        </Tooltip>
        <Toolbar
          aria-label="File commands"
          className={styles.commands}
          size="small"
        >
          <Tooltip content="Open structure" relationship="label">
            <ToolbarButton icon={<FolderOpenRegular />} onClick={onOpenFile} />
          </Tooltip>
          <Tooltip content={saveLabel} relationship="label">
            <ToolbarButton
              aria-label={saveLabel}
              icon={<SaveRegular />}
              onClick={handleSave}
              disabled={!hasStructure}
            />
          </Tooltip>
          <ExportDialog app={app} disabled={!hasStructure} />
        </Toolbar>
      </div>
      <CommandPalette
        {...search}
        app={app}
        onOpenFile={onOpenFile}
        canSave={hasStructure}
        canUndo={canUndo}
        canRedo={canRedo}
      />
      <Toolbar
        aria-label="Viewer commands"
        size="small"
        className={styles.commands}
      >
        {!narrow && (
          <>
            <Tooltip content={`Undo (${mod}+Z)`} relationship="label">
              <ToolbarButton
                aria-label={`Undo (${mod}+Z)`}
                icon={<ArrowUndoRegular />}
                onClick={handleUndo}
                disabled={!canUndo}
              />
            </Tooltip>
            <Tooltip content={`Redo (${mod}+Shift+Z)`} relationship="label">
              <ToolbarButton
                aria-label={`Redo (${mod}+Shift+Z)`}
                icon={<ArrowRedoRegular />}
                onClick={handleRedo}
                disabled={!canRedo}
              />
            </Tooltip>
            <ToolbarDivider />
            <Tooltip content="Screenshot" relationship="label">
              <ToolbarButton
                icon={<CameraRegular />}
                disabled={!hasStructure}
                onClick={() => setScreenshotOpen(true)}
              />
            </Tooltip>
            <Tooltip content="Reset view" relationship="label">
              <ToolbarButton
                aria-label="Reset view"
                icon={<TargetRegular />}
                onClick={handleResetCamera}
                disabled={!hasStructure}
              />
            </Tooltip>
            <Tooltip content="Fullscreen (hide UI)" relationship="label">
              <ToolbarButton
                aria-label="Fullscreen (hide UI)"
                icon={<FullScreenMaximizeRegular />}
                onClick={onToggleFullscreen}
              />
            </Tooltip>
          </>
        )}
        {onToggleCompute && (
          <Tooltip
            relationship="label"
            content={computeOpen ? "Close compute panel" : "Open compute panel"}
          >
            <ToolbarButton
              aria-label={
                computeOpen ? "Close compute panel" : "Open compute panel"
              }
              aria-expanded={computeOpen}
              icon={<PanelLeftRegular />}
              onClick={onToggleCompute}
            />
          </Tooltip>
        )}
        {onToggleTools && (
          <Tooltip
            relationship="label"
            content={toolsOpen ? "Close tools panel" : "Open tools panel"}
          >
            <ToolbarButton
              aria-label={toolsOpen ? "Close tools panel" : "Open tools panel"}
              aria-expanded={toolsOpen}
              icon={<PanelRightRegular />}
              onClick={onToggleTools}
            />
          </Tooltip>
        )}
        <ThemeToggle />
        <SettingsDialog app={app} />
        <Menu>
          <MenuTrigger disableButtonEnhancement>
            <Tooltip content="More commands" relationship="label">
              <ToolbarButton icon={<MoreHorizontalRegular />} />
            </Tooltip>
          </MenuTrigger>
          <MenuPopover>
            <MenuList>
              <MenuItem onClick={onOpenLink}>Open URL…</MenuItem>
              <MenuItem
                disabled={!hasStructure}
                onClick={() => setProjectOpen(true)}
              >
                Export project
              </MenuItem>
              {narrow && (
                <>
                  <MenuItem
                    disabled={!hasStructure}
                    onClick={() => setScreenshotOpen(true)}
                  >
                    Screenshot
                  </MenuItem>
                  <MenuItem disabled={!canUndo} onClick={handleUndo}>
                    Undo
                  </MenuItem>
                  <MenuItem disabled={!canRedo} onClick={handleRedo}>
                    Redo
                  </MenuItem>
                  <MenuItem
                    disabled={!hasStructure}
                    onClick={handleResetCamera}
                  >
                    Reset view
                  </MenuItem>
                  <MenuItem onClick={onToggleFullscreen}>Fullscreen</MenuItem>
                </>
              )}
              {onToggleBottom && (
                <MenuItem onClick={onToggleBottom}>
                  {bottomOpen ? "Close bottom panel" : "Open bottom panel"}
                </MenuItem>
              )}
              {offer.kind !== "none" && (
                <MenuItem
                  icon={<ArrowDownloadRegular />}
                  onClick={() => void handleInstall()}
                >
                  {installLabel}
                </MenuItem>
              )}
              <MenuItem
                disabled={!hasStructure}
                onClick={() => setClearOpen(true)}
              >
                Clear scene
              </MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </Toolbar>
      <ScreenshotDialog
        app={app}
        open={screenshotOpen}
        onOpenChange={setScreenshotOpen}
      />
      <ExportProjectDialog
        app={app}
        open={projectOpen}
        onOpenChange={setProjectOpen}
      />
      <Dialog
        modalType="alert"
        open={clearOpen}
        onOpenChange={(_, data) => setClearOpen(data.open)}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>Clear scene?</DialogTitle>
            <DialogContent>
              Remove the current scene and its unsaved edits.
            </DialogContent>
            <DialogActions>
              <DialogTrigger disableButtonEnhancement>
                <Button>Cancel</Button>
              </DialogTrigger>
              <DialogTrigger disableButtonEnhancement>
                <Button appearance="primary" onClick={handleReset}>
                  Clear scene
                </Button>
              </DialogTrigger>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
      <IosInstallTipDialog
        open={showIosTip}
        onOpenChange={(open) => {
          if (!open) dismissIosTip();
        }}
      />
    </header>
  );
};
