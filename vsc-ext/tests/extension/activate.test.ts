import * as assert from "node:assert";
import { EventEmitter as Events } from "node:events";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import type { ExtensionContext } from "vscode";
import type { MolvisFilesViewProvider } from "../../src/extension/panels/filesView";
import type { HostToWebviewMessage } from "../../src/protocol";

// Expose the host API to the real extension modules during activation.
export class Uri {
  scheme = "file";
  constructor(readonly path: string) {}
  get fsPath() {
    return this.path;
  }
  static joinPath(base: Uri, ...parts: string[]) {
    return new Uri(join(base.path, ...parts));
  }
  with() {
    return this;
  }
  toString() {
    return pathToFileURL(this.path).href;
  }
}

const events = new Events();
const noop = () => {};
export class EventEmitter {
  event = noop;
  fire = noop;
}
export class TabInputCustom {}
export class TabInputText {}
export class TreeItem {
  constructor(
    readonly label: string,
    readonly collapsibleState: number,
  ) {}
}
export class ThemeIcon {}
export const TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };
export const FileType = { File: 1, Directory: 2 };
export const ExtensionMode = { Production: 1 };
export const ViewColumn = { One: 1, Beside: -2 };
const handlers = new Map<string, (...args: unknown[]) => Promise<void>>();
export const commands = {
  registerCommand: handlers.set.bind(handlers),
  async executeCommand(id: string, ...args: unknown[]) {
    if (id === "setContext") return;
    const handler = handlers.get(id);
    assert.ok(handler, id);
    await handler(...args);
  },
};

const inputs = new Map([
  [
    "aspirin.sdf",
    readFileSync(join(__dirname, "../../../../docs/assets/aspirin.sdf")),
  ],
  ["water.xyz", Buffer.from("3\nwater\nO 0 0 0\nH 0.96 0 0\nH -0.24 0.93 0\n")],
]);
const root = { uri: new Uri("/workspace"), name: "workspace" };
const directories = new Map<string, [string, number][]>();
const reads: string[] = [];
export const workspace = {
  workspaceFolders: [root],
  getWorkspaceFolder: () => root,
  onDidOpenTextDocument: events.on.bind(events, "open"),
  onDidChangeWorkspaceFolders: noop,
  onDidChangeConfiguration: noop,
  onDidRenameFiles: noop,
  onDidDeleteFiles: noop,
  createFileSystemWatcher: () => ({ onDidCreate: noop, onDidDelete: noop }),
  getConfiguration: () => ({ get: noop }),
  fs: {
    readDirectory(uri: Uri) {
      reads.push(uri.path);
      return directories.get(uri.path) ?? [];
    },
    stat: (uri: Uri) => ({ type: 1, size: inputs.get(uri.path)?.length }),
    readFile: (uri: Uri) => inputs.get(uri.path),
  },
};

let files: MolvisFilesViewProvider;
const loads: unknown[] = [];
export const window = {
  tabGroups: { activeTabGroup: { activeTab: undefined } },
  registerCustomEditorProvider: noop,
  createOutputChannel: () => ({ appendLine: noop }),
  createTreeView(
    id: string,
    options: { treeDataProvider: MolvisFilesViewProvider },
  ) {
    if (id === "molvis.files") files = options.treeDataProvider;
  },
  createWebviewPanel(id: string) {
    return {
      reveal: noop,
      onDidDispose: noop,
      onDidChangeViewState: noop,
      webview: {
        asWebviewUri: (uri: Uri) => uri,
        onDidReceiveMessage: events.on.bind(events, id),
        async postMessage(message: HostToWebviewMessage) {
          if (message.type === "loadFile")
            loads.push([id, message.filename, message.content]);
          if (message.type === "openUri") loads.push([id, message.filename]);
          return true;
        },
      },
    };
  },
};

