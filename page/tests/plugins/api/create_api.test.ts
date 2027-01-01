import { EventEmitter } from "@molcrafts/molvis-core/events";
import {
  commands,
  type Molvis,
  type MolvisEventMap,
} from "@molcrafts/molvis-stage";
import { expect, it, onTestFinished, rstest } from "@rstest/core";
import { createPluginAPI } from "../../../src/plugins/api/create_api";
import {
  closePluginDialog,
  getOpenPluginDialogId,
} from "../../../src/plugins/contributions/dialog_host";
import { toolbarActionStore } from "../../../src/plugins/contributions/ui";
import type { PluginCommandFn } from "../../../src/plugins/types";

function registerExport(fn: PluginCommandFn<string>) {
  const events = new EventEmitter<MolvisEventMap>();
  const app = {
    events,
    execute: (name: string, args: unknown) => commands.execute(name, app, args),
  } as Molvis;
  const messages: MolvisEventMap["status-message"][] = [];
  events.on("status-message", (message) => messages.push(message));
  const log = rstest.spyOn(console, "error").mockImplementation(() => {});
  const { api, disposeAll } = createPluginAPI(app, "example.csv");
  onTestFinished(() => {
    disposeAll();
    closePluginDialog();
    log.mockRestore();
  });
  api.commands.register("export", fn, {
    toolbar: {
      label: "Export CSV",
      args: "atoms.csv",
      opensDialog: "preview",
    },
  });
  const action = toolbarActionStore.get("plugin.example.csv.export.toolbar")!;
  return { app, action, messages, log };
}

for (const mode of ["throw", "reject"]) {
  it(`reports a palette ${mode} once and leaves app.execute errors to its caller`, async () => {
    const error = new Error("No atoms selected");
    const { app, action, messages, log } = registerExport(() => {
      if (mode === "throw") throw error;
      return Promise.reject(error.message);
    });

    await action.onClick(app);
    expect(messages).toEqual([
      { type: "error", text: "Export CSV: No atoms selected" },
    ]);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toBe("[plugin:example.csv]");
    expect(getOpenPluginDialogId()).toBeNull();

    const run = () => app.execute("plugin.example.csv.export", "atoms.csv");
    if (mode === "throw") expect(run).toThrow(error);
    else await expect(run()).rejects.toBe(error.message);
    expect(messages).toHaveLength(1);
    expect(log).toHaveBeenCalledTimes(1);
  });
}

it("contains a palette rejection even if its message getter throws", async () => {
  const reason = {
    get message(): string {
      throw new Error("Error details unavailable");
    },
  };
  const { app, action, messages, log } = registerExport(() =>
    Promise.reject(reason),
  );

  await action.onClick(app);
  expect(messages).toHaveLength(1);
  expect(messages[0].type).toBe("error");
  expect(messages[0].text).toMatch(/Export CSV: \S/);
  expect(log).toHaveBeenCalledTimes(1);
  expect(log.mock.calls[0][0]).toBe("[plugin:example.csv]");
  expect(getOpenPluginDialogId()).toBeNull();
});

it("contains a palette throw even if a status listener fails", async () => {
  const { app, action, messages, log } = registerExport(() => {
    throw new Error("No atoms selected");
  });
  app.events.on("status-message", () => {
    throw new Error("Status panel disposed");
  });

  await action.onClick(app);
  expect(messages).toEqual([
    { type: "error", text: "Export CSV: No atoms selected" },
  ]);
  const tagged = log.mock.calls.filter(
    ([tag]) => tag === "[plugin:example.csv]",
  );
  expect(tagged).toHaveLength(1);
  expect(getOpenPluginDialogId()).toBeNull();
});

it("opens the dialog only after export succeeds and reports nothing", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const exportCsv = rstest.fn(() => pending);
  const { app, action, messages, log } = registerExport(exportCsv);

  const click = action.onClick(app);
  expect(exportCsv).toHaveBeenCalledWith(app, "atoms.csv");
  expect(getOpenPluginDialogId()).toBeNull();
  finish();
  await click;
  expect(getOpenPluginDialogId()).toBe("plugin.example.csv.preview");
  expect(messages).toHaveLength(0);
  expect(log).not.toHaveBeenCalled();
});

it("hands an RPC handler the viewer that received the call", async () => {
  const activated = {} as Molvis;
  const receiving = {} as Molvis;
  const { api, disposeAll } = createPluginAPI(activated, "example.rpc");
  onTestFinished(disposeAll);
  const seen: unknown[] = [];
  api.rpc.registerMethod("ping", (params, { app, buffers }) => {
    seen.push(params, app === receiving, buffers.length);
    return "pong";
  });

  const reply = await commands.execute(
    "plugin.example.rpc.ping",
    receiving,
    { value: 1 },
    [new DataView(new ArrayBuffer(4))],
  );
  expect(reply).toBe("pong");
  expect(seen).toEqual([{ value: 1 }, true, 1]);
});
