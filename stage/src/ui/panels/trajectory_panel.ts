import type { Slider } from "@fluentui/web-components/slider/class.js";
import { StageElement } from "../element_base";

export class MolvisTrajectoryPanel extends StageElement {
  static get observedAttributes() {
    return ["length", "current", "playing", "scanning"];
  }

  private static readonly WIDTH_RATIO = 0.62;
  /** Fraction of viewport height from the bottom edge. */
  private static readonly BOTTOM_RATIO = 0.05;
  private static readonly MIN_WIDTH = 280;
  private static readonly MAX_WIDTH = 980;
  /** Floor keeps the capsule clear of the bottom-left hover info readout
   *  (`.molvis-info-panel`, bottom 12px + one monospace line ≈ 40px) on
   *  narrow hosts like the VS Code webview, where the centered capsule
   *  reaches into the readout's column. */
  private static readonly MIN_BOTTOM = 44;
  private static readonly MAX_BOTTOM = 64;

  private shadow: ShadowRoot;
  private slider: Slider;
  private currentLabel: HTMLSpanElement;
  private totalLabel: HTMLSpanElement;
  private playBtn: HTMLElement;

  /** rAF handle coalescing slider changes into one `seek`
   *  per animation frame; null when no emit is queued. */
  private seekRaf: number | null = null;
  /** Latest slider value awaiting emission on the next animation frame. */
  private pendingSeek: number | null = null;

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: "open" });
    this.shadow.innerHTML = `
            <style>
              :host {
                position: absolute;
                display: flex;
                align-items: center;
                gap: var(--spacingHorizontalS);
                left: 50%;
                transform: translateX(-50%);
                bottom: var(--molvis-trajectory-bottom);
                width: var(--molvis-trajectory-width);
                max-width: 100%;
                box-sizing: border-box;
                padding: var(--spacingVerticalXS) var(--spacingHorizontalS);
                pointer-events: auto;
                background: var(--colorNeutralBackground1);
                color: var(--colorNeutralForeground1);
                border-radius: var(--borderRadiusMedium);
              }
              fluent-slider {
                flex: 1;
                min-width: 0;
              }
              .icon {
                display: block;
                width: 20px;
                height: 20px;
                box-sizing: border-box;
                border: 10px solid currentColor;
                mask-size: contain;
              }
              #previousIcon {
                mask-image: url("${new URL("@fluentui/svg-icons/icons/previous_20_regular.svg?inline", import.meta.url).href}");
              }
              #playIcon {
                mask-image: url("${new URL("@fluentui/svg-icons/icons/play_20_regular.svg?inline", import.meta.url).href}");
              }
              #pauseIcon {
                mask-image: url("${new URL("@fluentui/svg-icons/icons/pause_20_regular.svg?inline", import.meta.url).href}");
              }
              #nextIcon {
                mask-image: url("${new URL("@fluentui/svg-icons/icons/next_20_regular.svg?inline", import.meta.url).href}");
              }
            </style>
            <fluent-button size="small" icon-only id="prevBtn" aria-label="Previous frame"><span class="icon" id="previousIcon"></span></fluent-button>
            <fluent-button size="small" icon-only id="playBtn" aria-label="Play trajectory"><span class="icon" id="playIcon"></span><span class="icon" id="pauseIcon" style="display:none"></span></fluent-button>
            <fluent-button size="small" icon-only id="nextBtn" aria-label="Next frame"><span class="icon" id="nextIcon"></span></fluent-button>
            <fluent-slider aria-label="Trajectory frame" id="slider" min="0" max="1" value="0"></fluent-slider>
            <!-- Counter -->
            <div class="frame-info">
                <span id="current">0</span> / <span id="total">0</span>
            </div>
        `;

    this.slider = this.shadow.getElementById("slider") as Slider;
    this.currentLabel = this.shadow.getElementById(
      "current",
    ) as HTMLSpanElement;
    this.totalLabel = this.shadow.getElementById("total") as HTMLSpanElement;
    this.playBtn = this.shadow.getElementById("playBtn") as HTMLElement;

    this.bindEvents();
  }

  connectedCallback(): void {
    this.updateLayoutFromHost();
  }

  disconnectedCallback(): void {
    if (this.seekRaf !== null) {
      cancelAnimationFrame(this.seekRaf);
      this.seekRaf = null;
    }
    this.pendingSeek = null;
  }

  private bindEvents() {
    // Fluent emits change for both user and programmatic assignments.
    // Only a new frame requests a seek; coalesce drags at display cadence.
    this.slider.addEventListener("change", () => {
      this.pendingSeek = Number(this.slider.value);
      if (this.seekRaf !== null) return;
      this.seekRaf = requestAnimationFrame(() => {
        this.seekRaf = null;
        const index = this.pendingSeek;
        this.pendingSeek = null;
        if (index !== null && index !== this.current) {
          this.dispatchEvent(new CustomEvent("seek", { detail: index }));
        }
      });
    });

    this.shadow.getElementById("prevBtn")?.addEventListener("click", () => {
      this.dispatchEvent(new CustomEvent("prev"));
    });

    this.shadow.getElementById("nextBtn")?.addEventListener("click", () => {
      this.dispatchEvent(new CustomEvent("next"));
    });

    this.playBtn.addEventListener("click", () => {
      const isPlaying = this.hasAttribute("playing");
      this.dispatchEvent(new CustomEvent(isPlaying ? "pause" : "play"));
    });

    // Stop propagation to prevent canvas interaction
    const stopPropagation = (e: Event) => {
      e.stopPropagation();
      e.stopImmediatePropagation();
    };
    const events = [
      "pointerdown",
      "pointermove",
      "pointerup",
      "mousedown",
      "mousemove",
      "mouseup",
      "touchstart",
      "touchmove",
      "touchend",
      "click",
      "contextmenu",
      "wheel",
    ];
    for (const evt of events) {
      this.addEventListener(evt, stopPropagation);
    }
  }

  attributeChangedCallback(name: string, _oldValue: string, newValue: string) {
    if (name === "length" || name === "scanning") {
      this.syncReadout();
    } else if (name === "current") {
      this.slider.value = newValue;
      this.syncCurrentLabel();
    } else if (name === "playing") {
      const isPlaying = newValue !== null;
      const playIcon = this.shadow.getElementById("playIcon") as HTMLElement;
      const pauseIcon = this.shadow.getElementById("pauseIcon") as HTMLElement;

      this.playBtn.setAttribute(
        "aria-label",
        isPlaying ? "Pause trajectory" : "Play trajectory",
      );
      if (isPlaying) {
        playIcon.style.display = "none";
        pauseIcon.style.display = "block";
      } else {
        playIcon.style.display = "block";
        pauseIcon.style.display = "none";
      }
    }
  }

  get length(): number {
    return Number.parseInt(this.getAttribute("length") || "0", 10);
  }

  set length(val: number) {
    this.setAttribute("length", val.toString());
  }

  get current(): number {
    return Number.parseInt(this.getAttribute("current") || "0", 10);
  }

  set current(val: number) {
    this.setAttribute("current", val.toString());
  }

  get scanning(): boolean {
    return this.hasAttribute("scanning");
  }

  set scanning(val: boolean) {
    if (val) this.setAttribute("scanning", "");
    else this.removeAttribute("scanning");
  }

  get playing(): boolean {
    return this.hasAttribute("playing");
  }

  set playing(val: boolean) {
    if (val) {
      this.setAttribute("playing", "");
    } else {
      this.removeAttribute("playing");
    }
  }

  public setViewportSize(width: number, height: number): void {
    const safeWidth = Number.isFinite(width) ? Math.max(0, width) : 0;
    const safeHeight = Number.isFinite(height) ? Math.max(0, height) : 0;

    const panelWidth = Math.min(
      MolvisTrajectoryPanel.MAX_WIDTH,
      Math.max(
        MolvisTrajectoryPanel.MIN_WIDTH,
        Math.round(safeWidth * MolvisTrajectoryPanel.WIDTH_RATIO),
      ),
    );
    const panelBottom = Math.min(
      MolvisTrajectoryPanel.MAX_BOTTOM,
      Math.max(
        MolvisTrajectoryPanel.MIN_BOTTOM,
        Math.round(safeHeight * MolvisTrajectoryPanel.BOTTOM_RATIO),
      ),
    );

    this.style.setProperty("--molvis-trajectory-width", `${panelWidth}px`);
    this.style.setProperty("--molvis-trajectory-bottom", `${panelBottom}px`);
  }

  private syncReadout(): void {
    const len = this.length;
    const scanning = this.scanning;
    this.slider.max = String(Math.max(1, len - 1));
    this.slider.disabled = len < 2;
    this.totalLabel.textContent = scanning ? `${len}…` : String(len);
    this.syncCurrentLabel();
    // Scanning (unknown N, including 0/1 indexed frames) must show the
    // indicator. Do not rely on the `hidden` content attribute alone:
    // Chromium's UA `[hidden] { display: none !important }` fights
    // `:host { display: flex }`.
    const show = scanning || len > 1;
    this.toggleAttribute("hidden", !show);
    this.style.display = show ? "flex" : "none";
  }

  private syncCurrentLabel(): void {
    const len = this.length;
    const idx = this.current;
    this.currentLabel.textContent = String(len === 0 ? 0 : idx + 1);
  }

  private updateLayoutFromHost(): void {
    const host = this.parentElement as HTMLElement | null;
    if (!host) return;
    const rect = host.getBoundingClientRect();
    this.setViewportSize(rect.width, rect.height);
  }
}
