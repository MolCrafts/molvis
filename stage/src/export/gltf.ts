import {
  Color3,
  CreateCylinderVertexData,
  type Engine,
  Matrix,
  Mesh,
  MeshBuilder,
  PBRMetallicRoughnessMaterial,
  Quaternion,
  Scene,
  Vector3,
} from "@babylonjs/core";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { computeBondMIDisplacements } from "../artist";
import { buildAtomBuffers, buildAtomColorOnly } from "../artist/atom_buffer";
import { buildBondBuffers } from "../artist/bond_buffer";
import { bondBufferOptions } from "../artist/representation_draw";
import { StyleManager } from "../artist/style_manager";

/**
 * Options for {@link exportFrameToGLB}. Defaults produce a matte, OVITO-style
 * ball-and-stick model that renders identically in any glTF viewer.
 */
export interface GltfExportOptions {
  /**
   * Canvas colour as `#RRGGBB`. Does not change type colours — those
   * come from the categorical theme on {@link StyleManager}.
   */
  background?: string;
  /** PBR roughness. High = matte (default 0.9). */
  roughness?: number;
  /** PBR metalness (default 0). */
  metallic?: number;
  /** Latitude/longitude segments per atom sphere (default 16). */
  sphereSegments?: number;
  /** Radial tessellation per bond cylinder (default 12). */
  bondTessellation?: number;
  /**
   * Reuse an existing StyleManager (so exported colours/radii match the live
   * scene's theme and representation). Defaults to a fresh ModernTheme manager.
   */
  styleManager?: StyleManager;
}

const UP = Vector3.Up();

// glTF positions are float32. Keep centres within 64 Å of the node origin
// on each axis so molecular bond offsets retain precision in large cells.
const TILE_SIZE = 128;

/**
 * Serialize a molecular {@link Frame} to a self-contained binary glTF (.glb).
 *
 * Geometry and colours come from molvis's own render buffers
 * ({@link buildAtomBuffers} / {@link buildBondBuffers}) — the exported model is
 * the same ball-and-stick the engine draws, just as real triangle meshes
 * instead of GPU impostors. Atoms occlude the buried ends of bonds through
 * ordinary opaque depth. Sticks follow the representation's visibility, order
 * and colour mode, including both placements of a periodic crossing.
 *
 * Runs headless: it only needs a Babylon `Engine` (a `NullEngine` is fine) —
 * no canvas, WebGL, or render loop. The `@babylonjs/serializers` module is
 * loaded lazily so it stays out of the main bundle (mirrors the inspector).
 *
 * @param frame  Frame carrying an `"atoms"` block (and optionally a `"bonds"` block).
 * @param engine Babylon engine used to host the throwaway export scene.
 * @returns The `.glb` file as bytes.
 */
