import { WorkloadCancelledError } from "@molcrafts/molvis-core/workload";
import type { ComputeJob } from "../../compute/protocol";
import { getComputeRuntime } from "../../compute/runtime";
import type { SurfaceBuild, SurfaceJob } from "./molecular_surface_build";

/** Thrown when the surface was cancelled before it came back. */
export class SurfaceCancelledError extends Error {
  constructor() {
    super("Molecular surface cancelled");
    this.name = "SurfaceCancelledError";
  }
}

/**
 * Build a molecular surface on the shared compute worker, off the UI
 * thread. `signal` cancels it: the wait ends at once with a
 * {@link SurfaceCancelledError}, and a job still queued never runs.
 */
export async function buildSurfaceOnWorker(
  job: SurfaceJob,
  signal: AbortSignal,
): Promise<SurfaceBuild> {
  if (signal.aborted) throw new SurfaceCancelledError();
  const host = getComputeRuntime();
  const ticket = host.submit(
    { kind: "surface", payload: job } satisfies ComputeJob,
    {
      cancelMode: "reject",
    },
  );
  const cancel = () => host.cancel(ticket.id);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const wrapped = await ticket.result;
    if (wrapped.kind !== "surface") {
      throw new Error(`Unexpected compute result kind: ${wrapped.kind}`);
    }
    return wrapped.result;
  } catch (error) {
    if (error instanceof WorkloadCancelledError) {
      throw new SurfaceCancelledError();
    }
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
