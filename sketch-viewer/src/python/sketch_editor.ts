import "@fluentui/web-components/button/define.js";
import "@fluentui/web-components/toggle-button/define.js";
import "@fluentui/web-components/tooltip/define.js";
import type { SketchComposer } from "@molcrafts/molvis-sketch";
import { createNativeErrorBar } from "@molcrafts/ui/native-error";
import editorCss from "./sketch_editor.css?raw";
import {
  type LinkSide,
  type LinkState,
  SketchStageLink,
} from "./sketch_stage_link";
import type { StageCompanion, StageCompanionSnapshot } from "./stage_companion";

/** Standalone editing chrome; Stage is imported only by a manual open action. */
export class SketchEditor {
  private readonly root = document.createElement("section");
  private readonly sketchHost = document.createElement("section");
  private readonly pane = document.createElement("section");
  private readonly stageHost = document.createElement("div");
  private readonly toggle = document.createElement("fluent-toggle-button");
  private readonly closeButton = document.createElement("fluent-button");
  private readonly toggleHint = document.createElement("fluent-tooltip");
  private readonly divider = document.createElement("div");
  private readonly status = document.createElement("p");
  private readonly footer = document.createElement("footer");
  private readonly retry = document.createElement("fluent-button");
  private companion: StageCompanion | null = null;
  private link: SketchStageLink | null = null;
  private open = false;
  private generation = 0;
  private ratio = 66;
  private retrySource: LinkSide = "sketch";
  private transition: Promise<void> = Promise.resolve();
  private linkedReady = false;
  private saved: { state: StageCompanionSnapshot; topology: string } | null =
    null;

