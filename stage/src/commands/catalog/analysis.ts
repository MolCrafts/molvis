import { type AnalysisParamValues, runAnalysis } from "../../analysis/dispatch";
import {
  type AnalysisDefinition,
  defaultAnalysisParams,
  getAnalysisDefinition,
  listAnalyses,
} from "../../analysis/registry";
import { analysisAvailability } from "../../analysis/requirements";
import {
  type AnalysisAtomSelection,
  expandFrameRange,
  type FrameRange,
  resolveVisitLength,
} from "../../analysis/trajectory_runner";
import type { MolvisApp } from "../../app";
import { ParamError } from "../../pipeline/param_schema";
import { PipelineTrajectory } from "../../pipeline/pipeline_trajectory";
import { SelectionMask } from "../../pipeline/types";
import type { CommandSpec } from "../registry";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The definition's own params: the caller's values over the definition's
 * defaults, as the page's parameter form starts from
 * `defaultAnalysisParams`. Unknown keys and values the run would refuse
 * (a non-number for a numeric knob, an option the knob does not offer) are
 * caller faults.
 */
function analysisParams(
  definition: AnalysisDefinition,
  raw: unknown,
): AnalysisParamValues {
  if (!isRecord(raw)) throw new ParamError(["params: must be an object"]);
  const specs = new Map(definition.params.map((spec) => [spec.key, spec]));
  const problems: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    const spec = specs.get(key);
    if (!spec) {
      problems.push(`params.${key}: ${definition.id} has no such parameter`);
    } else if (
      typeof value !== "number" &&
      typeof value !== "boolean" &&
      typeof value !== "string"
    ) {
      problems.push(`params.${key}: must be a number, boolean or string`);
    } else if (
      (spec.kind === "int" || spec.kind === "float") &&
      !Number.isFinite(Number(value))
    ) {
      problems.push(`params.${key}: must be a number`);
    } else if (spec.options && !spec.options.includes(String(value))) {
      problems.push(`params.${key}: must be one of ${spec.options.join(", ")}`);
    }
  }
  if (problems.length > 0) throw new ParamError(problems);
  return {
    ...defaultAnalysisParams(definition),
    ...(raw as AnalysisParamValues),
  };
}

/**
 * The frames to visit. Left unset, the whole trajectory — the page's
 * default scope — which needs a complete frame index.
 */
function frameRange(app: MolvisApp, raw: unknown): FrameRange {
  const { start, end, stride } = raw as Record<string, number | null>;
  if (
    start === null &&
    end === null &&
    !app.primary.system.trajectory.indexComplete
  ) {
    throw new ParamError([
      "frames: the trajectory is still being indexed; give an explicit end",
    ]);
  }
  return {
    ...(start === null ? {} : { start }),
    ...(end === null ? {} : { endInclusive: end }),
    ...(stride === null ? {} : { stride }),
  };
}

/**
 * The atoms `expression` picks on the run's reference frame — its first
 * visited frame, evaluated through the pipeline — where the runner
 * resolves and then tracks the selection. `$name` reads the object's
 * named selections over that frame.
 */
async function atomSelection(
  app: MolvisApp,
  trajectory: PipelineTrajectory,
  range: FrameRange,
  expression: string,
): Promise<AnalysisAtomSelection> {
  if (expression.trim() === "") return { kind: "all" };
  const [reference] = expandFrameRange(
    resolveVisitLength(trajectory, range),
    range,
  );
  if (reference === undefined) return { kind: "all" };
  const frame = await trajectory.frame(reference);
  const named = app.primary.selections.masks(frame);
  try {
    return {
      kind: "mask",
      mask: SelectionMask.byExpression(frame, expression, named),
    };
  } catch (error) {
    // Parsed, but names a column or selection this frame lacks.
    throw new ParamError([`selection: ${(error as Error).message}`]);
  }
}

/** `value` with typed arrays as plain arrays and bigints as numbers. */
function jsonSafe(value: unknown): unknown {
  if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
    return Array.from(value as unknown as ArrayLike<number | bigint>, Number);
  }
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, jsonSafe(item)]),
    );
  }
  return value;
}

export const ANALYSIS_COMMANDS: readonly CommandSpec[] = [
  {
    name: "analysis.list",
    title: "List analyses",
    description:
      "Every catalog analysis with its params, result kind and whether the current frame can run it",
    params: {},
    run: (app) => {
      const frame = app.primary.system.frame;
      return {
        analyses: listAnalyses().map((definition) => {
          const availability = analysisAvailability(frame, definition);
          return {
            id: definition.id,
            label: definition.label,
            category: definition.category,
            inputKind: definition.inputKind,
            resultKind: definition.resultKind,
            requires: definition.requires,
            params: definition.params,
            available: availability.runnable,
            ...(availability.reason ? { reason: availability.reason } : {}),
          };
        }),
      };
    },
  },
  {
    name: "analysis.run",
    title: "Run analysis",
    description:
      "Run a catalog analysis over the evaluated pipeline frames; a selection restricts the atoms a trajectory analysis follows",
    params: {
      id: {
        kind: "string",
        label: "Analysis",
        description: "Catalog id from analysis.list",
        default: null,
        required: true,
      },
      params: {
        kind: "json",
        label: "Params",
        description:
          "The analysis's own params by key; omitted keys keep their defaults",
        default: {},
        format: "analysis-params",
      },
      frames: {
        kind: "record",
        label: "Frames",
        description:
          "Frame range to visit; unset bounds cover the whole trajectory",
        fields: {
          start: {
            kind: "number",
            label: "Start",
            description: "First frame; null is frame 0",
            default: null,
            nullable: true,
            integer: true,
            min: 0,
          },
          end: {
            kind: "number",
            label: "End",
            description: "Last frame, inclusive; null is the last frame",
            default: null,
            nullable: true,
            integer: true,
            min: 0,
          },
          stride: {
            kind: "number",
            label: "Stride",
            description: "Visit every n-th frame from start",
            default: 1,
            integer: true,
            min: 1,
          },
        },
      },
      selection: {
        kind: "expression",
        label: "Selection",
        description:
          "Atoms a trajectory analysis follows (and a void-mask analysis marks), picked on the first visited frame and tracked by atom id; empty is every atom",
        default: "",
      },
    },
    run: async (app, p) => {
      const id = p.id as string;
      const definition = getAnalysisDefinition(id);
      if (!definition) {
        throw new ParamError([`id: no analysis '${id}'; see analysis.list`]);
      }
      const params = analysisParams(definition, p.params);
      const expression = p.selection as string;
      const availability = analysisAvailability(
        app.primary.system.frame,
        definition,
        { hasSelection: expression.trim() !== "" },
      );
      if (!availability.runnable) {
        throw new ParamError([
          `id: ${definition.id} cannot run on this scene: ${availability.reason}`,
        ]);
      }
      const range = frameRange(app, p.frames);
      const trajectory = new PipelineTrajectory(app.primary);
      const result = await runAnalysis({
        definition,
        params,
        trajectory,
        frameRange: range,
        selection: await atomSelection(app, trajectory, range, expression),
      });
      return {
        id: result.analysisId,
        resultKind: result.resultKind,
        frameIndices: result.frameIndices,
        perFrame: result.perFrame,
        payload: jsonSafe(result.payload),
        failures: result.failures.map(({ frameIndex, error }) => ({
          frameIndex,
          message: error.message,
        })),
        warnings: result.trackedSelection?.warnings ?? [],
      };
    },
  },
];
