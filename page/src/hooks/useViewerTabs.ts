import {
  hydrateProject,
  type Molvis,
  type MolvisProject,
  PipelineEvents,
  primaryDataSource,
  serializeProject,
} from "@molcrafts/molvis-stage";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sceneHasUnsavedEdits } from "@/components/unsaved-scene-dialog";
import { reportStatus } from "@/lib/status-report";
import {
  sceneTitles,
  type TabContent,
  type ViewerTab,
  ViewerTabs,
} from "@/lib/viewer-tabs";
import { tabPluginModes } from "@/plugins/contributions/plugin_modes";

/** The page's own structure: the one its controller and host talk to. */
const OWN_SCENE = "1";

/**
 * Structures one page keeps. Each has a WebGL context, and browsers discard
 * the oldest one — a canvas goes blank — past 16 in all.
 */
const MAX_SCENES = 12;

/** A structure on the page: one engine and the element its canvas lives in. */
export interface ViewerScene {
  readonly id: string;
  /**
   * Holds the canvas. The tab showing the structure in 3D adopts it, so
   * moving, splitting or changing tabs never rebuilds the engine.
   */
  readonly host: HTMLElement;
  /** The running engine; null while it starts. */
  readonly app: Molvis | null;
  /** Counts engine restarts. */
  readonly generation: number;
  /** What a copied structure starts from. */
  readonly source?: MolvisProject;
}

function newScene(id: string, source?: MolvisProject): ViewerScene {
  const host = document.createElement("div");
  host.style.cssText = "position:absolute;inset:0";
  return { id, host, app: null, generation: 0, source };
}

/** File names and unsaved edits of the running structures. */
function useSceneLabels(scenes: readonly ViewerScene[]) {
  const [labels, setLabels] = useState({
    names: new Map<string, string>(),
    dirty: new Set<string>(),
  });
  useEffect(() => {
    const running = scenes.flatMap(({ id, app }) => (app ? [{ id, app }] : []));
    const update = () =>
      setLabels((current) => {
        const names = new Map(
          running.map(({ id, app }) => [
            id,
            primaryDataSource(app.modifierPipeline)?.filename ?? "",
          ]),
        );
        const dirty = new Set(
          running.flatMap(({ id, app }) =>
            sceneHasUnsavedEdits(app) ? [id] : [],
          ),
        );
        const same =
          names.size === current.names.size &&
          [...names].every(([id, name]) => current.names.get(id) === name) &&
          dirty.size === current.dirty.size &&
          [...dirty].every((id) => current.dirty.has(id));
        return same ? current : { names, dirty };
      });
    update();
    const off = running.flatMap(({ app }) => [
      app.events.on("frame-rendered", update),
      app.events.on("dirty-change", update),
      app.modifierPipeline.on(PipelineEvents.ENTRY_ADDED, update),
      app.modifierPipeline.on(PipelineEvents.ENTRY_REMOVED, update),
    ]);
    return () => {
      for (const stop of off) stop();
    };
  }, [scenes]);
  return labels;
}

/**
 * The workbench's tabs and the structures behind them. `onOwnApp` reports
 * the engine of the page's own structure, and null while it restarts;
 * `background` is the host's canvas color for structures opened later.
 */
