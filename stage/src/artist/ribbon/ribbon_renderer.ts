/**
 * RibbonRenderer — stateless (w.r.t. events) cartoon mesh holder: protein
 * ribbons, and nucleic-acid strands with their bases.
 *
 * Driven by `DrawRibbonModifier.apply()` via `Artist.drawRibbon()`, which
 * hands it the frame's `residues` block and the nucleic strands. Without
 * either it produces no meshes — this class never traverses atoms or
 * computes secondary structure; it only emits geometry.
 *
 * Per redraw it accepts a {@link RibbonStyle} (color mode, width
 * scale, smoothness) so the modifier's UI sliders / dropdowns
 * propagate without changing rendering invariants.
 */

import {
  Material,
  Mesh,
  type Scene,
  StandardMaterial,
  type TransformNode,
  VertexBuffer,
  VertexData,
} from "@babylonjs/core";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { SecondaryStructureType } from "./backbone";
import { type RibbonPiece, readBackboneBlock } from "./backbone_block";
import type { Nucleotide } from "./nucleic";
import { buildBaseGeometry } from "./nucleic_geometry";
import { computeSideVectors } from "./orientation";
import {
  buildRibbonGeometry,
  RIBBON_CROSS_SECTION_SEGMENTS,
  type RibbonMeshData,
  type RibbonProfile,
} from "./ribbon_geometry";
import {
  chainColor,
  DEFAULT_RIBBON_STYLE,
  type RibbonStyle,
  spectrumColor,
  ssColor,
} from "./ribbon_style";
import { catmullRomSpline } from "./spline";

interface ChainSpan {
  chainIndex: number;
  offset: number;
  length: number;
}

/** Chain identity is shared across breaks. Residue lookups are mesh-local. */
export interface RibbonMeshMeta {
  type: "ribbon";
  chainId: string;
  chainIndex: number;
  /** Residue name per residue along this piece. */
  resNames: string[];
  /** Residue sequence number per residue. */
  resSeqs: number[];
  /** Residue index for each run of {@link trisPerStep} triangles. */
  residueOfStep: number[];
  /** Triangles per step: a ribbon's between two spline rings, a base's 1. */
  trisPerStep: number;
}

export function isRibbonMeshMeta(v: unknown): v is RibbonMeshMeta {
  return (
    !!v &&
    typeof v === "object" &&
    (v as RibbonMeshMeta).type === "ribbon" &&
    typeof (v as RibbonMeshMeta).chainId === "string"
  );
}

export class RibbonRenderer {
  private meshes: Mesh[] = [];
  private scene: Scene;
  /** Node the ribbon meshes hang under (the owning object's transform). */
  private readonly parent: TransformNode | null;

  constructor(scene: Scene, parent: TransformNode | null = null) {
    this.scene = scene;
    this.parent = parent;
  }

  /**
   * Rebuild the meshes of `frame`'s `residues` block and of the nucleic
   * `strands` using the given style. Safe to call repeatedly; stale meshes
   * are torn down first.
   */
  public syncFromFrame(
    frame: Frame,
    style: RibbonStyle = DEFAULT_RIBBON_STYLE,
    strands: readonly (readonly Nucleotide[])[] = [],
  ): void {
    const traces = readBackboneBlock(frame);
    this.dispose();
    if (
      strands.length === 0 &&
      !traces.some((trace) => trace.residues.length >= 2)
    ) {
      return;
    }

    // DrawRibbonModifier writes pieces in N→C order. Keep their splines
    // independent while assigning colors over the whole original chain.
    const byChain = new Map<string, RibbonPiece[]>();
    for (const trace of traces) {
      const pieces = byChain.get(trace.chainId);
      if (pieces) pieces.push(trace);
      else byChain.set(trace.chainId, [trace]);
    }

    const material = this.getOrCreateMaterial();
    this.applyOpacity(material, style.opacity);
    let chainIndex = 0;
    for (const pieces of byChain.values()) {
      // An entirely invisible chain must not consume a palette entry.
      if (pieces.every((piece) => piece.residues.length < 2)) continue;
      const length = pieces.reduce((n, piece) => n + piece.residues.length, 0);
      let offset = 0;
      for (const piece of pieces) {
        const mesh = this.buildChainMesh(
          piece,
          { chainIndex, offset, length },
          style,
          material,
        );
        if (mesh) this.meshes.push(mesh);
        offset += piece.residues.length;
      }
      chainIndex++;
    }
    for (const strand of strands) {
      this.meshes.push(
        ...this.buildStrandMeshes(strand, chainIndex++, style, material),
      );
    }
  }

