import type {
  StructureOutlineNode,
  StructureOutlinePayload,
} from "../../protocol";
import { sendToWebview } from "./webview";

type Source = Parameters<typeof sendToWebview>[0];

interface OutlinePanel {
  readonly webview: Source;
  readonly active: boolean;
  onDidChangeViewState(listener: () => void): { dispose(): void };
  onDidDispose(listener: () => void): void;
}

export type OutlineTreeItem = Omit<StructureOutlineNode, "children"> & {
  children?: OutlineTreeItem[];
  atomIndices: number[];
  snapshot: number;
};

type Outline = {
  source: Source;
  roots: OutlineTreeItem[];
  snapshot: number;
};

/** One history per sidebar, with the last published or focused tree on top. */
export class OutlineModel {
  private readonly outlines: Outline[] = [];
  private readonly closed = new WeakSet<Source>();
  private revision = 0;

  constructor(private readonly changed: (hasOutline: boolean) => void) {}

  private get current() {
    return this.outlines.at(-1);
  }

  /** Capture the webview while the panel is live, including for disposal. */
  attach(panel: OutlinePanel): (payload: StructureOutlinePayload) => void {
    const { webview } = panel;
    let wasActive = panel.active;
    const focus = panel.onDidChangeViewState(() => {
      // VS Code also fires this event when editor columns are renumbered.
      const { active } = panel;
      const gainedFocus = active && !wasActive;
      wasActive = active;
      if (!gainedFocus || this.current?.source === webview) return;
      const outline = this.outlines.find((entry) => entry.source === webview);
      if (outline) this.replace(webview, outline);
    });
    panel.onDidDispose(() => {
      this.closed.add(webview);
      focus.dispose();
      this.replace(webview);
    });
    return (payload) => this.setOutline(payload, webview);
  }

  setOutline(payload: StructureOutlinePayload | null, source: Source): void {
    if (this.closed.has(source)) return;
    if (!payload?.roots.length) {
      this.replace(source);
      return;
    }
    const snapshot = ++this.revision;
    const roots = payload.roots.map((node) => hydrate(node, snapshot));
    this.replace(source, { source, roots, snapshot });
  }

  private replace(source: Source, next?: Outline): void {
    const previous = this.current;
    const index = this.outlines.findIndex((entry) => entry.source === source);
    if (index >= 0) this.outlines.splice(index, 1);
    if (next) this.outlines.push(next);
    if (previous !== this.current) this.changed(this.current !== undefined);
  }

  getChildren(element?: OutlineTreeItem): OutlineTreeItem[] {
    if (!element) return this.current?.roots ?? [];
    return element.children ?? [];
  }

  select(element: OutlineTreeItem): void {
    const current = this.current;
    // A queued click can outlive a tab or a file replacement. Node IDs repeat.
    if (!current || element.snapshot !== current.snapshot) return;
    if (element.atomRange) {
      void sendToWebview(current.source, {
        type: "selectAtoms",
        range: element.atomRange,
      });
    } else if (element.atomIndices.length) {
      void sendToWebview(current.source, {
        type: "selectAtoms",
        indices: element.atomIndices,
      });
    }
  }
}

function hydrate(
  node: StructureOutlineNode,
  snapshot: number,
): OutlineTreeItem {
  const children = node.children?.map((child) => hydrate(child, snapshot));
  let atomIndices = node.atomIndices ?? [];
  if (atomIndices.length === 0 && children) {
    atomIndices = children.flatMap((c) => c.atomIndices);
  }
  return { ...node, children, atomIndices, snapshot };
}
