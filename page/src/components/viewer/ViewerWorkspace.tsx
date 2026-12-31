import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Menu,
  MenuDivider,
  MenuGroup,
  MenuGroupHeader,
  MenuItem,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  makeStyles,
  ToolbarButton,
  Tooltip,
} from "@fluentui/react-components";
import {
  AddRegular,
  Cube16Regular,
  DrawShape16Regular,
  OptionsRegular,
} from "@fluentui/react-icons";
import type { Molvis } from "@molcrafts/molvis-stage";
import { Workspace, WorkspaceDocumentActions } from "@molcrafts/ui/workspace";
import {
  Activity,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { ViewerScene, ViewerTabsState } from "@/hooks/useViewerTabs";
import type { TabView, ViewerTab } from "@/lib/viewer-tabs";
import MolvisWrapper, { type MolvisWrapperProps } from "@/MolvisWrapper";
import { SketchDocument } from "./SketchDocument";

const useStyles = makeStyles({
  slot: { position: "relative", height: "100%", width: "100%" },
});

/** Where a 3D tab shows its structure's canvas. */
function CanvasSlot({ host }: { host: HTMLElement }) {
  const styles = useStyles();
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = slot.current;
    element?.append(host);
    return () => {
      if (host.parentElement === element) host.remove();
    };
  }, [host]);
  return <div ref={slot} className={styles.slot} />;
}

/** Render a structure's canvas into its host, once that is on the page. */
function SceneCanvas({
  scene,
  children,
}: {
  scene: ViewerScene;
  children: ReactNode;
}) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (shown) return;
    const observer = new ResizeObserver(() => {
      if (scene.host.isConnected) setShown(true);
    });
    observer.observe(scene.host);
    return () => observer.disconnect();
  }, [scene.host, shown]);
  return createPortal(shown && children, scene.host);
}

/** {@link MolvisWrapper} for one structure, with a stable mount callback. */
export function SceneViewer({
  scene,
  onMount,
  ...wrapper
}: Omit<MolvisWrapperProps, "onMount"> & {
  scene: ViewerScene;
  onMount: (scene: ViewerScene, app: Molvis) => void;
}) {
  // The scene as it was when this engine started; the wrapper restarts the
  // engine when its callback changes.
  const [started] = useState(scene);
  const mount = useCallback(
    (app: Molvis) => onMount(started, app),
    [started, onMount],
  );
  return <MolvisWrapper {...wrapper} onMount={mount} />;
}

/** What one tab shows, chosen from its pane's tab strip, and a new tab. */
function TabCommands({
  tab,
  viewer,
}: {
  tab: ViewerTab;
  viewer: ViewerTabsState;
}) {
  return (
    <WorkspaceDocumentActions>
      <Menu
        checkedValues={{ scene: [tab.scene], view: [tab.view] }}
        onCheckedValueChange={(_, { name, checkedItems: [value] }) => {
          if (name === "scene") viewer.showScene(tab, value);
          else viewer.show(tab, { scene: tab.scene, view: value as TabView });
        }}
      >
        <MenuTrigger disableButtonEnhancement>
          <Tooltip content="Tab contents" relationship="label">
            <ToolbarButton icon={<OptionsRegular />} />
          </Tooltip>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            <MenuGroup>
              <MenuGroupHeader>Structure</MenuGroupHeader>
              {viewer.scenes.map(({ id }) => (
                <MenuItemRadio key={id} name="scene" value={id}>
                  {viewer.titles.get(id)}
                </MenuItemRadio>
              ))}
            </MenuGroup>
            <MenuDivider />
            <MenuGroup>
              <MenuGroupHeader>View</MenuGroupHeader>
              <MenuItemRadio name="view" value="3d">
                3D structure
              </MenuItemRadio>
              <MenuItemRadio name="view" value="2d">
                2D sketch
              </MenuItemRadio>
            </MenuGroup>
            <MenuDivider />
            <MenuItem
              disabled={viewer.isEmpty(tab.scene)}
              onClick={() => void viewer.openCopy(tab.scene)}
            >
              Open a copy in a new tab
            </MenuItem>
          </MenuList>
        </MenuPopover>
      </Menu>
      <Tooltip content="New tab" relationship="label">
        <ToolbarButton icon={<AddRegular />} onClick={viewer.openTab} />
      </Tooltip>
    </WorkspaceDocumentActions>
  );
}

/**
 * The open tabs, each showing the structure and view the user chose for it.
 * `renderCanvas` gives a structure's 3D view; it stays mounted while the
 * structure is on the page, whichever tab shows it.
 */
export function ViewerWorkspace({
  viewer,
  tabStrip,
  renderCanvas,
}: {
  viewer: ViewerTabsState;
  tabStrip: boolean;
  renderCanvas: (scene: ViewerScene) => ReactNode;
}) {
  const { tabs, scenes, titles, closing } = viewer;
  const documents = tabs.tabs.map(({ id, scene, view, leftOf }) => ({
    id,
    title: `${titles.get(scene)}${view === "2d" ? " · 2D" : ""}`,
    icon: view === "2d" ? <DrawShape16Regular /> : <Cube16Regular />,
    dirty: viewer.dirty.has(scene),
    closable: tabs.tabs.length > 1,
    ...(leftOf && {
      opensBeside: { reference: leftOf, side: "left" as const },
    }),
  }));
  const renderDocument = (id: string): ReactNode => {
    const tab = tabs.tabs.find((candidate) => candidate.id === id);
    const scene = scenes.find((candidate) => candidate.id === tab?.scene);
    if (!tab || !scene) return null;
    return (
      <>
        <TabCommands tab={tab} viewer={viewer} />
        {tab.view === "2d" ? (
          <SketchDocument key={scene.id} app={scene.app} />
        ) : (
          <CanvasSlot host={scene.host} />
        )}
      </>
    );
  };
  return (
    <>
      <Workspace
        aria-label="Documents"
        documents={documents}
        renderDocument={renderDocument}
        activeId={tabs.active.id}
        onActiveChange={(id) => id && viewer.activate(id)}
        onCloseRequest={viewer.requestClose}
        tabs={tabStrip}
      />
      {/* After the workspace: a sketch lets go of its engine before the
          engine is destroyed. */}
      {scenes.map((scene) => (
        <SceneCanvas key={scene.id} scene={scene}>
          {renderCanvas(scene)}
        </SceneCanvas>
      ))}
      <Dialog
        modalType="alert"
        open={closing !== null}
        onOpenChange={viewer.cancelClose}
      >
        <DialogSurface>
          <DialogBody>
            <DialogTitle>
              Close {closing && titles.get(closing.scene)}?
            </DialogTitle>
            <DialogContent>
              Its scene has unsaved edits, and closing its last tab removes it
              from the page.
            </DialogContent>
            <DialogActions>
              <Button onClick={viewer.cancelClose}>Cancel</Button>
              <Button
                appearance="primary"
                onClick={() => closing && viewer.confirmClose(closing)}
              >
                Close without saving
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
}

/**
 * A panel for the structure in front. Each structure has its own instance,
 * so inputs and results are there again when its tab comes back.
 */
export function ScenePanels({
  viewer,
  children,
}: {
  viewer: ViewerTabsState;
  children: (scene: ViewerScene) => ReactNode;
}) {
  return viewer.scenes.map((scene) => (
    <Activity
      key={scene.id}
      mode={scene.id === viewer.active ? "visible" : "hidden"}
    >
      {children(scene)}
    </Activity>
  ));
}
