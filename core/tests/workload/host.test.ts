import { describe, expect, it, rstest } from "@rstest/core";
import {
  createWorkloadSingleton,
  isWorkloadResponse,
  WorkloadCancelledError,
  WorkloadHost,
  type WorkloadRequest,
  type WorkloadResponse,
} from "../../src/workload";

/**
 * Minimal in-process fake: implements the worker protocol on the main
 * thread so tests do not need a real DedicatedWorker + WASM.
 */
class FakeWorker extends EventTarget {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  /** Job ids the host asked to cancel, in arrival order. */
  readonly cancelledIds: number[] = [];
  private readonly openJobs = new Set<number>();
  /** A terminated DedicatedWorker never answers again. */
  private terminated = false;

  /**
   * @param keepOpen emit progress only and leave the job running until the
   *   host posts `{ type: "cancel" }` (mid-run cancel scenario).
   * @param cancelDelayMs how long the worker takes to wind the job down after
   *   the first cancel (0 = next microtask). A slow wind-down is what exposes
   *   a cancel poll that keeps firing.
   */
  constructor(
    private readonly keepOpen = false,
    private readonly cancelDelayMs = 0,
  ) {
    super();
  }

  postMessage(data: WorkloadRequest<{ n: number }>): void {
    if (this.terminated) return;
    if (data.type === "cancel") {
      this.cancelledIds.push(data.id);
      if (!this.openJobs.delete(data.id)) return;
      const finish = () => {
        this.emit({
          type: "done",
          id: data.id,
          result: { doubled: 0, cancelled: true },
        });
      };
      if (this.cancelDelayMs > 0) {
        setTimeout(finish, this.cancelDelayMs);
      } else {
        queueMicrotask(finish);
      }
      return;
    }
    if (data.type !== "run") return;
    const id = data.id;
    const n = data.job.n;
    this.openJobs.add(id);
    queueMicrotask(() => {
      this.emit({
        type: "progress",
        id,
        progress: { phase: "work", n },
      });
      if (this.keepOpen) return;
      this.openJobs.delete(id);
      this.emit({
        type: "done",
        id,
        result: { doubled: n * 2 },
      });
    });
  }

  terminate(): void {
    this.terminated = true;
  }

  private emit(msg: WorkloadResponse): void {
    const ev = { data: msg } as MessageEvent;
    this.onmessage?.(ev);
  }

  /** Signal ready after the host attaches listeners. */
  signalReady(): void {
    queueMicrotask(() => {
      this.emit({ type: "ready" });
    });
  }

  /** Signal ready synchronously (caller controls the exact tick). */
  signalReadyNow(): void {
    this.emit({ type: "ready" });
  }
}

