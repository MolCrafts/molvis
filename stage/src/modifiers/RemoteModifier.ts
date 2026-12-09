import type { Frame } from "@molcrafts/molvis-core/molrs";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import { revisionOf } from "../pipeline/step_cache";
import type { PipelineContext } from "../pipeline/types";
import type { RemoteCall } from "../transport/remote_calls";
import { decodeFrame, encodeFrame } from "../transport/rpc/serialization";

/** Replies kept per modifier, so scrubbing back over frames costs nothing. */
const CACHE_SIZE = 64;
const DEFAULT_TIMEOUT_MS = 10_000;

export interface RemoteModifierOptions {
  /** The controller's name for the function (`modifier.apply`'s `modifier`). */
  readonly remoteId: string;
  /** Shown in the pipeline list. */
  readonly name: string;
  readonly timeoutMs?: number;
  /** The controller session's call, or `null` while none is connected. */
  readonly call: () => RemoteCall | null;
}

/**
 * A step the controller computes: each run sends the frame to the
 * controller's function (`modifier.apply`, binary Frame wire) and continues
 * with the frame it returns. Replies are kept per frame and input, and a run
 * with no reply within the timeout fails, naming the step.
 */
export class RemoteModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "remote";
  readonly remoteId: string;
  private readonly call: () => RemoteCall | null;
  /** `frameIndex:inputRevision` → returned frame, oldest first. */
  private readonly replies = new Map<string, Frame>();

  constructor(options: RemoteModifierOptions) {
    super(
      `remote-${options.remoteId}`,
      options.name,
      new Set([ModifierCapability.TransformsData]),
    );
    this.remoteId = options.remoteId;
    this.call = options.call;
    this.setParams({ timeout_ms: options.timeoutMs ?? DEFAULT_TIMEOUT_MS });
  }

  readonly schema: ModifierSchema = {
    params: {
      timeout_ms: {
        kind: "number",
        label: "Timeout (ms)",
        description: "How long a frame may take in the controller",
        default: DEFAULT_TIMEOUT_MS,
        integer: true,
        min: 1,
      },
    },
    io: {
      reads: ["atoms", "bonds"],
      writes: ["atoms", "bonds"],
      produces: ["atom-property"],
    },
  };

  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    const key = `${context.frameIndex ?? "-"}:${revisionOf(input)}`;
    const kept = this.replies.get(key);
    if (kept) {
      this.replies.delete(key);
      this.replies.set(key, kept);
      return kept;
    }
    const call = this.call();
    if (!call) {
      throw new Error(
        `${this.name} needs its controller session, which is not connected`,
      );
    }
    const request = encodeFrame(input, this.name);
    const reply = await call(
      "modifier.apply",
      {
        modifier: this.remoteId,
        frame_index: context.frameIndex ?? null,
        frame: request.frame,
      },
      request.buffers,
      {
        timeoutMs: this.params().timeout_ms as number,
        signal: context.signal,
      },
    );
    const frame = decodeFrame(
      (reply.result as { frame?: unknown } | null)?.frame,
      reply.buffers,
      `${this.name} reply`,
    );
    this.replies.set(key, frame);
    // Evicted frames are dropped, not freed: a later step may still hold one.
    if (this.replies.size > CACHE_SIZE) {
      this.replies.delete(this.replies.keys().next().value as string);
    }
    return frame;
  }
}
