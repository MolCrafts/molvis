import { AtomSpecies } from "@molcrafts/molvis-core";
/**
 * Representation-level frame draw paths extracted from {@link Artist}.
 * Keeps atom/bond GPU upload logic out of the Artist façade so new
 * representation backends can land beside these functions without
 * growing `artist.ts`.
 */

import { Color3, type Mesh } from "@babylonjs/core";
import { toRowIndex } from "@molcrafts/molvis-core";
import type { Block, Frame } from "@molcrafts/molvis-core/molrs";
import {
  COLOR_OVERRIDE_B,
  COLOR_OVERRIDE_G,
  COLOR_OVERRIDE_R,
} from "../color_override_keys";
import type { EventEmitter, MolvisEventMap } from "../events";
import { requireAtomCoords } from "../io/atom_coords";
import type { SceneServices } from "../scene/molecular_object";
import type { SceneIndex } from "../scene_index";
import { normalizeElement } from "../system/elements";
import { type AtomBufferOptions, buildAtomInstances } from "./atom_buffer";
import type { AtomLabelResult, AtomLabels } from "./atom_labels";
import { type BondBufferOptions, buildBondInstances } from "./bond_buffer";
import { BondTopology } from "./bond_topology";
import { type LabelRenderer, skeletalLabelFontSize } from "./label_renderer";
import type { ImpostorTarget } from "./material_spec";
import type { RepresentationStyle } from "./representation";
import type { StyleManager } from "./style_manager";

export interface RepresentationDrawHost {
  services: SceneServices;
  sceneIndex: SceneIndex;
  /** The representation this draw paints. */
  representation: RepresentationStyle;
  /** The owner's selected atoms; empty for an owner without a selection. */
  selectedAtomIds: () => Iterable<number>;
  atomMesh: Mesh;
  bondMesh: Mesh;
  labelRenderer: LabelRenderer;
  ensureShadersForVisibleGeometry: (targets: ImpostorTarget[]) => Promise<void>;
  collectVisibleTargets: (counts: {
    atomCount: number;
    bondCount: number;
  }) => ImpostorTarget[];
  resolveAtomColorForBonds: (atomsBlock: Block) => Float32Array;
  computeBondMIDisplacements: (
    frame: Frame,
    atomsBlock: Block,
    bondsBlock: Block,
  ) => Float64Array | undefined;
}

function readElements(atomsBlock: Block): string[] | undefined {
  return new AtomSpecies(atomsBlock).has()
    ? new AtomSpecies(atomsBlock).symbols()
    : undefined;
}

// Dropping unplaced atoms is a molpack convention (molrs `unplacedAtoms`):
// it hides rows from the canvas, so it must not be silent. Announce the first
// time (per event bus) the heuristic starts hiding rows, naming the count. Dedupe on
// the dropping/not-dropping transition so scrubbing a growth trajectory does
// not spam the status bar every frame.
const lastUnplacedDrop = new WeakMap<EventEmitter<MolvisEventMap>, number>();

function announceUnplacedDrop(
  events: EventEmitter<MolvisEventMap>,
  dropped: number,
): void {
  const wasDropping = (lastUnplacedDrop.get(events) ?? 0) > 0;
  lastUnplacedDrop.set(events, dropped);
  if (dropped > 0 && !wasDropping) {
    events.emit("status-message", {
      text: `Hiding ${dropped} unplaced atom(s) parked at (0,0,0) — molpack convention.`,
      type: "info",
    });
  }
}

