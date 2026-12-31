import * as assert from "assert";
import { OutlineModel } from "../../src/extension/panels/outlineModel";
import type {
  HostToWebviewMessage,
  StructureOutlinePayload,
} from "../../src/protocol";
import { buildSketchOutline } from "../../src/webview/sketchOutline";

function panel(model: OutlineModel, active = false, viewColumn = 1) {
  const posts: HostToWebviewMessage[] = [];
  const webview = {
    async postMessage(message: HostToWebviewMessage) {
      posts.push(message);
      return true;
    },
  };
  let disposed = false;
  let change: (() => void) | undefined;
  let close: () => void;
  const view = {
    active,
    viewColumn,
    get webview() {
      assert.ok(!disposed, "a disposed panel no longer exposes its webview");
      return webview;
    },
    onDidChangeViewState(listener: () => void) {
      change = listener;
      return {
        dispose: () => {
          change = undefined;
        },
      };
    },
    onDidDispose(listener: () => void) {
      close = listener;
    },
  };
  return {
    posts,
    publish: model.attach(view),
    focus(active = true) {
      view.active = active;
      change?.();
    },
    moveTo(column: number) {
      view.viewColumn = column;
      change?.();
    },
    dispose() {
      disposed = true;
      close();
    },
  };
}

function frame(label: string, end: number): StructureOutlinePayload {
  return {
    roots: [
      {
        id: "source:0",
        label,
        kind: "source",
        atomCount: end,
        atomRange: { start: 0, end },
      },
    ],
  };
}

suite("outlineModel", () => {
  for (const initiallyActive of [true, false]) {
    test(`column changes do not count as focus (initially active: ${initiallyActive})`, () => {
      const changes: boolean[] = [];
      const model = new OutlineModel((value) => changes.push(value));
      const left = panel(model);
      const editor = panel(model, initiallyActive, 2);
      const preview = panel(model, false, 3);
      left.publish(frame("Left", 1));
      editor.publish(frame("Editor", 2));
      if (!initiallyActive) editor.focus();
      // The preview finishes loading while the editor still has focus.
      preview.publish(frame("Preview", 3));
      const [published] = model.getChildren();
      changes.length = 0;

      // Closing the left group renumbers both remaining columns.
      left.dispose();
      editor.moveTo(1);
      preview.moveTo(2);
      assert.strictEqual(model.getChildren()[0].label, "Preview");
      assert.deepStrictEqual(changes, []);
      model.select(published);
      assert.deepStrictEqual(preview.posts, [
        { type: "selectAtoms", range: { start: 0, end: 3 } },
      ]);
      assert.deepStrictEqual(editor.posts, []);

      editor.focus(false);
      assert.strictEqual(model.getChildren()[0], published);
      editor.focus();
      assert.strictEqual(model.getChildren()[0].label, "Editor");
      assert.deepStrictEqual(changes, [true]);
    });
  }

  test("closing Quick look restores Stage and ignores queued clicks and publications", () => {
    const context: boolean[] = [];
    const model = new OutlineModel((value) => context.push(value));
    const stage = panel(model);
    const preview = panel(model);
    stage.publish(frame("Stage", 3));
    preview.publish(frame("Quick look", 500000));
    const [quick] = model.getChildren();
    model.select(quick);
    preview.dispose();
    preview.publish(frame("Late", 4));
    model.select(quick);
    const [restored] = model.getChildren();
    assert.strictEqual(restored.label, "Stage");
    assert.deepStrictEqual(stage.posts, []);
    model.select(restored);
    stage.dispose();
    model.select(restored);
    assert.deepStrictEqual(model.getChildren(), []);
    assert.deepStrictEqual(context, [true, true, true, false]);
    assert.deepStrictEqual(preview.posts, [
      { type: "selectAtoms", range: { start: 0, end: 500000 } },
    ]);
    assert.deepStrictEqual(stage.posts, [
      { type: "selectAtoms", range: { start: 0, end: 3 } },
    ]);
  });

  test("closing a background editor leaves Quick look untouched", () => {
    const context: boolean[] = [];
    const model = new OutlineModel((value) => context.push(value));
    const stage = panel(model);
    const preview = panel(model);
    stage.publish(frame("Stage", 3));
    preview.publish(frame("Quick look", 7));
    const [quick] = model.getChildren();
    stage.dispose();
    assert.strictEqual(model.getChildren()[0], quick);
    assert.deepStrictEqual(context, [true, true]);
    model.select(quick);
    assert.deepStrictEqual(preview.posts, [
      { type: "selectAtoms", range: { start: 0, end: 7 } },
    ]);
    assert.deepStrictEqual(stage.posts, []);
    preview.dispose();
    assert.deepStrictEqual(model.getChildren(), []);
    assert.strictEqual(context.at(-1), false);
  });

  test("Sketch and Sketch Quick look select in the publishing board across focus changes", () => {
    const model = new OutlineModel(() => {});
    const sketch = panel(model);
    const preview = panel(model);
    sketch.publish(
      buildSketchOutline({ atoms: [{ element: "N" }], bonds: [] }),
    );
    preview.publish(
      buildSketchOutline({
        atoms: [{ element: "C" }, { element: "O" }],
        bonds: [{ i: 0, j: 1, order: 2 }],
      }),
    );
    const [atoms, bonds] = model.getChildren();
    const [bond] = model.getChildren(bonds);
    model.select(structuredClone(bond));
    sketch.focus();
    const [editorAtoms] = model.getChildren();
    assert.strictEqual(model.getChildren(editorAtoms)[0].label, "N1");
    model.select(editorAtoms);
    sketch.focus(false);
    assert.strictEqual(model.getChildren()[0], editorAtoms);
    preview.focus();
    assert.strictEqual(model.getChildren()[0], atoms);
    model.select(model.getChildren(atoms)[1]);
    preview.dispose();
    model.select(bond);
    assert.strictEqual(model.getChildren()[0], editorAtoms);
    assert.deepStrictEqual(sketch.posts, [
      { type: "selectAtoms", indices: [0] },
    ]);
    assert.deepStrictEqual(preview.posts, [
      { type: "selectAtoms", indices: [0, 1] },
      { type: "selectAtoms", indices: [1] },
    ]);
  });

  test("empty trees withdraw only their publisher and refocusing restores the most recent live tree", () => {
    const context: boolean[] = [];
    const model = new OutlineModel((value) => context.push(value));
    const a = panel(model);
    const b = panel(model);
    const c = panel(model);
    a.publish(frame("A", 1));
    b.publish(frame("B", 2));
    const [old] = model.getChildren();
    a.publish({ roots: [] });
    a.focus();
    assert.strictEqual(model.getChildren()[0], old);
    assert.deepStrictEqual(context, [true, true]);
    a.publish(frame("New A", 3));
    c.publish(frame("C", 4));
    b.focus();
    assert.strictEqual(model.getChildren()[0], old);
    b.publish(frame("New B", 5));
    model.select(old);
    assert.deepStrictEqual(b.posts, []);
    b.publish({ roots: [] });
    assert.strictEqual(model.getChildren()[0].label, "C");
    c.dispose();
    assert.strictEqual(model.getChildren()[0].label, "New A");
    a.publish({ roots: [] });
    assert.deepStrictEqual(model.getChildren(), []);
    assert.strictEqual(context.at(-1), false);
  });
});
