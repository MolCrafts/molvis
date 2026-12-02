import {
  Button,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  makeStyles,
  mergeClasses,
  Switch,
  shorthands,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  ArrowUploadRegular,
  CheckmarkRegular,
  ChevronDownRegular,
  ChevronRightRegular,
  CopyRegular,
} from "@fluentui/react-icons";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import {
  type DataSource,
  MemoryDataSource,
  type Molvis,
} from "@molcrafts/molvis-stage";
import {
  getAllAcceptExtensions,
  type LoadMode,
} from "@molcrafts/molvis-stage/io";
import type React from "react";
import { useEffect, useState } from "react";
import { useBondMappingPicker } from "@/components/bond-column-mapping-dialog";
import {
  loadFileSmart,
  useFormatPicker,
} from "@/components/format-picker-dialog";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";
import { chooseFile } from "@/lib/choose-file";

import { type OpenTarget, pickMrecDirectory } from "@/lib/mrec-open";
import { copyTextToClipboard } from "@/lib/open-structure";
import { reportStatus } from "@/lib/status-report";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  content: { minWidth: "0px" },
  row: {
    display: "flex",
    minWidth: "0px",
    alignItems: "center",
    gap: tokens.spacingHorizontalXXS,
    paddingInline: tokens.spacingHorizontalXXS,
  },
  button: {
    height: "auto",
    minWidth: "0px",
    flex: "1",
    justifyContent: "flex-start",
    gap: tokens.spacingHorizontalXS,
    paddingInline: tokens.spacingHorizontalXXS,
    paddingBlock: tokens.spacingVerticalXXS,
    textAlign: "left",
    fontWeight: tokens.fontWeightRegular,
    ":hover": {
      backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground1Hover} 60%, transparent)`,
    },
  },
  chevronDown: {
    height: "14px",
    width: "14px",
    flexShrink: "0",
    color: tokens.colorNeutralForeground2,
  },
  truncated: {
    minWidth: "0px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground1,
  },
  content2: {
    marginTop: tokens.spacingVerticalXS,
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXXS },
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
    paddingTop: tokens.spacingVerticalSNudge,
  },
  row2: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
    paddingInline: tokens.spacingHorizontalXS,
    paddingTop: tokens.spacingVerticalXXS,
  },
  button2: {
    height: "24px",
    minWidth: "0px",
    flex: "1",
    justifyContent: "flex-start",
    gap: tokens.spacingHorizontalSNudge,
    paddingInline: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  fileUp: { height: "14px", width: "14px", flexShrink: "0" },
  truncated2: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  menuPopover: { minWidth: "8.75rem" },
  menuItem: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  row3: {
    display: "flex",
    height: "24px",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    paddingInline: tokens.spacingHorizontalXS,
    transitionTimingFunction: tokens.curveEasyEase,
    transitionDuration: tokens.durationFast,
  },
  content3: { color: tokens.colorNeutralForeground2 },
  content4: {
    ":hover": {
      backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground1Hover} 60%, transparent)`,
    },
  },
  label: {
    minWidth: "0px",
    flex: "1",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground1,
  },
  label2: { cursor: "not-allowed" },
  label3: { cursor: "pointer" },
  truncated3: {
    maxWidth: "55%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    textAlign: "right",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorNeutralForeground2,
  },
});

interface DataSourcePanelProps {
  modifier: DataSource;
  app: Molvis | null;
  onUpdate: () => void;
}

interface FrameStats {
  atomCount: number;
  bondCount: number;
  hasBox: boolean;
  boxLabel: string | null;
}

function resolveStatsFrame(
  modifier: DataSource,
  app: Molvis | null,
): Frame | undefined {
  const peeked = modifier.peekFrame;
  if (peeked) return peeked;
  // Primary DS often shares System's trajectory — use the live scene frame
  // when the DS cache is cold (async traj before first seek).
  if (app?.system.frame && app.system.trajectory === modifier.trajectory) {
    return app.system.frame;
  }
  return undefined;
}

function readFrameStats(
  modifier: DataSource,
  app: Molvis | null = null,
): FrameStats {
  const frame = resolveStatsFrame(modifier, app);
  if (!frame) {
    return { atomCount: 0, bondCount: 0, hasBox: false, boxLabel: null };
  }
  const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
  const bonds = frame.has("bonds") ? frame.get("bonds") : undefined;
  const box = frame.box;
  let boxLabel: string | null = null;
  if (box) {
    try {
      const lengths = box.lengths();
      const L = lengths.toCopy();
      lengths.free();
      boxLabel = `${L[0].toFixed(2)} × ${L[1].toFixed(2)} × ${L[2].toFixed(2)} Å`;
    } catch {
      boxLabel = null;
    }
  }
  return {
    atomCount: atoms?.nRows ?? 0,
    bondCount: bonds?.nRows ?? 0,
    hasBox: box !== undefined,
    boxLabel,
  };
}

