import { afterEach, describe, expect, it } from "@rstest/core";
import {
  clearGroups,
  describeGroups,
  type StorageGroup,
  storageGroup,
} from "@/lib/molvis-storage";

describe("browser storage groups", () => {
  it("lists unreadable caches and keeps clearing after a plugin fails", async () => {
    const cleared: string[] = [];
    const groups = ["Files", "Plugin index", "Thumbnails"].map(
      (label): StorageGroup => ({
        id: label,
        label,
        tier: "cache",
        async describe() {
          if (label === "Plugin index") throw new Error("offline");
          return "2 entries";
        },
        async clear() {
          if (label === "Plugin index") throw new Error("access denied");
          cleared.push(label);
        },
      }),
    );

    const descriptions = await describeGroups(groups);
    expect(descriptions.map(({ detail }) => detail)).toEqual([
      "2 entries",
      "unreadable",
      "2 entries",
    ]);
    const failed = await clearGroups(groups);
    expect(cleared).toEqual(["Files", "Thumbnails"]);
    expect(failed).toEqual([{ group: groups[1], reason: "access denied" }]);
  });

  const unreadable = {
    get message(): string {
      throw new DOMException("Storage blocked", "SecurityError");
    },
  };
  for (const [kind, error, expected] of [
    ["an unreadable message", unreadable],
    ["a non-string message", Object.assign(new Error(), { message: 403 })],
    ["a blank reason", "   "],
    ["a string", "offline", "offline"],
    ["a readable message", { message: "locked" }, "locked"],
  ] as const) {
    it(`continues and supplies a displayable reason when a plugin rejects with ${kind}`, async () => {
      const cleared: string[] = [];
      const groups = ["Files", "Index", "Charts"].map(
        (label): StorageGroup => ({
          id: label,
          label,
          tier: "cache",
          async describe() {
            return "stored";
          },
          async clear() {
            if (label === "Index") throw error;
            cleared.push(label);
          },
        }),
      );

      const failed = await clearGroups(groups);
      expect(cleared).toEqual(["Files", "Charts"]);
      expect(failed).toEqual([
        { group: groups[1], reason: expected ?? expect.stringMatching(/\S/) },
      ]);
    });
  }
});

describe("host preferences", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  afterEach(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });

  it("recognizes the panel layout alone and clears only host preferences", async () => {
    const saved = new Map([
      [
        "react-resizable-panels:molvis-workbench:viewer:bottom",
        '{"viewer":75,"bottom":25}',
      ],
    ]);
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => saved.get(key) ?? null,
        removeItem: (key: string) => saved.delete(key),
      },
    });
    const preferences = storageGroup("preferences");
    expect(await preferences.describe()).toBe("set");
    saved.set(
      "react-resizable-panels:molvis-workbench:viewer",
      '{"viewer":100}',
    );
    saved.set("react-resizable-panels:molvis-workbench", "{}");
    saved.set("molvis-theme", "dark");
    saved.set("molvis.viewer-settings.v1", "{}");
    saved.set("molvis.plugins.v1", '{"entries":[]}');
    saved.set("molvis.plugin.notebook.cells", "x = 42");
    saved.set("react-resizable-panels:molvis-workbench:plugin", "{}");
    expect(await clearGroups([preferences])).toEqual([]);
    expect(await preferences.describe()).toBe("default");
    expect([...saved.keys()]).toEqual([
      "molvis.plugins.v1",
      "molvis.plugin.notebook.cells",
      "react-resizable-panels:molvis-workbench:plugin",
    ]);
  });

  it("reports each inaccessible store when the storage getter throws", async () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new DOMException("Storage blocked", "SecurityError");
      },
    });
    const groups = [storageGroup("preferences"), storageGroup("plugins")];
    expect(await describeGroups(groups)).toEqual([
      { group: groups[0], detail: "unreadable" },
      { group: groups[1], detail: "unreadable" },
    ]);
    expect(await clearGroups(groups)).toEqual([
      { group: groups[0], reason: "SecurityError: Storage blocked" },
      { group: groups[1], reason: "SecurityError: Storage blocked" },
    ]);
  });
});