/** Atom indices hidden by conventional skeletal notation (C-bound H). */
export function carbonBoundHydrogens(
  atomsBlock: Block,
  bondsBlock: Block | undefined | null,
): Set<number> {
  const hidden = new Set<number>();
  const elements = readElements(atomsBlock);
  if (!elements || !bondsBlock || bondsBlock.nRows === 0) return hidden;
  const iAtoms = bondsBlock.view("atomi") as BigUint64Array;
  const jAtoms = bondsBlock.view("atomj") as BigUint64Array;

  for (let b = 0; b < bondsBlock.nRows; b++) {
    const i = toRowIndex(iAtoms[b]);
    const j = toRowIndex(jAtoms[b]);
    const ei = normalizeElement(elements[i] ?? "");
    const ej = normalizeElement(elements[j] ?? "");
    if (ei === "C" && ej === "H") hidden.add(j);
    if (ej === "C" && ei === "H") hidden.add(i);
  }
  return hidden;
}

export async function drawAtomsRepresentation(
  host: RepresentationDrawHost,
  frame: Frame,
  options?: AtomBufferOptions & { impostor?: boolean },
): Promise<void> {
  const atomsBlock = frame.has("atoms") ? frame.get("atoms") : undefined;
  if (!atomsBlock || atomsBlock.nRows === 0) return;

  await host.ensureShadersForVisibleGeometry(
    host.collectVisibleTargets({
      atomCount: atomsBlock.nRows,
      bondCount: 0,
    }),
  );

  const built = await buildAtomInstances(
    atomsBlock,
    host.services.styleManager,
    {
      ...options,
      representation: host.representation,
    },
  );

  announceUnplacedDrop(
    host.services.events,
    built.instanceMap ? atomsBlock.nRows - built.instanceMap.length : 0,
  );

  host.sceneIndex.registerAtomFrame({
    frame,
    mesh: host.atomMesh,
    block: atomsBlock,
    buffers: built.buffers,
    instanceMap: built.instanceMap,
  });
}

/** Bond appearance shared by the live draw and triangle mesh export. */
export function bondBufferOptions(
  styleManager: StyleManager,
  atomsBlock: Block,
  bondsBlock: Block,
  options?: { radii?: number; visible?: boolean[] },
  representation = styleManager.getRepresentation(),
): BondBufferOptions {
  const hiddenHydrogens = representation.hideCarbonHydrogens
    ? carbonBoundHydrogens(atomsBlock, bondsBlock)
    : new Set<number>();
  const bondStyle = styleManager.getBondStyle(1, representation);
  const bondColor = Color3.FromHexString(bondStyle.color).toLinearSpace();

  // Property / cluster colors on the frame take precedence over theme coloring.
  const hasAtomColorOverride =
    atomsBlock.has(COLOR_OVERRIDE_R) &&
    atomsBlock.has(COLOR_OVERRIDE_G) &&
    atomsBlock.has(COLOR_OVERRIDE_B);
  const visible = options?.visible;
  return {
    radius: options?.radii ?? bondStyle.radius,
    visible: visible ? (i) => visible[i] : undefined,
    visibleBond: (_bondIndex, i, j) =>
      !hiddenHydrogens.has(i) && !hiddenHydrogens.has(j),
    orderMode: representation.bondOrderMode,
    colorMode: hasAtomColorOverride ? "split" : styleManager.getBondColorMode(),
    bondColor: [bondColor.r, bondColor.g, bondColor.b, bondStyle.alpha ?? 1],
  };
}

/**
 * Full bond build. Resolves to the {@link BondTopology} the buffers were
 * built from so the Artist can reuse it on position-only refreshes.
 */
