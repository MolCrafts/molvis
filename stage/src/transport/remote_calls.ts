/**
 * Requests the canvas sends to its controller (the reverse of the RPC the
 * controller sends here), each answered by one JSON-RPC reply.
 */

/** A controller's answer: its JSON result and the binary buffers beside it. */
export interface RemoteReply {
  readonly result: unknown;
  readonly buffers: DataView[];
}

export interface RemoteCallOptions {
  /** Reject when no reply arrives within this many milliseconds. */
  readonly timeoutMs: number;
  /** Reject at once when aborted (a pipeline run superseded, say). */
  readonly signal?: AbortSignal;
}

/** Ask the controller to run `method`; resolves with its reply. */
export type RemoteCall = (
  method: string,
  params: Record<string, unknown>,
  buffers: ArrayBuffer[],
  options: RemoteCallOptions,
) => Promise<RemoteReply>;

/** Hands one encoded request to the socket. */
export type SendRequest = (
  json: Record<string, unknown>,
  buffers: ArrayBuffer[],
) => void;

interface Pending {
  readonly method: string;
  resolve(reply: RemoteReply): void;
  reject(error: Error): void;
}

/** The canvas's requests in flight, by id, until each reply settles one. */
export class OutboundCalls {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  /** Send `method` through `send` and wait for its reply. */
  call(
    send: SendRequest,
    method: string,
    params: Record<string, unknown>,
    buffers: ArrayBuffer[],
    { timeoutMs, signal }: RemoteCallOptions,
  ): Promise<RemoteReply> {
    const id = this.nextId++;
    return new Promise<RemoteReply>((resolve, reject) => {
      const finish = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.pending.delete(id);
      };
      const onAbort = () => {
        finish();
        reject(new Error(`${method}: cancelled`));
      };
      const timer = setTimeout(() => {
        finish();
        reject(
          new Error(
            `${method}: no reply from the controller after ${timeoutMs} ms`,
          ),
        );
      }, timeoutMs);
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      this.pending.set(id, {
        method,
        resolve: (reply) => {
          finish();
          resolve(reply);
        },
        reject: (error) => {
          finish();
          reject(error);
        },
      });
      try {
        send({ jsonrpc: "2.0", id, method, params }, buffers);
      } catch (error) {
        this.pending
          .get(id)
          ?.reject(new Error(`${method}: ${(error as Error).message}`));
      }
    });
  }

  /**
   * Settle the request `json` answers. `false` when it answers none of
   * ours (no id we wait on).
   */
  settle(json: Record<string, unknown>, buffers: DataView[]): boolean {
    const pending =
      typeof json.id === "number" ? this.pending.get(json.id) : undefined;
    if (!pending) return false;
    const error = json.error as { message?: unknown } | undefined;
    if (error) {
      pending.reject(
        new Error(
          `${pending.method} failed in the controller: ${String(error.message ?? "unknown error")}`,
        ),
      );
    } else {
      pending.resolve({ result: json.result, buffers });
    }
    return true;
  }

  /** Reject every request in flight: no reply will come. */
  failAll(reason: string): void {
    for (const pending of [...this.pending.values()]) {
      pending.reject(new Error(`${pending.method}: ${reason}`));
    }
  }
}
