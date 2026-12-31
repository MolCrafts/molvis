import { afterEach, beforeEach, describe, expect, it, rs } from "@rstest/core";
import {
  readMountOptsFromHost,
  readMountOptsFromUrl,
  resolveChrome,
} from "../../src/lib/mount-opts";
import {
  type StatusReport,
  subscribeStatus,
} from "../../src/lib/status-report";

function pageInputs(search: string, mount?: Record<string, unknown>) {
  rs.stubGlobal("window", {
    location: new URL(search, "https://molvis.test/"),
    __MOLVIS_VSCODE_INIT__: mount && { mount },
  });
}

describe("page mount options", () => {
  const reports: StatusReport[] = [];
  let unsubscribe: () => void;
  beforeEach(() => {
    reports.length = 0;
    unsubscribe = subscribeStatus((report) => reports.push(report));
  });
  afterEach(() => {
    unsubscribe();
    rs.unstubAllGlobals();
  });

  for (const source of ["URL", "host"]) {
    function read(search: string, mount: Record<string, unknown>) {
      if (source === "URL") {
        pageInputs(search);
        return readMountOptsFromUrl();
      }
      pageInputs("", mount);
      return readMountOptsFromHost();
    }

    it(`keeps valid ${source} colours and surfaces unchanged`, () => {
      for (const background of ["#abC123", "AB12cd", "#12345600", "abcdef80"]) {
        for (const surface of ["full", "canvas", "preview"]) {
          const opts = { background, surface };
          expect(read(`?${new URLSearchParams(opts)}`, opts)).toMatchObject(
            opts,
          );
        }
      }
      expect(reports).toHaveLength(0);
    });

    for (const background of ["white", "#12", "", "1234567", "zzzzzz"]) {
      it(`warns and drops ${source} background="${background}"`, () => {
        const opts = read(`?background=${encodeURIComponent(background)}`, {
          background,
        });
        expect(opts.background).toBeUndefined();
        expect(reports).toHaveLength(1);
        expect(reports[0].type).toBe("warning");
        expect(reports[0].text).toContain("background");
        expect(reports[0].text).toContain(JSON.stringify(background));
      });
    }

    it(`warns and falls back to full chrome for an unknown ${source} surface`, () => {
      const opts = read("?surface=compact", { surface: "compact" });
      expect(opts.surface).toBeUndefined();
      expect(resolveChrome(opts)).toEqual(resolveChrome({ surface: "full" }));
      expect(reports).toHaveLength(1);
      expect(reports[0].type).toBe("warning");
      expect(reports[0].text).toContain("surface");
      expect(reports[0].text).toContain("compact");
    });

    it(`honours explicit ${source} demo switches`, () => {
      for (const [demo, enabled] of [
        ["", true],
        ["1", true],
        ["true", true],
        ["0", false],
        ["false", false],
      ] as const) {
        const opts = read(demo ? `?demo=${demo}` : "?demo", { demo });
        expect(opts.demo).toBe(enabled);
      }
      expect(reports).toHaveLength(0);
    });
  }

  it("handles numeric host input without mutating the injected options", () => {
    const mount = Object.freeze({
      background: 123456,
      demo: 0,
      surface: "preview",
    });
    pageInputs("", mount);
    const opts = readMountOptsFromHost();
    expect(opts.background).toBeUndefined();
    expect(opts.demo).toBe(false);
    expect(opts.surface).toBe("preview");
    expect(reports).toHaveLength(1);
    expect(reports[0].text).toContain("123456");
  });

  it("preserves URL options when the host only overrides selected fields", () => {
    pageInputs("?background=%23112233&surface=canvas&demo&title=Water", {
      demo: false,
      plugins: [" example/tool "],
    });
    expect({
      ...readMountOptsFromUrl(),
      ...readMountOptsFromHost(),
    }).toMatchObject({
      background: "#112233",
      surface: "canvas",
      demo: false,
      title: "Water",
      plugins: ["example/tool"],
    });
    expect(reports).toHaveLength(0);
  });

  it("leaves omitted options at their defaults without warnings", () => {
    pageInputs("?pdb=1CRN");
    expect(readMountOptsFromUrl().demo).toBeUndefined();
    expect(readMountOptsFromHost()).toEqual({});
    expect(reports).toHaveLength(0);
  });
});