describe("WorkloadHost", () => {
  it("isWorkloadResponse discriminates envelopes", () => {
    expect(isWorkloadResponse({ type: "ready" })).toBe(true);
    expect(isWorkloadResponse({ type: "done", id: 1, result: null })).toBe(
      true,
    );
    expect(isWorkloadResponse({ type: "nope" })).toBe(false);
    expect(isWorkloadResponse(null)).toBe(false);
  });

  it("runs a job with progress and done", async () => {
    const fake = new FakeWorker();
    const host = new WorkloadHost<
      { n: number },
      { doubled: number },
      { phase: string; n: number }
    >({
      name: "test-work",
      createWorker: () => {
        fake.signalReady();
        return fake as unknown as Worker;
      },
    });

    const progress: Array<{ phase: string; n: number }> = [];
    const result = await host.run(
      { n: 21 },
      {
        onProgress: (p) => progress.push(p),
      },
    );

    expect(result.doubled).toBe(42);
    expect(progress).toEqual([{ phase: "work", n: 21 }]);
    host.dispose();
  });

  it("cancels a mid-run job and resolves with the cancelled result", async () => {
    const fake = new FakeWorker(true);
    const host = new WorkloadHost<
      { n: number },
      { doubled: number; cancelled: boolean },
      { phase: string; n: number }
    >({
      name: "cancel-work",
      createWorker: () => {
        fake.signalReady();
        return fake as unknown as Worker;
      },
    });

    let progressSeen = 0;
    const result = await host.run(
      { n: 7 },
      {
        onProgress: () => {
          progressSeen++;
        },
        shouldCancel: () => progressSeen >= 1,
        cancelPollMs: 5,
      },
    );

    expect(progressSeen).toBe(1);
    expect(result).toEqual({ doubled: 0, cancelled: true });
    expect(fake.cancelledIds).toEqual([1]);
    host.dispose();
  });

  it("posts exactly one cancel while the worker winds down", async () => {
    // Worker takes 50 ms to answer the cancel; the poll runs every 5 ms.
    const fake = new FakeWorker(true, 50);
    const host = new WorkloadHost<
      { n: number },
      { doubled: number; cancelled: boolean },
      { phase: string; n: number }
    >({
      name: "cancel-once",
      createWorker: () => {
        fake.signalReady();
        return fake as unknown as Worker;
      },
      cancelPollMs: 5,
    });

    const result = await host.run(
      { n: 7 },
      // Permanently cancelled: the poll must still speak only once.
      { shouldCancel: () => true },
    );

    expect(result).toEqual({ doubled: 0, cancelled: true });
    expect(fake.cancelledIds).toEqual([1]);
    host.dispose();
  }, 20_000);

  it("rejects a run that resumes after dispose", async () => {
    const fake = new FakeWorker();
    const host = new WorkloadHost<{ n: number }, { doubled: number }>({
      name: "disposed",
      createWorker: () => fake as unknown as Worker,
    });

    // run() parks on whenReady; ready then resolves, so its continuation is
    // queued behind this tick — dispose lands first. (Disposing *before*
    // ready resolves already rejects through the ready promise.)
    const run = host.run({ n: 5 });
    fake.signalReadyNow();
    host.dispose();

    const settled = run.then(
      () => "resolved",
      () => "rejected",
    );
    const timer = new Promise<string>((resolve) => {
      setTimeout(() => resolve("still pending"), 100);
    });
    await expect(Promise.race([settled, timer])).resolves.toBe("rejected");
  }, 20_000);

  it("createWorkloadSingleton reuses until disposed", () => {
    let builds = 0;
    const api = createWorkloadSingleton(() => {
      builds++;
      const fake = new FakeWorker();
      fake.signalReady();
      return new WorkloadHost({
        name: "singleton",
        createWorker: () => fake as unknown as Worker,
      });
    });
    const a = api.get();
    const b = api.get();
    expect(a).toBe(b);
    expect(builds).toBe(1);
    a.dispose();
    const c = api.get();
    expect(c).not.toBe(a);
    expect(builds).toBe(2);
    c.dispose();
  });

  it("whenReady rejects when the worker errors before ready", async () => {
    const fake = new FakeWorker();
    const host = new WorkloadHost({
      name: "boom",
      createWorker: () => fake as unknown as Worker,
    });
    const ready = host.whenReady();
    queueMicrotask(() => {
      fake.onerror?.({ message: "script load failed" } as ErrorEvent);
    });
    await expect(ready).rejects.toThrow(/script load failed/);
    host.dispose();
  });
});

/**
 * Records every postMessage (message + transfer list) and lets the test emit
 * worker → host messages by hand — including the `host-call` variant that the
 * auto-replying {@link FakeWorker} above does not know about.
 */
