import type { Dialog } from "@fluentui/web-components/dialog/class.js";
import type { TextInput } from "@fluentui/web-components/text-input/class.js";
import type { TextArea } from "@fluentui/web-components/textarea/class.js";
import type { ToggleButton } from "@fluentui/web-components/toggle-button/class.js";
import {
  defineMolvisElementPicker,
  type MolvisElementPickerElement,
} from "@molcrafts/molvis-core/element-picker";
import { productMark } from "@molcrafts/molvis-core/native-chrome";
import { observeNativeTheme } from "@molcrafts/molvis-core/native-theme";
import { getModifierName, isCtrlOrMeta } from "@molcrafts/molvis-core/platform";
import { saveBlob } from "@molcrafts/molvis-core/save-file";
import { themes } from "@molcrafts/molvis-core/theme";
import { createNativeErrorBar } from "@molcrafts/ui/native-error";
import {
  type AnnotationCorner,
  annotationLabel,
  annotationText,
  type BracketVariant,
  DEFAULT_ANNOTATION_FILL,
  DEFAULT_ANNOTATION_RADIUS,
  DEFAULT_ANNOTATION_STROKE,
  DEFAULT_BRACKET_LABEL,
  DEFAULT_TEXT_ANNOTATION,
  type SketchAnnotation,
  withAnnotationLabel,
} from "../annotations";
import { DEFAULT_BOND_SCREEN_PX } from "../board/coords";
import {
  SketchBoard,
  type SketchBoardOptions,
  type SketchTool,
} from "../board/sketch_board";
import {
  DEFAULT_THEME,
  type SketchRenderTheme,
} from "../board/sketch_renderer";
import { fragmentPreviewSvg } from "../geometry/fragment_preview";
import {
  DEFAULT_FRAGMENT_ID,
  listFragmentCategories,
} from "../geometry/fragment_templates";
import { DEFAULT_BOND_LENGTH } from "../geometry/snap";
import { depictionInk } from "../style/depiction-tokens";
import { canvasTheme } from "../style/tokens";
import {
  anchorSketchPopup,
  createSketchCommandMenu,
  sketchCommandHint,
} from "./command_menu";
import { BRACKET_CHOICES, renderFigureProperties } from "./figure_properties";
import { showSketchExport } from "./image_export_dialog";
import { openSketchFile } from "./open_sketch_file";
import { SELECTION_COMMANDS } from "./selection_commands";
import { showSmilesDialog, sketchDialog } from "./sketch_dialog";
import { smilesCommands } from "./smiles_commands";
import { composerStyles } from "./styles";
import { toolIcon } from "./tool_icons";
import {
  activateSketchTextArea,
  sketchColorChoice,
  sketchValue,
} from "./value_field";

/** `edit` is the editor; `readonly` is a preview that cannot change the molecule. */
export type SketchMode = "readonly" | "edit";

export interface SketchComposerOptions {
  /**
   * When `true` (default), mount icon toolbars around the canvas — same role as
   * stage's `gui` flag. When `false`, only the canvas fills the container
   * (host supplies its own chrome, or headless/embed use).
   */
  gui?: boolean;
  /**
   * Required, so a host always says which it means. `edit` is the editor:
   * common rail, chem tools, drawing. `readonly` is a preview: the MolCrafts
   * preview header (reset view, zoom, fullscreen, PNG / SVG export), no chem
   * tools, and a board that pans and zooms but does not draw.
   */
  mode: SketchMode;
  board?: SketchBoardOptions;
  theme?: Partial<SketchRenderTheme>;
  /** Host-specific file sink. Browser download is used when omitted. */
  onExportFile?: (blob: Blob, filename: string) => void | Promise<void>;
}

/** Quick picks in the atom-tool assoc rail (full table stays on the picker). */
const COMMON_ELEMENTS = [
  "C",
  "H",
  "N",
  "O",
  "S",
  "P",
  "F",
  "Cl",
  "Br",
  "I",
  "*",
] as const;

const CHEM_TOOLS: Array<{
  id: Exclude<SketchTool, "annotation">;
  label: string;
}> = [
  { id: "select", label: "Select" },
  { id: "pan", label: "Pan" },
  { id: "bond", label: "Bond" },
  { id: "chain", label: "Chain" },
  { id: "ring", label: "Ring" },
  { id: "atom", label: "Atom" },
  { id: "charge", label: "Charge" },
  { id: "stereo", label: "Stereo" },
  { id: "erase", label: "Erase" },
];

const FIGURE_TOOLS = [
  {
    kind: "text",
    name: "Text",
    preset: DEFAULT_TEXT_ANNOTATION,
  },
  {
    kind: "rectangle",
    name: "Rectangle",
    preset: {
      kind: "rectangle",
      x: 0,
      y: 0,
      width: 4 * DEFAULT_BOND_LENGTH,
      height: 2.5 * DEFAULT_BOND_LENGTH,
    },
  },
  {
    kind: "ellipse",
    name: "Circle or ellipse",
    preset: {
      kind: "ellipse",
      x: 0,
      y: 0,
      width: 1.4 * DEFAULT_BOND_LENGTH,
      height: 1.4 * DEFAULT_BOND_LENGTH,
    },
  },
  {
    kind: "bracket",
    name: "Repeat brackets",
    preset: {
      kind: "bracket",
      x: 0,
      y: 0,
      width: 2.5 * DEFAULT_BOND_LENGTH,
      height: 1.6 * DEFAULT_BOND_LENGTH,
      variant: "square",
    },
  },
] as const satisfies ReadonlyArray<{
  kind: SketchAnnotation["kind"];
  name: string;
  preset: SketchAnnotation;
}>;

const FIGURE_SHORTCUTS: Partial<Record<SketchAnnotation["kind"], string>> = {
  rectangle: "r",
  ellipse: "o",
  text: "t",
};

const FIGURE_VARIANTS = {
  rectangle: [
    { id: "sharp", name: "Rectangle" },
    { id: "rounded", name: "Rounded rectangle" },
  ],
  ellipse: [
    { id: "ellipse", name: "Ellipse" },
    { id: "circle", name: "Circle" },
  ],
  bracket: BRACKET_CHOICES,
} as const;