export function useViewerTabs({
  onOwnApp,
  background,
}: {
  onOwnApp: (app: Molvis | null) => void;
  background: string | undefined;
}) {
  const [tabs, setTabs] = useState(() => ViewerTabs.start(OWN_SCENE));
  const [records, setRecords] = useState<ReadonlyMap<string, ViewerScene>>(
    () => new Map([[OWN_SCENE, newScene(OWN_SCENE)]]),
  );
  const nextScene = useRef(2);
  const [closing, setClosing] = useState<ViewerTab | null>(null);

  const scenes = useMemo(
    () =>
      tabs.scenes.flatMap((id) => {
        const scene = records.get(id);
        return scene ? [scene] : [];
      }),
    [tabs.scenes, records],
  );
  const { names, dirty } = useSceneLabels(scenes);
  const titles = useMemo(
    () => sceneTitles(tabs.scenes, names),
    [tabs.scenes, names],
  );
  const own = records.get(OWN_SCENE)?.app ?? null;
  const active = tabs.active.scene;

  const latest = useRef({ onOwnApp, background, own });
  latest.current = { onOwnApp, background, own };

  const update = useCallback(
    (id: string, change: (scene: ViewerScene) => Partial<ViewerScene>) =>
      setRecords((current) => {
        const scene = current.get(id);
        return scene
          ? new Map(current).set(id, { ...scene, ...change(scene) })
          : current;
      }),
    [],
  );

  /** Take in the engine a structure's canvas started. */
  const mount = useCallback(
    (scene: ViewerScene, app: Molvis) => {
      if (scene.id === OWN_SCENE) latest.current.onOwnApp(app);
      else {
        // Files are saved the way the host set up for its own structure.
        app.saveFile = async (blob, name) => {
          const { own } = latest.current;
          if (!own) throw new Error("The viewer is restarting");
          await own.saveFile(blob, name);
        };
        const { background } = latest.current;
        if (background) app.setBackgroundColor(background);
      }
      update(scene.id, () => ({ app }));
      if (scene.source)
        void hydrateProject(app, scene.source).catch((error: unknown) =>
          reportStatus(
            "Could not copy the structure.",
            "error",
            undefined,
            error instanceof Error ? error.message : String(error),
          ),
        );
    },
    [update],
  );

  // Plugins register their modes on the page's own engine; the engines of
  // the other structures offer the same ones.
  useEffect(() => {
    const off = scenes.flatMap(({ id, app }) =>
      app && id !== OWN_SCENE ? [tabPluginModes.addApp(app)] : [],
    );
    return () => {
      for (const remove of off) remove();
    };
  }, [scenes]);

  /** Restart the engine of the structure in front. */
  const reload = useCallback(() => {
    if (active === OWN_SCENE) latest.current.onOwnApp(null);
    update(active, ({ generation }) => ({
      app: null,
      generation: generation + 1,
      source: undefined,
    }));
  }, [active, update]);

  const openScene = (source?: MolvisProject) => {
    if (tabs.scenes.length >= MAX_SCENES) {
      reportStatus(
        `Close a structure first: a page draws at most ${MAX_SCENES}.`,
        "warning",
      );
      return;
    }
    const id = String(nextScene.current++);
    setRecords((current) => new Map(current).set(id, newScene(id, source)));
    setTabs((current) => current.open({ scene: id, view: "3d" }));
  };

  /** Open an independent copy of a structure's saved scene in a new tab. */
  const openCopy = async (scene: string) => {
    const app = records.get(scene)?.app;
    if (!app) return;
    const title = titles.get(scene);
    try {
      reportStatus(`Copying ${title}…`, "info");
      const project = await serializeProject(app, { embed: true });
      openScene(project);
      reportStatus(
        sceneHasUnsavedEdits(app)
          ? `Copied ${title} without its unsaved edits.`
          : `Copied ${title}.`,
        "success",
      );
    } catch (error) {
      reportStatus(
        `Could not copy ${title}.`,
        "error",
        undefined,
        error instanceof Error ? error.message : String(error),
      );
    }
  };

  const isEmpty = (scene: string) => {
    const app = records.get(scene)?.app;
    return (
      app !== undefined &&
      (app === null ||
        (app.modifierPipeline.sources().length === 0 &&
          app.world.sceneIndex.atomCount === 0))
    );
  };

  /** Show `scene` in `tab`; an empty structure it leaves goes away. */
  const showScene = (tab: ViewerTab, scene: string) => {
    const leftEmpty = isEmpty(tab.scene);
    setTabs((current) => {
      const next = current.showScene(tab.id, scene);
      return leftEmpty ? next.release(tab.scene) : next;
    });
  };

  const close = (tab: ViewerTab) => {
    setClosing(null);
    setTabs((current) => current.close(tab.id));
  };
  const requestClose = (id: string) => {
    const tab = tabs.tabs.find((candidate) => candidate.id === id);
    if (!tab) return;
    if (tabs.closesScene(id) && dirty.has(tab.scene)) setClosing(tab);
    else close(tab);
  };

  /** Open the drawing of the structure in front beside it, or put it away. */
  const toggleSketch = () =>
    setTabs((current) => {
      const { scene } = current.active;
      const sketch = current.showing({ scene, view: "2d" });
      const canvas = current.showing({ scene, view: "3d" });
      if (!sketch) return current.open({ scene, view: "2d" }, canvas?.id);
      return canvas
        ? current.close(sketch.id)
        : current.show(sketch.id, { scene, view: "3d" });
    });

  // Forget the structures that left the page.
  useEffect(() => {
    setRecords((current) => {
      const kept = [...current].filter(([id]) => tabs.scenes.includes(id));
      return kept.length === current.size ? current : new Map(kept);
    });
  }, [tabs.scenes]);

  return {
    tabs,
    scenes,
    titles,
    dirty,
    active,
    app: records.get(active)?.app ?? null,
    own,
    isOwn: (scene: string) => scene === OWN_SCENE,
    isEmpty,
    mount,
    reload,
    openTab: () => openScene(),
    openCopy,
    show: (tab: ViewerTab, content: TabContent) =>
      setTabs((current) => current.show(tab.id, content)),
    showScene,
    activate: (id: string) => setTabs((current) => current.activate(id)),
    toggleSketch,
    requestClose,
    closing,
    cancelClose: () => setClosing(null),
    confirmClose: close,
  };
}

export type ViewerTabsState = ReturnType<typeof useViewerTabs>;