class ManualFakeWorker {
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onmessageerror: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: ErrorEvent) => void) | null = null;
  readonly posted: Array<{
    msg: unknown;
    transfer: Transferable[] | undefined;
  }> = [];
  terminateCalls = 0;

  postMessage(msg: unknown, transfer?: Transferable[]): void {
    // Record even attempts to post to a terminated worker.
    this.posted.push({ msg, transfer });
  }

  terminate(): void {
    this.terminateCalls++;
  }

  emit(msg: unknown): void {
    this.onmessage?.({ data: msg } as MessageEvent);
  }

  /** Signal ready after the host attaches listeners. */
  signalReady(): void {
    queueMicrotask(() => {
      this.emit({ type: "ready" });
    });
  }

  postedOfType(type: string): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    for (const { msg } of this.posted) {
      if (
        msg !== null &&
        typeof msg === "object" &&
        (msg as { type?: unknown }).type === type
      ) {
        out.push(msg as Record<string, unknown>);
      }
    }
    return out;
  }

  /** Transfer list passed with the first posted message of `type`. */
  transferOf(type: string): Transferable[] | undefined {
    for (const { msg, transfer } of this.posted) {
      if (
        msg !== null &&
        typeof msg === "object" &&
        (msg as { type?: unknown }).type === type
      ) {
        return transfer;
      }
    }
    return undefined;
  }
}

/** Drain the microtask queue so async host internals settle. */
async function flush(turns = 16): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

describe("WorkloadHost failure", () => {
  for (const failure of ["error", "messageerror", "timeout"]) {
    it(`terminates once on ${failure} before ready and replaces the host`, async () => {
      let worker!: ManualFakeWorker;
      const singleton = createWorkloadSingleton(() => {
        worker = new ManualFakeWorker();
        return new WorkloadHost({
          name: "indexer",
          createWorker: () => worker as unknown as Worker,
          readyTimeoutMs: failure === "timeout" ? 0 : undefined,
        });
      });
      const host = singleton.get();
      const old = worker;
      const first = host.submit({ n: 1 });
      const second = host.submit({ n: 2 });
      if (failure === "error") {
        old.onerror?.({ message: "boot failed" } as ErrorEvent);
      } else if (failure === "messageerror") {
        expect(old.onmessageerror).toBeTypeOf("function");
        old.onmessageerror?.({} as MessageEvent);
      }

      await expect(host.whenReady()).rejects.toThrow(/^\[indexer\]/);
      for (const ticket of [first, second]) {
        await expect(ticket.result).rejects.toThrow(/^\[indexer\]/);
        await expect(ticket.completion).rejects.toThrow(/^\[indexer\]/);
      }
      expect(host.isDead).toBe(true);
      expect(old.terminateCalls).toBe(1);
      host.cancel(first.id);
      expect(old.posted).toEqual([]);

      const replacement = singleton.get();
      expect(replacement).not.toBe(host);
      worker.emit({ type: "ready" });
      await replacement.whenReady();
      host.dispose();
      expect(old.terminateCalls).toBe(1);
      expect(worker.terminateCalls).toBe(0);
      replacement.dispose();
    });
  }

  it("fails posted jobs and drops late host replies after a messageerror", async () => {
    const fake = new ManualFakeWorker();
    const calls: unknown[] = [];
    const host = new WorkloadHost({
      name: "reader",
      createWorker: () => fake as unknown as Worker,
      onHostCall: async (call) => {
        calls.push(call);
        if (call === "missing") throw new Error("missing bytes");
        const bytes = new ArrayBuffer(4);
        return { result: bytes, transfer: [bytes] };
      },
    });
    fake.emit({ type: "ready" });
    const first = host.run({ n: 1 });
    const second = host.run({ n: 2 });
    await flush();
    expect(fake.postedOfType("run")).toHaveLength(2);
    fake.emit({ type: "host-call", callId: 1, call: "read" });
    fake.emit({ type: "host-call", callId: 2, call: "missing" });
    // Crash before either await resumes.
    expect(fake.onmessageerror).toBeTypeOf("function");
    fake.onmessageerror?.({} as MessageEvent);
    fake.emit({ type: "host-call", callId: 3, call: "late" });
    await expect(first).rejects.toThrow(/^\[reader\].*deserializ/i);
    await expect(second).rejects.toThrow(/^\[reader\].*deserializ/i);
    expect(calls).toEqual(["read", "missing"]);
    expect(fake.postedOfType("host-reply")).toEqual([]);
    expect(fake.terminateCalls).toBe(1);
  });
});

