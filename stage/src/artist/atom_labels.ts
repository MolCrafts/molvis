import { AtomSpecies } from "@molcrafts/molvis-core";
import type { Block } from "@molcrafts/molvis-core/molrs";
import { formatNumber } from "../data_inspector";
import { viewAtomCoords } from "../io/atom_coords";
import type { SceneIndex } from "../scene_index";
import { DType } from "../utils/dtype";
import {
  DEFAULT_LABEL_CONFIG,
  type LabelConfig,
  type LabelRenderer,
} from "./label_renderer";

export type AtomLabelOptions = Pick<LabelConfig, "mode"> &
  Partial<Pick<LabelConfig, "template" | "maxVisible">>;

export interface AtomLabelResult {
  shown: number;
  omitted: number;
}

/** The user's template is independent of the skeletal representation's own labels. */
export class AtomLabels {
  readonly config: Readonly<LabelConfig>;
  private readonly columns = new Map<string, string>();
  private readonly needsElement: boolean;

  constructor({
    mode,
    template = mode === "none" ? "" : DEFAULT_LABEL_CONFIG.template,
    maxVisible = DEFAULT_LABEL_CONFIG.maxVisible,
  }: AtomLabelOptions) {
    if (mode !== "all" && mode !== "selected" && mode !== "none")
      throw new Error(`Unknown atom label mode: ${mode}`);
    if (typeof template !== "string")
      throw new TypeError("Atom label template must be a string");
    if (!Number.isSafeInteger(maxVisible) || maxVisible < 0)
      throw new RangeError("maxVisible must be a non-negative integer");

    this.needsElement = template.includes("{element}");
    // LabelRenderer accepts word tokens. Alias column names such as c_stress[1].
    const placeholder = /\{([^{}]+)\}/g;
    const aliasColumns = Array.from(template.matchAll(placeholder)).some(
      ([, key]) => /\W/.test(key),
    );
    const resolved = template.replace(placeholder, (token, key: string) => {
      if (key === "element" || key === "index" || key === "atomId")
        return token;
      const alias = aliasColumns
        ? (this.columns.get(key) ?? `col${this.columns.size}`)
        : key;
      this.columns.set(key, alias);
      return `{${alias}}`;
    });
    this.config = {
      ...DEFAULT_LABEL_CONFIG,
      mode,
      template: resolved,
      maxVisible,
    };
  }

  get usesColumns(): boolean {
    return this.config.mode !== "none" && this.columns.size > 0;
  }

  missingColumn(atoms: Block | undefined): string | undefined {
    if (this.needsElement && (!atoms || !new AtomSpecies(atoms).has()))
      return "element";
    for (const key of this.columns.keys()) if (!atoms?.has(key)) return key;
  }

  build(
    scene: {
      readonly sceneIndex: SceneIndex;
      readonly selectedAtomIds: () => Iterable<number>;
    },
    renderer: LabelRenderer,
    atoms: Block,
  ): AtomLabelResult {
    const state = scene.sceneIndex.meshRegistry.getAtomState();
    const selected =
      this.config.mode === "selected" ? scene.selectedAtomIds() : null;
    const indices: number[] = [];
    let count = 0;
    if (state && !selected && state.count === 0) {
      // The frame segment has one instance per drawable atom, including
      // when a sparse map skips unplaced rows. Stop at the label cap.
      count = state.frameOffset;
      for (let i = 0; i < Math.min(count, this.config.maxVisible); i++) {
        const id = state.getIdByIndex(i);
        if (id !== undefined) indices.push(id);
      }
    } else if (state) {
      for (const id of selected ?? state.allLogicalIds()) {
        if (id >= atoms.nRows || state.getIndex(id) === undefined) continue;
        if (indices.length < this.config.maxVisible) indices.push(id);
        count++;
      }
    }

    if (!indices.length) {
      renderer.setConfig(this.config);
      renderer.clearLabels();
      return { shown: 0, omitted: count };
    }

    const columns = new Map<string, string[]>();
    for (const [key, alias] of this.columns) {
      columns.set(alias, labelColumn(atoms, key, indices));
    }
    const elements = this.needsElement ? new AtomSpecies(atoms).symbols() : [];
    const coords = viewAtomCoords(atoms);
    if (!coords) throw new Error("Atom labels require coordinates");
    renderer.setConfig(this.config);
    renderer.build({
      count: indices.length,
      x: coords.x,
      y: coords.y,
      z: coords.z,
      elements,
      indices,
      columns,
    });
    return { shown: indices.length, omitted: count - indices.length };
  }
}

/** Format only the requested rows. Domain integers never pass through Number. */
function labelColumn(atoms: Block, key: string, indices: number[]): string[] {
  const dtype = atoms.dtype(key);
  const valid = atoms.validity(key);
  const width = atoms
    .shape(key)
    .slice(1)
    .reduce((a, b) => a * b, 1);
  const data =
    dtype === DType.String ||
    dtype === "bool" ||
    dtype === "c64" ||
    dtype === "c128"
      ? atoms.copy(key)
      : atoms.view(key);
  const result: string[] = [];
  for (const i of indices) {
    if (valid?.[i] === 0) {
      result[i] = "—";
      continue;
    }
    const parts: string[] = [];
    for (let j = i * width; j < (i + 1) * width; j++) {
      if ("real" in data) {
        parts.push(
          `${formatNumber(data.real[j])}${data.imag[j] < 0 ? "" : "+"}${formatNumber(data.imag[j])}i`,
        );
      } else {
        const value = data[j];
        parts.push(
          dtype === DType.Float ? formatNumber(Number(value)) : String(value),
        );
      }
    }
    result[i] = parts.join(", ");
  }
  return result;
}
