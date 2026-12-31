import { expect, it, rstest } from "@rstest/core";
import { storageGroup } from "../../src/lib/molvis-storage";
import {
  changeViewerSettings,
  resetViewerSettings,
  restoreViewerSettings,
  VIEWER_SETTINGS_KEY,
} from "../../src/lib/viewer-settings";

function storage(raw: string | null = null) {
  const items = new Map<string, string>();
  if (raw !== null) items.set(VIEWER_SETTINGS_KEY, raw);
  return {
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  };
}

function viewer() {
  return {
    setShowFps: rstest.fn(),
    setCameraPanSpeed: rstest.fn(),
    setCameraRotateSpeed: rstest.fn(),
    setCameraZoomSpeed: rstest.fn(),
    setCameraInertia: rstest.fn(),
    setCameraPanInertia: rstest.fn(),
    setGrid: rstest.fn(),
    setGraphics: rstest.fn(),
    setLighting: rstest.fn(),
    setEffects: rstest.fn(),
  };
}

it("restores only non-default fields committed in the dialog", () => {
  const store = storage();
  const first = viewer();
  changeViewerSettings(
    first,
    { cameraPanSpeed: 700, grid: { enabled: true } },
    store,
  );
  changeViewerSettings(
    first,
    {
      cameraRotateSpeed: 500,
      cameraZoomSpeed: 25,
      grid: { size: 100, opacity: 0 },
      graphics: { fxaa: false },
      lighting: { lightDir: [0.5, 0.5, -1], ambient: 0.8 },
      effects: { dof: true, ssao: false },
    },
    store,
  );
  changeViewerSettings(
    first,
    { cameraPanSpeed: 500, effects: { atomOutline: 0.2 } },
    store,
  );
  expect(first.setCameraPanSpeed).toHaveBeenCalledWith(700);
  expect(JSON.parse(store.getItem(VIEWER_SETTINGS_KEY) ?? "null")).toEqual({
    cameraZoomSpeed: 25,
    grid: { enabled: true, opacity: 0 },
    graphics: { fxaa: false },
    lighting: { ambient: 0.8 },
    effects: { dof: true, atomOutline: 0.2 },
  });
  const next = viewer();
  restoreViewerSettings(next, {}, store);
  expect(next.setCameraZoomSpeed).toHaveBeenCalledWith(25);
  expect(next.setCameraPanSpeed).not.toHaveBeenCalled();
  expect(next.setGrid).toHaveBeenCalledWith({ enabled: true, opacity: 0 });
  expect(next.setGraphics).toHaveBeenCalledWith({ fxaa: false });
  expect(next.setLighting).toHaveBeenCalledWith({ ambient: 0.8 });
  expect(next.setEffects).toHaveBeenCalledWith({ dof: true, atomOutline: 0.2 });
});

it("skips unknown keys, wrong types and out-of-range siblings independently", () => {
  const store = storage(`{
    "extra": 1, "showFps": true, "cameraPanSpeed": "125",
    "cameraRotateSpeed": 2001, "cameraZoomSpeed": 0,
    "cameraInertia": 1.1, "cameraPanInertia": 0.35,
    "grid": { "enabled": "false", "size": 500, "opacity": -1, "mainColor": "#111111" },
    "graphics": { "fxaa": 1, "hardwareScaling": 2.1 },
    "lighting": { "lightDir": [0,0,0], "ambient": -0.1, "diffuse": 0 },
    "effects": { "ssao": true, "dof": "true", "atomOutline": 1e999, "bogus": true }
  }`);
  const settings = viewer();
  restoreViewerSettings(settings, {}, store);
  expect(settings.setShowFps).toHaveBeenCalledWith(true);
  expect(settings.setCameraPanSpeed).not.toHaveBeenCalled();
  expect(settings.setCameraRotateSpeed).not.toHaveBeenCalled();
  expect(settings.setCameraZoomSpeed).not.toHaveBeenCalled();
  expect(settings.setCameraInertia).not.toHaveBeenCalled();
  expect(settings.setCameraPanInertia).toHaveBeenCalledWith(0.35);
  expect(settings.setGrid).toHaveBeenCalledWith({ size: 500 });
  expect(settings.setGraphics).not.toHaveBeenCalled();
  expect(settings.setLighting).toHaveBeenCalledWith({ diffuse: 0 });
  expect(settings.setEffects).toHaveBeenCalledWith({ ssao: true });
});