  constructor(private readonly composer: SketchComposer) {
    this.root.className = "msk-editor";
    this.root.dataset.open = "false";
    this.root.setAttribute("aria-label", "Molecule editor");
    const style = document.createElement("style");
    style.textContent = editorCss;
    this.root.append(style);
    this.sketchHost.className = "msk-editor__drawing";
    this.sketchHost.setAttribute("aria-label", "2D drawing");
    this.pane.className = "msk-editor__3d";
    this.pane.id = `msk-3d-${crypto.randomUUID()}`;
    this.pane.hidden = true;
    this.pane.setAttribute("aria-label", "3D structure editor");

    const iconCommand = (
      button: HTMLElement,
      hint: HTMLElement,
      url: string,
    ) => {
      button.id = `sketch-command-${crypto.randomUUID()}`;
      button.setAttribute("icon-only", "");
      button.setAttribute("size", "small");
      const icon = document.createElement("span");
      icon.className = "msk-editor__icon";
      icon.setAttribute("aria-hidden", "true");
      icon.style.maskImage = `url("${url}")`;
      button.append(icon);
      hint.popover = "hint";
      hint.setAttribute("anchor", button.id);
    };
    iconCommand(
      this.toggle,
      this.toggleHint,
      new URL(
        "@fluentui/svg-icons/icons/cube_20_regular.svg?inline",
        import.meta.url,
      ).href,
    );
    this.toggle.setAttribute("aria-controls", this.pane.id);
    this.toggle.addEventListener("click", this.onToggle);

    const header = document.createElement("header");
    header.className = "msk-editor__header";
    const title = document.createElement("h2");
    title.textContent = "3D";
    this.closeButton.setAttribute("aria-label", "Close 3D structure");
    const closeHint = document.createElement("fluent-tooltip");
    closeHint.textContent = "Close 3D structure";
    iconCommand(
      this.closeButton,
      closeHint,
      new URL(
        "@fluentui/svg-icons/icons/dismiss_20_regular.svg?inline",
        import.meta.url,
      ).href,
    );
    this.closeButton.addEventListener("click", () => {
      void this.setOpen(false);
      this.toggle.focus();
    });
    header.append(title, this.closeButton, closeHint);
    this.stageHost.className = "msk-editor__stage";
    const footer = this.footer;
    footer.className = "msk-editor__status";
    this.status.setAttribute("role", "status");
    const retryHint = document.createElement("fluent-tooltip");
    retryHint.textContent = "Refresh linked structure";
    this.retry.setAttribute("aria-label", retryHint.textContent);
    iconCommand(
      this.retry,
      retryHint,
      new URL(
        "@fluentui/svg-icons/icons/arrow_clockwise_20_regular.svg?inline",
        import.meta.url,
      ).href,
    );
    header.insertBefore(this.retry, this.closeButton);
    header.append(retryHint);
    this.retry.hidden = true;
    this.retry.addEventListener("click", () => {
      if (this.link) void this.link.syncFrom(this.retrySource);
      else {
        void this.setOpen(false).then(() => this.setOpen(true));
      }
    });
    footer.append(this.status);
    this.pane.append(header, this.stageHost, footer);

    this.divider.className = "msk-editor__divider";
    this.divider.hidden = true;
    this.divider.tabIndex = 0;
    this.divider.setAttribute("role", "separator");
    this.divider.setAttribute("aria-label", "Resize 2D and 3D views");
    this.divider.setAttribute("aria-controls", this.pane.id);
    this.divider.setAttribute("aria-valuemin", "25");
    this.divider.setAttribute("aria-valuemax", "75");
    this.divider.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      this.divider.setPointerCapture(event.pointerId);
    });
    this.divider.addEventListener("pointermove", (event) => {
      if (!this.divider.hasPointerCapture(event.pointerId)) return;
      const rect = this.root.getBoundingClientRect();
      const stacked = this.stacked();
      this.setRatio(
        100 *
          (stacked
            ? (event.clientY - rect.top) / rect.height
            : (event.clientX - rect.left) / rect.width),
      );
    });
    this.divider.addEventListener("pointerup", (event) => {
      if (this.divider.hasPointerCapture(event.pointerId)) {
        this.divider.releasePointerCapture(event.pointerId);
      }
    });
    this.divider.addEventListener("keydown", (event) => {
      const decrease = this.stacked() ? "ArrowUp" : "ArrowLeft";
      const increase = this.stacked() ? "ArrowDown" : "ArrowRight";
      if (![decrease, increase, "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      this.setRatio(
        event.key === "Home"
          ? 25
          : event.key === "End"
            ? 75
            : this.ratio + (event.key === decrease ? -5 : 5),
      );
    });

    this.root.append(this.sketchHost);
    this.refreshToggle();
    this.setRatio(this.ratio);
  }

  mount(container: HTMLElement): void {
    container.append(this.root);
    this.composer.mount(this.sketchHost);
    this.composer.root.append(this.divider, this.pane);
    this.composer.extraSlot.append(this.toggle, this.toggleHint);
    this.resize.observe(this.root);
  }

  async destroy(): Promise<void> {
    this.generation++;
    this.resize.disconnect();
    const closed = this.setOpen(false);
    this.toggleHint.remove();
    this.toggle.remove();
    this.divider.remove();
    this.pane.remove();
    this.root.remove();
    await closed;
    this.saved?.state.frame.free();
    this.saved = null;
  }

  private readonly onToggle = (): void => {
    void this.setOpen(!this.open);
  };
  private readonly resize = new ResizeObserver(() => this.setRatio(this.ratio));
  private stacked(): boolean {
    return this.root.clientWidth <= 720;
  }

  private setRatio(ratio: number): void {
    this.ratio = Math.max(25, Math.min(75, ratio));
    this.root.style.setProperty("--molvis-drawing-width", `${this.ratio}fr`);
    this.root.style.setProperty(
      "--molvis-structure-width",
      `${100 - this.ratio}fr`,
    );
    this.divider.setAttribute("aria-valuenow", String(this.ratio));
    this.divider.setAttribute(
      "aria-orientation",
      this.stacked() ? "horizontal" : "vertical",
    );
  }

  private refreshToggle(): void {
    const label = this.open ? "Hide 3D structure" : "Show 3D structure";
    this.toggleHint.textContent = label;
    this.toggle.setAttribute("aria-label", label);
    this.toggle.toggleAttribute("pressed", this.open);
  }

  private readonly onLinkState = (state: LinkState): void => {
    if (!this.open) return;
    this.linkedReady = state.kind === "ready";
    const failed = state.kind === "error";
    this.footer.replaceChildren(this.status);
    this.retry.hidden = !failed;
    this.footer.hidden = state.kind === "ready";
    this.stageHost.style.pointerEvents =
      state.kind === "syncing" && state.target === "stage" ? "none" : "";
    if (state.kind === "error") {
      this.retrySource = state.source;
      this.footer.replaceChildren(
        createNativeErrorBar({
          sentence:
            state.source === "sketch"
              ? "Could not update the 3D structure."
              : "Could not update the 2D drawing.",
          detail: state.message,
          explanation:
            state.source === "sketch"
              ? "Your 2D drawing is preserved."
              : undefined,
        }),
      );
    } else if (state.kind === "syncing") {
      this.status.textContent = `Updating ${state.target === "stage" ? "3D" : "2D"}…`;
    } else {
      this.status.textContent = "";
    }
  };

  private setOpen(open: boolean): Promise<void> {
    if (this.open === open) return this.transition;
    this.open = open;
    const generation = ++this.generation;
    this.root.dataset.open = String(open);
    this.pane.hidden = !open;
    this.divider.hidden = !open;
    this.refreshToggle();
    this.transition = this.transition
      .then(async () => {
        if (!open) {
          const companion = this.companion;
          const link = this.link;
          this.companion = null;
          this.link = null;
          await link?.stop();
          if (companion) {
            try {
              if (this.linkedReady) {
                const state = await companion.capture();
                const previous = this.saved;
                this.saved = {
                  state,
                  topology: SketchStageLink.topologyOf(
                    this.composer.board.getMoleculeData(),
                  ),
                };
                previous?.state.frame.free();
              }
            } finally {
              companion.destroy();
            }
          }
          return;
        }
        if (!this.open || generation !== this.generation) return;
        this.onLinkState({ kind: "syncing", target: "stage" });
        this.status.textContent = "Opening 3D structure…";
        this.retry.hidden = true;
        this.linkedReady = false;
        let companion: StageCompanion | null = null;
        let saved: StageCompanionSnapshot | null = null;
        try {
          const { StageCompanion } = await import("./stage_companion");
          if (!this.open || generation !== this.generation) return;
          const drawing = this.composer.board.getMoleculeData();
          if (this.saved?.topology === SketchStageLink.topologyOf(drawing)) {
            saved = this.saved.state;
          } else {
            this.saved?.state.frame.free();
          }
          this.saved = null;
          companion = new StageCompanion(
            this.stageHost,
            () => this.composer.board.getMoleculeData(),
            saved,
          );
          await companion.start();
          if (!this.open || generation !== this.generation) {
            companion.destroy();
            return;
          }
          this.companion = companion;
          this.link = new SketchStageLink(
            {
              read: () => this.composer.board.getMoleculeData(),
              write: (data) => {
                this.composer.board.updateMoleculeData(data);
                this.composer.board.fitToView();
              },
              subscribe: (listener) => this.composer.board.subscribe(listener),
            },
            companion,
            (state) => {
              if (generation === this.generation) this.onLinkState(state);
            },
          );
          await this.link.start(saved ? drawing : undefined);
        } catch (error) {
          if (!companion) saved?.frame.free();
          if (this.companion !== companion) companion?.destroy();
          if (this.open && generation === this.generation) {
            this.onLinkState({
              kind: "error",
              source: "sketch",
              message: error instanceof Error ? error.message : String(error),
            });
          }
        }
      })
      .catch((error: unknown) => {
        if (this.open && generation === this.generation) {
          this.onLinkState({
            kind: "error",
            source: "sketch",
            message: error instanceof Error ? error.message : String(error),
          });
        }
      });
    return this.transition;
  }
}
