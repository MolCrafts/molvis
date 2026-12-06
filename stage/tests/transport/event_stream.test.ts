import { Observable, Vector3 } from "@babylonjs/core";
import { CommandManager } from "@molcrafts/molvis-core/command";
import { EventEmitter } from "@molcrafts/molvis-core/events";
import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { commands } from "../../src/commands/catalog";
import { SliceModifier } from "../../src/modifiers/SliceModifier";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { Session } from "../../src/pipeline/session";
import { SessionEventFilter } from "../../src/pipeline/session_events";
import type { MolecularObject } from "../../src/scene/molecular_object";
import { MolecularScene } from "../../src/scene/molecular_scene";
import { EventForwarder } from "../../src/transport/event_forwarder";
import { RPCRouter } from "../../src/transport/rpc/router";
import type { WebSocketBridge } from "../../src/transport/ws_bridge";

function harness() {
  const sent: { method: string; params: Record<string, unknown> }[] = [];
  const bridge = {
    sendEvent: (method: string, params: Record<string, unknown>) =>
      sent.push({ method, params }),
  } as unknown as WebSocketBridge;
  const events = new EventEmitter<Record<string, unknown>>();
  const pipeline = new ModifierPipeline();
  const camera = {
    alpha: 1,
    beta: 1,
    radius: 10,
    getTarget: () => Vector3.Zero(),
    position: new Vector3(0, 0, 10),
    upVector: Vector3.Up(),
    onViewMatrixChangedObservable: new Observable<unknown>(),
  };
  const subscription = new SessionEventFilter();
  const app = {
    events,
    primary: {
      selection: {
        on: () => () => {},
        getSelectedMeta: () => ({
          atoms: { atomId: [] },
          bonds: { bondId: [] },
        }),
      },
    },
    modifierPipeline: pipeline,
    objects: new MolecularScene({} as never),
    world: { camera },
    system: { trajectory: { length: 0 } },
    currentFrame: 0,
    mode: null,
    commandManager: new CommandManager({ events: { emit() {} } }),
  } as unknown as MolvisApp;
  pipeline.setSession(
    new Session("session", "ws://x", () => {}, { events: subscription }),
  );
  const forwarder = new EventForwarder(bridge, app);
  forwarder.start();
  sent.length = 0;
  const names = () => sent.map((e) => e.method);
  return { app, sent, names, events, pipeline, camera, forwarder };
}

describe("the event stream", () => {
  it("covers the pipeline, data sources, objects and the undo stack", async () => {
    const { app, sent, names, events, pipeline } = harness();
    const slice = new SliceModifier();
    pipeline.addModifier(slice);
    expect(sent.at(-1)).toMatchObject({
      method: "event.pipeline_changed",
      params: { change: "added", entry: { id: slice.id, name: slice.name } },
    });

    const frame = new Frame();
    frame.createBlock("atoms").set("x", new Float64Array([0]));
    pipeline.addSource(new MemoryDataSource(frame, { filename: "a.xyz" }));
    expect(names()).toContain("event.data_source_added");

    events.emit("history-change", { canUndo: true, canRedo: false });
    expect(sent.at(-1)).toEqual({
      method: "event.history_changed",
      params: { can_undo: true, can_redo: false },
    });

    const object = { id: "object-9", name: "Ligand", dispose() {} };
    app.objects.adopt(object as unknown as MolecularObject);
    expect(sent.at(-1)).toMatchObject({
      method: "event.object_added",
      params: { id: "object-9", name: "Ligand" },
    });
    app.objects.remove("object-9");
    expect(sent.at(-1)).toMatchObject({
      method: "event.object_removed",
      params: { id: "object-9" },
    });
  });

  it("sends camera moves only to a subscriber, and filters by name", async () => {
    const { app, names, camera, pipeline } = harness();
    camera.onViewMatrixChangedObservable.notifyObservers({});
    expect(names()).not.toContain("event.camera_changed");

    await commands.execute("events.subscribe", app, {
      events: ["camera_changed"],
    });
    camera.onViewMatrixChangedObservable.notifyObservers({});
    expect(names()).toContain("event.camera_changed");

    await commands.execute("events.unsubscribe", app, {
      events: ["pipeline_*"],
    });
    pipeline.addModifier(new SliceModifier());
    expect(names()).not.toContain("event.pipeline_changed");
  });

  it("lists every event with whether it is on by default", async () => {
    const { app } = harness();
    const listed = (await commands.execute("events.list", app, {})) as {
      events: { name: string; default: boolean }[];
    };
    const byName = new Map(listed.events.map((e) => [e.name, e.default]));
    expect(byName.get("pipeline_changed")).toBe(true);
    expect(byName.get("camera_changed")).toBe(false);
  });

  it("refuses an unknown event, and subscribing without a session", async () => {
    const { app, pipeline } = harness();
    const call = (params: Record<string, unknown>) =>
      new RPCRouter(app).execute({
        jsonrpc: "2.0",
        id: 1,
        method: "events.subscribe",
        params,
      });
    const unknown = await call({ events: ["camera_changed", "nope"] });
    expect(unknown.content.error?.code).toBe(-32602);
    expect(unknown.content.error?.message).toContain("nope");
    // A refused call changes nothing.
    expect(pipeline.session()?.events.accepts("camera_changed")).toBe(false);

    const session = pipeline.session();
    if (session) pipeline.removeEntry(session.id);
    const orphan = await call({ events: ["camera_changed"] });
    expect(orphan.content.error?.code).toBe(-32603);
  });
});