it("leaves host fields alone and keeps their saved values for other viewers", () => {
  const store = storage();
  const saved = {
    showFps: true,
    cameraInertia: 0.4,
    grid: { enabled: true, size: 200 },
    lighting: { lightDir: [1, 0, 0] as const, ambient: 0.2 },
    graphics: { hardwareScaling: 1.5, fxaa: false },
    effects: { ssao: true, dof: true },
  };
  changeViewerSettings(viewer(), saved, store);
  const hosted = viewer();
  const host = {
    showFps: false,
    cameraInertia: 0,
    grid: { size: 120 },
    lighting: { ambient: 0.9 },
    graphics: { fxaa: true, ssao: false },
  };
  restoreViewerSettings(hosted, host, store);
  expect(hosted.setShowFps).not.toHaveBeenCalled();
  expect(hosted.setCameraInertia).not.toHaveBeenCalled();
  expect(hosted.setGrid).toHaveBeenCalledWith({ enabled: true });
  expect(hosted.setLighting).toHaveBeenCalledWith({ lightDir: [1, 0, 0] });
  expect(hosted.setGraphics).toHaveBeenCalledWith({ hardwareScaling: 1.5 });
  expect(hosted.setEffects).toHaveBeenCalledWith({ dof: true });
  changeViewerSettings(hosted, { cameraZoomSpeed: 20 }, store);
  expect(JSON.parse(store.getItem(VIEWER_SETTINGS_KEY) ?? "null")).toEqual({
    ...saved,
    cameraZoomSpeed: 20,
  });
});

it("recovers from damaged JSON and removes the last override", () => {
  for (const text of ["{", "null", "52", "[]"]) {
    const store = storage(text);
    const settings = viewer();
    restoreViewerSettings(settings, {}, store);
    expect(settings.setShowFps).not.toHaveBeenCalled();
    changeViewerSettings(settings, { showFps: true }, store);
    expect(store.getItem(VIEWER_SETTINGS_KEY)).toBe('{"showFps":true}');
    changeViewerSettings(settings, { showFps: false }, store);
    expect(store.getItem(VIEWER_SETTINGS_KEY)).toBeNull();
  }
});

it("restores live page defaults and removes only the viewer entry", () => {
  const store = storage();
  store.setItem("molvis-theme", "dark");
  const settings = viewer();
  changeViewerSettings(
    settings,
    { grid: { size: 170 }, cameraRotateSpeed: 750 },
    store,
  );
  resetViewerSettings(settings, store);
  expect(settings.setGrid).toHaveBeenLastCalledWith({
    enabled: false,
    opacity: 0.5,
    size: 100,
  });
  expect(settings.setCameraRotateSpeed).toHaveBeenLastCalledWith(500);
  expect(store.getItem(VIEWER_SETTINGS_KEY)).toBeNull();
  expect(store.getItem("molvis-theme")).toBe("dark");
});

it("Reset MolVis reports saved viewer settings even without a theme", async () => {
  const store = storage();
  rstest.stubGlobal("localStorage", store);
  try {
    const preferences = storageGroup("preferences");
    const empty = await preferences.describe();
    changeViewerSettings(viewer(), { cameraRotateSpeed: 750 }, store);
    expect(await preferences.describe()).not.toBe(empty);
  } finally {
    rstest.unstubAllGlobals();
  }
});

it("Reset MolVis clears viewer settings before restarting the viewer", async () => {
  const store = storage();
  rstest.stubGlobal("localStorage", store);
  try {
    store.setItem("molvis-theme", "dark");
    store.setItem("molvis.plugins.v1", "[]");
    store.setItem("molvis.viewer-settings.other", "keep");
    changeViewerSettings(
      viewer(),
      { cameraZoomSpeed: 20, graphics: { fxaa: false } },
      store,
    );
    const reloaded = viewer();
    restoreViewerSettings(reloaded, {}, store);
    expect(reloaded.setCameraZoomSpeed).toHaveBeenCalledWith(20);
    expect(reloaded.setGraphics).toHaveBeenCalledWith({ fxaa: false });

    await storageGroup("preferences").clear();
    const restarted = viewer();
    restoreViewerSettings(restarted, {}, store);
    expect(store.getItem("molvis-theme")).toBeNull();
    expect(store.getItem("molvis.plugins.v1")).toBe("[]");
    expect(store.getItem("molvis.viewer-settings.other")).toBe("keep");
    expect(restarted.setCameraZoomSpeed).not.toHaveBeenCalled();
    expect(restarted.setGraphics).not.toHaveBeenCalled();
    expect(store.getItem(VIEWER_SETTINGS_KEY)).toBeNull();
  } finally {
    rstest.unstubAllGlobals();
  }
});

it("keeps edits and reset working even if reading, writing or removing throws", () => {
  const deny = () => {
    throw new Error("blocked");
  };
  for (const store of [
    { ...storage(), getItem: deny },
    { ...storage(), setItem: deny, removeItem: deny },
  ]) {
    const settings = viewer();
    restoreViewerSettings(settings, {}, store);
    expect(settings.setCameraInertia).not.toHaveBeenCalled();
    changeViewerSettings(settings, { cameraInertia: 0.5 }, store);
    expect(settings.setCameraInertia).toHaveBeenCalledWith(0.5);
    resetViewerSettings(settings, store);
    expect(settings.setCameraInertia).toHaveBeenLastCalledWith(0);
  }
});

it("does not remember an effect rejected by the current viewer", () => {
  const settings = viewer();
  const store = storage();
  settings.setEffects.mockImplementation(() => {
    throw new Error("unavailable");
  });
  expect(() =>
    changeViewerSettings(settings, { effects: { ssao: true } }, store),
  ).toThrow("unavailable");
  expect(store.getItem(VIEWER_SETTINGS_KEY)).toBeNull();
});
