import { Matrix, type Mesh, type Scene, Vector3 } from "@babylonjs/core";
import { toDomainUint, toRowIndex } from "@molcrafts/molvis-core";
import * as keys from "@molcrafts/molvis-core/keys";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { Frame as MolrsFrame } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../app";
import type { SceneIndex } from "../scene_index";
import { materializeFrameFromScene } from "../scene_sync";
import type { SelectedEntity, SelectionState } from "../selection_manager";
import { gatherRows } from "../system/block_rows";
import { Command, command } from "./base";
import { commands } from "./registry";

function getThinInstanceMatrixBuffer(mesh: Mesh): Float32Array | null {
  const storage = (
    mesh as unknown as {
      _thinInstanceDataStorage?: { matrixData?: Float32Array };
    }
  )._thinInstanceDataStorage;
  const buffer = storage?.matrixData ?? null;
  return buffer instanceof Float32Array ? buffer : null;
}

function findThinInstanceMesh(
  scene: Scene,
  sceneIndex: SceneIndex,
  type: "atom" | "bond",
): Mesh | null {
  return (
    (scene.meshes.find((mesh) => {
      const asMesh = mesh as Mesh;
      if (!asMesh.hasThinInstances) return false;
      const meta = sceneIndex.getMeta(mesh.uniqueId, 0);
      return meta?.type === type;
    }) as Mesh | null) ?? null
  );
}

/**
 * Command to move selected atoms and bonds.
 * Stores original positions for undo support.
 */
export class MoveSelectionCommand extends Command<void> {
  private selectedEntities: SelectedEntity[];
  private delta: Vector3;
  private originalPositions: Map<string, Vector3> = new Map();

  constructor(
    app: MolvisApp,
    args: {
      selectedEntities: SelectedEntity[];
      delta: Vector3;
    },
  ) {
    super(app);
    this.selectedEntities = args.selectedEntities;
    this.delta = args.delta;
  }

  do(): void {
    const scene = this.app.world.scene;

    // Store original positions and move atoms
    for (const entity of this.selectedEntities) {
      if (entity.type !== "atom") continue;

      const mesh = scene.getMeshByUniqueId(entity.meshId) as Mesh;
      const matrices = mesh ? getThinInstanceMatrixBuffer(mesh) : null;
      if (!matrices) continue;
      const offset = entity.instanceIndex * 16;

      // Store original position
      const key = `${entity.meshId}:${entity.instanceIndex}`;
      this.originalPositions.set(
        key,
        new Vector3(
          matrices[offset + 12],
          matrices[offset + 13],
          matrices[offset + 14],
        ),
      );

      // Apply delta
      matrices[offset + 12] += this.delta.x;
      matrices[offset + 13] += this.delta.y;
      matrices[offset + 14] += this.delta.z;

      const pool = this.app.world.sceneIndex.meshRegistry.getPoolForMesh(
        entity.meshId,
      );
      if (pool) pool.uploadBuffer("matrix");
      else mesh.thinInstanceBufferUpdated("matrix");
    }

    // Update connected bonds
    this.updateConnectedBonds();
  }

  undo(): Command {
    const scene = this.app.world.scene;

    // Restore original positions
    for (const entity of this.selectedEntities) {
      if (entity.type !== "atom") continue;

      const mesh = scene.getMeshByUniqueId(entity.meshId) as Mesh;
      const matrices = mesh ? getThinInstanceMatrixBuffer(mesh) : null;
      if (!matrices) continue;

      const key = `${entity.meshId}:${entity.instanceIndex}`;
      const originalPos = this.originalPositions.get(key);
      if (!originalPos) continue;

      const offset = entity.instanceIndex * 16;

      matrices[offset + 12] = originalPos.x;
      matrices[offset + 13] = originalPos.y;
      matrices[offset + 14] = originalPos.z;

      const pool = this.app.world.sceneIndex.meshRegistry.getPoolForMesh(
        entity.meshId,
      );
      if (pool) pool.uploadBuffer("matrix");
      else mesh.thinInstanceBufferUpdated("matrix");
    }

    // Update connected bonds
    this.updateConnectedBonds();

    return this;
  }

