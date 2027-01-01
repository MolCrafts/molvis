import { describe, expect, it, rstest } from "@rstest/core";
import {
  Command,
  type CommandHost,
  CommandManager,
  type HistoryChange,
  type Reversible,
} from "../src/command";
import { type AppEventMap, EventEmitter } from "../src/events";

/** Minimal host: the emitter is all CommandManager asks for. */
class FakeHost implements CommandHost {
  readonly changes: HistoryChange[] = [];
  readonly events = {
    emit: (_name: "history-change", payload: HistoryChange) => {
      this.changes.push(payload);
    },
  };
}

/** Records the order of do/undo so tests can assert the sequence. */
class Append extends Command<FakeHost, string> {
  constructor(
    host: FakeHost,
    private readonly tag: string,
    private readonly trace: string[],
  ) {
    super(host);
  }
  do(): string {
    this.trace.push(`do:${this.tag}`);
    return this.tag;
  }
  undo(): void {
    this.trace.push(`undo:${this.tag}`);
  }
}

describe("CommandManager history", () => {
  it("returns the command's result from execute", async () => {
    const host = new FakeHost();
    const mgr = new CommandManager(host);
    expect(await mgr.execute(new Append(host, "a", []))).toBe("a");
  });

  it("undoes in reverse order", async () => {
    const host = new FakeHost();
    const mgr = new CommandManager(host);
    const trace: string[] = [];
    await mgr.execute(new Append(host, "a", trace));
    await mgr.execute(new Append(host, "b", trace));
    await mgr.undo();
    await mgr.undo();
    expect(trace).toEqual(["do:a", "do:b", "undo:b", "undo:a"]);
  });

  it("executes, undoes and redoes a synchronous command immediately", () => {
    const host = new FakeHost();
    const mgr = new CommandManager(host);
    const trace: string[] = [];
    expect(mgr.execute(new Append(host, "a", trace))).toBe("a");
    expect(mgr.undo()).toBe(true);
    expect(mgr.redo()).toBe(true);
    expect(trace).toEqual(["do:a", "undo:a", "do:a"]);
  });

  it("preserves command results when a history listener throws", () => {
    const events = new EventEmitter<AppEventMap>();
    const mgr = new CommandManager({ events });
    const changes: HistoryChange[] = [];
    events.on("history-change", () => {
      throw new Error("history panel failed");
    });
    events.on("history-change", (change) => changes.push(change));
    const report = rstest.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(mgr.execute({ do: () => "edit", undo() {} })).toBe("edit");
      expect(mgr.undo()).toBe(true);
      expect(mgr.redo()).toBe(true);
      expect(changes).toEqual([
        { canUndo: true, canRedo: false },
        { canUndo: false, canRedo: true },
        { canUndo: true, canRedo: false },
      ]);
      expect(report).toHaveBeenCalledTimes(3);
    } finally {
      report.mockRestore();
    }
  });

  it("clears the redo stack when a new command is executed", async () => {
    // The rule every local re-implementation copied by hand.
    const host = new FakeHost();
    const mgr = new CommandManager(host);
    await mgr.execute(new Append(host, "a", []));
    await mgr.undo();
    expect(mgr.canRedo()).toBe(true);
    await mgr.execute(new Append(host, "b", []));
    expect(mgr.canRedo()).toBe(false);
  });

  it("reports false when there is nothing to undo or redo", async () => {
    const mgr = new CommandManager(new FakeHost());
    expect(await mgr.undo()).toBe(false);
    expect(await mgr.redo()).toBe(false);
  });

  it("empties both stacks on clearHistory", async () => {
    const host = new FakeHost();
    const mgr = new CommandManager(host);
    await mgr.execute(new Append(host, "a", []));
    await mgr.undo();
    mgr.clearHistory();
    expect(mgr.canUndo()).toBe(false);
    expect(mgr.canRedo()).toBe(false);
  });

  for (const action of ["execute", "undo", "redo"] as const) {
    for (const outcome of ["resolve", "reject"] as const) {
      it(`keeps new history when an earlier ${action} settles after clearHistory (${outcome})`, async () => {
        const host = new FakeHost();
        const mgr = new CommandManager(host);
        const old: Reversible<string> = { do: () => "old", undo() {} };
        if (action !== "execute") mgr.execute(old);
        if (action === "redo") mgr.undo();

        let finish!: () => void;
        const failure = new Error("late failure");
        const delayed = new Promise<string>((resolve, reject) => {
          finish = () =>
            outcome === "resolve" ? resolve("old") : reject(failure);
        });
        old[action === "undo" ? "undo" : "do"] = () => delayed;
        const pending = action === "execute" ? mgr.execute(old) : mgr[action]();

        const start = host.changes.length;
        mgr.clearHistory();
        const trace: string[] = [];
        expect(mgr.execute(new Append(host, "new", trace))).toBe("new");
        expect(mgr.undo()).toBe(true);
        finish();
        if (outcome === "reject") {
          await expect(pending).rejects.toBe(failure);
        } else {
          expect(await pending).toBe(action === "execute" ? "old" : true);
        }

        expect(host.changes.slice(start)).toEqual([
          { canUndo: false, canRedo: false },
          { canUndo: true, canRedo: false },
          { canUndo: false, canRedo: true },
        ]);
        expect(mgr.canUndo()).toBe(false);
        expect(mgr.canRedo()).toBe(true);
        expect(await mgr.redo()).toBe(true);
        expect(mgr.canRedo()).toBe(false);
        expect(trace).toEqual(["do:new", "undo:new", "do:new"]);
      });
    }
  }

  it("announces every history change to its host", async () => {
    const host = new FakeHost();
    const mgr = new CommandManager(host);
    await mgr.execute(new Append(host, "a", []));
    await mgr.undo();
    expect(host.changes).toEqual([
      { canUndo: true, canRedo: false },
      { canUndo: false, canRedo: true },
    ]);
  });

  it("awaits an async command before pushing it", async () => {
    const host = new FakeHost();
    const mgr = new CommandManager(host);
    let settled = false;
    class Slow extends Command<FakeHost, number> {
      async do(): Promise<number> {
        await Promise.resolve();
        settled = true;
        return 7;
      }
      undo(): void {}
    }
    expect(await mgr.execute(new Slow(host))).toBe(7);
    expect(settled).toBe(true);
    expect(mgr.canUndo()).toBe(true);
  });
});