describe("WorkloadHost.submit", () => {
  it("still settles early and at completion when onProgress throws", async () => {
    const fake = new ManualFakeWorker();
    const host = new WorkloadHost({
      name: "progress",
      createWorker: () => fake as unknown as Worker,
    });
    fake.emit({ type: "ready" });
    const ticket = host.submit(
      { n: 1 },
      {
        onProgress: () => {
          throw new Error("progress display failed");
        },
        earlyResolve: (progress) => progress,
      },
    );
    await flush();
    fake.emit({ type: "progress", id: ticket.id, progress: 1 });
    await expect(ticket.result).resolves.toBe(1);
    fake.emit({ type: "done", id: ticket.id, result: 2 });
    await expect(ticket.completion).resolves.toBe(2);
    host.dispose();
  });

  it("returns a ticket whose result and completion settle with the done value", async () => {
    const fake = new ManualFakeWorker();
    const host = new WorkloadHost<{ n: number }, { doubled: number }>({
      name: "submit-work",
      createWorker: () => {
        fake.signalReady();
        return fake as unknown as Worker;
      },
    });

    const ticket = host.submit({ n: 21 });
    expect(typeof ticket.id).toBe("number");
    await flush();

    expect(fake.postedOfType("run")).toEqual([
      { type: "run", id: ticket.id, job: { n: 21 } },
    ]);

    fake.emit({ type: "done", id: ticket.id, result: { doubled: 42 } });
    // Without earlyResolve both promises settle together, with the done value.
    await expect(ticket.result).resolves.toEqual({ doubled: 42 });
    await expect(ticket.completion).resolves.toEqual({ doubled: 42 });
    host.dispose();
  });

  it("assigns incrementing ids to consecutive submits", async () => {
    const fake = new ManualFakeWorker();
    const host = new WorkloadHost<{ n: number }, { doubled: number }>({
      name: "submit-ids",
      createWorker: () => {
        fake.signalReady();
        return fake as unknown as Worker;
      },
    });

    const first = host.submit({ n: 1 });
    const second = host.submit({ n: 2 });
    expect(second.id).toBe(first.id + 1);

    await flush();
    fake.emit({ type: "done", id: first.id, result: { doubled: 2 } });
    fake.emit({ type: "done", id: second.id, result: { doubled: 4 } });
    await expect(first.result).resolves.toEqual({ doubled: 2 });
    await expect(second.result).resolves.toEqual({ doubled: 4 });
    host.dispose();
  });

  it("earlyResolve settles result on the first matching progress, completion at done", async () => {
    const fake = new ManualFakeWorker();
    const host = new WorkloadHost<
      { n: number },
      { doubled: number },
      { n: number }
    >({
      name: "early-work",
      createWorker: () => {
        fake.signalReady();
        return fake as unknown as Worker;
      },
    });

    const ticket = host.submit(
      { n: 1 },
      {
        earlyResolve: (progress: { n: number }) =>
          progress.n >= 1 ? { doubled: -1 } : undefined,
      },
    );
    let resultValue: { doubled: number } | null = null;
    let completionValue: { doubled: number } | null = null;
    ticket.result.then((v: { doubled: number }) => {
      resultValue = v;
    });
    ticket.completion.then((v: { doubled: number }) => {
      completionValue = v;
    });
    await flush();

    fake.emit({ type: "progress", id: ticket.id, progress: { n: 0 } });
    await flush();
    // Progress below the threshold: earlyResolve returned undefined.
    expect(resultValue).toBeNull();

    fake.emit({ type: "progress", id: ticket.id, progress: { n: 1 } });
    await flush();
    expect(resultValue).toEqual({ doubled: -1 });
    // completion always waits for the terminal message.
    expect(completionValue).toBeNull();

    fake.emit({ type: "done", id: ticket.id, result: { doubled: 2 } });
    await flush();
    expect(completionValue).toEqual({ doubled: 2 });
    host.dispose();
  });
});