  /**
   * Update bond positions based on current atom positions.
   * Bonds are represented as cylinders between two atoms.
   */
  private updateConnectedBonds(): void {
    const scene = this.app.world.scene;

    const atomMesh = findThinInstanceMesh(
      scene,
      this.app.world.sceneIndex,
      "atom",
    );
    if (!atomMesh) return;

    const atomMatrices = getThinInstanceMatrixBuffer(atomMesh);
    if (!atomMatrices) return;

    const bondMeshes = scene.meshes.filter((mesh) => {
      const asMesh = mesh as Mesh;
      if (!asMesh.hasThinInstances) return false;
      const meta = this.app.world.sceneIndex.getMeta(mesh.uniqueId, 0);
      return meta?.type === "bond";
    }) as Mesh[];

    for (const bondMesh of bondMeshes) {
      const matrices = getThinInstanceMatrixBuffer(bondMesh);
      if (!matrices) continue;

      const bondCount = Math.floor(matrices.length / 16);
      for (let bondIdx = 0; bondIdx < bondCount; bondIdx++) {
        const meta = this.app.world.sceneIndex.getMeta(
          bondMesh.uniqueId,
          bondIdx,
        );
        if (meta?.type !== "bond") continue;

        const offset1 = meta.atomId1 * 16;
        const offset2 = meta.atomId2 * 16;
        if (
          offset1 + 14 >= atomMatrices.length ||
          offset2 + 14 >= atomMatrices.length
        ) {
          continue;
        }

        const pos1 = new Vector3(
          atomMatrices[offset1 + 12],
          atomMatrices[offset1 + 13],
          atomMatrices[offset1 + 14],
        );

        const pos2 = new Vector3(
          atomMatrices[offset2 + 12],
          atomMatrices[offset2 + 13],
          atomMatrices[offset2 + 14],
        );

        const bondCenter = Vector3.Center(pos1, pos2);
        const bondVector = pos2.subtract(pos1);
        const bondLength = bondVector.length();

        const bondOffset = bondIdx * 16;

        const up = new Vector3(0, 1, 0);
        const axis = Vector3.Cross(up, bondVector.normalize());
        const angle = Math.acos(Vector3.Dot(up, bondVector.normalize()));

        const rotationMatrix =
          axis.length() > 0.001
            ? Matrix.RotationAxis(axis.normalize(), angle)
            : Matrix.Identity();

        const scaleMatrix = Matrix.Scaling(1, bondLength, 1);
        const translationMatrix = Matrix.Translation(
          bondCenter.x,
          bondCenter.y,
          bondCenter.z,
        );

        const finalMatrix = scaleMatrix
          .multiply(rotationMatrix)
          .multiply(translationMatrix);

        for (let i = 0; i < 16; i++) {
          matrices[bondOffset + i] = finalMatrix.m[i];
        }
      }

      const bondPool = this.app.world.sceneIndex.meshRegistry.getPoolForMesh(
        bondMesh.uniqueId,
      );
      if (bondPool) bondPool.uploadBuffer("matrix");
      else bondMesh.thinInstanceBufferUpdated("matrix");
    }
  }
}

/**
 * Build a Frame holding just the selected atoms and bonds.
 *
 * Canvas selection is WYSIWYG against SceneIndex. When the working tree is
 * dirty, or any selected id is not a dense HEAD row, materialize from the
 * scene (canvas coordinates) and remap logical ids → dense rows. Clean HEAD
 * with in-range ids may use `system.frame` so extra columns are preserved.
 *
 * Bond endpoints are renumbered into the emitted atom subset so the returned
 * Frame stands on its own.
 */