const CORNER_NAMES: Record<AnnotationCorner, string> = {
  topLeft: "top-left",
  topRight: "top-right",
  bottomRight: "bottom-right",
  bottomLeft: "bottom-left",
};

/**
 * Host shell for {@link SketchBoard}: optional icon-only tool rails (top common,
 * left chem, bottom context) controlled by the `gui` flag — analogous to
 * stage's `gui` / semi-headless path.
 *
 * Hosts that need product-only actions (e.g. pop-out, generate-3D) inject into
 * {@link extraSlot}.
 */
export class SketchComposer {
  readonly board: SketchBoard;
  /** Root element with class `molvis-sketch-composer`. */
  readonly root: HTMLElement;
  /**
   * Common-rail slot for host-only actions (React portals, generate-3D, …).
   * Empty when `gui: false`.
   */
  readonly extraSlot: HTMLElement;

  private readonly gui: boolean;
  private readonly figureButtons = new Map<
    SketchAnnotation["kind"],
    ToggleButton
  >();
  private readonly properties = document.createElement("aside");
  private propertiesOpen = false;
  private editingProperties = false;
  private propertiesToggle?: ToggleButton;
  private zoomLevel?: HTMLElement;
  private figureLockHint?: HTMLElement;
  private figureLock?: ToggleButton;
  private bracketCorner: AnnotationCorner = "bottomRight";
  private inlineTextEditor: TextInput | TextArea | null = null;
  private figureKind: SketchAnnotation["kind"] = "text";
  private readonly figurePresets = new Map<
    SketchAnnotation["kind"],
    SketchAnnotation
  >(FIGURE_TOOLS.map(({ kind, preset }) => [kind, preset]));
  private circleTool = false;
  private renderedFigure?: string;
  private readonly readonlyMode: boolean;
  /**
   * Read-only only: the empty row above the board where a host mounts the
   * MolCrafts preview header (`@molcrafts/ui/preview`). `null` otherwise.
   */
  readonly previewSlot: HTMLElement | null = null;
  private readonly onExportFile?: SketchComposerOptions["onExportFile"];
  /** The caller may override individual canvas paints. */
  private readonly explicitTheme: Partial<SketchRenderTheme>;
  private canvas: HTMLCanvasElement;
  private stage: HTMLElement;
  readonly commonBar: HTMLElement | null = null;
  private chemBar: HTMLElement | null = null;
  private assocBar: HTMLElement | null = null;
  private container: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private unsubscribe: (() => void) | null = null;
  private releaseTheme?: () => void;
  private readonly toolButtons = new Map<SketchTool, ToggleButton>();
  private readonly commands: [string, HTMLElement][] = [];
  private readonly optionUpdates: Array<() => void> = [];
  private renderedTool?: SketchTool;

  constructor(options: SketchComposerOptions) {
    this.gui = options.gui !== false;
    if (options.mode !== "readonly" && options.mode !== "edit") {
      throw new Error(
        `SketchComposer mode must be "readonly" or "edit", got ${JSON.stringify(options.mode)}`,
      );
    }
    this.readonlyMode = options.mode === "readonly";
    this.onExportFile = options.onExportFile;
    this.explicitTheme = options.theme ?? {};
    this.board = new SketchBoard({
      ...options.board,
      onPlaceText:
        this.gui && !this.readonlyMode
          ? (item) =>
              this.editAnnotationText({
                ...item,
                label: { ...item.label, text: "" },
              })
          : options.board?.onPlaceText,
      onPaint: () => {
        if (this.zoomLevel)
          this.zoomLevel.textContent = `${Math.round(
            (this.board.viewport.getBondPx() / DEFAULT_BOND_SCREEN_PX) * 100,
          )}%`;
        options.board?.onPaint?.();
      },
    });

    this.board.setTheme({
      ...DEFAULT_THEME,
      ...this.explicitTheme,
    });
    this.board.setRingTemplate(6, "benzene");
    this.board.setFragmentTemplate(DEFAULT_FRAGMENT_ID);
    this.board.setTool("select");

    if (this.gui) {
      defineMolvisElementPicker();
    }

    this.root = document.createElement("section");
    const style = document.createElement("style");
    style.textContent = composerStyles;
    this.root.append(style);
    this.root.className = "molvis-sketch-composer";
    this.root.setAttribute("aria-label", "Molecule sketch composer");
    this.root.dataset.gui = this.gui ? "true" : "false";
    this.root.dataset.readonly = this.readonlyMode ? "true" : "false";

    this.extraSlot = document.createElement("div");
    this.extraSlot.className = "molvis-sketch-composer__host-commands";

    this.stage = document.createElement("div");
    this.stage.className = "molvis-sketch-composer__stage";

    this.canvas = document.createElement("canvas");
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute("aria-label", "2D molecule sketch");
    this.stage.appendChild(this.canvas);

    const showEditor = this.gui && !this.readonlyMode;
    if (showEditor) {
      this.commonBar = document.createElement("div");
      this.commonBar.className = "molvis-sketch-composer__common";
      this.commonBar.setAttribute("role", "toolbar");
      this.commonBar.setAttribute("aria-label", "Edit");

      this.chemBar = document.createElement("div");
      this.chemBar.className = "molvis-sketch-composer__chem";
      this.chemBar.setAttribute("role", "toolbar");
      this.chemBar.setAttribute("aria-label", "Drawing tools");
      this.chemBar.setAttribute("aria-orientation", "vertical");

      this.assocBar = document.createElement("div");
      this.assocBar.className = "molvis-sketch-composer__assoc";
      this.assocBar.setAttribute("role", "toolbar");
      this.assocBar.setAttribute("aria-label", "Tool options");
    }
    if (showEditor && this.commonBar && this.chemBar && this.assocBar) {
      this.properties.className = "molvis-sketch-properties";
      this.properties.hidden = true;
      this.commonBar.append(this.extraSlot);
      this.root.append(
        this.commonBar,
        this.assocBar,
        this.chemBar,
        this.stage,
        this.properties,
      );
      this.canvas.addEventListener("dblclick", (event) => {
        if (event.button !== 0 || this.board.getTool() !== "select") return;
        const rect = this.canvas.getBoundingClientRect();
        const point = this.board.viewport.screenToDoc(
          event.clientX - rect.left,
          event.clientY - rect.top,
        );
        const hit = this.board.hitAt(point);
        const selection = this.board.getSelectedAnnotation();
        if (hit.kind === "atom") {
          this.editAtomText(hit.index);
        } else if (
          hit.kind === "annotation" &&
          selection?.index === hit.index
        ) {
          this.editAnnotationText(selection.item, selection.index);
        } else if (hit.kind === "none") {
          const preset = this.figurePresets.get("text");
          if (preset?.kind === "text")
            this.editAnnotationText({
              ...preset,
              ...point,
              label: { ...preset.label, text: "" },
            });
        }
      });
      this.canvas.addEventListener("wheel", () =>
        this.inlineTextEditor?.blur(),
      );
      this.canvas.addEventListener("keydown", (event) =>
        this.handleFigureShortcut(event),
      );
    } else if (this.gui) {
      // Read-only: a slot for the shared preview header, not a hand-built rail.
      const header = document.createElement("div");
      this.root.append(header, this.stage);
      this.previewSlot = header;
    } else {
      this.root.appendChild(this.stage);
    }
  }

