import * as assert from "assert";
import { WebviewSettings } from "../../src/webview/applySettings";

let stage: typeof import("@molcrafts/molvis-stage/settings", { with: {
  "resolution-mode": "import",
}});
function makeSettingsMock() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const settings = {
    setShowFps: (...args: unknown[]) => {
      calls.push({ method: "setShowFps", args });
    },
    setCameraPanSpeed: (...args: unknown[]) => {
      calls.push({ method: "setCameraPanSpeed", args });
    },
    setCameraRotateSpeed: (...args: unknown[]) => {
      calls.push({ method: "setCameraRotateSpeed", args });
    },
    setCameraZoomSpeed: (...args: unknown[]) => {
      calls.push({ method: "setCameraZoomSpeed", args });
    },
    setCameraInertia: (...args: unknown[]) => {
      calls.push({ method: "setCameraInertia", args });
    },
    setCameraPanInertia: (...args: unknown[]) => {
      calls.push({ method: "setCameraPanInertia", args });
    },
    setCameraMinRadius: (...args: unknown[]) => {
      calls.push({ method: "setCameraMinRadius", args });
    },
    setCameraMaxRadius: (...args: unknown[]) => {
      calls.push({ method: "setCameraMaxRadius", args });
    },
    setGrid: (...args: unknown[]) => {
      calls.push({ method: "setGrid", args });
    },
    setGraphics: (...args: unknown[]) => {
      calls.push({ method: "setGraphics", args });
    },
    setEffects: (...args: unknown[]) => {
      calls.push({ method: "setEffects", args });
    },
    setLighting: (...args: unknown[]) => {
      calls.push({ method: "setLighting", args });
    },
  };
  const app = { setConfig: () => {}, settings };
  return { calls, app, host: new WebviewSettings(app, stage.DEFAULT_SETTING) };
}