  /**
   * Push the style's opacity into the shared ribbon material. When
   * fully opaque we explicitly switch back to MATERIAL_OPAQUE so the
   * mesh moves out of the alpha-blend pass — leaving it in alpha-blend
   * with alpha=1 still works visually but breaks early-Z and order
   * dependence inside the alpha bucket.
   */
  private applyOpacity(material: StandardMaterial, opacity: number): void {
    const a = Math.max(0, Math.min(1, opacity));
    material.alpha = a;
    if (a < 1) {
      material.transparencyMode = Material.MATERIAL_ALPHABLEND;
      material.needDepthPrePass = true;
      material.separateCullingPass = true;
    } else {
      material.transparencyMode = Material.MATERIAL_OPAQUE;
      material.needDepthPrePass = false;
      material.separateCullingPass = false;
    }
  }

  public setVisible(visible: boolean): void {
    for (const mesh of this.meshes) mesh.setEnabled(visible);
  }

  /**
   * Live opacity update — used by the modifier panel's slider so the
   * user sees transparency change while dragging without rebuilding the
   * ribbon mesh. The modifier's stored `_opacity` is still authoritative
   * on the next full pipeline run; this just patches the shared
   * material in-place.
   */
  public setOpacity(opacity: number): void {
    const mat = this.scene.getMaterialByName(
      "__molvis_ribbon_mat__",
    ) as StandardMaterial | null;
    if (!mat) return;
    this.applyOpacity(mat, opacity);
  }

  public get hasData(): boolean {
    return this.meshes.length > 0;
  }

  public dispose(): void {
    for (const mesh of this.meshes) mesh.dispose();
    this.meshes = [];
  }

  private buildChainMesh(
    piece: RibbonPiece,
    chain: ChainSpan,
    style: RibbonStyle,
    material: StandardMaterial,
  ): Mesh | null {
    const residues = piece.residues;
    const n = residues.length;
    if (n < 2) return null;

    // The side-vector field is derived from CA-only geometry (Carson-Bugg)
    // — see `orientation.ts` for why the old `O − CA` approach was
    // scientifically wrong on β-strands.
    const caResidues = residues.filter((r) => r.ca);
    const m = caResidues.length;
    if (m < 2) return null;

    return this.buildTraceMesh(
      `ribbon_${piece.pieceId}`,
      {
        chainId: piece.chainId,
        chainIndex: chain.chainIndex,
        resNames: caResidues.map((r) => r.resName),
        resSeqs: caResidues.map((r) => r.resSeq),
      },
      caResidues.flatMap((r) => r.ca ?? []),
      caResidues.map((r) => r.ss),
      caResidues.map((r, i) => this.colorFor(r.ss, i, chain, style)),
      style,
      material,
    );
  }

  /** The strand's ribbon through its sugars, then its bases. */
  private buildStrandMeshes(
    strand: readonly Nucleotide[],
    chainIndex: number,
    style: RibbonStyle,
    material: StandardMaterial,
  ): Mesh[] {
    const { chainId } = strand[0];
    const residues = {
      chainId,
      chainIndex,
      resNames: strand.map((r) => r.resName),
      resSeqs: strand.map((r) => r.resSeq),
    };
    // A nucleic acid has no protein secondary structure: "ss" colors it coil.
    const span: ChainSpan = { chainIndex, offset: 0, length: strand.length };
    const colors = strand.map((_, i) => this.colorFor("coil", i, span, style));
    const ribbon = this.buildTraceMesh(
      `nucleic_${chainId}`,
      residues,
      strand.map((r) => r.trace),
      strand.map(() => "nucleic"),
      colors,
      style,
      material,
    );
    const { residueOfTriangle, ...geo } = buildBaseGeometry(
      strand,
      colors,
      style.widthScale,
    );
    const bases =
      residueOfTriangle.length > 0
        ? this.createMesh(`nucleic_bases_${chainId}`, geo, material, {
            type: "ribbon",
            ...residues,
            residueOfStep: residueOfTriangle,
            trisPerStep: 1,
          })
        : null;
    return [ribbon, bases].filter((mesh) => mesh !== null);
  }

