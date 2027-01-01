import { FreeCamera, NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { EventEmitter } from "@molcrafts/molvis-core/events";
import type { Molvis } from "@molcrafts/molvis-stage";
import { expect, it, rstest } from "@rstest/core";
import { SharedViewerEngine } from "../src/shared_engine";

function sharedEngine() {
  const engine = new NullEngine();
  let render: () => void;
  engine.runRenderLoop = (callback) => {
    render = callback;
  };
  const shared = new SharedViewerEngine(engine);

  // Drive Babylon's enabled views without a browser animation loop.
  function tick() {
    for (const view of engine.views) {
      if (!view.enabled) continue;
      engine.activeView = view;
      render();
    }
    engine.activeView = null;
  }

  function add(canvas = new EventTarget() as HTMLCanvasElement) {
    const events = new EventEmitter();
    const scene = new Scene(engine);
    const camera = new FreeCamera("preview", Vector3.Zero(), scene);
    const draw = rstest.fn();
    const world = { camera, scene, renderOnce: draw };
    shared.add(canvas, { events, world } as unknown as Molvis);
    shared.setVisible(canvas, true);
    const view = engine.views.find((view) => view.target === canvas)!;
    return { canvas, events, view, draw };
  }

  return { shared, engine, add, tick };
}

const changes = [
  "background-change",
  "representation-change",
  "frame-rendered",
];

it.each(changes)(
  "wakes only the changed view on %s and settles again",
  (event) => {
    const { shared, add, tick } = sharedEngine();
    const first = add();
    const second = add();
    tick();
    tick();
    expect(first.view.enabled).toBe(false);
    expect(second.view.enabled).toBe(false);

    first.events.emit(event, undefined);
    expect(first.view.enabled).toBe(true);
    expect(second.view.enabled).toBe(false);
    tick();
    expect(first.view.enabled).toBe(true);
    tick();
    expect(first.view.enabled).toBe(false);
    tick();
    expect(first.draw).toHaveBeenCalledTimes(4);
    expect(second.draw).toHaveBeenCalledTimes(2);
    shared.remove(first.canvas);
    shared.remove(second.canvas);
  },
);

it("defers offscreen changes until visible and coalesces them", () => {
  const { shared, add, tick } = sharedEngine();
  const { canvas, events, view, draw } = add();
  tick();
  tick();
  shared.setVisible(canvas, false);
  for (const event of changes) events.emit(event, undefined);
  expect(view.enabled).toBe(false);
  tick();
  expect(draw).toHaveBeenCalledTimes(2);
  shared.setVisible(canvas, true);
  expect(view.enabled).toBe(true);
  tick();
  tick();
  expect(view.enabled).toBe(false);
  expect(draw).toHaveBeenCalledTimes(4);
  shared.remove(canvas);
});

it("releases the removed app's listeners even when its canvas is reused", () => {
  const { shared, engine, add, tick } = sharedEngine();
  const old = add();
  const other = add();
  shared.remove(old.canvas);
  expect(old.view.enabled).toBe(false);
  const next = add(old.canvas);
  tick();
  tick();
  for (const event of changes) old.events.emit(event, undefined);
  expect(next.view.enabled).toBe(false);
  tick();
  expect(old.draw).not.toHaveBeenCalled();
  expect(next.draw).toHaveBeenCalledTimes(2);
  shared.remove(next.canvas);
  expect(engine.isDisposed).toBe(false);
  shared.remove(other.canvas);
  expect(engine.isDisposed).toBe(true);
});
