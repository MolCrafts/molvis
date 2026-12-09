import {
  Button,
  Caption1Strong,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
  makeStyles,
  mergeClasses,
  shorthands,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { DismissRegular, StopRegular } from "@fluentui/react-icons";
import {
  DataSource,
  DrawBoxModifier,
  type DrawBoxSpec,
  type Modifier,
  ModifierRegistry,
  type Molvis,
  nextModifierId,
  type PipelineEntry,
  Session,
  StreamDataSource,
} from "@molcrafts/molvis-stage";
import {
  getAllAcceptExtensions,
  type LoadMode,
} from "@molcrafts/molvis-stage/io";
import { useEffect, useMemo, useState } from "react";
import { useBondMappingPicker } from "@/components/bond-column-mapping-dialog";
import {
  loadFileSmart,
  useFormatPicker,
} from "@/components/format-picker-dialog";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";
import { PipelineSortContext } from "@/components/viewer/PipelineSortContext";
import { chooseFile } from "@/lib/choose-file";

import { PipelineAddMenu } from "./PipelineAddMenu";
import { SortableModifierItem } from "./SortableModifierItem";
import { buildTree, flattenTree } from "./tree_utils";

const useStyles = makeStyles({
  column: {
    display: "flex",
    minHeight: "0px",
    minWidth: "0px",
    flex: "1",
    flexDirection: "column",
  },
  scrollArea: {
    overflow: "auto",
    minHeight: "0px",
    minWidth: "0px",
    flex: "1",
    backgroundColor: tokens.colorNeutralBackground1,
  },
  column2: {
    display: "flex",
    minWidth: "0px",
    flexDirection: "column",
    padding: 0,
  },

  surface: { backgroundColor: tokens.colorNeutralBackground1 },
  content: {
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
  },
  content2: { ...shorthands.borderColor(tokens.colorNeutralStroke2) },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    height: "36px",
    paddingInline: tokens.spacingHorizontalS,
    gap: tokens.spacingHorizontalSNudge,
    paddingTop: tokens.spacingVerticalS,
  },
  input: { display: "none" },
  dialogSurface: {
    maxWidth: "28rem",
    gap: tokens.spacingHorizontalM,
    padding: tokens.spacingHorizontalL,
  },
  content3: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input2: {
    height: "24px",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  content4: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  content5: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightSemibold,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalS,
  },
  label2: {
    display: "flex",
    height: "24px",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    borderRadius: tokens.borderRadiusMedium,
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("1px"),
    paddingInline: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  text: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  input3: {
    height: "24px",
    paddingInline: tokens.spacingHorizontalS,
  },
});

type DrawBoxForm = {
  lx: string;
  ly: string;
  lz: string;
  /** LAMMPS tilt factors (Å). */
  xy: string;
  xz: string;
  yz: string;
  px: boolean;
  py: boolean;
  pz: boolean;
};

const DEFAULT_DRAW_BOX_FORM: DrawBoxForm = {
  lx: "30",
  ly: "30",
  lz: "30",
  xy: "0",
  xz: "0",
  yz: "0",
  px: true,
  py: true,
  pz: true,
};

const FILE_LOAD_COPY = {
  running: "Loading the data source…",
  success: "Data source loaded",
  error: "Could not load the data source",
};

const WRAP_PBC_COPY = {
  running: "Updating Wrap PBC…",
  success: "Wrap PBC updated",
  error: "Could not update Wrap PBC",
};

const STREAM_CONNECT_COPY = {
  running: "Connecting to stream",
  success: "Stream connected",
  error: "Could not connect to stream",
};

function parsePositive(raw: string): number | null {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function parseFinite(raw: string): number | null {
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

function drawBoxSpecFromForm(form: DrawBoxForm): DrawBoxSpec | null {
  const lx = parsePositive(form.lx);
  const ly = parsePositive(form.ly);
  const lz = parsePositive(form.lz);
  const xy = parseFinite(form.xy);
  const xz = parseFinite(form.xz);
  const yz = parseFinite(form.yz);
  if ([lx, ly, lz, xy, xz, yz].some((value) => value === null)) return null;
  return {
    lengths: [lx, ly, lz] as [number, number, number],
    tilts: [xy, xz, yz] as [number, number, number],
    origin: [0, 0, 0],
    pbc: [form.px, form.py, form.pz],
  };
}

function drawBoxFormFromApp(app: Molvis | null): DrawBoxForm {
  // `frame.box` is a frame-owned getter handle — free only the NDArray
  // views (lengths/tilts), never the Box itself.
  const box = app?.frame?.box;
  if (!box) return DEFAULT_DRAW_BOX_FORM;
  const lengths = box.lengths();
  const tilts = box.tilts();
  try {
    const l = lengths.toCopy();
    const t = tilts.toCopy();
    const pbc = box.pbc();
    return {
      lx: String(l[0] ?? 30),
      ly: String(l[1] ?? 30),
      lz: String(l[2] ?? 30),
      xy: String(t[0] ?? 0),
      xz: String(t[1] ?? 0),
      yz: String(t[2] ?? 0),
      px: pbc[0],
      py: pbc[1],
      pz: pbc[2],
    };
  } finally {
    lengths.free();
    tilts.free();
  }
}

interface PipelineListProps {
  app: Molvis | null;
  entries: PipelineEntry[];
  selectedId: string | null;
  expandedIds: Set<string>;
  onSelectModifier: (id: string) => void;
  onToggleModifier: (entry: PipelineEntry) => void;
  onRemoveModifier: (id: string) => void;
  onAddModifier: (factory: () => Modifier) => void;
  onReorder: (fromId: string, toId: string) => void;
  onToggleExpand: (id: string) => void;
}

export function PipelineList({
  app,
  entries,
  selectedId,
  expandedIds,
  onSelectModifier,
  onToggleModifier,
  onRemoveModifier,
  onAddModifier,
  onReorder,
  onToggleExpand,
}: PipelineListProps) {
  const styles = useStyles();

  const { run: runPipelineOperation, running: pipelineOperationRunning } =
    usePipelineOperation();
  const pickFormat = useFormatPicker();
  const pickBondMapping = useBondMappingPicker();
  const [drawBoxDialogOpen, setDrawBoxDialogOpen] = useState(false);
  const [streamDialogOpen, setStreamDialogOpen] = useState(false);
  const [streamAddress, setStreamAddress] = useState("ws://localhost:8765");
  const [drawBoxForm, setDrawBoxForm] = useState<DrawBoxForm>(
    DEFAULT_DRAW_BOX_FORM,
  );

  const loadDataSourceFile = async (file: File, mode: LoadMode) => {
    if (!app) return;
    await runPipelineOperation(async () => {
      // Throws with molrs parse detail on failure — keep that message.
      const result = await loadFileSmart(
        app,
        file,
        pickFormat,
        mode,
        pickBondMapping,
      );
      if (result === "cancelled") {
        throw new DOMException("File loading cancelled", "AbortError");
      }
      return result;
    }, FILE_LOAD_COPY);
  };

  const openFilePicker = (mode: LoadMode) =>
    chooseFile(
      getAllAcceptExtensions(),
      (file) => void loadDataSourceFile(file, mode),
    );

  const hasSources = entries.some(
    (e) => e instanceof DataSource || e instanceof Session,
  );

  const openDrawBoxDialog = () => {
    setDrawBoxForm(drawBoxFormFromApp(app));
    setDrawBoxDialogOpen(true);
  };

  const addManualDrawBox = () => {
    const spec = drawBoxSpecFromForm(drawBoxForm);
    if (!spec) return;
    onAddModifier(() => new DrawBoxModifier(nextModifierId("draw-box"), spec));
    setDrawBoxDialogOpen(false);
  };

  const tree = useMemo(() => buildTree(entries), [entries]);
  const flatNodes = useMemo(
    () => flattenTree(tree, expandedIds),
    [tree, expandedIds],
  );

  /** Sibling flags for the branch rail under each parent. */
  const siblingMeta = useMemo(() => {
    const meta = new Map<
      string,
      { isFirstSibling: boolean; isLastSibling: boolean }
    >();
    const mark = (nodes: typeof tree) => {
      nodes.forEach((node, index) => {
        meta.set(node.entry.id, {
          isFirstSibling: index === 0,
          isLastSibling: index === nodes.length - 1,
        });
        if (node.children.length > 0) mark(node.children);
      });
    };
    mark(tree);
    return meta;
  }, [tree]);

  const [snapshot, setSnapshot] = useState(() => ({ frame: app?.frame }));
  useEffect(() => {
    const refresh = () => setSnapshot({ frame: app?.frame });
    refresh();
    return app?.events.on("frame-change", refresh);
  }, [app]);
  const availableEntries = useMemo(() => {
    const { frame } = snapshot;
    // Only user-addable entries (auto-attach visual elements like Draw
    // Atoms / Cartoon / Isosurface stay out of the menu — OVITO-style).
    return ModifierRegistry.getUserAddableModifiers().map((entry) => {
      // No frame loaded → don't gate. A user staging a pipeline before
      // loading data should still see every option.
      if (!frame || entry.name === DrawBoxModifier.NAME) {
        return { entry, applicable: true };
      }
      try {
        const probe = entry.factory();
        return { entry, applicable: probe.isApplicable(frame) };
      } catch {
        return { entry, applicable: true };
      }
    });
  }, [snapshot]);

  const pickModifier = (name: string) => {
    const found = availableEntries.find((item) => item.entry.name === name);
    if (!found) return;
    if (found.entry.name === DrawBoxModifier.NAME) {
      openDrawBoxDialog();
      return;
    }
    onAddModifier(found.entry.factory);
  };

  const toggleWrapPbc = (enabled: boolean) => {
    if (!app) return;
    app.setWrapEnabled(enabled);
    const cell = entries.find((entry) => entry.name === DrawBoxModifier.NAME);
    if (cell) onSelectModifier(cell.id);
    void runPipelineOperation(
      () => app.applyPipeline({ fullRebuild: true }),
      WRAP_PBC_COPY,
    );
  };

  /**
   * Attach a live producer as a source. It dials on `connect()`; a frame that
   * arrives lengthens the timeline through the same append path a Python
   * `append_frame` uses, so nothing downstream learns a second way to grow.
   */
  const addStreamSource = () => {
    if (!app) return;
    const source = new StreamDataSource(streamAddress.trim());
    setStreamDialogOpen(false);
    void runPipelineOperation(async () => {
      await app.addDataSource(source);
      source.connect(() => {
        void app.applyPipeline({ fullRebuild: false }).catch((error) => {
          console.error("[pipeline] stream frame failed", error);
        });
      });
    }, STREAM_CONNECT_COPY);
  };

  return (
    <div className={styles.column}>
      {/*
        Single pipeline surface: sources read as section heads, steps as the
        stack beneath. Real ownership nesting still uses the tree + branch rail.
      */}
      <div className={styles.scrollArea}>
        <div className={styles.column2}>
          <header className={styles.row}>
            <Caption1Strong as="h3">Pipeline</Caption1Strong>
            {pipelineOperationRunning && app && (
              // Stays enabled while the rest is busy: it is how a long
              // compute (a molecular surface) is stopped.
              <Tooltip content="Stop computing" relationship="label">
                <Button
                  appearance="subtle"
                  size="small"
                  icon={<StopRegular />}
                  onClick={() => app.modifierPipeline.cancel()}
                />
              </Tooltip>
            )}
            {hasSources && (
              <PipelineAddMenu
                busy={pipelineOperationRunning}
                modifiers={availableEntries}
                hasSources={hasSources}
                wrapEnabled={app?.wrapEnabled ?? false}
                onOpenFile={openFilePicker}
                onStream={() => setStreamDialogOpen(true)}
                onAddModifier={pickModifier}
                onToggleWrap={toggleWrapPbc}
              />
            )}
          </header>
          <PipelineSortContext
            onReorder={onReorder}
            items={flatNodes.map((n) => n.entry.id)}
          >
            {flatNodes.length === 0 ? null : (
              <div className={styles.surface}>
                {flatNodes.map((node, index) => {
                  const meta = siblingMeta.get(node.entry.id);
                  const prev = flatNodes[index - 1];
                  // Hairline between consecutive roots (source → step, or
                  // source → source). Nested children rely on the row band.
                  const showTopRule = index > 0 && node.depth === 0;
                  const prevIsSource =
                    prev !== undefined &&
                    (prev.entry instanceof DataSource ||
                      prev.entry instanceof Session);
                  const thisIsSource =
                    node.entry instanceof DataSource ||
                    node.entry instanceof Session;
                  // Stronger seam when a new source starts after steps.
                  const sourceSectionStart =
                    showTopRule && thisIsSource && !prevIsSource;
                  return (
                    <div
                      key={node.entry.id}
                      className={mergeClasses(
                        showTopRule && styles.content,
                        sourceSectionStart && styles.content2,
                      )}
                    >
                      <SortableModifierItem
                        busy={pipelineOperationRunning}
                        modifier={node.entry}
                        selected={selectedId === node.entry.id}
                        depth={node.depth}
                        hasChildren={node.children.length > 0}
                        isExpanded={expandedIds.has(node.entry.id)}
                        isFirstSibling={meta?.isFirstSibling}
                        isLastSibling={meta?.isLastSibling}
                        onRemove={() => onRemoveModifier(node.entry.id)}
                        onSelect={() => onSelectModifier(node.entry.id)}
                        onToggle={() => onToggleModifier(node.entry)}
                        onToggleExpand={() => onToggleExpand(node.entry.id)}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </PipelineSortContext>
        </div>
      </div>

      <DrawBoxDialog
        open={drawBoxDialogOpen}
        form={drawBoxForm}
        valid={
          !pipelineOperationRunning && drawBoxSpecFromForm(drawBoxForm) !== null
        }
        onOpenChange={setDrawBoxDialogOpen}
        onFormChange={setDrawBoxForm}
        onSubmit={addManualDrawBox}
      />
      <StreamSourceDialog
        open={streamDialogOpen}
        address={streamAddress}
        busy={pipelineOperationRunning}
        onOpenChange={setStreamDialogOpen}
        onAddressChange={setStreamAddress}
        onSubmit={addStreamSource}
      />
    </div>
  );
}

interface StreamSourceDialogProps {
  open: boolean;
  address: string;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onAddressChange: (address: string) => void;
  onSubmit: () => void;
}

/**
 * Ask for the producer's address.
 *
 * The producer binds and MolVis dials, so what goes here is the socket a
 * `molrs::stream::Publisher` is already listening on — not a port for MolVis
 * to open. A page cannot bind one.
 */
function StreamSourceDialog({
  open,
  address,
  busy,
  onOpenChange,
  onAddressChange,
  onSubmit,
}: StreamSourceDialogProps) {
  const styles = useStyles();

  const valid = /^wss?:\/\/.+/.test(address.trim());
  return (
    <Dialog open={open} onOpenChange={(_, { open }) => onOpenChange(open)}>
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
            Live stream
          </DialogTitle>
          <DialogContent>
            <div className={styles.content3}>
              <Input
                appearance="underline"
                className={styles.input2}
                aria-label="Producer WebSocket address"
                placeholder="ws://host:8765"
                value={address}
                onChange={(e) => onAddressChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && valid && !busy) onSubmit();
                }}
              />
            </div>
          </DialogContent>
          <DialogActions>
            <Button
              onClick={() => onOpenChange(false)}
              disabled={busy}
              appearance="secondary"
              size="small"
            >
              Cancel
            </Button>
            <Button
              onClick={onSubmit}
              disabled={!valid || busy}
              appearance="primary"
              size="small"
            >
              Connect
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

interface DrawBoxDialogProps {
  open: boolean;
  form: DrawBoxForm;
  valid: boolean;
  onOpenChange: (open: boolean) => void;
  onFormChange: (form: DrawBoxForm) => void;
  onSubmit: () => void;
}

function DrawBoxDialog({
  open,
  form,
  valid,
  onOpenChange,
  onFormChange,
  onSubmit,
}: DrawBoxDialogProps) {
  const styles = useStyles();

  const setField =
    (key: keyof DrawBoxForm) => (event: React.ChangeEvent<HTMLInputElement>) =>
      onFormChange({ ...form, [key]: event.target.value });
  const setPbc = (key: "px" | "py" | "pz") => (checked: boolean) =>
    onFormChange({ ...form, [key]: checked });

  return (
    <Dialog open={open} onOpenChange={(_, { open }) => onOpenChange(open)}>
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
            Simulation cell
          </DialogTitle>
          <DialogContent>
            <div className={styles.content4}>
              <BoxVectorInputs
                label="Lengths"
                axes={["lx", "ly", "lz"]}
                values={[form.lx, form.ly, form.lz]}
                min="0"
                onChange={[setField("lx"), setField("ly"), setField("lz")]}
              />
              <BoxVectorInputs
                label="Tilts (LAMMPS)"
                axes={["xy", "xz", "yz"]}
                values={[form.xy, form.xz, form.yz]}
                onChange={[setField("xy"), setField("xz"), setField("yz")]}
              />
              <div className={styles.content5}>
                <Label className={styles.label}>PBC</Label>
                <div className={styles.grid}>
                  {(
                    [
                      ["px", "X"],
                      ["py", "Y"],
                      ["pz", "Z"],
                    ] as const
                  ).map(([key, label]) => (
                    <label
                      key={key}
                      htmlFor={`pbc-${key}`}
                      className={styles.label2}
                    >
                      <Checkbox
                        id={`pbc-${key}`}
                        checked={form[key]}
                        onChange={(_, { checked }) =>
                          setPbc(key)(checked === true)
                        }
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </div>
          </DialogContent>
          <DialogActions>
            <Button
              type="button"
              onClick={() => onOpenChange(false)}
              appearance="secondary"
              size="small"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!valid}
              onClick={onSubmit}
              appearance="primary"
              size="small"
            >
              Add
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

interface BoxVectorInputsProps {
  label: string;
  axes: readonly [string, string, string];
  values: [string, string, string];
  min?: string;
  onChange: [
    (event: React.ChangeEvent<HTMLInputElement>) => void,
    (event: React.ChangeEvent<HTMLInputElement>) => void,
    (event: React.ChangeEvent<HTMLInputElement>) => void,
  ];
}

function BoxVectorInputs({
  label,
  axes,
  values,
  min,
  onChange,
}: BoxVectorInputsProps) {
  const styles = useStyles();

  return (
    <div className={styles.content5}>
      <Label className={styles.label}>{label}</Label>
      <div className={styles.grid}>
        {axes.map((axis, index) => (
          <div key={axis} className={styles.content5}>
            <span className={styles.text}>{axis}</span>
            <Input
              appearance="underline"
              input={{ style: { textAlign: "end" } }}
              type="number"
              min={min}
              step="0.1"
              value={values[index]}
              onChange={onChange[index]}
              aria-label={`${label} ${axis}`}
              className={styles.input3}
            />
          </div>
        ))}
      </div>
    </div>
  );
}