suite("extension activation", () => {
  suiteSetup(() => {
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        return specifier === "vscode"
          ? { shortCircuit: true, url: pathToFileURL(__filename).href }
          : next(specifier, context);
      },
    });
    try {
      const {
        activate,
      }: typeof import("../../src/extension/activate") = require("../../src/extension/activate");
      activate({
        subscriptions: [],
        extensionUri: new Uri("/extension"),
        extensionMode: ExtensionMode.Production,
        globalState: { get: noop, update: noop },
      } as unknown as ExtensionContext);
    } finally {
      hooks.deregister();
    }
  });

  test("Files shows every range with inherited and local store ignores in one read per directory", async () => {
    const run = join(root.uri.path, "run");
    directories.set(root.uri.path, [
      [".gitignore", FileType.File],
      ["run", FileType.Directory],
    ]);
    inputs.set(join(root.uri.path, ".gitignore"), Buffer.from("/run/z*.mrec/"));
    inputs.set(
      join(run, ".gitignore"),
      Buffer.from("/local.mrec/\n!z-keep.mrec/"),
    );
    const names = Array.from(
      { length: 4000 },
      (_, i) => `frame-${String(i).padStart(4, "0")}.xyz`,
    );
    directories.set(run, [
      ...Array.from({ length: 2000 }, (_, i): [string, number] => [
        `${i}.log`,
        FileType.File,
      ]),
      ["z-skip.mrec", FileType.Directory],
      ["local.mrec", FileType.Directory],
      ["z-keep.mrec", FileType.Directory],
      ["sample.sdf", FileType.File],
      ...names.map((name): [string, number] => [name, FileType.File]).reverse(),
      [".gitignore", FileType.File],
    ]);

    const [section] = await files.getChildren();
    const [folder] = await files.getChildren(section);
    assert.deepStrictEqual(reads, [root.uri.path]);
    const rows = await files.getChildren(folder);
    assert.strictEqual(rows.length, 2003);
    const [count, middle, last] = rows.slice(2000);
    assert.deepStrictEqual(count, { kind: "hidden", count: 2002 });
    const summary = files.getTreeItem(count);
    assert.strictEqual(summary.command, undefined);
    assert.strictEqual(summary.collapsibleState, TreeItemCollapsibleState.None);
    const page = files.getTreeItem(middle);
    assert.strictEqual(
      page.collapsibleState,
      TreeItemCollapsibleState.Collapsed,
    );
    assert.strictEqual(page.label, "Files 2001–4000");
    assert.notStrictEqual(page.id, files.getTreeItem(last).id);
    const tail = await files.getChildren(last);
    const next = await files.getChildren(middle);
    assert.deepStrictEqual([next.length, tail.length], [2000, 2]);
    const all = [...rows.slice(0, 2000), ...next, ...tail];
    assert.deepStrictEqual(
      all.map((node) => files.getTreeItem(node).label),
      [...names, "sample.sdf", "z-keep.mrec"],
    );
    assert.deepStrictEqual(
      tail.map((node) => files.getTreeItem(node).command?.command),
      ["molvis.openSketch", "molvis.openStage"],
    );
    assert.deepStrictEqual(await files.getChildren(tail[1]), []);
    assert.deepStrictEqual(reads, [root.uri.path, run]);
  });

  test("Opening aspirin.sdf and water.xyz as text leaves Stage and dirty Sketch alone while commands, Files and Quick look load their targets", async () => {
    const stage = new Uri("water.xyz");
    const sketch = new Uri("aspirin.sdf");
    await commands.executeCommand("molvis.openStage", stage);
    await commands.executeCommand("molvis.openSketch", sketch);
    events.emit("molvis.stage", { type: "ready" });
    events.emit("molvis.sketch", { type: "ready" });
    await setImmediate();
    const expected = [
      ["molvis.stage", stage.path, inputs.get(stage.path)],
      ["molvis.sketch", sketch.path, inputs.get(sketch.path)],
    ];
    assert.deepStrictEqual(loads.splice(0), expected);
    events.emit("molvis.sketch", { type: "dirtyStateChanged", isDirty: true });
    for (const uri of [sketch, stage]) {
      const other = new Uri(`other/${uri.path}`);
      const content = inputs.get(uri.path);
      assert.ok(content);
      inputs.set(other.path, content);
      events.emit("open", { uri: other });
    }
    await setImmediate();
    assert.strictEqual(loads.length, 0);

    for (const uri of [stage, sketch]) {
      const item = files.getTreeItem({
        kind: "file",
        uri: uri as unknown as import("vscode").Uri,
        source: "workspace",
      });
      const command = item.command;
      assert.ok(command);
      await commands.executeCommand(
        command.command,
        ...(command.arguments ?? []),
      );
    }
    await setImmediate();
    assert.deepStrictEqual(loads.splice(0), expected);

    for (const [id, uri] of [
      ["molvis.quickView", stage],
      ["molvis.quickViewSketch", sketch],
    ] as const) {
      await commands.executeCommand(id, { kind: "file", uri });
      events.emit(id, { type: "ready" });
      await setImmediate();
      assert.deepStrictEqual(loads.splice(0), [
        [id, uri.path, inputs.get(uri.path)],
      ]);
    }
  });
});