  /**
   * Mount into a host container (fills it).
   * Re-parenting to a new host (e.g. pop-out) keeps the board and chrome
   * instance — including portal targets — without a full teardown.
   */
  mount(container: HTMLElement): void {
    if (this.container === container) return;
    this.releaseTheme?.();
    this.resizeObserver?.disconnect();
    const mounted = this.container !== null;
    this.container = container;
    container.appendChild(this.root);
    if (!mounted) {
      this.board.mount(this.canvas);
      if (this.readonlyMode) this.board.setReadonly(true);
      if (this.chemBar) {
        void import("./elements").then(() => {
          if (!this.container || this.toolButtons.size) return;
          this.buildTools();
          this.syncUi();
        });
        this.unsubscribe = this.board.subscribe(() => this.syncUi());
      }
    }
    this.observeStageSize();
    let first = !mounted;
    this.releaseTheme = observeNativeTheme(this.root, (theme) => {
      this.board.setTheme({ ...canvasTheme(theme), ...this.explicitTheme });
      if (first) this.board.setCustomColor(themes[theme].colorBrandForeground1);
      first = false;
    });
  }

  unmount(): void {
    this.closeInlineTextEditor();
    this.unsubscribe?.();
    this.releaseTheme?.();
    this.resizeObserver?.disconnect();
    this.board.unmount();
    this.root.remove();
    this.container = null;
  }

  private observeStageSize(): void {
    const resize = () => {
      const { width, height } = this.stage.getBoundingClientRect();
      if (width < 1 || height < 1) return;
      this.board.resize(width, height);
    };
    resize();
    if (typeof ResizeObserver !== "undefined") {
      this.resizeObserver = new ResizeObserver(resize);
      this.resizeObserver.observe(this.stage);
    }
  }

  setDisabled(disabled: boolean): void {
    this.board.setDisabled(disabled);
    if (disabled) {
      this.closeInlineTextEditor();
      this.root.querySelector<Dialog>("fluent-dialog")?.hide();
    }
    if (this.chemBar) this.chemBar.inert = disabled;
    this.syncUi();
  }

