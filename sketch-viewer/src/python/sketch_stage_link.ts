import type { MoleculeData } from "@molcrafts/molvis-sketch";
import type { StageCompanion, StageCompanionSnapshot } from "./stage_companion";

export interface MoleculeEndpoint {
  read(): MoleculeData | Promise<MoleculeData>;
  write(data: MoleculeData): void | Promise<void>;
  subscribe(listener: () => void): () => void;
}

interface DrawingEndpoint extends MoleculeEndpoint {
  read(): MoleculeData;
}

export type LinkSide = "sketch" | "stage";
export type LinkState =
  | { kind: "syncing"; target: LinkSide }
  | { kind: "ready" }
  | { kind: "error"; message: string; source: LinkSide };

/** Serializes chemical edits between two views without echoing their writes. */
export class SketchStageLink {
  private active = false;
  private writing: LinkSide | null = null;
  private pending: LinkSide | null = null;
  private task: Promise<void> | null = null;
  private topology: string | null = null;
  private stageChanged = false;
  private unsubscribe: Array<() => void> = [];

  constructor(
    private readonly sketch: MoleculeEndpoint,
    private readonly stage: MoleculeEndpoint,
    private readonly onState: (state: LinkState) => void,
  ) {}

  start(alreadySynced?: MoleculeData): Promise<void> {
    if (this.active) return this.task ?? Promise.resolve();
    if (alreadySynced)
      this.topology = SketchStageLink.topologyOf(alreadySynced);
    this.unsubscribe = [
      this.sketch.subscribe(() => void this.syncFrom("sketch")),
      this.stage.subscribe(() => void this.syncFrom("stage")),
    ];
    this.active = true;
    return this.syncFrom("sketch");
  }

  /** Also serves as an explicit retry after a failed update. */
  syncFrom(source: LinkSide): Promise<void> {
    if (!this.active) return Promise.resolve();
    // Even a suppressed echo can mean a failed write changed the scene.
    if (source === "stage") this.stageChanged = true;
    if (this.writing === source) return Promise.resolve();
    this.pending = source;
    if (!this.task) {
      this.task = this.flush().finally(() => {
        this.task = null;
        if (this.active && this.pending) void this.syncFrom(this.pending);
      });
    }
    return this.task;
  }

  /** Detach immediately, then return the topology known to be in Stage. */
  async stop(): Promise<string | null> {
    this.active = false;
    this.pending = null;
    for (const unsubscribe of this.unsubscribe) unsubscribe();
    this.unsubscribe = [];
    await this.task;
    return this.stageChanged ? null : this.topology;
  }

  private async flush(): Promise<void> {
    while (this.active && this.pending) {
      const source = this.pending;
      this.pending = null;
      const target = source === "sketch" ? "stage" : "sketch";
      try {
        // A newer Stage edit during this read invalidates the result for capture.
        if (source === "stage") this.stageChanged = false;
        const data = await this[source].read();
        const topology = SketchStageLink.topologyOf(data);
        if (!this.active) {
          // A Stage read merges drawing metadata. After detach it can only
          // confirm the last synchronized topology, never establish a new one.
          if (source === "stage" && topology !== this.topology) {
            this.stageChanged = true;
          }
          return;
        }
        if (topology === this.topology) {
          this.onState({ kind: "ready" });
          continue;
        }
        this.onState({ kind: "syncing", target });
        this.writing = target;
        await this[target].write(data);
        this.topology = topology;
        if (target === "stage") this.stageChanged = false;
        if (!this.active) return;
        this.onState({ kind: "ready" });
      } catch (error) {
        // Once detached we cannot observe a partial scene replacement.
        if (source === "stage" || !this.active) this.stageChanged = true;
        if (this.active) {
          this.onState({
            kind: "error",
            source,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      } finally {
        this.writing = null;
      }
    }
  }

  /** Depiction coordinates and colors do not change molecular connectivity. */
  static topologyOf(data: MoleculeData): string {
    return JSON.stringify({
      atoms: data.atoms.map((atom) => [
        atom.element,
        atom.charge ?? 0,
        atom.hydrogens ?? 0,
        atom.port ?? "",
      ]),
      bonds: data.bonds
        .map(({ i, j, order, stereo = "none" }) => {
          // Only wedges depend on which endpoint comes first.
          const reverse = stereo === "none" && i > j;
          return [reverse ? j : i, reverse ? i : j, order, stereo] as const;
        })
        .sort(([i, j], [k, l]) => i - k || j - l),
    });
  }
}

/** Serializes the editor's Show/Hide actions and owns the closed pane's Frame. */
export class LinkedStage {
  private current: { companion: StageCompanion; link: SketchStageLink } | null =
    null;
  private saved: { state: StageCompanionSnapshot; topology: string } | null =
    null;
  private transition: Promise<void> = Promise.resolve();
  private generation = 0;
  private open = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly sketch: DrawingEndpoint,
    private readonly onState: (state: LinkState) => void,
  ) {}

  get isOpen(): boolean {
    return this.open;
  }

  setOpen(open: boolean): Promise<void> {
    if (this.open === open) return this.transition;
    this.open = open;
    const generation = ++this.generation;
    // Detach a live link immediately, even during its initial conversion.
    const stopping = open ? undefined : this.current?.link.stop();
    this.transition = this.transition
      .then(() => (open ? this.show(generation) : this.hide(stopping)))
      .catch((error: unknown) => {
        if (open && generation === this.generation) {
          this.onState({
            kind: "error",
            source: "sketch",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      });
    return this.transition;
  }

  retry(source: LinkSide): Promise<void> {
    if (this.current) return this.current.link.syncFrom(source);
    void this.setOpen(false);
    return this.setOpen(true);
  }

  async destroy(): Promise<void> {
    await this.setOpen(false);
    this.saved?.state.frame.free();
    this.saved = null;
  }

  private async hide(stopping?: Promise<string | null>): Promise<void> {
    if (!this.current) return;
    const { companion, link } = this.current;
    this.current = null;
    try {
      // The drawing can keep changing during stop and export. Only the link
      // knows which topology reached this renderer.
      const topology = await (stopping ?? link.stop());
      if (topology !== null) {
        this.saved = { topology, state: await companion.capture() };
      }
    } finally {
      companion.destroy();
    }
  }

  private async show(generation: number): Promise<void> {
    if (generation !== this.generation) return;
    const { StageCompanion } = await import("./stage_companion");
    if (generation !== this.generation) return;
    const drawing = this.sketch.read();
    const saved = this.saved;
    this.saved = null;
    const restore =
      saved?.topology === SketchStageLink.topologyOf(drawing)
        ? saved.state
        : null;
    if (!restore) saved?.state.frame.free();

    let companion: StageCompanion | undefined;
    try {
      companion = new StageCompanion(
        this.host,
        () => this.sketch.read(),
        restore,
      );
      await companion.start();
    } catch (error) {
      if (companion) companion.destroy();
      else restore?.frame.free();
      throw error;
    }
    // A queued hide must reclaim a restored frame even if it interrupted start.
    if (generation !== this.generation && !restore) {
      companion.destroy();
      return;
    }
    const link = new SketchStageLink(this.sketch, companion, (state) => {
      if (generation === this.generation) this.onState(state);
    });
    this.current = { companion, link };
    await link.start(restore ? drawing : undefined);
  }
}
