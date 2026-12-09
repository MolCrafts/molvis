import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { commands } from "../../src/commands/catalog";
import { RemoteModifier } from "../../src/modifiers/RemoteModifier";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { Session } from "../../src/pipeline/session";
import { createDefaultContext } from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";
import {
  OutboundCalls,
  type RemoteCall,
} from "../../src/transport/remote_calls";
import {
  decodeFrame,
  encodeFrame,
} from "../../src/transport/rpc/serialization";

function atoms(xs: number[]): Frame {
  const frame = new Frame();
  const block = frame.createBlock("atoms");
  block.set("x", new Float64Array(xs));
  block.set("y", new Float64Array(xs.length));
  block.set("z", new Float64Array(xs.length));
  return frame;
}

const views = (buffers: readonly ArrayBuffer[]) =>
  buffers.map((buffer) => new DataView(buffer));

/** A Python side that adds `score = 2x` and answers like the real one. */
function doublingPython(log: { frameIndex: unknown }[]): RemoteCall {
  return async (method, params, buffers) => {
    expect(method).toBe("modifier.apply");
    log.push({ frameIndex: params.frame_index });
    const frame = decodeFrame(params.frame, views(buffers));
    const block = frame.get("atoms");
    const x = block.copy("x") as Float64Array;
    block.set(
      "score",
      x.map((v) => 2 * v),
    );
    const reply = encodeFrame(frame);
    return { result: { frame: reply.frame }, buffers: views(reply.buffers) };
  };
}

const context = (frame: Frame, frameIndex?: number) =>
  createDefaultContext(frame, {} as MolecularObject, frameIndex);

describe("outbound calls", () => {
  it("sends a numbered request and resolves with its reply", async () => {
    const calls = new OutboundCalls();
    const sent: Record<string, unknown>[] = [];
    const reply = calls.call(
      (json) => sent.push(json),
      "modifier.apply",
      { modifier: "m" },
      [],
      { timeoutMs: 1000 },
    );
    expect(sent[0]).toMatchObject({
      jsonrpc: "2.0",
      method: "modifier.apply",
      params: { modifier: "m" },
    });
    const id = sent[0].id as number;
    expect(calls.settle({ jsonrpc: "2.0", id, result: { ok: 1 } }, [])).toBe(
      true,
    );
    await expect(reply).resolves.toEqual({ result: { ok: 1 }, buffers: [] });
    // A reply nobody waits for is not ours.
    expect(calls.settle({ jsonrpc: "2.0", id, result: {} }, [])).toBe(false);
  });

  it("rejects on an error reply, a timeout and a lost connection", async () => {
    const calls = new OutboundCalls();
    const sent: Record<string, unknown>[] = [];
    const send = (json: Record<string, unknown>) => sent.push(json);

    const failed = calls.call(send, "m", {}, [], { timeoutMs: 1000 });
    calls.settle(
      {
        jsonrpc: "2.0",
        id: sent[0].id,
        error: { code: -32000, message: "boom" },
      },
      [],
    );
    await expect(failed).rejects.toThrow(/m failed in the controller: boom/);

    const slow = calls.call(send, "m", {}, [], { timeoutMs: 10 });
    await expect(slow).rejects.toThrow(
      /m: no reply from the controller after 10 ms/,
    );

    const lost = calls.call(send, "m", {}, [], { timeoutMs: 1000 });
    calls.failAll("socket closed");
    await expect(lost).rejects.toThrow(/socket closed/);
  });
});

describe("remote modifier", () => {
  it("hands the frame to the controller and uses the frame it returns", async () => {
    const log: { frameIndex: unknown }[] = [];
    const call = doublingPython(log);
    const modifier = new RemoteModifier({
      remoteId: "double",
      name: "Double x",
      call: () => call,
    });
    const input = atoms([1, 2, 3]);
    const output = await modifier.apply(input, context(input, 4));
    expect([...(output.get("atoms").copy("score") as Float64Array)]).toEqual([
      2, 4, 6,
    ]);
    expect(log).toEqual([{ frameIndex: 4 }]);
  });

  it("reuses its reply for the same input and frame", async () => {
    const log: { frameIndex: unknown }[] = [];
    const call = doublingPython(log);
    const modifier = new RemoteModifier({
      remoteId: "double",
      name: "Double x",
      call: () => call,
    });
    const input = atoms([1, 2]);
    const first = await modifier.apply(input, context(input, 0));
    const again = await modifier.apply(input, context(input, 0));
    expect(again).toBe(first);
    await modifier.apply(input, context(input, 1));
    expect(log).toEqual([{ frameIndex: 0 }, { frameIndex: 1 }]);
  });

  it("fails visibly without a session, and passes the timeout on", async () => {
    const input = atoms([1]);
    const orphan = new RemoteModifier({
      remoteId: "double",
      name: "Double x",
      call: () => null,
    });
    await expect(orphan.apply(input, context(input))).rejects.toThrow(
      /Double x needs its controller session, which is not connected/,
    );

    const timeouts: number[] = [];
    const slow = new RemoteModifier({
      remoteId: "double",
      name: "Double x",
      timeoutMs: 250,
      call: () => async (_m, _p, _b, options) => {
        timeouts.push(options.timeoutMs);
        throw new Error(
          "modifier.apply: no reply from the controller after 250 ms",
        );
      },
    });
    await expect(slow.apply(input, context(input))).rejects.toThrow(/250 ms/);
    expect(timeouts).toEqual([250]);
  });
});

describe("pipeline.add_remote_modifier", () => {
  it("adds a step the session computes, as one undoable edit", async () => {
    const log: { frameIndex: unknown }[] = [];
    const pipeline = new ModifierPipeline();
    pipeline.setSession(
      new Session("session", "ws://x", () => {}, {
        call: doublingPython(log),
      }),
    );
    const edits: unknown[] = [];
    const app = {
      modifierPipeline: pipeline,
      editPipeline: async (edit: (p: ModifierPipeline) => unknown) => {
        edits.push(edit);
        await edit(pipeline);
      },
      applyPipeline: async () => {},
    } as unknown as MolvisApp;

    const reply = (await commands.execute("pipeline.add_remote_modifier", app, {
      remote_id: "double",
      name: "Double x",
      timeout_ms: 500,
    })) as { id: string };
    expect(edits).toHaveLength(1);
    const step = pipeline.getEntries().find((e) => e.id === reply.id);
    expect(step).toBeInstanceOf(RemoteModifier);
    expect((step as RemoteModifier).params()).toEqual({ timeout_ms: 500 });

    const input = atoms([5]);
    const output = await (step as RemoteModifier).apply(
      input,
      context(input, 2),
    );
    expect([...(output.get("atoms").copy("score") as Float64Array)]).toEqual([
      10,
    ]);
    expect(log).toEqual([{ frameIndex: 2 }]);
  });
});