export function getSelectedCommand(app: MolvisApp): { frame: Frame } {
  const selected = new MolrsFrame();
  const sm = app.world.selectionManager;
  const selectedAtomIds = [...sm.getSelectedAtomIds()].sort((a, b) => a - b);
  const selectedBondIds = [...sm.getSelectedBondIds()].sort((a, b) => a - b);
  if (selectedAtomIds.length === 0 && selectedBondIds.length === 0) {
    return { frame: selected };
  }

  const head = app.frame;
  const headAtoms = head?.has("atoms") ? head.get("atoms") : undefined;
  const headN = headAtoms?.nRows ?? 0;
  const headBonds = head?.has("bonds") ? head.get("bonds") : undefined;
  const headBondN = headBonds?.nRows ?? 0;
  const dirty = app.world.sceneIndex.hasUnsavedChanges;
  const idsOutOfHead =
    selectedAtomIds.some((id) => id < 0 || id >= headN) ||
    selectedBondIds.some((id) => id < 0 || id >= headBondN);

  // Prefer scene whenever canvas may disagree with HEAD (dirty or edit-only ids).
  const useScene = dirty || !head || headN === 0 || idsOutOfHead;

  let source = head;
  let ownsSource = false;
  let atomRows = selectedAtomIds;
  let bondRows = selectedBondIds;

  if (useScene) {
    const built = materializeFrameFromScene(app.world.sceneIndex, {
      sourceFrame: head ?? undefined,
      markSaved: false,
    });
    source = built.frame;
    ownsSource = true;
    atomRows = selectedAtomIds
      .map((id) => built.atomIdToFrameIndex.get(id))
      .filter((row): row is number => row !== undefined);
    bondRows = selectedBondIds
      .map((id) => built.bondIdToFrameIndex.get(id))
      .filter((row): row is number => row !== undefined);
    // Selected ids with no scene meta: fail loudly rather than export HEAD ghosts.
    if (
      atomRows.length !== selectedAtomIds.length ||
      bondRows.length !== selectedBondIds.length
    ) {
      const missingAtoms = selectedAtomIds.filter(
        (id) => !built.atomIdToFrameIndex.has(id),
      );
      const missingBonds = selectedBondIds.filter(
        (id) => !built.bondIdToFrameIndex.has(id),
      );
      if (ownsSource) source.free?.();
      throw new Error(
        `get_selected: selection refers to entities not on the canvas` +
          (missingAtoms.length ? ` (atoms: ${missingAtoms.join(",")})` : "") +
          (missingBonds.length ? ` (bonds: ${missingBonds.join(",")})` : ""),
      );
    }
  }

  try {
    const sourceAtoms = source?.has("atoms") ? source.get("atoms") : undefined;
    if (sourceAtoms && atomRows.length > 0) {
      const n = sourceAtoms.nRows;
      const validRows = atomRows.filter((i) => i >= 0 && i < n);
      if (validRows.length > 0) {
        gatherRows(sourceAtoms, selected.createBlock("atoms"), validRows);
      }
    }

    const sourceBonds = source?.has("bonds") ? source.get("bonds") : undefined;
    if (sourceBonds && bondRows.length > 0) {
      const keptAtomRows =
        atomRows.length > 0
          ? atomRows.filter((i) => {
              const sa = source?.has("atoms") ? source.get("atoms") : undefined;
              return sa != null && i >= 0 && i < sa.nRows;
            })
          : atomRows;
      // Endpoints index the full source, so a bond is only meaningful when
      // both atoms came along.
      const remap = new Map(keptAtomRows.map((row, i) => [row, i]));
      const sourceI = sourceBonds.view(keys.ATOMI) as BigUint64Array;
      const sourceJ = sourceBonds.view(keys.ATOMJ) as BigUint64Array;
      const keptRows =
        sourceI && sourceJ
          ? bondRows.filter((row) => {
              if (row < 0 || row >= sourceBonds.nRows) return false;
              return (
                remap.has(toRowIndex(sourceI[row])) &&
                remap.has(toRowIndex(sourceJ[row]))
              );
            })
          : bondRows;

      if (keptRows.length > 0) {
        const bonds = selected.createBlock("bonds");
        gatherRows(sourceBonds, bonds, keptRows);
        if (sourceI && sourceJ) {
          bonds.set(
            keys.ATOMI,
            toDomainUint(
              keptRows.map((row) => remap.get(toRowIndex(sourceI[row])) ?? 0),
            ),
          );
          bonds.set(
            keys.ATOMJ,
            toDomainUint(
              keptRows.map((row) => remap.get(toRowIndex(sourceJ[row])) ?? 0),
            ),
          );
        }
      }
    }
  } finally {
    if (ownsSource && source) {
      source.free?.();
    }
  }

  return { frame: selected };
}

/**
 * Command to select atoms by their IDs.
 */
@command("select_atoms")
export class SelectAtomByIdCommand extends Command<void> {
  private readonly atomIds: Set<number>;
  private prevSelection?: SelectionState;
  private wasExpression = false;

  constructor(app: MolvisApp, args: { ids: number[] | number }) {
    super(app);
    this.atomIds = new Set(Array.isArray(args.ids) ? args.ids : [args.ids]);
  }

  static validate(sceneIndex: SceneIndex, ids: Iterable<number>): void {
    for (const id of ids) {
      if (!Number.isInteger(id) || id < 0) {
        throw new RangeError(
          `select_atoms: expected a non-negative integer atom ID, got ${id}`,
        );
      }
      if (!sceneIndex.metaRegistry.atoms.getMeta(id)) {
        throw new RangeError(`select_atoms: atom ${id} is not on the canvas`);
      }
    }
  }

  do(): void {
    const { sceneIndex, selectionManager: sm } = this.app.world;
    SelectAtomByIdCommand.validate(sceneIndex, this.atomIds);
    this.prevSelection = sm.getState();
    this.wasExpression = sm.hasExpressionSelectionContext();
    sm.setHighlightColor(null);
    sm.replaceAtomsByIds(this.atomIds);
  }

  undo(): Command {
    if (!this.prevSelection) return this;
    const sm = this.app.world.selectionManager;
    const { atoms, bonds, highlightColor } = this.prevSelection;
    sm.setHighlightColor(highlightColor ?? null);
    sm.apply(
      { type: "replace", atoms, bonds },
      {
        source: this.wasExpression ? "expression" : "manual",
      },
    );
    return this;
  }
}

// Register the command for RPC access
commands.register("get_selected", getSelectedCommand);
