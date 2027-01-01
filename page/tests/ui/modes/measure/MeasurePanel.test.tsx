import * as fluent from "@fluentui/react-components" with {
  rstest: "importActual",
};
import { downloadBlob } from "@molcrafts/molvis-core/save-file";
import {
  MeasureMode,
  type Measurements,
  type Molvis,
} from "@molcrafts/molvis-stage";
import { beforeEach, describe, expect, it, rstest } from "@rstest/core";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { copyTextToClipboard } from "@/lib/open-structure";
import { MeasurePanel, measurementCsv } from "@/ui/modes/measure/MeasurePanel";

rstest.mock("@molcrafts/molvis-core/save-file", () => ({
  downloadBlob: rstest.fn(),
}));
rstest.mock("@/lib/open-structure", () => ({
  copyTextToClipboard: rstest.fn(),
}));

// Capture the labelled controls during server rendering, without a DOM.
type Action = { disabled: boolean; onClick(): void | Promise<void> };
const actions = new Map<string, Action>();
rstest.mock("@fluentui/react-components", () => ({
  ...fluent,
  Tooltip({
    content,
    children,
  }: {
    content: string;
    children: ReactElement<Action>;
  }) {
    actions.set(content, children.props);
    return null;
  },
}));

// H–C–H–H in the selection tutorial's methane, in table order.
type Readings = ReturnType<Measurements["readings"]>;
const readings: Readings = [
  { id: "d1", type: "distance", atoms: [1, 0], value: "1.09 Å" },
  { id: "d2", type: "distance", atoms: [0, 2], value: "1.09 Å" },
  { id: "d3", type: "distance", atoms: [2, 3], value: "1.78 Å" },
  { id: "a1", type: "angle", atoms: [1, 0, 2], value: "109.47°" },
  { id: "a2", type: "angle", atoms: [0, 2, 3], value: "35.26°" },
  { id: "t", type: "dihedral", atoms: [1, 0, 2, 3], value: "-120.00°" },
];

function renderPanel(rows: Readings) {
  const emit = rstest.fn();
  // Keep the real mode identity without constructing a canvas or camera.
  const mode = Object.create(MeasureMode.prototype);
  const measurements = {
    items: rows,
    readings: () => rows,
    format: { distanceUnit: "angstrom", angleUnit: "degrees", precision: 2 },
  };
  const app = { mode, measurements, events: { emit } } as unknown as Molvis;
  renderToStaticMarkup(<MeasurePanel app={app} />);
  return {
    copy: actions.get("Copy CSV")!,
    download: actions.get("Download CSV")!,
    emit,
  };
}

describe("Measurements CSV", () => {
  beforeEach(() => {
    actions.clear();
    rstest.clearAllMocks();
  });

  it("copies and downloads six methane measurements in table order with displayed precision", async () => {
    rstest.mocked(copyTextToClipboard).mockResolvedValueOnce(true);
    const { copy, download, emit } = renderPanel(readings);
    expect(copy.disabled).toBe(false);
    expect(download.disabled).toBe(false);
    await copy.onClick();
    await download.onClick();
    expect(emit).toHaveBeenCalledWith(
      "status-message",
      expect.objectContaining({ type: "success" }),
    );
    const [blob, name] = rstest.mocked(downloadBlob).mock.calls[0];
    expect(name).toBe("measurements.csv");
    expect(blob.type).toMatch(/^text\/csv/);
    const csv = await blob.text();
    expect(copyTextToClipboard).toHaveBeenCalledWith(csv);
    const [header, ...lines] = csv.split(/\r?\n/);
    expect(header).toBe("type,atoms,value,unit");
    expect(lines).toHaveLength(readings.length);
    for (const [i, line] of lines.entries()) {
      const [, type, atoms, value, unit] = line.match(
        /^([^,]+),"([^"]+)",([^,]+),([^,]+)$/,
      )!;
      expect(type).toBe(readings[i].type);
      expect(atoms.split(",").map(Number)).toEqual(readings[i].atoms);
      expect(unit).toBe(type === "distance" ? "Å" : "°");
      expect(Number.isFinite(Number(value))).toBe(true);
      expect(value + unit).toBe(readings[i].value.replace(" ", ""));
    }
  });

  it("separates nm, pm and rad from the displayed numbers", () => {
    const rows = [
      { ...readings[0], value: "0.109 nm" },
      { ...readings[3], value: "1.911 rad" },
      { ...readings[5], value: "-2.094 rad" },
    ];
    expect(
      measurementCsv(rows, {
        distanceUnit: "nanometer",
        angleUnit: "radians",
        precision: 3,
      })
        ?.split(/\r?\n/)
        .slice(1),
    ).toEqual([
      'distance,"1, 0",0.109,nm',
      'angle,"1, 0, 2",1.911,rad',
      'dihedral,"1, 0, 2, 3",-2.094,rad',
    ]);
    expect(
      measurementCsv([{ ...readings[0], value: "108.95 pm" }], {
        distanceUnit: "picometer",
        angleUnit: "degrees",
        precision: 2,
      }),
    ).toContain('distance,"1, 0",108.95,pm');
  });

  it("disables both actions and produces no file for an empty table", async () => {
    const { copy, download } = renderPanel([]);
    expect(copy.disabled).toBe(true);
    expect(download.disabled).toBe(true);
    await copy.onClick();
    await download.onClick();
    expect(copyTextToClipboard).not.toHaveBeenCalled();
    expect(downloadBlob).not.toHaveBeenCalled();
  });

  it("reports only an error when clipboard access is refused", async () => {
    rstest.mocked(copyTextToClipboard).mockResolvedValueOnce(false);
    const { copy, emit } = renderPanel(readings);
    await copy.onClick();
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith(
      "status-message",
      expect.objectContaining({ type: "error" }),
    );
  });

  it("reports a failed download", async () => {
    rstest.mocked(downloadBlob).mockImplementationOnce(() => {
      throw new Error("Download blocked");
    });
    const { download, emit } = renderPanel(readings);
    await download.onClick();
    expect(emit).toHaveBeenCalledWith(
      "status-message",
      expect.objectContaining({ type: "error" }),
    );
  });
});
