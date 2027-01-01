import * as fluent from "@fluentui/react-components" with {
  rstest: "importActual",
};
import { EventEmitter } from "@molcrafts/molvis-core/events";
import {
  commands,
  type Molvis,
  type MolvisEventMap,
} from "@molcrafts/molvis-stage";
import { expect, it, rs } from "@rstest/core";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { subscribeStatus } from "@/lib/status-report";
import { createPluginAPI } from "@/plugins/api/create_api";
import {
  CommandPalette,
  type CommandPaletteProps,
} from "@/plugins/ui/CommandPalette";

interface Option {
  children: ReactNode;
  onClick: () => void | Promise<void>;
}

const options: Option[] = [];

rs.mock("@fluentui/react-components", () => ({
  ...fluent,
  Button: (props: Option) => {
    options.push(props);
    return props.children;
  },
}));
rs.mock("@/plugins/hooks", () => ({ usePluginRuntimeStates: () => [] }));

interface SceneState {
  atomCount?: number;
  canUndo?: boolean;
}

function palette(
  props: Partial<CommandPaletteProps> = {},
  { atomCount = 1, canUndo = true }: SceneState = {},
) {
  const events = new EventEmitter<MolvisEventMap>();
  const reports: MolvisEventMap["status-message"][] = [];
  events.on("status-message", (event) => reports.push(event));
  const commitScene = rs.fn<() => Promise<void>>();
  const undo = rs.fn<() => boolean | Promise<boolean>>();
  const redo = rs.fn<() => boolean | Promise<boolean>>();
  const app = {
    events,
    commitScene,
    world: { sceneIndex: { atomCount } },
    commandManager: {
      undo,
      redo,
      canUndo: () => canUndo,
      canRedo: () => true,
    },
    execute: (name: string, params: Record<string, unknown>) =>
      commands.execute(name, app, params),
  } as unknown as Molvis;
  const onOpenChange = rs.fn();
  function click(label: string) {
    options.length = 0;
    renderToStaticMarkup(
      <CommandPalette
        app={app}
        open
        canSave
        onOpenChange={onOpenChange}
        onOpenFile={rs.fn()}
        {...props}
      />,
    );
    const option = options.find(({ children }) =>
      renderToStaticMarkup(children).includes(label),
    );
    if (!option) throw new Error(`Missing command: ${label}`);
    return option.onClick();
  }
  return { app, click, reports, onOpenChange, commitScene, undo, redo };
}

it("reports a throw and rejected Save scene, Undo and Redo operations once each", async () => {
  const { click, reports, onOpenChange, commitScene, undo, redo } = palette();
  commitScene.mockRejectedValue(new Error("Scene is read-only"));
  undo.mockImplementationOnce(() => {
    throw new Error("Edit missing");
  });
  undo.mockRejectedValue("Undo failed");
  redo.mockRejectedValue({ message: "Redo failed" });

  await click("Save scene");
  await click("Undo");
  await click("Undo");
  await click("Redo");

  expect(onOpenChange.mock.calls).toEqual([[false], [false], [false], [false]]);
  const failures = [
    ["Save scene", "Scene is read-only"],
    ["Undo", "Edit missing"],
    ["Undo", "Undo failed"],
    ["Redo", "Redo failed"],
  ];
  expect(reports).toEqual(
    failures.map(([label, detail]) => ({
      type: "error",
      text: expect.stringContaining(label),
      detail,
    })),
  );
});

it("closes immediately and reports a registered plugin command rejection once", async () => {
  const { app, click, reports, onOpenChange } = palette();
  const { api, disposeAll } = createPluginAPI(app, "structures");
  const pageReport = rs.fn();
  const unsubscribe = subscribeStatus(pageReport);
  const load = rs.fn(async (_app: Molvis, filename: string) => {
    throw new Error(`Could not read ${filename}`);
  });
  try {
    api.commands.register("load", load, {
      toolbar: { label: "Load molecule", args: "water.xyz" },
    });
    const done = click("Load molecule");
    expect(onOpenChange.mock.calls).toEqual([[false]]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(load).toHaveBeenCalledWith(app, "water.xyz");
    await done;
    expect(pageReport).not.toHaveBeenCalled();
    expect(reports).toEqual([
      {
        type: "error",
        text: expect.stringContaining("Load molecule"),
        detail: "Could not read water.xyz",
      },
    ]);
  } finally {
    unsubscribe();
    disposeAll();
  }
});

it("runs enabled commands once without extra status and ignores disabled ones", async () => {
  const { click, reports, onOpenChange, commitScene, undo, redo } = palette(
    {},
    { atomCount: 0, canUndo: false },
  );
  redo.mockResolvedValue(true);
  await click("Save scene");
  await click("Undo");
  expect(commitScene).not.toHaveBeenCalled();
  expect(undo).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();
  await click("Redo");
  expect(redo).toHaveBeenCalledTimes(1);
  expect(onOpenChange.mock.calls).toEqual([[false]]);
  expect(reports).toEqual([]);
});

it("uses the page status bus when Open structure fails before app startup", async () => {
  const report = rs.fn();
  const unsubscribe = subscribeStatus(report);
  try {
    const { click } = palette({
      app: null,
      onOpenFile: () => {
        throw new Error("File picker blocked");
      },
    });
    await click("Open structure");
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", detail: "File picker blocked" }),
    );
  } finally {
    unsubscribe();
  }
});

for (const [description, reason] of [
  [
    "a validation message array",
    Object.assign(new Error(), {
      message: ["Missing atom index", "Invalid bond length"],
    }),
  ],
  [
    "an unreadable message",
    {
      get message(): string {
        throw new Error("Details unavailable");
      },
    },
  ],
  ["an empty message", "   "],
  ["a plain message", "Invalid bond length"],
] as const) {
  it(`reports a plugin rejection with ${description} once without rejecting the click`, async () => {
    const { app, click, reports } = palette();
    const { api, disposeAll } = createPluginAPI(app, "validation");
    const label = "Validate bonds";
    try {
      api.commands.register("check", () => Promise.reject(reason), {
        toolbar: { label },
      });
      await click(label);
      expect(reports).toHaveLength(1);
      expect(reports[0].type).toBe("error");
      expect(reports[0].text).toContain(label);
      expect(reports[0].detail).toMatch(/\S/);
      if (typeof reason === "string" && reason.trim()) {
        expect(reports[0].detail).toContain(reason);
      }
    } finally {
      disposeAll();
    }
  });
}