describe("WorkloadHost cancelMode", () => {
  it("keeps rejected jobs and their buffers local until and across ready", async () => {
    class TransferringWorker extends ManualFakeWorker {
      override postMessage(msg: unknown, transfer?: Transferable[]): void {
        super.postMessage(structuredClone(msg, { transfer }));
      }
    }
    const fake = new TransferringWorker();
    const host = new WorkloadHost<Uint8Array, number>({
      name: "reject-before-ready",
      createWorker: () => fake as unknown as Worker,
    });
    const bytes = new Uint8Array([1, 2, 3]);
    const first = host.submit(bytes, {
      cancelMode: "reject",
      transfer: [bytes.buffer],
    });
    host.cancel(first.id);
    host.cancel(first.id);
    await expect(first.result).rejects.toBeInstanceOf(WorkloadCancelledError);
    await expect(first.completion).rejects.toBeInstanceOf(
      WorkloadCancelledError,
    );

    // Ready can resolve before postJob resumes on the next microtask.
    const second = host.submit(bytes, { cancelMode: "reject" });
    fake.emit({ type: "ready" });
    host.cancel(second.id);
    await flush();
    expect([...bytes]).toEqual([1, 2, 3]);
    expect(fake.posted).toEqual([]);

    const retry = host.submit(bytes, { transfer: [bytes.buffer] });
    await flush();
    expect(bytes.byteLength).toBe(0);
    expect(fake.postedOfType("run")).toEqual([
      { type: "run", id: retry.id, job: new Uint8Array([1, 2, 3]) },
    ]);
    fake.emit({ type: "done", id: retry.id, result: 3 });
    await expect(retry.result).resolves.toBe(3);
    host.dispose();
  });

  it("polls during startup and sends a partial cancellation once before run", async () => {
    rstest.useFakeTimers();
    const fake = new ManualFakeWorker();
    const host = new WorkloadHost<number, number>({
      name: "cancel-poll",
      createWorker: () => fake as unknown as Worker,
      cancelPollMs: 5,
    });
    try {
      const shouldCancel = rstest.fn(() => true);
      const rejected = host.submit(1, { shouldCancel, cancelMode: "reject" });
      const partial = host.submit(2, { shouldCancel });
      await rstest.advanceTimersByTimeAsync(5);
      await expect(rejected.result).rejects.toBeInstanceOf(
        WorkloadCancelledError,
      );
      host.cancel(partial.id);
      expect(fake.posted).toEqual([]);

      fake.emit({ type: "ready" });
      await rstest.advanceTimersByTimeAsync(10);
      host.cancel(partial.id);
      expect(shouldCancel).toHaveBeenCalledTimes(2);
      expect(fake.posted.map(({ msg }) => msg)).toEqual([
        { type: "cancel", id: partial.id },
        { type: "run", id: partial.id, job: 2 },
      ]);
      fake.emit({ type: "done", id: partial.id, result: 7 });
      await expect(partial.result).resolves.toBe(7);
      await expect(partial.completion).resolves.toBe(7);
      host.cancel(partial.id);
      expect(fake.postedOfType("cancel")).toHaveLength(1);
    } finally {
      host.dispose();
      rstest.useRealTimers();
    }
  });

  it('"reject" rejects result and completion with WorkloadCancelledError', async () => {
    const fake = new ManualFakeWorker();
    const host = new WorkloadHost<{ n: number }, { doubled: number }>({
      name: "reject-cancel",
      createWorker: () => {
        fake.signalReady();
        return fake as unknown as Worker;
      },
    });

    const ticket = host.submit({ n: 1 }, { cancelMode: "reject" });
    await flush();
    host.cancel(ticket.id);

    const resultErr = await ticket.result.then(
      () => null,
      (e: unknown) => e as Error & { jobId?: number },
    );
    const completionErr = await ticket.completion.then(
      () => null,
      (e: unknown) => e as Error & { jobId?: number },
    );
    expect(resultErr?.name).toBe("WorkloadCancelledError");
    expect(resultErr?.jobId).toBe(ticket.id);
    expect(completionErr?.name).toBe("WorkloadCancelledError");
    // The cancel still goes to the worker so it stops wasting cycles.
    expect(fake.postedOfType("cancel")).toEqual([
      { type: "cancel", id: ticket.id },
    ]);
    host.dispose();
  });

  it('a late done after a "reject" cancel is dropped', async () => {
    const fake = new ManualFakeWorker();
    const host = new WorkloadHost<{ n: number }, { doubled: number }>({
      name: "late-done",
      createWorker: () => {
        fake.signalReady();
        return fake as unknown as Worker;
      },
    });

    const ticket = host.submit({ n: 1 }, { cancelMode: "reject" });
    await flush();
    host.cancel(ticket.id);
    const firstOutcome = await ticket.result.then(
      () => "resolved",
      () => "rejected",
    );
    expect(firstOutcome).toBe("rejected");

    // Worker answers done anyway — the settled promises must not flip and
    // the stray message must not throw or leak an unhandled rejection.
    fake.emit({ type: "done", id: ticket.id, result: { doubled: 99 } });
    await flush();
    const stillRejected = await ticket.completion.then(
      () => "resolved",
      () => "rejected",
    );
    expect(stillRejected).toBe("rejected");
    host.dispose();
  });

  it("default cancelMode still settles through the worker's own done", async () => {
    const fake = new ManualFakeWorker();
    const host = new WorkloadHost<{ n: number }, { doubled: number }>({
      name: "partial-cancel",
      createWorker: () => {
        fake.signalReady();
        return fake as unknown as Worker;
      },
    });

    const ticket = host.submit({ n: 7 });
    await flush();
    host.cancel(ticket.id);
    // resolve-partial: the promise waits for the worker's own (partial) done.
    fake.emit({ type: "done", id: ticket.id, result: { doubled: 0 } });
    await expect(ticket.result).resolves.toEqual({ doubled: 0 });
    await expect(ticket.completion).resolves.toEqual({ doubled: 0 });
    host.dispose();
  });
});

