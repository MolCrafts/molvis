/** How a tab shows its structure. */
export type TabView = "3d" | "2d";

/** What a tab shows: one of the page's structures, in 3D or as a drawing. */
export interface TabContent {
  readonly scene: string;
  readonly view: TabView;
}

export interface ViewerTab extends TabContent {
  readonly id: string;
  /** The tab it opened to the left of, if any. */
  readonly leftOf?: string;
}

interface State {
  readonly tabs: readonly ViewerTab[];
  /** The page's structures, its own first. */
  readonly scenes: readonly string[];
  /** Tab ids, the last used first. */
  readonly recent: readonly string[];
  readonly opened: number;
}

/**
 * The workbench's open tabs and the structures ("scenes") they show, as a
 * value: every change returns a new one.
 *
 * Any number of tabs are open, at least one. Each view of a scene, 3D or 2D,
 * is in one tab at most — a scene has one canvas and one drawing — so asking
 * for a view that is already open brings its tab forward. A scene leaves the
 * page when its last tab closes, except the page's own: the one a controller
 * or an embedding host talks to.
 */
export class ViewerTabs {
  private constructor(private readonly state: State) {}

  /** One tab: the page's own scene in 3D. */
  static start(ownScene: string): ViewerTabs {
    return new ViewerTabs({
      tabs: [],
      scenes: [ownScene],
      recent: [],
      opened: 0,
    }).open({ scene: ownScene, view: "3d" });
  }

  get tabs(): readonly ViewerTab[] {
    return this.state.tabs;
  }

  get scenes(): readonly string[] {
    return this.state.scenes;
  }

  get active(): ViewerTab {
    return this.tab(this.state.recent[0]);
  }

  /** The tab showing `content`. */
  showing({ scene, view }: TabContent): ViewerTab | undefined {
    return this.tabs.find((tab) => tab.scene === scene && tab.view === view);
  }

  /** Whether closing tab `id` takes its scene off the page. */
  closesScene(id: string): boolean {
    return !this.close(id).scenes.includes(this.tab(id).scene);
  }

  /** Open a tab, in front. */
  open(content: TabContent, leftOf?: string): ViewerTabs {
    const shown = this.showing(content);
    if (shown) return this.activate(shown.id);
    const { scene, view } = content;
    const opened = this.state.opened + 1;
    const id = `tab-${opened}`;
    return this.with({
      tabs: [...this.tabs, { id, scene, view, leftOf }],
      scenes: this.scenes.includes(scene)
        ? this.scenes
        : [...this.scenes, scene],
      recent: [id, ...this.state.recent],
      opened,
    });
  }

  activate(id: string): ViewerTabs {
    this.tab(id);
    const { recent } = this.state;
    if (recent[0] === id) return this;
    return this.with({ recent: [id, ...recent.filter((tab) => tab !== id)] });
  }

  /** Change what tab `id` shows, where it is. */
  show(id: string, content: TabContent): ViewerTabs {
    this.tab(id);
    const shown = this.showing(content);
    if (shown) return this.activate(shown.id);
    const { scene, view } = content;
    return this.with({
      tabs: this.tabs.map((tab) =>
        tab.id === id ? { ...tab, scene, view } : tab,
      ),
    });
  }

  /**
   * Show `scene` in tab `id`: in the tab's own view, or in the other one
   * when a tab already has that.
   */
  showScene(id: string, scene: string): ViewerTabs {
    const { view } = this.tab(id);
    const other: TabView = view === "3d" ? "2d" : "3d";
    const taken = this.showing({ scene, view });
    const free = taken && !this.showing({ scene, view: other });
    return this.show(id, { scene, view: free ? other : view });
  }

  /** Close tab `id`; the last one stays. */
  close(id: string): ViewerTabs {
    const { scene } = this.tab(id);
    if (this.tabs.length === 1) return this;
    return this.with({
      tabs: this.tabs.filter((tab) => tab.id !== id),
      recent: this.state.recent.filter((tab) => tab !== id),
    }).release(scene);
  }

  /** Take `scene` off the page, unless a tab shows it or it is its own. */
  release(scene: string): ViewerTabs {
    if (scene === this.scenes[0]) return this;
    if (this.tabs.some((tab) => tab.scene === scene)) return this;
    return this.with({ scenes: this.scenes.filter((id) => id !== scene) });
  }

  private tab(id: string): ViewerTab {
    const tab = this.tabs.find((candidate) => candidate.id === id);
    if (!tab) throw new Error(`No open tab "${id}"`);
    return tab;
  }

  private with(change: Partial<State>): ViewerTabs {
    return new ViewerTabs({ ...this.state, ...change });
  }
}

/**
 * What the page calls each scene: its file's name, numbered when another
 * scene has the same one, or "Structure 2" while it has none.
 */
export function sceneTitles(
  scenes: readonly string[],
  names: ReadonlyMap<string, string>,
): Map<string, string> {
  const seen = new Map<string, number>();
  return new Map(
    scenes.map((scene) => {
      const name = names.get(scene) || `Structure ${scene}`;
      const count = (seen.get(name) ?? 0) + 1;
      seen.set(name, count);
      return [scene, count === 1 ? name : `${name} (${count})`];
    }),
  );
}
