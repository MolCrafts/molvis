import { expect, it } from "@rstest/core";
import type { MolvisApp } from "../src/app";
import { defaultMolvisSettings, Settings } from "../src/settings";

it("merges partial settings over the defaults and refuses unknown keys", () => {
  const defaults = defaultMolvisSettings();
  expect(defaults.effects.ssao).toBe(false);
  expect(defaults.graphics.fxaa).toBe(true);
  const merged = defaultMolvisSettings({
    graphics: { fxaa: false, hardwareScaling: 1 },
    effects: { dof: true },
  } as Parameters<typeof defaultMolvisSettings>[0]);
  expect(merged.effects.ssao).toBe(false);
  expect(merged.effects.dof).toBe(true);
  expect(merged.graphics).toEqual({ fxaa: false, hardwareScaling: 1 });
  expect(() =>
    defaultMolvisSettings({
      graphics: { bloom: true },
    } as unknown as Parameters<typeof defaultMolvisSettings>[0]),
  ).toThrow(/Unknown graphics parameter 'bloom'/);
  expect(() =>
    defaultMolvisSettings({ graphics: { hardwareScaling: -1 } }),
  ).toThrow(/quality/);
});

it("rolls back unavailable effects", () => {
  let fail = false;
  let stroke = 2;
  let checkStroke = false;
  const applied: boolean[] = [];
  const app = {
    events: {
      emit(name: string, value: { outlineEnabled: boolean }) {
        if (name === "effects-change") stroke = value.outlineEnabled ? 4 : 2;
      },
    },
    world: {
      renderOnce() {
        if (checkStroke) expect(stroke).toBe(4);
      },
      applyGraphicsSettings() {},
      applyEffectsSettings: (value: { dof: boolean }) => {
        applied.push(value.dof);
        if (fail && value.dof) throw new Error("unavailable");
      },
      camera: { radius: 100, target: { length: () => 0 } },
      scene: { onBeforeRenderObservable: { add() {} } },
    },
  } as unknown as MolvisApp;
  const settings = new Settings(app, {
    lighting: {
      lightDir: [0, 0, -1],
      ambient: 0.4,
      diffuse: 0.4,
    },
  } as unknown as Parameters<typeof defaultMolvisSettings>[0]);
  expect(settings.getLighting()).toEqual({
    lightDir: [0, 0, -1],
    ambient: 0.4,
    diffuse: 0.4,
  });
  checkStroke = true;
  settings.setEffects({ outlineEnabled: true });
  fail = true;
  expect(() => settings.setEffects({ dof: true })).toThrow("unavailable");
  expect(settings.getEffects().dof).toBe(false);
  expect(applied.slice(-2)).toEqual([true, false]);
  expect(() => settings.setLighting({ specular: 1 } as never)).toThrow(
    /lighting parameter/,
  );
});

it("checks a grid whole, naming the field that is wrong", () => {
  expect(Settings.resolveGrid({ enabled: true, opacity: 0.2 })).toMatchObject({
    enabled: true,
    opacity: 0.2,
    size: 1000,
  });
  expect(() => Settings.resolveGrid({ opacity: 2 })).toThrow(/opacity/);
  expect(() => Settings.resolveGrid({ mainColor: "grey" })).toThrow(
    /mainColor/,
  );
  expect(() => Settings.resolveGrid({ size: 0 })).toThrow(/size/);
  expect(() =>
    Settings.resolveGrid({ ruler: true } as Record<string, unknown>),
  ).toThrow(/Unknown grid parameter 'ruler'/);
});