describe("WorkloadHost readyTimeoutMs", () => {
  it("rejects whenReady when the worker never signals ready in time", async () => {
    const fake = new ManualFakeWorker(); // never signals ready
    const host = new WorkloadHost({
      name: "ready-timeout",
      createWorker: () => fake as unknown as Worker,
      readyTimeoutMs: 50,
    });

    const outcome = await Promise.race([
      host.whenReady().then(
        () => "resolved",
        (e: Error) => `rejected: ${e.message}`,
      ),
      new Promise<string>((resolve) => {
        setTimeout(() => resolve("still pending"), 500);
      }),
    ]);
    expect(outcome).toMatch(/^rejected: \[ready-timeout\]/);
    expect(outcome).toMatch(/within|timeout/i);
    expect(outcome).toContain("50");
    expect(host.isDead).toBe(true);
    host.dispose();
  }, 20_000);

  it("without the option, whenReady never times out on its own", async () => {
    const fake = new ManualFakeWorker(); // never signals ready
    const host = new WorkloadHost({
      name: "no-timeout",
      createWorker: () => fake as unknown as Worker,
    });

    const outcome = await Promise.race([
      host.whenReady().then(
        () => "resolved",
        () => "rejected",
      ),
      new Promise<string>((resolve) => {
        setTimeout(() => resolve("still pending"), 150);
      }),
    ]);
    expect(outcome).toBe("still pending");
    host.dispose();
  }, 20_000);
});