suite("webview/applySettings", () => {
  suiteSetup(async () => {
    stage = await import("@molcrafts/molvis-stage/settings");
  });

  test("reports invalid fields by name and applies valid siblings", () => {
    const { host, calls } = makeSettingsMock();
    const issues = host.applyMolvisSettings({
      cameraPanSpeed: "fast",
      cameraMaxRadius: null,
      grid: { opacity: false, enabled: true },
      graphics: { shadows: true, fxaa: false },
      effects: { dof: true },
      lighting: { ambient: 0.7 },
    });
    for (const path of ["cameraPanSpeed", "graphics.shadows", "grid.opacity"]) {
      assert.ok(
        issues.some((issue) => issue.includes(path)),
        path,
      );
    }
    assert.deepStrictEqual(calls, [
      { method: "setCameraMaxRadius", args: [null] },
      { method: "setGrid", args: [{ enabled: true }] },
      { method: "setGraphics", args: [{ fxaa: false }] },
      { method: "setEffects", args: [{ dof: true }] },
      { method: "setLighting", args: [{ ambient: 0.7 }] },
    ]);
  });

  test("isolates rejected setters and only resets successful overrides", () => {
    const { app, host, calls } = makeSettingsMock();
    app.setConfig = () => {
      throw new Error("bad config");
    };
    app.settings.setCameraInertia = () => {
      throw new Error("bad camera");
    };
    const setEffects = app.settings.setEffects;
    app.settings.setEffects = (value) => {
      if ((value as { dof?: boolean }).dof) throw new Error("unavailable");
      setEffects(value);
    };
    const issues = host.applyConfigAndSettings(
      {},
      {
        cameraInertia: 0.7,
        effects: { dof: true, ssao: true },
        lighting: { diffuse: 0.9 },
      },
    );
    assert.match(
      issues.join(" "),
      /bad config.*cameraInertia.*effects\.dof.*unavailable/,
    );
    assert.deepStrictEqual(calls, [
      { method: "setEffects", args: [{ ssao: true }] },
      { method: "setLighting", args: [{ diffuse: 0.9 }] },
    ]);
    calls.length = 0;
    assert.deepStrictEqual(host.applyMolvisSettings({}), []);
    assert.deepStrictEqual(calls, [
      { method: "setEffects", args: [{ ssao: false }] },
      { method: "setLighting", args: [{ diffuse: 0.4 }] },
    ]);
  });

  test("a full snapshot clears to Stage defaults in its own view", () => {
    const { host, calls } = makeSettingsMock();
    const other = makeSettingsMock();
    const full = {
      showFps: true,
      cameraPanSpeed: 20,
      cameraRotateSpeed: 30,
      cameraZoomSpeed: 12,
      cameraInertia: 0.3,
      cameraPanInertia: 0.1,
      cameraMinRadius: 2,
      cameraMaxRadius: 30,
      grid: {
        enabled: true,
        size: 20,
        mainColor: "#000000",
        lineColor: "#ffffff",
        opacity: 0.2,
        majorUnitFrequency: 5,
        minorUnitVisibility: 0.2,
      },
      graphics: { fxaa: false, hardwareScaling: 2 },
      effects: {
        outlineEnabled: true,
        atomOutline: 1,
        bondOutline: 2,
        dof: true,
        shadows: true,
        ssao: true,
      },
      lighting: { ambient: 0.6, diffuse: 0.3, lightDir: [1, 0, 0] },
    };
    assert.deepStrictEqual(host.applyMolvisSettings(full), []);
    other.host.applyMolvisSettings({});
    assert.deepStrictEqual(other.calls, []);
    calls.length = 0;
    assert.deepStrictEqual(host.applyMolvisSettings({}), []);
    const reset = Object.fromEntries(
      calls.map(({ method, args }) => [
        method[3].toLowerCase() + method.slice(4),
        args[0],
      ]),
    );
    assert.deepStrictEqual(reset, stage.DEFAULT_SETTING);
  });

  test("removing host overrides resets only the affected fields", () => {
    const { host, calls } = makeSettingsMock();
    host.applyMolvisSettings({
      cameraMaxRadius: 20,
      graphics: { fxaa: false, hardwareScaling: 2 },
    });
    calls.length = 0;
    host.applyMolvisSettings({ graphics: { hardwareScaling: 1.5 } });
    assert.deepStrictEqual(calls, [
      { method: "setCameraMaxRadius", args: [null] },
      {
        method: "setGraphics",
        args: [
          { fxaa: stage.DEFAULT_SETTING.graphics.fxaa, hardwareScaling: 1.5 },
        ],
      },
    ]);
    calls.length = 0;
    host.applyMolvisSettings({});
    host.applyMolvisSettings({});
    assert.deepStrictEqual(calls, [
      { method: "setGraphics", args: [{ hardwareScaling: 1 }] },
    ]);
  });

  test("applyMolvisSettings forwards known camera and grid fields", () => {
    const { host, calls } = makeSettingsMock();
    host.applyMolvisSettings({
      showFps: false,
      cameraRotateSpeed: 1.5,
      cameraZoomSpeed: 2,
      grid: { enabled: true, size: 50, opacity: 0.2 },
    });
    assert.ok(
      calls.some((c) => c.method === "setShowFps" && c.args[0] === false),
    );
    assert.ok(
      calls.some(
        (c) => c.method === "setCameraRotateSpeed" && c.args[0] === 1.5,
      ),
    );
    assert.ok(
      calls.some((c) => c.method === "setCameraZoomSpeed" && c.args[0] === 2),
    );
    assert.ok(calls.some((c) => c.method === "setGrid"));
  });

  test("applyMolvisSettings applies scene effects through their own setter", () => {
    const { host, calls } = makeSettingsMock();
    host.applyMolvisSettings({ effects: { outlineEnabled: true, ssao: true } });
    assert.deepStrictEqual(calls, [
      { method: "setEffects", args: [{ outlineEnabled: true, ssao: true }] },
    ]);
  });

  test("applyMolvisSettings ignores empty partial without throwing", () => {
    const { host, calls } = makeSettingsMock();
    host.applyMolvisSettings({});
    assert.strictEqual(calls.length, 0);
  });
});