const FILE_LOAD_COPY = {
  running: "Loading the data source…",
  success: "Data source loaded",
  error: "Could not load the data source",
};

const VISIBILITY_COPY = {
  running: "Updating scene visibility…",
  success: "Scene visibility updated",
  error: "Could not update scene visibility",
};

/**
 * Secondary label for list rows / meta — filename when present.
 * Properties chrome uses {@link DataSource.name} ("Source" / "Stream"), not this.
 */
export function dataSourceDisplayTitle(source: DataSource): string {
  if (source.filename) return source.filename;
  if (source instanceof MemoryDataSource) return source.name;
  return source.name || "Data source";
}

export const DataSourcePanel: React.FC<DataSourcePanelProps> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  const { run, running } = usePipelineOperation();
  const pickFormat = useFormatPicker();
  const pickBondMapping = useBondMappingPicker();

  const isEmpty = modifier.sourceType === "empty" && !modifier.filename;
  const pathLabel = modifier.filename || null;
  const displayTitle = dataSourceDisplayTitle(modifier);

  const [detailsOpen, setDetailsOpen] = useState(true);
  const [copied, setCopied] = useState(false);
  const [stats, setStats] = useState<FrameStats>(() =>
    readFrameStats(modifier, app),
  );
  useEffect(() => {
    setStats(readFrameStats(modifier, app));
    if (!app) return;
    const refresh = () => setStats(readFrameStats(modifier, app));
    app.events.on("frame-change", refresh);
    app.events.on("trajectory-change", refresh);
    return () => {
      app.events.off("frame-change", refresh);
      app.events.off("trajectory-change", refresh);
    };
  }, [app, modifier]);

  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(t);
  }, [copied]);

  const repr = app?.styleManager.getRepresentation();
  const showAtoms = repr?.atomVisibility !== "none";
  const showBonds = repr?.showBonds ?? true;
  const showBox = app?.styleManager.getShowBox() ?? true;

  const redraw = () => {
    onUpdate();
    if (!app) return;
    void run(() => app.applyPipeline({ fullRebuild: true }), VISIBILITY_COPY);
  };

  const loadFile = async (target: OpenTarget, mode: LoadMode) => {
    if (!app) return;
    await run(async () => {
      const result = await loadFileSmart(
        app,
        target,
        pickFormat,
        mode,
        pickBondMapping,
      );
      if (result === "cancelled") {
        throw new DOMException("File loading cancelled", "AbortError");
      }
      onUpdate();
      return result;
    }, FILE_LOAD_COPY);
  };

  /** Mode is chosen by the control (Replace / Extend / Add) — no second dialog. */
  const pickAndLoad = (mode: LoadMode) =>
    chooseFile(getAllAcceptExtensions(), (file) => void loadFile(file, mode));

  /** `*.mrec` store folder via the File System Access picker (or its
   *  `webkitdirectory` fallback); the worker reads only touched chunks. */
  const pickStoreFolderAndLoad = (mode: LoadMode) => {
    void (async () => {
      let picked: Awaited<ReturnType<typeof pickMrecDirectory>>;
      try {
        picked = await pickMrecDirectory();
      } catch (error) {
        reportStatus(
          "Could not open the store folder.",
          "error",
          undefined,
          error instanceof Error ? error.message : String(error),
        );
        return;
      }
      if (!picked) return;
      await loadFile(picked, mode);
    })();
  };

  const copyPath = async () => {
    if (!pathLabel) return;
    const ok = await copyTextToClipboard(pathLabel);
    if (ok) {
      setCopied(true);
      reportStatus("Path copied", "success");
    } else {
      reportStatus(
        "Could not copy the path.",
        "error",
        undefined,
        "The clipboard is unavailable.",
      );
    }
  };

  const primaryLoadLabel = isEmpty ? "Open…" : "Replace…";
  const frameCount = modifier.frameCount;
  const frameWord = frameCount === 1 ? "frame" : "frames";
  const atomDetail = `${frameCount.toLocaleString()} ${frameWord} / ${stats.atomCount.toLocaleString()} atoms`;
  const bondDetail = stats.bondCount.toLocaleString();
  const boxDetail = stats.hasBox ? (stats.boxLabel ?? "present") : "none";

  return (
    <fieldset
      disabled={!app || running}
      aria-busy={running}
      className={styles.fieldset}
    >
      {!isEmpty ? (
        <div className={styles.content}>
          {/* Filename row: expand details + copy path (right-aligned). */}
          <div className={styles.row}>
            <Button
              className={styles.button}
              onClick={() => setDetailsOpen((o) => !o)}
              aria-expanded={detailsOpen}
              title={detailsOpen ? "Hide file details" : "Show file details"}
              appearance="subtle"
              size="small"
            >
              {detailsOpen ? (
                <ChevronDownRegular className={styles.chevronDown} />
              ) : (
                <ChevronRightRegular className={styles.chevronDown} />
              )}
              <span className={styles.truncated}>{displayTitle}</span>
            </Button>
            {pathLabel ? (
              <Tooltip content="Copy path" relationship="label">
                <Button
                  icon={copied ? <CheckmarkRegular /> : <CopyRegular />}
                  onClick={() => void copyPath()}
                  appearance="subtle"
                  size="small"
                />
              </Tooltip>
            ) : null}
          </div>

          {detailsOpen ? (
            <div className={styles.content2}>
              <VisibilityRow
                label="Atoms"
                detail={atomDetail}
                checked={showAtoms}
                disabled={stats.atomCount === 0}
                onChange={(c) => {
                  app?.styleManager.setAtomVisibility(c ? "all" : "none");
                  redraw();
                }}
              />
              <VisibilityRow
                label="Bonds"
                detail={bondDetail}
                checked={showBonds}
                disabled={stats.bondCount === 0}
                onChange={(c) => {
                  app?.styleManager.setShowBonds(c);
                  redraw();
                }}
              />
              <VisibilityRow
                label="Box"
                detail={boxDetail}
                checked={showBox}
                disabled={!stats.hasBox}
                onChange={(c) => {
                  app?.styleManager.setShowBox(c);
                  redraw();
                }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Compact split: primary load + overflow for extend / add source. */}
      <div className={styles.row2}>
        <Button
          className={styles.button2}
          onClick={() => pickAndLoad("replace")}
          title={isEmpty ? "Open structure" : "Replace source"}
          appearance="secondary"
          size="small"
        >
          <ArrowUploadRegular className={styles.fileUp} />
          <span className={styles.truncated2}>{primaryLoadLabel}</span>
        </Button>
        <Menu>
          <Tooltip content="More load options" relationship="label">
            <MenuTrigger disableButtonEnhancement>
              <Button
                appearance="subtle"
                size="small"
                icon={<ChevronDownRegular />}
              />
            </MenuTrigger>
          </Tooltip>
          <MenuPopover className={styles.menuPopover}>
            <MenuList>
              <MenuItem
                className={styles.menuItem}
                onClick={() => pickAndLoad("replace")}
              >
                {isEmpty ? "Open…" : "Replace…"}
              </MenuItem>
              <MenuItem
                className={styles.menuItem}
                onClick={() => pickStoreFolderAndLoad("replace")}
              >
                Open .mrec folder…
              </MenuItem>
              <MenuItem
                className={styles.menuItem}
                disabled={isEmpty}
                onClick={() => pickStoreFolderAndLoad("augment")}
              >
                Add .mrec folder…
              </MenuItem>
              <MenuItem
                className={styles.menuItem}
                disabled={isEmpty}
                onClick={() => pickAndLoad("extend")}
              >
                Extend trajectory…
              </MenuItem>
              <MenuItem
                className={styles.menuItem}
                disabled={isEmpty}
                onClick={() => pickAndLoad("augment")}
              >
                Add source…
              </MenuItem>
            </MenuList>
          </MenuPopover>
        </Menu>
      </div>
    </fieldset>
  );
};

const VisibilityRow: React.FC<{
  label: string;
  detail: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}> = ({ label, detail, checked, disabled, onChange }) => {
  const styles = useStyles();

  const id = `ds-vis-${label.toLowerCase()}`;
  return (
    <div
      className={mergeClasses(
        styles.row3,
        disabled ? styles.content3 : styles.content4,
      )}
    >
      <label
        htmlFor={id}
        className={mergeClasses(
          styles.label,
          disabled ? styles.label2 : styles.label3,
        )}
      >
        {label}
      </label>
      <span className={styles.truncated3}>{detail}</span>
      <Switch
        id={id}
        checked={checked}
        disabled={disabled}
        onChange={(_, { checked: c }) => onChange(c === true)}
      />
    </div>
  );
};