  private buildTools(): void {
    const wide = document.createElement("div");
    wide.className = "molvis-sketch-composer__actions";
    type Icon = Parameters<typeof toolIcon>[0];
    const more = createSketchCommandMenu("More sketch commands", "more");
    more.menu.className = "molvis-sketch-more";
    const addCommand = (
      parent: HTMLElement,
      label: string,
      action: () => void,
      icon?: Icon,
      shortcut?: string,
    ) => {
      const inline = icon !== undefined;
      const control = document.createElement(
        inline ? "fluent-button" : "fluent-menu-item",
      );
      parent.append(control);
      if (icon) {
        control.append(toolIcon(icon));
        control.setAttribute("icon-only", "");
        parent.append(sketchCommandHint(control, label, shortcut));
        control.setAttribute("size", "small");
        if (label === "Clear") control.setAttribute("appearance", "subtle");
      } else {
        control.textContent = label;
      }
      control.addEventListener(inline ? "click" : "change", action);
      this.commands.push([label, control]);
    };
    addCommand(more.list, "Clean up structure", () =>
      this.board.cleanUpStructure(),
    );
    const smiles = smilesCommands(
      this.board,
      (options) => {
        if (this.container && !this.board.getState().disabled)
          showSmilesDialog(this.root, options);
      },
      navigator.clipboard,
    );
    for (const [label, run] of Object.entries(smiles))
      addCommand(more.list, label, run);
    for (const [label, run] of Object.entries(SELECTION_COMMANDS)) {
      addCommand(more.list, label, () => run(this.board, this.root));
    }
    for (const [label, icon, shortcut, run] of [
      ["Undo", "undo", `${getModifierName()}+Z`, () => this.board.undo()],
      ["Redo", "redo", `${getModifierName()}+Shift+Z`, () => this.board.redo()],
      [
        "Clear",
        "clear",
        undefined,
        () => {
          const { dialog, action } = sketchDialog(
            this.root,
            "Clear the drawing?",
          );
          dialog.setAttribute("type", "alert");
          action(
            "Clear drawing",
            () => {
              this.board.clear();
              dialog.hide();
            },
            true,
          );
          dialog.show();
        },
      ],
    ] as const) {
      if (label === "Clear") addCommand(more.list, label, run);
      else addCommand(wide, label, run, icon, shortcut);
    }
    const files = document.createElement("div");
    files.className = "molvis-sketch-composer__actions";
    for (const [label, icon, run] of [
      ["Open Sketch document…", "files", () => this.openSketchDocument()],
      ["Save Sketch document", "save", () => this.saveSketchDocument()],
      ["Export image…", "export", () => this.openImageExport()],
    ] as const)
      addCommand(files, label, run, icon);
    const divider = document.createElement("fluent-divider");
    divider.setAttribute("orientation", "vertical");
    this.commonBar?.prepend(productMark("MolVis Sketch"), files, divider, wide);
    const properties = document.createElement(
      "fluent-toggle-button",
    ) as ToggleButton;
    properties.append(toolIcon("properties"));
    properties.setAttribute("icon-only", "");
    properties.setAttribute("size", "small");
    properties.addEventListener("click", () => {
      this.propertiesOpen = !this.propertiesOpen;
      this.rebuildOptions(this.board.getTool());
    });
    this.propertiesToggle = properties;
    this.commonBar?.append(
      properties,
      sketchCommandHint(properties, "Figure properties"),
      more.menu,
      more.hint,
    );
    const toolGroup = (name: string) => {
      const row = document.createElement("div");
      row.className = "molvis-sketch-tool-group";
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", name);
      this.chemBar?.append(row);
      return row;
    };
    const view = toolGroup("View");
    const molecule = toolGroup("Molecule");
    const group = toolGroup("Figure");
    for (const { id, label } of CHEM_TOOLS) {
      const button = document.createElement(
        "fluent-toggle-button",
      ) as ToggleButton;
      button.toggleAttribute("icon-only", true);
      button.append(toolIcon(id));

      const shortcut =
        id === "atom"
          ? "A"
          : id === "select"
            ? "V"
            : id === "pan"
              ? "H"
              : id === "erase"
                ? "E"
                : undefined;
      const tooltip = sketchCommandHint(button, label, shortcut);
      this.toolButtons.set(id, button);
      const section = id === "select" || id === "pan" ? view : molecule;
      section.append(button, tooltip);
      const activate = () => {
        this.board.setTool(id);
        if (id === "ring") this.board.setRingTemplate(6, "benzene");
        if (id === "charge") this.board.setChargeDelta(1);
        if (id === "stereo") this.board.setStereoMode("up");
        this.syncUi();
      };
      button.addEventListener("click", activate);
      if (id === "ring" || id === "bond") {
        const list = this.variantList(
          button,
          tooltip,
          id === "ring" ? "Ring variants" : "Bond variants",
        );
        if (id === "bond") {
          for (const order of [1, 2, 3] as const) {
            addCommand(list, `Bond order ${order}`, () => {
              this.board.setTool("bond");
              this.board.setBondOrder(order);
            });
          }
        } else
          for (const category of listFragmentCategories()) {
            const group = document.createElement("fluent-menu-item");
            group.textContent = category.label;
            const submenu = document.createElement("fluent-menu-list");
            submenu.slot = "submenu";
            submenu.setAttribute("role", "menu");
            submenu.setAttribute("aria-label", category.label);
            for (const template of category.templates) {
              const item = document.createElement("fluent-menu-item");
              const diagram = document.createElement("span");
              diagram.slot = "start";
              diagram.setAttribute("aria-hidden", "true");
              diagram.innerHTML = fragmentPreviewSvg(template, {
                width: 40,
                height: 40,
                padding: 4,
              });
              item.append(diagram, template.label);
              item.addEventListener("change", () => {
                this.board.setTool("fragment");
                this.board.setFragmentTemplate(template.id);
              });
              submenu.append(item);
            }
            group.append(submenu);
            list.append(group);
          }
      }
    }

    {
      const zoom = document.createElement("div");
      zoom.className = "molvis-sketch-zoom";
      zoom.setAttribute("role", "group");
      zoom.setAttribute("aria-label", "Drawing zoom");
      this.stage.append(zoom);
      for (const [label, icon, run] of [
        ["Zoom out", "zoomOut", () => this.board.zoomBy(0.8)],
        ["Zoom in", "zoomIn", () => this.board.zoomBy(1.25)],
        ["Fit", "fit", () => this.board.fitToView()],
      ] as const) {
        addCommand(
          zoom,
          label,
          run,
          icon,
          icon === "fit" ? "Shift+1" : undefined,
        );
        if (icon === "zoomOut") {
          this.zoomLevel = document.createElement("output");
          this.zoomLevel.setAttribute("aria-label", "Zoom level");
          this.zoomLevel.textContent = `${Math.round(
            (this.board.viewport.getBondPx() / DEFAULT_BOND_SCREEN_PX) * 100,
          )}%`;
          zoom.append(this.zoomLevel);
        }
      }
    }
    for (const { kind, name } of FIGURE_TOOLS) {
      const button = document.createElement(
        "fluent-toggle-button",
      ) as ToggleButton;
      button.setAttribute("icon-only", "");
      button.append(toolIcon(kind));
      const tooltip = sketchCommandHint(
        button,
        name,
        FIGURE_SHORTCUTS[kind]?.toUpperCase(),
      );
      group.append(button, tooltip);
      this.figureButtons.set(kind, button);
      button.addEventListener("click", () => this.selectFigureTool(kind));
      if (kind !== "text") {
        const list = this.variantList(button, tooltip, `${name} variants`);
        for (const { id, name: variant } of FIGURE_VARIANTS[kind]) {
          addCommand(list, variant, () => this.selectVariant(kind, id));
        }
      }
    }
    const lock = document.createElement("fluent-toggle-button") as ToggleButton;
    lock.append(toolIcon("lock"));
    lock.setAttribute("icon-only", "");
    lock.setAttribute("size", "small");
    const toggleLock = () =>
      this.board.setFigureToolLocked(!this.board.getState().figureToolLocked);
    lock.addEventListener("click", toggleLock);
    this.figureLockHint = sketchCommandHint(lock, "Lock figure tool", "Q");
    this.figureLock = lock;
  }