it("retains a command when undo or redo fails so the operation can be retried", async () => {
  const manager = new CommandManager(new FakeHost());
  let failUndo = true;
  let failRedo = false;
  const command = {
    do() {
      if (failRedo) throw new Error("redo failed");
    },
    async undo() {
      if (failUndo) throw new Error("undo failed");
    },
  };
  manager.execute(command);
  await expect(manager.undo()).rejects.toThrow("undo failed");
  expect(manager.canUndo()).toBe(true);
  failUndo = false;
  await manager.undo();
  failRedo = true;
  expect(() => manager.redo()).toThrow("redo failed");
  expect(manager.canRedo()).toBe(true);
  failRedo = false;
  await manager.redo();
  expect(manager.canUndo()).toBe(true);
});

/** A value edit that absorbs the next edit of the same key. */
class SetValue {
  discarded = false;
  constructor(
    readonly store: Map<string, number>,
    readonly key: string,
    private to: number,
    private from = store.get(key) ?? 0,
  ) {}
  do(): void {
    this.store.set(this.key, this.to);
  }
  undo(): void {
    this.store.set(this.key, this.from);
  }
  mergeWith(next: unknown): boolean {
    if (!(next instanceof SetValue) || next.key !== this.key) return false;
    this.to = next.to;
    return true;
  }
  discard(): void {
    this.discarded = true;
  }
}

describe("CommandManager bounds and merging", () => {
  it("keeps at most `limit` steps and discards the oldest", async () => {
    const mgr = new CommandManager(new FakeHost(), { limit: 2 });
    const store = new Map<string, number>();
    const steps = ["a", "b", "c"].map((k) => new SetValue(store, k, 1));
    for (const step of steps) await mgr.execute(step);
    expect(steps.map((s) => s.discarded)).toEqual([true, false, false]);
    expect(await mgr.undo()).toBe(true);
    expect(await mgr.undo()).toBe(true);
    expect(await mgr.undo()).toBe(false);
    expect(store.get("a")).toBe(1);
  });

  it("merges a step into the one before it", async () => {
    const mgr = new CommandManager(new FakeHost());
    const store = new Map<string, number>([["x", 0]]);
    await mgr.execute(new SetValue(store, "x", 1));
    await mgr.execute(new SetValue(store, "x", 2));
    await mgr.execute(new SetValue(store, "x", 3));
    expect(store.get("x")).toBe(3);
    await mgr.undo();
    expect(store.get("x")).toBe(0);
    expect(mgr.canUndo()).toBe(false);
    await mgr.redo();
    expect(store.get("x")).toBe(3);
  });

  it("does not merge across an undo", async () => {
    const mgr = new CommandManager(new FakeHost());
    const store = new Map<string, number>([["x", 0]]);
    await mgr.execute(new SetValue(store, "x", 1));
    await mgr.undo();
    await mgr.execute(new SetValue(store, "x", 2));
    await mgr.undo();
    expect(store.get("x")).toBe(0);
  });

  it("keeps a step that changed nothing out of the history", async () => {
    const mgr = new CommandManager(new FakeHost());
    let discarded = false;
    await mgr.execute({
      do() {},
      undo() {},
      isEmpty: () => true,
      discard: () => {
        discarded = true;
      },
    });
    expect(mgr.canUndo()).toBe(false);
    expect(discarded).toBe(true);
  });

  it("discards dropped redo steps and cleared history", async () => {
    const mgr = new CommandManager(new FakeHost());
    const store = new Map<string, number>();
    const first = new SetValue(store, "a", 1);
    const second = new SetValue(store, "b", 1);
    await mgr.execute(first);
    await mgr.undo();
    await mgr.execute(second);
    expect(first.discarded).toBe(true);
    mgr.clearHistory();
    expect(second.discarded).toBe(true);
  });
});