export async function drawBondsRepresentation(
  host: RepresentationDrawHost,
  frame: Frame,
  options?: { radii?: number; impostor?: boolean; visible?: boolean[] },
): Promise<BondTopology | undefined> {
  const atomsBlock = frame.has("atoms") ? frame.get("atoms") : undefined;
  const bondsBlock = frame.has("bonds") ? frame.get("bonds") : undefined;
  if (!atomsBlock || !bondsBlock || bondsBlock.nRows === 0) return;

  await host.ensureShadersForVisibleGeometry(
    host.collectVisibleTargets({
      atomCount: atomsBlock.nRows,
      bondCount: bondsBlock.nRows,
    }),
  );

  const sceneIndex = host.sceneIndex;
  const bondResult = await buildBondInstances(
    bondsBlock,
    atomsBlock,
    host.resolveAtomColorForBonds(atomsBlock),
    {
      ...bondBufferOptions(
        host.services.styleManager,
        atomsBlock,
        bondsBlock,
        options,
        host.representation,
      ),
      miDisplacements: host.computeBondMIDisplacements(
        frame,
        atomsBlock,
        bondsBlock,
      ),
    },
  );
  if (!bondResult) return;

  sceneIndex.registerBondFrame({
    frame,
    mesh: host.bondMesh,
    block: bondsBlock,
    buffers: bondResult.buffers,
    instanceCount: bondResult.instanceCount,
    instanceMap: bondResult.instanceMap,
  });
  return BondTopology.of(bondsBlock);
}

export function syncRepresentationLabels(
  host: RepresentationDrawHost,
  frame: Frame | null,
  labels: AtomLabels,
  validate = false,
): AtomLabelResult {
  const atoms = frame?.has("atoms") ? frame.get("atoms") : undefined;
  const missing =
    validate || labels.config.mode !== "none"
      ? labels.missingColumn(atoms)
      : undefined;
  if (missing) {
    const text = `Missing atom label column: ${missing}`;
    if (validate) throw new Error(text);
    // A later trajectory frame can lack a property. Keep the template for
    // subsequent frames without showing old values or stopping playback.
    host.services.events.emit("status-message", { type: "warning", text });
    host.labelRenderer.clearLabels();
  } else if (!frame || !atoms?.nRows) {
    host.labelRenderer.clearLabels();
  } else if (labels.config.mode !== "none") {
    return labels.build(host, host.labelRenderer, atoms);
  } else {
    host.labelRenderer.setConfig(labels.config);
    syncSkeletalLabels(host, frame, atoms);
  }
  return { shown: 0, omitted: 0 };
}

function syncSkeletalLabels(
  host: RepresentationDrawHost,
  frame: Frame,
  atomsBlock: Block,
): void {
  const representation = host.representation;
  if (representation.labels !== "skeletal") {
    host.labelRenderer.clearLabels();
    return;
  }

  const elements = readElements(atomsBlock);
  const coords = requireAtomCoords(atomsBlock);
  if (!elements) {
    host.labelRenderer.clearLabels();
    return;
  }

  const hiddenHydrogens = carbonBoundHydrogens(
    atomsBlock,
    frame.has("bonds") ? frame.get("bonds") : undefined,
  );
  const indices: number[] = [];
  const state = host.sceneIndex.meshRegistry.getAtomState();
  const colors = new Array<string>(atomsBlock.nRows);
  for (let i = 0; i < atomsBlock.nRows; i++) {
    if (state?.getIndex(i) === undefined) continue;
    const element = normalizeElement(elements[i] ?? "");
    colors[i] = host.services.styleManager.getAtomStyle(element).color;
    if (element !== "C" && !hiddenHydrogens.has(i)) indices.push(i);
  }

  const background = host.services.world.scene.clearColor;
  const luma =
    background.r * 0.2126 + background.g * 0.7152 + background.b * 0.0722;
  const renderH = host.services.world.scene.getEngine().getRenderHeight();
  host.labelRenderer.setConfig({
    mode: "all",
    template: "{element}",
    fontSize: skeletalLabelFontSize(renderH),
    fontWeight: "bold",
    maxVisible: 512,
  });
  host.labelRenderer.build({
    count: atomsBlock.nRows,
    x: coords.x,
    y: coords.y,
    z: coords.z,
    elements,
    indices,
    colors,
    outlineColor: luma > 0.42 ? "#111827" : "#FFFFFF",
    outlineWidth: host.services.settings.getEffects().outlineEnabled ? 4 : 2,
  });
}
