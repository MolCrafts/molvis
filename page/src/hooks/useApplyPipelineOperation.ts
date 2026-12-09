import type { Molvis } from "@molcrafts/molvis-stage";
import { useCallback } from "react";
import { usePipelineOperation } from "@/components/viewer/PipelineOperationProvider";

interface PipelineCopy {
  running: string;
  success: string;
  error: string;
}

/**
 * Run the pipeline and wait until it presents; a run cancelled or superseded
 * first (`null`) rejects as an `AbortError`, which the status surface skips.
 */
export async function presentPipeline(
  app: Molvis,
  options?: Parameters<Molvis["applyPipeline"]>[0],
): Promise<void> {
  if ((await app.applyPipeline(options)) === null) {
    throw new DOMException("Pipeline run cancelled", "AbortError");
  }
}

/** Apply one modifier change through the shared pipeline status surface. */
export function useApplyPipelineOperation(
  app: Molvis | null,
  onUpdate: () => void,
  copy: PipelineCopy,
) {
  const { run, running } = usePipelineOperation();

  const applyPipeline = useCallback(
    (options?: Parameters<Molvis["applyPipeline"]>[0]) => {
      onUpdate();
      if (!app) return;
      void run(() => presentPipeline(app, options), copy);
    },
    [app, copy, onUpdate, run],
  );

  /** Run `edit` (an undo step that re-runs the pipeline) on the surface. */
  const runEdit = useCallback(
    (edit: (app: Molvis) => Promise<unknown>) => {
      onUpdate();
      if (!app) return;
      void run(() => edit(app), copy);
    },
    [app, copy, onUpdate, run],
  );

  return {
    applyPipeline,
    runEdit,
    pipelineRunning: running,
  };
}
