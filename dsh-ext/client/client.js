/*
 * Browser half of @molcrafts/dsh-molvis: a MolVis renderer for DSH's document preview.
 *
 * It uses three DSH client services and nothing else: `documentPreviews` (which
 * file suffixes this renderer opens), `slots` (the renderer's body) and
 * `locale` (its label). DSH reads the file and hands over the bytes; the body
 * shows them in an iframe served by this package's Host half. React comes from
 * DSH's module table, so there is no bundler and no second React.
 */
window.__ModuleLoader__.load({
  id: "@molcrafts/dsh-molvis",
  factory: (require) => {
    const React = require("react");
    const {
      createElement: h,
      useCallback,
      useEffect,
      useRef,
      useState,
    } = React;

    const ID = "@molcrafts/dsh-molvis";
    const NAMESPACE = "molvis";
    const CHANNEL = "molvis-dsh/1";
    // The tool src/tool.mjs registers; its calls are drawn by MolvisToolRow.
    const TOOL_NAME = "molvis_open";
    // Relative to the document, like DSH's own `api/...` calls, so a mounted or proxied app keeps working.
    const VIEWER_URL = "api/molvis/viewer/index.html";

    // Copy of src/formats.mjs; tests/client.test.mjs keeps the two equal.
    const FORMATS = {
      pdb: ["pdb", "ent"],
      xyz: ["xyz", "extxyz", "exyz"],
      cif: ["cif", "mmcif"],
      lammps: ["data", "lmp", "lammpsdata"],
      "lammps-dump": ["dump", "lammpstrj", "lmptrj", "lammpsdump"],
      sdf: ["sdf", "mol"],
      mol2: ["mol2"],
      gro: ["gro"],
      poscar: ["poscar", "contcar", "vasp"],
      cube: ["cube", "cub"],
      chgcar: ["chgcar"],
      dcd: ["dcd"],
      trr: ["trr"],
      xtc: ["xtc"],
    };
    const BINARY_FORMATS = ["dcd", "trr", "xtc"];

    const en = {
      title: "MolVis",
      loading: "Loading MolVis…",
      failed: "MolVis could not show this file.",
      opening: "Opening in MolVis…",
      open: "Open in MolVis",
      refused: "MolVis did not open a file.",
    };
    const zh = {
      title: "MolVis",
      loading: "正在加载 MolVis…",
      failed: "MolVis 无法显示这个文件。",
      opening: "正在用 MolVis 打开…",
      open: "在 MolVis 中打开",
      refused: "MolVis 没有打开文件。",
    };

    const EXTENSIONS = Object.values(FORMATS).flat();
    const BINARY_EXTENSIONS = BINARY_FORMATS.flatMap(
      (format) => FORMATS[format],
    );

    /** The decoded last path segment of a `dsh-resource://file/...` address. */
    function basenameOf(address) {
      const segment = address.split(/[?#]/)[0].split("/").pop() ?? "";
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    }

    /** The MolVis format a filename's suffix names, if any. */
    function formatOf(filename) {
      const dot = filename.lastIndexOf(".");
      if (dot === -1) return undefined;
      const suffix = filename.slice(dot + 1).toLowerCase();
      return Object.keys(FORMATS).find((format) =>
        FORMATS[format].includes(suffix),
      );
    }

    /**
     * The colour actually painted behind `element`, as `#rrggbb`.
     * MolVis takes a hex background; DSH themes may use any CSS colour, so the
     * first opaque ancestor background is painted on a canvas and read back.
     */
    function surfaceColor(element) {
      let color = "";
      for (
        let node = element;
        node instanceof Element;
        node = node.parentElement
      ) {
        const value = getComputedStyle(node).backgroundColor;
        if (
          value &&
          value !== "transparent" &&
          !/^rgba\([^)]*,\s*0\)$/.test(value)
        ) {
          color = value;
          break;
        }
      }
      if (color === "") return undefined;
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (context === null) return undefined;
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
      if (a === 0) return undefined;
      return (
        "#" +
        [r, g, b]
          .map((channel) => channel.toString(16).padStart(2, "0"))
          .join("")
      );
    }

    function MolvisDocument({ content, resourceAddress, t }) {
      const data = content.kind === "bytes" ? content.data : null;
      const frame = useRef(null);
      const listening = useRef(false);
      const pending = useRef(null);
      const [status, setStatus] = useState({ kind: "loading" });

      const post = useCallback((message, transfer) => {
        frame.current?.contentWindow?.postMessage(
          { channel: CHANNEL, ...message },
          window.location.origin,
          transfer ?? [],
        );
      }, []);

      const send = useCallback(() => {
        const file = pending.current;
        if (file === null || !listening.current || frame.current === null)
          return;
        pending.current = null;
        // DSH lends the bytes read-only: the frame gets its own copy.
        const bytes = file.data.slice().buffer;
        post(
          {
            type: "load",
            name: file.name,
            format: file.format,
            bytes,
            background: surfaceColor(frame.current),
          },
          [bytes],
        );
      }, [post]);

      // A new file, or the same file read again after it changed on disk.
      useEffect(() => {
        if (data === null) return;
        const name = basenameOf(resourceAddress);
        pending.current = { name, format: formatOf(name), data };
        setStatus({ kind: "loading" });
        send();
      }, [data, resourceAddress, send]);

      useEffect(() => {
        const onMessage = (event) => {
          if (
            event.source !== frame.current?.contentWindow ||
            event.origin !== window.location.origin
          )
            return;
          const message = event.data;
          if (
            message === null ||
            typeof message !== "object" ||
            message.channel !== CHANNEL
          )
            return;
          if (message.type === "ready") {
            listening.current = true;
            send();
          } else if (message.type === "rendered") {
            setStatus({ kind: "ready" });
          } else if (message.type === "error") {
            setStatus({
              kind: "error",
              message:
                typeof message.message === "string" ? message.message : "",
            });
          }
        };
        window.addEventListener("message", onMessage);
        return () => window.removeEventListener("message", onMessage);
      }, [send]);

      // Follow DSH's theme: repaint the viewer's background when the page's changes.
      useEffect(() => {
        let last;
        const sync = () => {
          if (frame.current === null) return;
          const background = surfaceColor(frame.current);
          if (background === undefined || background === last) return;
          last = background;
          post({ type: "theme", background });
        };
        const observer = new MutationObserver(sync);
        observer.observe(document.documentElement, {
          attributes: true,
          attributeFilter: [
            "class",
            "style",
            "data-theme",
            "data-color-scheme",
          ],
        });
        const media = window.matchMedia("(prefers-color-scheme: dark)");
        media.addEventListener("change", sync);
        return () => {
          observer.disconnect();
          media.removeEventListener("change", sync);
        };
      }, [post]);

      if (data === null) return null;
      return h(
        "section",
        {
          "aria-label": t("title"),
          "data-molvis-document": status.kind,
          style: {
            position: "relative",
            width: "100%",
            height: "100%",
            minWidth: 0,
            minHeight: 240,
          },
        },
        h("iframe", {
          ref: frame,
          src: VIEWER_URL,
          title: t("title"),
          style: {
            display: "block",
            width: "100%",
            height: "100%",
            border: 0,
            background: "transparent",
          },
        }),
        status.kind !== "ready" &&
          h(
            "div",
            {
              role: status.kind === "error" ? "alert" : "status",
              style: {
                position: "absolute",
                inset: status.kind === "error" ? "auto 0 0 0" : 0,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                padding: 12,
                textAlign: "center",
                fontSize: 13,
                lineHeight: 1.5,
                opacity: 0.72,
                pointerEvents: "none",
                overflowWrap: "anywhere",
              },
            },
            status.kind === "error"
              ? [t("failed"), status.message].filter(Boolean).join(" ")
              : t("loading"),
          ),
      );
    }

    /**
     * The transcript row of one `molvis_open` call.
     *
     * When the call settles while this row is on screen, the row asks DSH to
     * open the file, and DSH's document preview shows it with MolVis. A row
     * that is already settled when it mounts (a reopened session, a scrolled
     * transcript) opens nothing by itself: the reader clicks it.
     */
    function MolvisToolRow({ phase, block, openFile, t }) {
      const settled = phase === "result";
      const meta = settled && !block.isError ? block.meta : null;
      const path =
        meta !== null &&
        typeof meta === "object" &&
        typeof meta.path === "string"
          ? meta.path
          : null;
      const watched = useRef(!settled);

      useEffect(() => {
        if (path === null || !watched.current) return;
        watched.current = false;
        openFile(path);
      }, [path, openFile]);

      const row = {
        display: "inline-flex",
        alignItems: "center",
        gap: 6,
        maxWidth: "100%",
        padding: "2px 0",
        border: 0,
        background: "none",
        color: "inherit",
        font: "inherit",
        fontSize: 13,
        textAlign: "left",
        opacity: 0.78,
      };
      if (path === null) {
        return h(
          "div",
          { style: row, "data-molvis-tool": settled ? "refused" : "running" },
          settled ? t("refused") : t("opening"),
        );
      }
      return h(
        "button",
        {
          type: "button",
          onClick: () => openFile(path),
          style: { ...row, cursor: "pointer" },
          "data-molvis-tool": "opened",
        },
        h("span", null, t("open")),
        h(
          "span",
          {
            style: {
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
              textDecoration: "underline",
            },
          },
          path.split(/[\\/]/).pop(),
        ),
      );
    }

    return {
      inject: ["slots", "locale", "documentPreviews"],
      apply(ctx) {
        ctx.effect(
          () => ctx.locale.register(NAMESPACE, { en, zh }),
          "molvis: copy",
        );
        const t = ctx.locale.bind(NAMESPACE);
        ctx.effect(
          () =>
            ctx.documentPreviews.register({
              id: ID,
              extensions: EXTENSIONS,
              binaryExtensions: BINARY_EXTENSIONS,
              title: () => t("title"),
              loading: "bytes-complete",
              wrap: false,
            }),
          "molvis: formats",
        );
        ctx.effect(
          () =>
            ctx.slots.inject("sidebar.right.tab.document", () =>
              ctx.slots.register(
                {
                  name: "sidebar.right.tab.document",
                  key: ID,
                  locale: NAMESPACE,
                },
                MolvisDocument,
              ),
            ),
          "molvis: viewer",
        );
        // Present only where DSH's tool rows are; without them the call keeps its generic row.
        ctx.effect(
          () =>
            ctx.slots.inject("tool.call.toolview", () =>
              ctx.slots.register(
                {
                  name: "tool.call.toolview",
                  key: TOOL_NAME,
                  locale: NAMESPACE,
                },
                MolvisToolRow,
              ),
            ),
          "molvis: tool row",
        );
      },
      // Exposed for tests; DSH reads only `inject` and `apply`.
      internals: {
        FORMATS,
        BINARY_FORMATS,
        EXTENSIONS,
        BINARY_EXTENSIONS,
        basenameOf,
        formatOf,
        MolvisDocument,
        MolvisToolRow,
        TOOL_NAME,
      },
    };
  },
});