  private variantList(button: HTMLElement, hint: HTMLElement, name: string) {
    const list = document.createElement("fluent-menu-list");
    const menu = document.createElement("fluent-menu");
    menu.setAttribute("open-on-context", "");
    button.before(menu);
    button.slot = "trigger";
    menu.append(button, list);
    list.id = `${button.id}-variants`;
    list.setAttribute("role", "menu");
    list.setAttribute("aria-label", name);
    list.className = "molvis-tool-variants";
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-controls", list.id);
    anchorSketchPopup(button, list, hint);
    button.classList.add("molvis-variant-tool");
    list.addEventListener("change", () => button.focus());
    let held = false;
    button.addEventListener(
      "click",
      (event) => {
        if (held) {
          event.stopImmediatePropagation();
          held = false;
        }
      },
      true,
    );
    const open = () => list.showPopover();
    let timer: ReturnType<typeof setTimeout>;
    let origin: { x: number; y: number };
    button.addEventListener("pointerdown", (event) => {
      if (event.button !== 0) return;
      held = false;
      origin = { x: event.clientX, y: event.clientY };
      timer = setTimeout(() => {
        held = true;
        open();
      }, 450);
    });
    button.addEventListener("pointermove", (event) => {
      if (
        origin &&
        Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 8
      )
        clearTimeout(timer);
    });
    for (const event of ["pointerup", "pointercancel", "pointerleave"])
      button.addEventListener(event, () => clearTimeout(timer));
    button.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        button.click();
      } else if (
        (event.altKey && event.key === "ArrowDown") ||
        event.key === "ContextMenu" ||
        (event.shiftKey && event.key === "F10")
      ) {
        event.preventDefault();
        open();
      }
    });
    return list;
  }

  private rebuildOptions(tool: SketchTool): void {
    const bar = this.assocBar;
    if (!bar) return;
    this.optionUpdates.length = 0;
    bar.replaceChildren();
    const board = this.board;
    const choice = (
      label: string,
      selected: () => boolean,
      choose: () => void,
      symbol = false,
    ) => {
      const button = document.createElement(
        "fluent-toggle-button",
      ) as ToggleButton;
      button.textContent = label;
      if (symbol) {
        button.setAttribute("icon-only", "");
        button.setAttribute("appearance", "subtle");
      }
      button.setAttribute("aria-label", label);
      button.setAttribute("size", "small");

      this.optionUpdates.push(() => {
        button.pressed = selected();
      });
      bar.append(button);
      button.addEventListener("click", () => {
        choose();
        this.syncUi();
      });
    };

    const selection =
      tool === "select" ? board.getSelectedAnnotation() : undefined;
    const item =
      selection?.item ??
      (tool === "annotation"
        ? this.figurePresets.get(this.figureKind)
        : undefined);
    const heading = document.createElement("strong");
    const name = item?.kind ?? tool;
    heading.textContent = name[0].toUpperCase() + name.slice(1);
    bar.append(heading);
    if (this.propertiesToggle) {
      this.propertiesToggle.disabled = !item;
      this.propertiesToggle.pressed = !!item && this.propertiesOpen;
    }
    if (!item) this.properties.hidden = true;
    if (tool === "pan") return;
    if (item) {
      const apply = (value: SketchAnnotation) => {
        if (selection) board.updateAnnotation(selection.index, value);
        else {
          this.figurePresets.set(value.kind, value);
          this.selectFigureTool(value.kind);
        }
      };
      if (tool === "annotation" && item.kind !== "text") {
        for (const { id, name } of FIGURE_VARIANTS[item.kind]) {
          choice(
            name,
            () =>
              item.kind === "ellipse"
                ? this.circleTool === (id === "circle")
                : item.kind === "rectangle"
                  ? (item.radius === 0) === (id === "sharp")
                  : item.variant === id,
            () => {
              this.selectVariant(item.kind, id);
            },
          );
        }
      }
      if (!selection && this.figureLock && this.figureLockHint)
        bar.append(this.figureLock, this.figureLockHint);
      this.buildFigureStyleControls(bar, item, apply, selection?.index);
      return;
    }
    if (tool === "bond") {
      for (const order of [1, 2, 3] as const)
        choice(
          `Bond order ${order}`,
          () => board.getBondOrder() === order,
          () => board.setBondOrder(order),
        );
    }
    if (tool === "atom") {
      for (const symbol of COMMON_ELEMENTS)
        choice(
          symbol,
          () => board.getElement() === symbol,
          () => board.setElement(symbol),
          true,
        );
      const picker = document.createElement(
        "molvis-element-picker",
      ) as MolvisElementPickerElement;
      picker.setAttribute("compact", "");
      picker.setAttribute("aria-label", "More elements");
      picker.addEventListener("input", () => board.setElement(picker.value));
      this.optionUpdates.push(() => {
        picker.value = board.getElement();
      });
      bar.append(picker);
    }
    if (tool === "ring" || tool === "fragment") {
      for (const size of [3, 4, 5, 6, 7, 8] as const)
        choice(
          `${size}-membered ring`,
          () =>
            board.getState().ringKind === "aliphatic" &&
            board.getState().ringSize === size,
          () => {
            board.setTool("ring");
            board.setRingTemplate(size, "aliphatic");
          },
        );
      choice(
        "Benzene",
        () => board.getState().ringKind === "benzene",
        () => {
          board.setTool("ring");
          board.setRingTemplate(6, "benzene");
        },
      );
    }
    if (tool === "charge") {
      for (const delta of [-1, 1] as const)
        choice(
          delta < 0 ? "Decrease formal charge" : "Increase formal charge",
          () => board.getState().chargeDelta === delta,
          () => board.setChargeDelta(delta),
        );
    }
    if (tool === "stereo") {
      for (const [mode, label] of [
        ["up", "Solid wedge"],
        ["down", "Hashed wedge"],
        ["none", "Clear stereochemistry"],
      ] as const)
        choice(
          label,
          () => board.getState().stereoMode === mode,
          () => board.setStereoMode(mode),
        );
    }
    const state = board.getState();
    const color = sketchColorChoice(
      "Drawing color",
      state.customColor,
      (value) => {
        board.setCustomColor(value);
        board.setColorOverrideEnabled(true);
        board.applyColorToSelection(value);
      },
      {
        enabled: state.colorOverrideEnabled,
        change: (enabled) => {
          board.setColorOverrideEnabled(enabled);
          board.applyColorToSelection(
            enabled ? board.getState().customColor : null,
          );
        },
      },
    );
    this.optionUpdates.push(() => {
      const current = board.getState();
      color.update(current.customColor, current.colorOverrideEnabled);
    });
    bar.append(color.element);
  }

  private selectVariant(
    kind: Exclude<SketchAnnotation["kind"], "text">,
    id: string,
  ) {
    const item = this.figurePresets.get(kind);
    if (item?.kind === "rectangle")
      this.figurePresets.set(kind, {
        ...item,
        radius: id === "sharp" ? 0 : DEFAULT_ANNOTATION_RADIUS,
      });
    else if (item?.kind === "bracket")
      this.figurePresets.set(kind, { ...item, variant: id as BracketVariant });
    else if (item?.kind === "ellipse") this.circleTool = id === "circle";
    this.selectFigureTool(kind);
  }

  private selectFigureTool(kind: SketchAnnotation["kind"]): void {
    const preset = this.figurePresets.get(kind);
    if (!preset) return;
    this.figureKind = kind;
    this.board.setAnnotationTemplate(
      preset,
      kind === "ellipse" && this.circleTool,
    );
    this.renderedTool = undefined;
    this.board.setTool("annotation");
    this.syncUi();
    this.canvas.focus({ preventScroll: true });
  }

  private handleFigureShortcut(event: KeyboardEvent): void {
    const state = this.board.getState();
    if (state.disabled || event.isComposing || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === "a" && !isCtrlOrMeta(event) && !event.shiftKey) {
      event.preventDefault();
      this.board.setTool("atom");
      return;
    }
    if (isCtrlOrMeta(event) && !event.shiftKey) {
      const handled =
        (key === "c" && this.board.copySelection()) ||
        (key === "x" && this.board.cutSelection()) ||
        (key === "v" && this.board.paste()) ||
        (key === "d" && this.board.duplicateSelection());
      if (handled) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      return;
    }
    if (event.ctrlKey || event.metaKey) return;
    const canUseShapeKeys =
      state.tool === "select" ||
      state.tool === "pan" ||
      state.tool === "annotation" ||
      state.tool === "erase";
    const kind = FIGURE_TOOLS.find(
      ({ kind }) => FIGURE_SHORTCUTS[kind] === key,
    )?.kind;
    if (kind && (canUseShapeKeys || kind === "text")) {
      this.selectFigureTool(kind);
    } else if (key === "v" || key === "e" || (key === "h" && canUseShapeKeys)) {
      this.board.setTool(
        key === "v" ? "select" : key === "e" ? "erase" : "pan",
      );
    } else if (key === "q") {
      this.board.setFigureToolLocked(!state.figureToolLocked);
    } else if (key === "!" || (key === "1" && event.shiftKey)) {
      this.board.fitToView();
    } else if (key === "enter" && state.tool === "select") {
      const selected = this.board.getSelectedAnnotation();
      if (selected) {
        this.editAnnotationText(
          selected.item,
          selected.index,
          this.bracketCorner,
        );
      } else {
        const atoms = this.board.selectedAtomIndices();
        if (atoms.length !== 1 || state.selectedBondCount) return;
        this.editAtomText(atoms[0]);
      }
    } else {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  private buildFigureStyleControls(
    bar: HTMLElement,
    item: SketchAnnotation,
    apply: (item: SketchAnnotation) => void,
    index?: number,
  ): void {
    const theme = this.board.renderer.getTheme();
    const group = document.createElement("div");
    group.className = "molvis-figure-style";
    const control = (label: string, input: TextInput) => {
      const caption = document.createElement("span");
      caption.className = "molvis-sketch-visually-hidden";
      caption.textContent = label;
      input.prepend(caption);
      group.append(input);
    };
    const color = (
      label: string,
      value: string,
      update: (value: string) => SketchAnnotation,
    ) => {
      group.append(
        sketchColorChoice(label, value, (next) => apply(update(next))).element,
      );
    };
    const number = (
      label: string,
      value: number,
      minimum: number,
      update: (value: number) => SketchAnnotation,
    ) => {
      const input = sketchValue(
        label,
        String(Number(value.toFixed(3))),
        "number",
        minimum,
      );
      // Small, like the row's buttons: a medium field (36px) would make the
      // content-sized row taller for this tool than for every other one.
      input.setAttribute("control-size", "small");
      input.classList.add("molvis-tool-option-field");
      input.addEventListener("change", () =>
        apply(update(Number(input.value))),
      );
      control(label, input);
    };
    const command = (
      name: string,
      run: () => void,
      icon?: Parameters<typeof toolIcon>[0],
    ) => {
      const button = document.createElement("fluent-button");
      button.setAttribute("size", "small");
      if (icon) {
        button.setAttribute("icon-only", "");
        button.append(toolIcon(icon));
        group.append(sketchCommandHint(button, name));
      } else button.textContent = name;
      button.addEventListener("click", run);
      return button;
    };
    if (item.kind !== "text") {
      color("Stroke color", item.stroke ?? theme.bondStroke, (stroke) => ({
        ...item,
        stroke,
      }));
      number(
        "Stroke width",
        item.strokeWidth ?? DEFAULT_ANNOTATION_STROKE,
        0,
        (strokeWidth) => ({ ...item, strokeWidth }),
      );
      if (index !== undefined) {
        const rotate = command(
          "Rotate 90° clockwise",
          () => {
            apply({ ...item, rotation: (item.rotation ?? 0) + 90 });
            bar
              .querySelector<HTMLButtonElement>(".molvis-rotate-shape")
              ?.focus({ preventScroll: true });
          },
          "rotate",
        );
        rotate.toggleAttribute("disabled", !!item.locked);
        rotate.className = "molvis-rotate-shape";
        group.append(rotate);
      }
    }
    if (item.kind === "rectangle" || item.kind === "ellipse") {
      const fill = item.fill ?? DEFAULT_ANNOTATION_FILL;
      color("Fill color", fill, (fill) => ({ ...item, fill }));
      const toggle = document.createElement(
        "fluent-toggle-button",
      ) as ToggleButton;
      toggle.textContent = "Shape fill";
      toggle.setAttribute("size", "small");
      toggle.pressed = !!item.fill;
      toggle.addEventListener("click", () =>
        apply({ ...item, fill: item.fill ? undefined : fill }),
      );
      group.append(toggle);
    }
    if (item.kind === "bracket" && index !== undefined) {
      const variants = document.createElement(
        "fluent-dropdown",
      ) as import("@fluentui/web-components/dropdown/class.js").Dropdown;
      variants.setAttribute("appearance", "transparent");
      // Small, like the rest of the one-row options bar.
      variants.setAttribute("size", "small");
      variants.setAttribute("aria-label", "Bracket style");
      const list = document.createElement("fluent-listbox");
      for (const { id, name } of BRACKET_CHOICES) {
        const option = document.createElement("fluent-option");
        option.textContent = name;
        option.setAttribute("value", id);
        option.toggleAttribute("selected", id === item.variant);
        list.append(option);
      }
      variants.append(list);
      variants.addEventListener("change", () =>
        apply({ ...item, variant: variants.value as BracketVariant }),
      );
      group.prepend(variants);
    }
    const label = annotationLabel(item, this.bracketCorner);
    if (label && (index === undefined || item.kind === "text")) {
      color("Text color", label.color ?? theme.labelFill, (color) =>
        withAnnotationLabel(item, { ...label, color }, this.bracketCorner),
      );
      number("Font size", label.size, 0.01, (size) =>
        withAnnotationLabel(item, { ...label, size }, this.bracketCorner),
      );
    }
    if (index !== undefined) {
      group.append(
        command(
          "Duplicate figure",
          () => this.board.duplicateSelectedAnnotations(),
          "duplicate",
        ),
        command(
          item.locked ? "Unlock position" : "Lock position",
          () => apply({ ...item, locked: !item.locked }),
          item.locked ? "lock" : "unlock",
        ),
        command(
          "Delete figure",
          () => this.board.removeAnnotation(index),
          "clear",
        ),
      );
    }
    this.renderProperties(item, index !== undefined, apply);
    bar.append(group);
  }

  private renderProperties(
    item: SketchAnnotation,
    placed: boolean,
    apply: (next: SketchAnnotation) => void,
  ) {
    this.properties.hidden = !this.propertiesOpen;
    if (this.propertiesToggle)
      this.propertiesToggle.pressed = this.propertiesOpen;
    if (!this.propertiesOpen || this.editingProperties) return;
    this.properties.replaceChildren();
    const title = item.kind[0].toUpperCase() + item.kind.slice(1);
    this.properties.setAttribute("aria-label", `${title} properties`);
    const heading = document.createElement("h2");
    heading.textContent = title;
    const header = document.createElement("header");
    const close = document.createElement("fluent-button");
    close.setAttribute("icon-only", "");
    close.setAttribute("size", "small");
    close.append(toolIcon("dismiss"));
    close.addEventListener("click", () => {
      this.propertiesToggle?.click();
      this.propertiesToggle?.focus();
    });
    header.append(
      heading,
      close,
      sketchCommandHint(close, "Close figure properties"),
    );
    this.properties.append(header);
    renderFigureProperties(
      this.properties,
      item,
      placed,
      this.board.renderer.getTheme(),
      (next) => {
        this.editingProperties = true;
        try {
          apply(next);
        } finally {
          this.editingProperties = false;
        }
      },
      this.bracketCorner,
    );
  }

  private positionTextEditor(
    editor: HTMLElement,
    x: number,
    y: number,
    inkHeight: number,
  ) {
    const below = y + inkHeight / 2;
    const top =
      below + editor.offsetHeight <= this.stage.clientHeight
        ? below
        : Math.max(0, y - inkHeight / 2 - editor.offsetHeight);
    editor.style.left = `${Math.max(0, Math.min(x - editor.offsetWidth / 2, this.stage.clientWidth - editor.offsetWidth))}px`;
    editor.style.top = `${top}px`;
  }

  private editAnnotationText(
    item: SketchAnnotation,
    index?: number,
    corner: AnnotationCorner = "bottomRight",
  ): void {
    if (this.board.getState().disabled || this.inlineTextEditor) return;
    if (item.kind === "bracket") this.bracketCorner = corner;
    const initial = {
      ...(item.kind === "bracket"
        ? DEFAULT_BRACKET_LABEL
        : DEFAULT_TEXT_ANNOTATION.label),
      text: "",
      ...annotationLabel(item, corner),
    };
    const original = initial.text;
    const updatePreview = (editor: TextInput | TextArea) => {
      const label = { ...initial, text: editor.value };
      const text = annotationText(item, corner, {
        ...label,
        text: label.text || " ",
      });
      if (!text) return;
      const viewport = this.board.viewport;
      const { x, y } = viewport.docToScreen(text.x, text.y);
      this.positionTextEditor(
        editor,
        x,
        y,
        text.lines.length * text.step * viewport.getScale(),
      );
      this.board.setAnnotationDraft({
        index,
        item: withAnnotationLabel(item, label, corner),
      });
    };

    const commit = (value: string) => {
      const label = { ...initial, text: value };
      if (index === undefined) {
        if (item.kind === "text" && label.text.trim())
          this.board.placeAnnotation({ ...item, label });
        else if (
          this.board.getTool() === "annotation" &&
          !this.board.getState().figureToolLocked
        )
          this.board.setTool("select");
      } else if (label.text !== original) {
        if (item.kind === "text") {
          if (label.text.trim())
            this.board.updateAnnotation(index, { ...item, label });
          else this.board.removeAnnotation(index);
        } else {
          this.board.updateAnnotation(
            index,
            withAnnotationLabel(item, label, corner),
          );
        }
      }
    };
    this.openInlineTextEditor({
      accessibleName:
        item.kind === "bracket"
          ? `${CORNER_NAMES[corner]} label`
          : "Figure text",
      original,
      multiline: true,
      updatePreview,
      commit,
    });
  }

  private editAtomText(index: number): void {
    const atom = this.board.graph.getAtom(index);
    const original = atom.label ?? atom.element;
    const viewport = this.board.viewport;
    const { x, y } = viewport.docToScreen(atom.x, atom.y);
    const ink = depictionInk(viewport.getBondPx());
    const lineHeight = ink.fontPx * 1.25;
    this.openInlineTextEditor({
      accessibleName: "Atom label",
      original,
      multiline: false,
      updatePreview: (editor) => {
        this.positionTextEditor(editor, x, y + ink.baselineNudgePx, lineHeight);
        this.board.setAtomLabelDraft({ index, text: editor.value });
      },
      commit: (value) => this.board.updateAtomLabel(index, value),
    });
  }

  private openInlineTextEditor({
    accessibleName,
    original,
    multiline,
    updatePreview,
    commit,
  }: {
    accessibleName: string;
    original: string;
    multiline: boolean;
    updatePreview: (editor: TextInput | TextArea) => void;
    commit: (value: string) => void;
  }): void {
    if (this.board.getState().disabled || this.inlineTextEditor) return;
    const editor = multiline
      ? (document.createElement("fluent-textarea") as TextArea)
      : (document.createElement("fluent-text-input") as TextInput);
    editor.setAttribute(
      "appearance",
      multiline ? "filled-lighter" : "underline",
    );
    editor.className = "molvis-inline-text-editor";
    editor.setAttribute("aria-label", accessibleName);
    const caption = document.createElement("span");
    if (multiline) caption.slot = "label";
    caption.textContent = accessibleName;
    editor.append(caption);
    if (multiline) editor.append(document.createTextNode(original));
    else editor.value = original;

    editor.spellcheck = false;
    this.stage.append(editor);
    this.inlineTextEditor = editor;

    const finish = (save: boolean) => {
      if (this.inlineTextEditor !== editor) return;
      const value = editor.value;
      this.closeInlineTextEditor();
      if (save) commit(value);
    };
    editor.addEventListener("keydown", (event) => {
      const submit =
        event.key === "Enter" && (!multiline || isCtrlOrMeta(event));
      if (event.isComposing || (!submit && event.key !== "Escape")) return;
      event.preventDefault();
      event.stopPropagation();
      finish(submit || multiline);
      this.canvas.focus({ preventScroll: true });
    });
    editor.addEventListener("blur", () => finish(true), { once: true });
    editor.addEventListener("input", () => updatePreview(editor));
    const begin = () => {
      updatePreview(editor);
      editor.focus({ preventScroll: true });
      editor.select();
    };
    if (multiline) activateSketchTextArea(editor, begin);
    else begin();
  }

  private closeInlineTextEditor(): void {
    const editor = this.inlineTextEditor;
    if (!editor) return;
    this.inlineTextEditor = null;
    this.board.setAnnotationDraft(null);
    this.board.setAtomLabelDraft(null);
    editor.remove();
  }

  private syncUi(): void {
    if (!this.toolButtons.size) return;
    const state = this.board.getState();
    for (const [tool, button] of this.toolButtons) {
      button.pressed =
        state.tool === tool || (tool === "ring" && state.tool === "fragment");
      if (tool === "atom") button.textContent = this.board.getElement();
      button.toggleAttribute("disabled", state.disabled);
    }
    for (const [kind, button] of this.figureButtons) {
      button.pressed = state.tool === "annotation" && this.figureKind === kind;
      button.disabled = state.disabled;
    }
    if (this.figureLock) {
      this.figureLock.pressed = state.figureToolLocked;
      this.figureLock.disabled = state.disabled;
    }
    for (const [name, item] of this.commands) {
      const enabled =
        name === "Undo"
          ? state.canUndo
          : name === "Redo"
            ? state.canRedo
            : name === "Clean up structure" || name === "Copy SMILES"
              ? state.atomCount > 0
              : [
                    "Clear",
                    "Save Sketch document",
                    "Export image…",
                    "Zoom in",
                    "Zoom out",
                    "Fit",
                  ].includes(name)
                ? this.board.hasContent()
                : Object.hasOwn(SELECTION_COMMANDS, name)
                  ? state.selectedBondCount > 0 || state.selectedAtomCount > 1
                  : true;
      item.toggleAttribute("disabled", state.disabled || !enabled);
    }
    const figure =
      state.tool === "select"
        ? JSON.stringify(this.board.getSelectedAnnotation())
        : undefined;
    if (this.renderedTool !== state.tool || this.renderedFigure !== figure) {
      if (figure && !this.renderedFigure) this.propertiesOpen = true;
      this.renderedFigure = figure;
      this.renderedTool = state.tool;
      this.rebuildOptions(state.tool);
    }
    if (this.assocBar) this.assocBar.inert = state.disabled;
    for (const update of this.optionUpdates) update();
  }

  /** The canvas host, for a notice a preview host lays over the board. */
  get stageElement(): HTMLElement {
    return this.stage;
  }

  /** Atom and bond counts on the board. */
  counts(): { atoms: number; bonds: number } {
    const { atoms, bonds } = this.board.getMoleculeData();
    return { atoms: atoms.length, bonds: bonds.length };
  }

  async openImageExport(filename = "molvis-sketch.png"): Promise<void> {
    if (!this.board.hasContent() || this.board.getState().disabled) return;
    await import("./elements");
    showSketchExport(
      this.root,
      filename,
      () => this.board.toSvg({ background: "transparent" }, DEFAULT_THEME),
      (blob, name) => this.saveFile(blob, name),
    );
  }

  private async saveSketchDocument(): Promise<void> {
    const blob = new Blob(
      [`${JSON.stringify(this.board.getSketchDocument(), null, 2)}\n`],
      { type: "application/json" },
    );
    await this.saveFile(blob, "drawing.molvis-sketch.json");
  }

  private fileMessage?: HTMLElement;

  private openSketchDocument(): void {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".mol,.sdf,.json,application/json";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      this.fileMessage?.remove();
      try {
        const text = await file.text();
        if (!this.container || this.board.getState().disabled) return;
        const notice = openSketchFile(this.board, file.name, text);
        if (!notice) return;
        this.fileMessage = document.createElement("fluent-message-bar");
        const dismiss = document.createElement("fluent-button");
        dismiss.slot = "dismiss";
        dismiss.setAttribute("appearance", "subtle");
        dismiss.setAttribute("size", "small");
        dismiss.textContent = "Dismiss";
        dismiss.addEventListener("click", () => this.fileMessage?.remove());
        this.fileMessage.append(notice, dismiss);
      } catch (error) {
        this.fileMessage = createNativeErrorBar({
          sentence: `Could not open ${file.name}.`,
          detail: error instanceof Error ? error.message : String(error),
          dismiss: () => this.fileMessage?.remove(),
        });
      }
      this.fileMessage.className = "molvis-sketch-composer__file-message";
      this.stage.append(this.fileMessage);
    };
    input.click();
  }

  private async saveFile(blob: Blob, filename: string): Promise<void> {
    if (this.onExportFile) await this.onExportFile(blob, filename);
    else await saveBlob(blob, filename);
  }
}
