import {
  Input,
  Label,
  makeStyles,
  Switch,
  shorthands,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  type DrawBoxModifier as CoreDrawBoxModifier,
  type DrawBoxSpec,
  lammpsCellFromBox,
  type Molvis,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { OPAQUE_WHITE } from "@/ui/layout/scene-backgrounds";
import { ModifierColor } from "./ModifierColor";
import { modifierFieldGrid } from "./modifier-field-grid";
import { ScalarSliderRow } from "./ScalarSliderRow";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
    paddingInline: tokens.spacingHorizontalXS,
  },
  text: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  text2: {
    cursor: "help",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  input: {
    height: "24px",
    width: "24px",
    cursor: "pointer",
    borderRadius: tokens.borderRadiusMedium,
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("0px"),
    padding: 0,
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
    paddingInline: tokens.spacingHorizontalXS,
    paddingTop: tokens.spacingVerticalS,
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightMedium,
    color: tokens.colorNeutralForeground2,
  },
  label2: {
    marginLeft: tokens.spacingHorizontalXS,
    fontWeight: tokens.fontWeightRegular,
    color: tokens.colorNeutralForeground3,
  },
  grid: {
    ...modifierFieldGrid,
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalSNudge,
  },
  content2: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
  },
  label3: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input2: {
    height: "24px",
  },
  label4: {
    justifyContent: "space-between",
    display: "flex",
    height: "24px",
    cursor: "pointer",
    alignItems: "center",
    gap: tokens.spacingHorizontalSNudge,
    borderRadius: tokens.borderRadiusMedium,
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("1px"),
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
    paddingInline: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    transitionTimingFunction: tokens.curveEasyEase,
    transitionDuration: tokens.durationNormal,
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  text3: { color: tokens.colorNeutralForeground1 },
});

interface DrawBoxModifierProps {
  modifier: CoreDrawBoxModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Updating the simulation box…",
  success: "Simulation box updated",
  error: "Could not update the simulation box",
};

/** Read LAMMPS-style lx/ly/lz + xy/xz/yz (+ origin, PBC) from the live frame. */
function defaultManualBox(app: Molvis | null): DrawBoxSpec {
  const box = app?.system?.frame?.box;
  if (box) {
    return lammpsCellFromBox(box);
  }
  return {
    lengths: [10, 10, 10],
    tilts: [0, 0, 0],
    origin: [0, 0, 0],
    pbc: [true, true, true],
  };
}

function normalizeSpec(spec: DrawBoxSpec): DrawBoxSpec {
  return {
    lengths: [...spec.lengths] as [number, number, number],
    tilts: [...(spec.tilts ?? [0, 0, 0])] as [number, number, number],
    origin: [...spec.origin] as [number, number, number],
    pbc: [...spec.pbc] as [boolean, boolean, boolean],
  };
}

