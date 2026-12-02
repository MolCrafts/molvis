import { createNativeErrorBar } from "@molcrafts/ui/native-error";
import type { GUIComponent } from "../types";

/** One `status-message` beat, as the app emits it. */
export interface StatusBeat {
  text: string;
  type: "info" | "error" | "success" | "warning";
  /** 0-100 while a run is in flight; absent for a terminal message. */
  progress?: number;
  detail?: string;
}

/** How long a terminal (non-progress) message stays on screen. */
const AUTO_HIDE_MS = 4000;

/** Stage operation status, above the canvas between the view and mode controls. */
export class StatusPanel implements GUIComponent {
  public element: HTMLElement;
  private label: HTMLElement;
  private bar: HTMLElement;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.element = document.createElement("div");
    this.element.hidden = true;
    this.element.className = "molvis-panel molvis-status-panel";

    this.label = document.createElement("div");
    this.label.className = "molvis-status-panel__label";
    this.element.appendChild(this.label);

    this.element.setAttribute("role", "status");
    this.bar = document.createElement("fluent-progress-bar");
    this.bar.setAttribute("max", "100");
    this.bar.setAttribute("aria-label", "Operation progress");
    this.bar.hidden = true;
    this.element.append(this.bar);
  }

  public mount(container: HTMLElement): void {
    container.appendChild(this.element);
  }

  public unmount(): void {
    if (this.hideTimer !== null) clearTimeout(this.hideTimer);
    this.hideTimer = null;
    this.element.remove();
  }

  /**
   * Show one status beat.
   *
   * A beat carrying `progress` is a run in flight: it stays until the next
   * beat. Successful terminal messages auto-hide. Failures stay available for
   * inspection until dismissed or replaced.
   */
  public update(beat: StatusBeat): void {
    const { text, type, progress } = beat;
    const line = text.trim();
    if (!line) {
      this.hide();
      return;
    }
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }

    if (type === "error") {
      this.label.replaceChildren(
        createNativeErrorBar({
          sentence: beat.detail ? line : "The stage operation failed.",
          detail: beat.detail ?? line,
          dismiss: () => this.hide(),
        }),
      );
    } else {
      this.label.textContent = line;
    }
    this.element.dataset.type = type;

    const hasProgress = progress !== undefined && Number.isFinite(progress);
    this.bar.hidden = !hasProgress;
    if (hasProgress) {
      const clamped = Math.max(0, Math.min(100, progress as number));
      this.bar.setAttribute("value", String(clamped));
    }
    this.show();

    if (!hasProgress && type !== "error") {
      this.hideTimer = setTimeout(() => this.hide(), AUTO_HIDE_MS);
    }
  }

  public show(): void {
    this.element.hidden = false;
  }

  public hide(): void {
    this.element.hidden = true;
  }
}