export async function exportFrameToGLB(
  frame: Frame,
  engine: Engine,
  options?: GltfExportOptions,
): Promise<Uint8Array> {
  const atomsBlock = frame.has("atoms") ? frame.get("atoms") : undefined;
  if (!atomsBlock || atomsBlock.nRows === 0) {
    throw new Error("exportFrameToGLB: frame has no atoms to export");
  }

  const roughness = options?.roughness ?? 0.9;
  const metallic = options?.metallic ?? 0;
  const sphereSegments = options?.sphereSegments ?? 16;
  const bondTessellation = options?.bondTessellation ?? 12;

  const scene = new Scene(engine);
  try {
    const styleManager = options?.styleManager ?? new StyleManager(scene);

    // Share one material per colour across all spatial tiles.
    type Tile = { origin: Vector3; meshes: Mesh[] };
    const groups = new Map<
      string,
      { color: Color3; tiles: Map<string, Tile> }
    >();
    const addToGroup = (mesh: Mesh, r: number, g: number, b: number): void => {
      const key = `${Math.round(r * 4096)},${Math.round(g * 4096)},${Math.round(b * 4096)}`;
      let group = groups.get(key);
      if (!group) {
        group = { color: new Color3(r, g, b), tiles: new Map() };
        groups.set(key, group);
      }
      const x = Math.round(mesh.position.x / TILE_SIZE);
      const y = Math.round(mesh.position.y / TILE_SIZE);
      const z = Math.round(mesh.position.z / TILE_SIZE);
      const tileKey = `${x},${y},${z}`;
      let tile = group.tiles.get(tileKey);
      if (!tile) {
        tile = {
          origin: new Vector3(x, y, z).scaleInPlace(TILE_SIZE),
          meshes: [],
        };
        group.tiles.set(tileKey, tile);
      }
      // MergeMeshes bakes world transforms into vertices. Remove the common
      // translation first and restore it on the merged glTF node.
      mesh.position.subtractInPlace(tile.origin);
      tile.meshes.push(mesh);
    };

    // Atoms → spheres. instanceData = [x, y, z, radius]; instanceColor = linear RGBA.
    const { buffers: atomBuffers, instanceMap } = buildAtomBuffers(
      atomsBlock,
      styleManager,
      0,
    );
    const atomData = atomBuffers.get("instanceData");
    const atomColor = atomBuffers.get("instanceColor");
    const atomStyle = atomBuffers.get("instanceStyle");
    if (!atomData || !atomColor || !atomStyle) {
      throw new Error(
        "exportFrameToGLB: atom buffers missing expected columns",
      );
    }
    const atomCount = atomData.length / 4;
    for (let i = 0; i < atomCount; i++) {
      const o = i * 4;
      const radius = atomData[o + 3];
      if (radius <= 0 || atomStyle[o] < 0.5) continue;
      const sphere = MeshBuilder.CreateSphere(
        `atom${i}`,
        { diameter: radius * 2, segments: sphereSegments },
        scene,
      );
      sphere.position.set(atomData[o], atomData[o + 1], atomData[o + 2]);
      addToGroup(sphere, atomColor[o], atomColor[o + 1], atomColor[o + 2]);
    }

    // Bonds → two half cylinders per visible stick and periodic image.
    const bondsBlock = frame.has("bonds") ? frame.get("bonds") : undefined;
    if (
      styleManager.getRepresentation().showBonds &&
      bondsBlock &&
      bondsBlock.nRows > 0
    ) {
      // Bond endpoints index frame rows, even when atom slots were compacted.
      const colors = instanceMap
        ? buildAtomColorOnly(atomsBlock, styleManager)
        : atomColor;
      const bond = buildBondBuffers(bondsBlock, atomsBlock, colors, 0, {
        ...bondBufferOptions(styleManager, atomsBlock, bondsBlock),
        miDisplacements: computeBondMIDisplacements(
          frame,
          atomsBlock,
          bondsBlock,
        ),
      });
      if (bond) {
        const d0 = bond.buffers.get("instanceData0");
        const d1 = bond.buffers.get("instanceData1");
        const c0 = bond.buffers.get("instanceColor0");
        const c1 = bond.buffers.get("instanceColor1");
        if (d0 && d1 && c0 && c1) {
          for (let k = 0; k < bond.instanceCount; k++) {
            const o = k * 4;
            const radius = d0[o + 3];
            // Skip the spare periodic slot and match the shader's alpha discard.
            if (radius <= 0 || d1[o + 3] <= 0 || c0[o + 3] < 0.01) continue;
            const center = new Vector3(d0[o], d0[o + 1], d0[o + 2]);
            const half = new Vector3(d1[o], d1[o + 1], d1[o + 2]).scale(
              d1[o + 3] * 0.5,
            );
            addBondHalves(
              scene,
              center,
              half,
              radius,
              bondTessellation,
              (mesh, side) => {
                const color = side === -1 ? c0 : c1;
                addToGroup(mesh, color[o], color[o + 1], color[o + 2]);
              },
            );
          }
        }
      }
    }

    let materialIndex = 0;
    for (const group of groups.values()) {
      const mat = new PBRMetallicRoughnessMaterial(
        `mat${materialIndex++}`,
        scene,
      );
      mat.baseColor = group.color; // already linear, matching glTF baseColorFactor
      mat.metallic = metallic;
      mat.roughness = roughness;
      for (const { origin, meshes } of group.tiles.values()) {
        const merged = Mesh.MergeMeshes(meshes, true, true);
        if (!merged) continue;
        merged.position.copyFrom(origin);
        merged.material = mat;
      }
    }

    const { GLTF2Export } = await import("@babylonjs/serializers");
    const data = await GLTF2Export.GLBAsync(scene, "molecule");
    const blob = data.files["molecule.glb"] as Blob;
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    scene.dispose();
  }
}

/**
 * Anchor both halves at the live bond centre. Offsetting the vertices locally
 * avoids rounding each half's world midpoint to float32 before the mesh merge.
 */
function addBondHalves(
  scene: Scene,
  center: Vector3,
  half: Vector3,
  radius: number,
  tessellation: number,
  register: (mesh: Mesh, side: -1 | 1) => void,
): void {
  const height = half.length();
  if (height < 1e-6) return;
  const q = new Quaternion();
  // Babylon's default epsilon snaps nearly downward sticks to exactly -Y.
  Quaternion.FromUnitVectorsToRef(
    UP,
    half.scale(1 / height),
    q,
    Number.EPSILON,
  );
  for (const side of [-1, 1] as const) {
    const cyl = new Mesh("bond", scene);
    CreateCylinderVertexData({
      height,
      diameter: radius * 2,
      tessellation,
      cap: Mesh.CAP_ALL,
    })
      .transform(Matrix.Translation(0, side * height * 0.5, 0))
      .applyToMesh(cyl);
    cyl.position.copyFrom(center);
    cyl.rotationQuaternion = q;
    register(cyl, side);
  }
}