  /** One smooth ribbon through a trace point per residue. */
  private buildTraceMesh(
    name: string,
    residues: Pick<
      RibbonMeshMeta,
      "chainId" | "chainIndex" | "resNames" | "resSeqs"
    >,
    trace: readonly { x: number; y: number; z: number }[],
    profiles: readonly RibbonProfile[],
    colors: readonly [number, number, number][],
    style: RibbonStyle,
    material: StandardMaterial,
  ): Mesh | null {
    const positions = Float64Array.from(trace.flatMap((p) => [p.x, p.y, p.z]));
    const sides = computeSideVectors(positions);
    const splinePoints = catmullRomSpline(positions, sides, style.smoothness);
    if (splinePoints.length < 2) return null;

    // Resample profile + color from per-residue arrays into per-spline-point
    // arrays. Spline parameter `pt.t` is in [0, n-1]; floor gives the
    // upstream residue index.
    const residueOfPoint = splinePoints.map((pt) =>
      Math.min(Math.floor(pt.t), trace.length - 1),
    );
    const geo = buildRibbonGeometry(
      splinePoints,
      residueOfPoint.map((idx) => profiles[idx]),
      residueOfPoint.map((idx) => colors[idx]),
      style.widthScale,
    );
    return this.createMesh(name, geo, material, {
      type: "ribbon",
      ...residues,
      residueOfStep: residueOfPoint,
      trisPerStep: RIBBON_CROSS_SECTION_SEGMENTS * 2,
    });
  }

  private createMesh(
    name: string,
    geo: RibbonMeshData,
    material: StandardMaterial,
    meta: RibbonMeshMeta,
  ): Mesh {
    const mesh = new Mesh(name, this.scene);
    mesh.parent = this.parent;
    const vertexData = new VertexData();
    vertexData.positions = geo.positions;
    vertexData.normals = geo.normals;
    vertexData.indices = geo.indices;
    vertexData.applyToMesh(mesh);

    mesh.setVerticesBuffer(
      new VertexBuffer(
        this.scene.getEngine(),
        geo.colors,
        VertexBuffer.ColorKind,
        false,
        false,
        4,
      ),
    );

    mesh.material = material;
    mesh.isPickable = true;
    // Long, often concave ribbon — bounding box can miss the frustum
    // at oblique angles even when the visible portion is on screen.
    // Skip frustum culling; raster cost is unaffected.
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.metadata = meta;
    return mesh;
  }

  /**
   * Resolve the RGB triple for residue `i` of a span in `chain` under
   * `style`. All modes draw from the stage palette (`ss` / `chain` → the
   * categorical sequence, `spectrum` → viridis).
   */
  private colorFor(
    ss: SecondaryStructureType,
    i: number,
    chain: ChainSpan,
    style: RibbonStyle,
  ): [number, number, number] {
    switch (style.colorMode) {
      case "ss":
        return ssColor(ss, style);
      case "uniform":
        return [
          style.uniformColor[0],
          style.uniformColor[1],
          style.uniformColor[2],
        ];
      case "chain":
        return chainColor(chain.chainIndex);
      case "spectrum":
        // Full viridis ramp N→C (tame scientific continuum, not rainbow).
        return spectrumColor(
          (chain.offset + i) / Math.max(1, chain.length - 1),
        );
    }
  }

  private getOrCreateMaterial(): StandardMaterial {
    const name = "__molvis_ribbon_mat__";
    let mat = this.scene.getMaterialByName(name) as StandardMaterial | null;
    if (!mat) {
      mat = new StandardMaterial(name, this.scene);
      mat.backFaceCulling = false;
      mat.diffuseColor.set(1, 1, 1);
    }
    // Soft publication cartoon (aligns with RCSB / ChimeraX stills):
    // gentle specular, lifted ambient, no emissive glow.
    mat.specularColor.set(0.28, 0.28, 0.3);
    mat.specularPower = 48;
    mat.ambientColor.set(0.3, 0.3, 0.32);
    mat.emissiveColor.set(0, 0, 0);
    return mat;
  }
}