export const DrawBoxModifier: React.FC<DrawBoxModifierProps> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  const [showBox, setShowBox] = useState(
    () => app?.styleManager.getShowBox() ?? true,
  );
  const [boxColor, setBoxColor] = useState(
    () => app?.styleManager.getTheme().boxColor ?? OPAQUE_WHITE,
  );
  const [manual, setManual] = useState<DrawBoxSpec>(() =>
    normalizeSpec(modifier.manualBox ?? defaultManualBox(app)),
  );
  const [wrapEnabled, setWrapEnabled] = useState(
    () => app?.wrapEnabled ?? false,
  );
  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    PIPELINE_COPY,
  );

  // Lattice is always on: seed a user cell from the frame box when the
  // modifier has none yet (draw-only install), then keep UI in sync.
  useEffect(() => {
    if (!app) return;

    let seeded = false;
    if (modifier.manualBox === null) {
      const spec = defaultManualBox(app);
      modifier.manualBox = spec;
      setManual(normalizeSpec(spec));
      seeded = true;
    }

    const sync = () => {
      setShowBox(app.styleManager.getShowBox());
      setBoxColor(app.styleManager.getTheme().boxColor ?? OPAQUE_WHITE);
      setWrapEnabled(app.wrapEnabled);
      const next = modifier.manualBox;
      if (next) setManual(normalizeSpec(next));
    };
    sync();
    if (seeded) {
      void applyPipeline({ fullRebuild: true });
    }
    app.events.on("frame-change", sync);
    return () => {
      app.events.off("frame-change", sync);
    };
  }, [app, modifier, applyPipeline]);

  const handleToggleShow = (show: boolean) => {
    if (!app) return;
    setShowBox(show);
    app.styleManager.setShowBox(show);
    applyPipeline({ fullRebuild: true });
  };

  const handleColorChange = (hex: string) => {
    if (!app) return;
    setBoxColor(hex);
    const r = Number.parseInt(hex.slice(1, 3), 16) / 255;
    const g = Number.parseInt(hex.slice(3, 5), 16) / 255;
    const b = Number.parseInt(hex.slice(5, 7), 16) / 255;
    app.styleManager.getBoxMaterial().diffuseColor.set(r, g, b);
    onUpdate();
  };

  const commitLattice = (next: DrawBoxSpec) => {
    const spec = normalizeSpec(next);
    modifier.manualBox = spec;
    setManual(spec);
    applyPipeline({ fullRebuild: true });
  };

  const patchLattice = (patch: Partial<DrawBoxSpec>) => {
    commitLattice({
      lengths: patch.lengths ?? manual.lengths,
      tilts: patch.tilts ?? manual.tilts,
      origin: patch.origin ?? manual.origin,
      pbc: patch.pbc ?? manual.pbc,
    });
  };

  const handleWrap = useCallback(
    (enabled: boolean) => {
      if (!app) return;
      setWrapEnabled(enabled);
      app.setWrapEnabled(enabled);
      applyPipeline({ fullRebuild: true });
    },
    [app, applyPipeline],
  );

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <div className={styles.row}>
        <span className={styles.text}>Show box</span>
        <Switch
          aria-label="Show periodic box"
          checked={showBox}
          onChange={(_, { checked }) => handleToggleShow(checked)}
        />
      </div>

      <div className={styles.row}>
        <Tooltip
          relationship="label"
          content={
            <>
              Fold atom coordinates into the simulation cell after sources
              compose. Edge bonds stay continuous via minimum-image drawing.
            </>
          }
        >
          <span className={styles.text2}>Wrap PBC</span>
        </Tooltip>
        <Switch
          aria-label="Wrap PBC"
          checked={wrapEnabled}
          disabled={!app}
          onChange={(_, { checked }) => handleWrap(checked)}
        />
      </div>

      {/* Appearance + lattice knobs only matter while the box is drawn. */}
      {showBox && (
        <>
          <div className={styles.row}>
            <span className={styles.text}>Color</span>
            <ModifierColor
              value={boxColor}
              onChange={(hex) => handleColorChange(hex)}
              label="Box color"
            />
          </div>

          <ScalarSliderRow
            label="Edge thickness"
            value={modifier.thicknessScale}
            min={0.25}
            max={4.0}
            step={0.05}
            unit="×"
            onPreview={(v) => {
              modifier.thicknessScale = v;
              onUpdate();
            }}
            onCommit={(v) => {
              modifier.thicknessScale = v;
              applyPipeline();
            }}
          />

          <div className={styles.content}>
            <div className={styles.label}>
              Lattice
              <span className={styles.label2}>(LAMMPS lx ly lz xy xz yz)</span>
            </div>
            <div className={styles.grid}>
              {(["lx", "ly", "lz"] as const).map((label, i) => (
                <Input
                  appearance="underline"
                  key={label}
                  contentBefore={label}
                  aria-label={label}
                  contentAfter="Å"
                  input={{ style: { textAlign: "end" } }}
                  type="number"
                  step={0.1}
                  min={0.1}
                  className={styles.input2}
                  value={String(manual.lengths[i])}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (!Number.isFinite(v) || v <= 0) return;
                    const lengths: [number, number, number] = [
                      ...manual.lengths,
                    ];
                    lengths[i] = v;
                    patchLattice({ lengths });
                  }}
                />
              ))}
            </div>
            <div className={styles.grid}>
              {(["xy", "xz", "yz"] as const).map((label, i) => (
                <Input
                  appearance="underline"
                  key={label}
                  contentBefore={label}
                  aria-label={label}
                  contentAfter="Å"
                  input={{ style: { textAlign: "end" } }}
                  type="number"
                  step={0.1}
                  className={styles.input2}
                  value={String(manual.tilts[i])}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (!Number.isFinite(v)) return;
                    const tilts: [number, number, number] = [...manual.tilts];
                    tilts[i] = v;
                    patchLattice({ tilts });
                  }}
                />
              ))}
            </div>
            <div className={styles.content2}>
              <Label className={styles.label3}>PBC</Label>
              <div className={styles.grid}>
                {(["X", "Y", "Z"] as const).map((axis, i) => {
                  const id = `draw-box-pbc-${axis.toLowerCase()}`;
                  return (
                    <label key={axis} htmlFor={id} className={styles.label4}>
                      <span className={styles.text3}>{axis}</span>
                      <Switch
                        id={id}
                        checked={manual.pbc[i]}
                        onChange={(_, { checked }) => {
                          const pbc: [boolean, boolean, boolean] = [
                            ...manual.pbc,
                          ];
                          pbc[i] = checked === true;
                          patchLattice({ pbc });
                        }}
                      />
                    </label>
                  );
                })}
              </div>
            </div>
          </div>
        </>
      )}
    </fieldset>
  );
};