describe("WorkloadHost onHostCall", () => {
  it("answers a host-call with an ok reply and forwards the transfer list", async () => {
    const fake = new ManualFakeWorker();
    const received: unknown[] = [];
    const buf = new ArrayBuffer(4);
    const host = new WorkloadHost<{ n: number }, { doubled: number }>({
      name: "hostcall-work",
      createWorker: () => {
        fake.signalReady();
        return fake as unknown as Worker;
      },
      onHostCall: async (call: unknown) => {
        received.push(call);
        return { result: buf, transfer: [buf] };
      },
    });

    await host.whenReady();
    fake.emit({
      type: "host-call",
      callId: 7,
      call: { byteOffset: 0, byteLen: 4 },
    });
    await flush();

    expect(received).toEqual([{ byteOffset: 0, byteLen: 4 }]);
    expect(fake.postedOfType("host-reply")).toEqual([
      { type: "host-reply", callId: 7, ok: true, result: buf },
    ]);
    expect(fake.transferOf("host-reply")).toEqual([buf]);
    host.dispose();
  });

  it("replies ok: false with a [name]-prefixed error when onHostCall is missing", async () => {
    const fake = new ManualFakeWorker();
    const host = new WorkloadHost<{ n: number }, { doubled: number }>({
      name: "no-hostcall",
      createWorker: () => {
        fake.signalReady();
        return fake as unknown as Worker;
      },
    });

    await host.whenReady();
    fake.emit({ type: "host-call", callId: 8, call: {} });
    await flush();

    const replies = fake.postedOfType("host-reply");
    expect(replies.length).toBe(1);
    const reply = replies[0];
    if (!reply) throw new Error("host-reply was not posted");
    expect(reply.callId).toBe(8);
    expect(reply.ok).toBe(false);
    expect(String(reply.error)).toMatch(/^\[no-hostcall\]/);
    host.dispose();
  });
});

describe("WorkloadHost terminal cleanup", () => {
  for (const failure of ["timeout", "worker error"]) {
    it(`releases the worker on ${failure} with a pending partial cancellation`, async () => {
      rstest.useFakeTimers();
      try {
        const fake = new ManualFakeWorker();
        const terminate = rstest.spyOn(fake, "terminate");
        const host = new WorkloadHost({
          name: "startup",
          createWorker: () => fake as unknown as Worker,
          readyTimeoutMs: 20,
        });
        const partial = host.submit(1);
        const waiting = host.submit(2, { cancelMode: "reject" });
        host.cancel(partial.id);
        expect(terminate).not.toHaveBeenCalled();

        if (failure === "timeout") {
          await rstest.advanceTimersByTimeAsync(20);
        } else {
          fake.onerror?.({ message: "boot failed" } as ErrorEvent);
        }
        const reason = failure === "timeout" ? /20ms/ : /boot failed/;
        await expect(host.whenReady()).rejects.toThrow(reason);
        for (const ticket of [partial, waiting]) {
          await expect(ticket.result).rejects.toThrow(reason);
          await expect(ticket.completion).rejects.toThrow(reason);
        }
        const atFailure = terminate.mock.calls.length;
        fake.emit({ type: "ready" });
        host.cancel(partial.id);
        host.dispose();
        host.dispose();
        await flush();
        expect(fake.posted).toEqual([]);
        expect({
          atFailure,
          afterDispose: terminate.mock.calls.length,
        }).toEqual({
          atFailure: 1,
          afterDispose: 1,
        });
      } finally {
        rstest.useRealTimers();
      }
    });
  }

  it("drops new host calls and pending success and error replies after disposal", async () => {
    const fake = new ManualFakeWorker();
    // Count attempts even though the fake silently drops posts after terminate.
    const post = rstest.spyOn(fake, "postMessage");
    const calls: unknown[] = [];
    const host = new WorkloadHost({
      name: "reader",
      createWorker: () => fake as unknown as Worker,
      onHostCall: async (call) => {
        calls.push(call);
        if (call === "missing") throw new Error("missing range");
        const bytes = new ArrayBuffer(4);
        return { result: bytes, transfer: [bytes] };
      },
    });
    fake.emit({ type: "ready" });
    fake.emit({ type: "host-call", callId: 1, call: "read" });
    fake.emit({ type: "host-call", callId: 2, call: "missing" });
    // Both handlers have run, but dispatchHostCall has yet to resume.
    host.dispose();
    fake.emit({ type: "host-call", callId: 3, call: "late" });
    await flush();
    expect({ calls, posts: post.mock.calls.length }).toEqual({
      calls: ["read", "missing"],
      posts: 0,
    });
  });
});
