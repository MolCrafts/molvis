import { describe, expect, it } from "@rstest/core";
import { sceneTitles, ViewerTabs } from "../../src/lib/viewer-tabs";

const contents = (tabs: ViewerTabs) =>
  tabs.tabs.map((tab) => `${tab.scene}:${tab.view}`);

describe("ViewerTabs", () => {
  it("opens tabs on different structures and brings the newest forward", () => {
    const one = ViewerTabs.start("main");
    const two = one.open({ scene: "b", view: "3d" });
    const three = two.open({ scene: "b", view: "2d" });
    expect(contents(three)).toEqual(["main:3d", "b:3d", "b:2d"]);
    expect(three.active).toMatchObject({ scene: "b", view: "2d" });
    expect(new Set(three.tabs.map((tab) => tab.id)).size).toBe(3);
    // The earlier states are values, not views of the latest one.
    expect(contents(one)).toEqual(["main:3d"]);
  });

  it("brings the last used tab forward when the active one closes", () => {
    const all = ViewerTabs.start("main")
      .open({ scene: "b", view: "3d" })
      .open({ scene: "c", view: "3d" });
    const [main, b, c] = all.tabs;
    const closed = all.activate(main.id).activate(c.id).close(c.id);
    expect(closed.active.id).toBe(main.id);
    // Closing a tab in the background leaves the active one in front.
    expect(all.activate(main.id).close(b.id).active.id).toBe(main.id);
  });

  it("keeps the last tab open", () => {
    const only = ViewerTabs.start("main");
    expect(only.close(only.active.id)).toBe(only);
  });

  it("drops a structure when its last tab closes, but never the page's own", () => {
    const tabs = ViewerTabs.start("main")
      .open({ scene: "b", view: "3d" })
      .open({ scene: "b", view: "2d" });
    const [main, threeD, twoD] = tabs.tabs;
    expect(tabs.close(threeD.id).scenes).toEqual(["main", "b"]);
    expect(tabs.close(threeD.id).close(twoD.id).scenes).toEqual(["main"]);
    expect(tabs.close(main.id).scenes).toEqual(["main", "b"]);
  });

  it("changes what a tab shows in place and keeps the structure it left", () => {
    const tabs = ViewerTabs.start("main").open({ scene: "b", view: "3d" });
    const [main, second] = tabs.tabs;
    const shown = tabs.show(second.id, { scene: "main", view: "2d" });
    expect(shown.tabs.map((tab) => tab.id)).toEqual([main.id, second.id]);
    expect(contents(shown)).toEqual(["main:3d", "main:2d"]);
    expect(shown.scenes).toEqual(["main", "b"]);
    // Only a structure no tab shows can be released.
    expect(shown.release("b").scenes).toEqual(["main"]);
    expect(shown.release("main").scenes).toEqual(["main", "b"]);
    expect(tabs.release("b").scenes).toEqual(["main", "b"]);
  });

  it("brings forward the tab that already shows a view instead of a second one", () => {
    const tabs = ViewerTabs.start("main").open({ scene: "b", view: "3d" });
    const [main, second] = tabs.tabs;
    for (const next of [
      tabs.open({ scene: "main", view: "3d" }),
      tabs.show(second.id, { scene: "main", view: "3d" }),
    ]) {
      expect(contents(next)).toEqual(["main:3d", "b:3d"]);
      expect(next.active.id).toBe(main.id);
    }
  });

  it("picks the view of a structure that is still free", () => {
    const tabs = ViewerTabs.start("main").open({ scene: "b", view: "3d" });
    const [main, second] = tabs.tabs;
    // Its 3D canvas is in the first tab, so the second one draws it.
    const drawn = tabs.showScene(second.id, "main");
    expect(contents(drawn)).toEqual(["main:3d", "main:2d"]);
    // Coming back, the tab keeps its view when that is free.
    expect(contents(drawn.showScene(second.id, "b"))).toEqual([
      "main:3d",
      "b:2d",
    ]);
    const third = drawn.open({ scene: "b", view: "3d" });
    expect(third.showScene(third.active.id, "main").active.id).toBe(main.id);
  });
});

describe("sceneTitles", () => {
  it("names structures by file and tells equal names apart", () => {
    expect(
      sceneTitles(
        ["1", "2", "3", "4"],
        new Map([
          ["1", "water.xyz"],
          ["3", "water.xyz"],
          ["4", ""],
        ]),
      ),
    ).toEqual(
      new Map([
        ["1", "water.xyz"],
        ["2", "Structure 2"],
        ["3", "water.xyz (2)"],
        ["4", "Structure 4"],
      ]),
    );
  });
});
