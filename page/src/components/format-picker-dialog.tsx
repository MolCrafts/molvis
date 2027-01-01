import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Field,
  makeStyles,
  Select,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { DismissRegular } from "@fluentui/react-icons";
import {
  hydrateProject,
  isProjectPath,
  type Molvis,
  type SourceReference,
} from "@molcrafts/molvis-stage";
import {
  BondMappingCancelledError,
  CancellationError,
  decideIngest,
  type FileContent,
  type FileFormat,
  inferFormatFromFilename,
  isBinaryFormat,
  isGzipPath,
  isStlPath,
  type LoadFileStreamOptions,
  type LoadFileStreamResult,
  type LoadMode,
  listFileFormats,
  loadFileContent,
  loadFileStream,
  loadMeshOverlay,
  loadMrecSource,
  type PickBondMapping,
  TRAJECTORY_WHOLE_FILE_CAP_BYTES,
  toIoError,
} from "@molcrafts/molvis-stage/io";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  isMrecDirectoryOpen,
  isMrecZipFile,
  type OpenTarget,
} from "@/lib/mrec-open";
import type { SourceOrigin } from "@/lib/open-structure";

const useStyles = makeStyles({
  dialogSurface: {
    maxWidth: "28rem",
    gap: tokens.spacingHorizontalM,
    padding: tokens.spacingHorizontalL,
  },
  visuallyHidden: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
  },
  truncated: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  grid: {
    gridTemplateColumns: "7.5rem minmax(0, 1fr)",
    display: "grid",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  select: {
    height: "24px",
    width: "100%",
    minWidth: "0px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
});

type PickerReason = "unknown-extension" | "no-extension";

interface PickerState {
  filename: string;
  reason: PickerReason;
}

type PickFormat = (
  filename: string,
  reason: PickerReason,
) => Promise<FileFormat | null>;

const FormatPickerContext = createContext<PickFormat | null>(null);

/**
 * Provides a single shared format-picker dialog to the rest of the app.
 * Any consumer can call `useFormatPicker()` to get an async
 * `pickFormat(filename, reason)` that resolves with the user's pick
 * (or `null` on cancel). The dialog itself is mounted once at the
 * provider root so every ingress point uses the same modal.
 */
export const FormatPickerProvider: React.FC<{ children: ReactNode }> = ({
  children,
}) => {
  const [state, setState] = useState<PickerState | null>(null);
  const resolverRef = useRef<((format: FileFormat | null) => void) | null>(
    null,
  );

  const close = useCallback((format: FileFormat | null) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setState(null);
    resolve?.(format);
  }, []);

  const pickFormat = useCallback<PickFormat>((filename, reason) => {
    return new Promise<FileFormat | null>((resolve) => {
      resolverRef.current?.(null);
      resolverRef.current = resolve;
      setState({ filename, reason });
    });
  }, []);

  return (
    <FormatPickerContext.Provider value={pickFormat}>
      {children}
      {state && (
        <FormatPickerDialog
          filename={state.filename}
          reason={state.reason}
          onPick={(format) => close(format)}
          onCancel={() => close(null)}
        />
      )}
    </FormatPickerContext.Provider>
  );
};

/**
 * Returns the `pickFormat(filename, reason)` helper. Throws if called
 * outside a `<FormatPickerProvider>` — that is by design so a silent
 * fallback never reintroduces the old "guess pdb" behavior.
 */
export function useFormatPicker(): PickFormat {
  const value = useContext(FormatPickerContext);
  if (!value) {
    throw new Error(
      "useFormatPicker must be used within <FormatPickerProvider>",
    );
  }
  return value;
}

function referenceTo(
  origin: SourceOrigin | undefined,
  format: string | null | undefined,
): SourceReference | undefined {
  return origin && format ? { ...origin, format } : undefined;
}

/**
 * Resolve a FileFormat for `filename` (by extension, otherwise by prompting
 * the user) and call `loadFileContent`. Returns `true` if the load began,
 * `false` if the user cancelled the picker.
 *
 * `mode` controls load semantics: `"replace"` clears the scene, `"augment"`
 * adds another source, and `"extend"` concatenates at load time.
 */
export async function loadFileWithFormatPrompt(
  app: Molvis,
  content: FileContent,
  filename: string,
  pickFormat: PickFormat,
  mode: LoadMode = "replace",
  pickBondMapping?: PickBondMapping,
  origin?: SourceOrigin,
): Promise<boolean> {
  // Non-string payloads (Uint8Array for binary formats, Record for zarr
  // directories) skip the format prompt — the caller has already
  // committed to a parse path by the choice of read method
  // (`arrayBuffer` for binary, `loadMrecFiles` for zarr). loadFileContent
  // will infer the format from the filename or throw if the descriptor
  // doesn't match the payload kind.
  if (typeof content !== "string") {
    // Bytes are a binary format named by the extension; a record is an mrec
    // store.
    const format =
      content instanceof Uint8Array
        ? inferFormatFromFilename(filename)
        : "mrec";
    await loadFileContent(
      app,
      content,
      filename,
      undefined,
      mode,
      pickBondMapping,
      referenceTo(origin, format),
    );
    return true;
  }

  const inferred = inferFormatFromFilename(filename);
  if (inferred) {
    await loadFileContent(
      app,
      content,
      filename,
      inferred,
      mode,
      pickBondMapping,
      referenceTo(origin, inferred),
    );
    return true;
  }

  const reason = filename.includes(".") ? "unknown-extension" : "no-extension";
  const picked = await pickFormat(filename, reason);
  if (!picked) {
    return false;
  }
  await loadFileContent(
    app,
    content,
    filename,
    picked,
    mode,
    pickBondMapping,
    referenceTo(origin, picked),
  );
  return true;
}

/**
 * Streaming variant of {@link loadFileWithFormatPrompt}. Takes a `File`
 * directly (not its decoded text content) and dispatches to the
 * Dedicated Worker streaming pipeline via `loadFileStream`. Resolves
 * with `null` on user cancel; otherwise with the live `TrajectoryRuntime`
 * the caller can hold for status / cancellation.
 *
 * The format-resolution flow mirrors the plain-text load path: extension
 * inference first, picker fallback for unknown extensions.
 */
export async function loadFileStreamWithFormatPrompt(
  app: Molvis,
  file: File,
  pickFormat: PickFormat,
  options?: LoadFileStreamOptions,
  mode: LoadMode = "replace",
  pickBondMapping?: PickBondMapping,
  origin?: SourceOrigin,
): Promise<LoadFileStreamResult | null> {
  const filename = file.name;
  const inferred = inferFormatFromFilename(filename);
  if (inferred) {
    return loadFileStream(
      app,
      file,
      filename,
      inferred,
      { ...options, reference: referenceTo(origin, inferred) },
      mode,
      pickBondMapping,
    );
  }
  const reason = filename.includes(".") ? "unknown-extension" : "no-extension";
  const picked = await pickFormat(filename, reason);
  if (!picked) return null;
  return loadFileStream(
    app,
    file,
    filename,
    picked,
    { ...options, reference: referenceTo(origin, picked) },
    mode,
    pickBondMapping,
  );
}

/**
 * Outcome of {@link loadFileSmart}. Parse / molrs failures **throw** an
 * `Error` whose message is the molrs/WASM detail (never a bare
 * "Failed to load <name>"). Only cancel returns `"cancelled"`.
 */
export type LoadFileResult = "started" | "cancelled";

/**
 * Single ingress for any user-supplied open target: a `File`, a packed
 * `*.mrec.zip`, or a `*.mrec` store directory ({@link OpenTarget}). Routes
 * mrec stores to `loadMrecSource`, STL meshes to `loadMeshOverlay` (scene
 * geometry, not a data source), large files through the streaming worker
 * pipeline, and small files through the whole-content reader.
 *
 * On success returns `"started"`. On user cancel returns `"cancelled"`.
 * On parse/format failure **throws** with the molrs error message so the
 * page status bar / operation runner can show the real cause (line/section
 * mismatch, wrong format, etc.).
 *
 * Both `DataSource` (file picker) and `MolvisWrapper` (drag-drop)
 * funnel here so the two ingress paths stay consistent — same threshold,
 * same status copy, same error format.
 */
export async function loadFileSmart(
  app: Molvis,
  target: OpenTarget,
  pickFormat: PickFormat,
  mode: LoadMode = "replace",
  pickBondMapping?: PickBondMapping,
  origin?: SourceOrigin,
): Promise<LoadFileResult> {
  try {
    // mrec stores have no FileFormat: both forms go straight to the store
    // ingress (worker-backed when Workers exist), never to a format parser.
    if (isMrecDirectoryOpen(target)) {
      await loadMrecSource(
        app,
        { kind: "file-tree", files: target.files },
        target.name,
        mode,
        pickBondMapping,
      );
      return "started";
    }
    const file = target;
    // A saved scene replaces the scene whatever `mode` asks: it is the
    // whole scene, not one more source.
    if (isProjectPath(file.name)) {
      await hydrateProject(app, JSON.parse(await file.text()));
      return "started";
    }
    // An STL is scene geometry, not scene data: no format parser, no data
    // source, and no `mode` — the mesh is added to whatever is already
    // there. Routed before format inference because it has no `FileFormat`
    // to infer, and because its bytes must be read as bytes.
    if (isStlPath(file.name)) {
      await loadMeshOverlay(
        app,
        new Uint8Array(await file.arrayBuffer()),
        file.name,
      );
      return "started";
    }
    if (isMrecZipFile(file)) {
      await loadMrecSource(
        app,
        { kind: "zip", blob: file },
        file.name,
        mode,
        pickBondMapping,
        referenceTo(origin, "mrec"),
      );
      return "started";
    }
    // Resolve unknown gzip inputs before reading bytes so the picker can
    // choose the inner format even for a file named simply "run.gz".
    const gzip = isGzipPath(file.name);
    let inferred = inferFormatFromFilename(file.name);
    if (!inferred && (gzip || file.size >= TRAJECTORY_WHOLE_FILE_CAP_BYTES)) {
      const reason = file.name.includes(".")
        ? "unknown-extension"
        : "no-extension";
      inferred = (await pickFormat(file.name, reason)) ?? null;
      if (!inferred) {
        app.events.emit("status-message", {
          text: `Cancelled loading ${file.name}`,
          type: "info",
        });
        return "cancelled";
      }
    }
    const decision = inferred
      ? decideIngest(inferred, file.size, { hostCanRange: !gzip })
      : null;
    if (decision?.path === "refuse") {
      throw new Error(decision.reason);
    }

    // Compressed offsets cannot be used to index molecular frames.
    if (gzip) {
      await loadFileContent(
        app,
        new Uint8Array(await file.arrayBuffer()),
        file.name,
        inferred ?? undefined,
        mode,
        pickBondMapping,
      );
      return "started";
    }

    if (decision?.path === "stream") {
      const sizeMB = (file.size / (1024 * 1024)).toFixed(1);
      const abort = new AbortController();
      const onEscape = (event: KeyboardEvent) => {
        if (event.key === "Escape") abort.abort();
      };
      window.addEventListener("keydown", onEscape);
      app.events.emit("status-message", {
        text: `Indexing ${file.name} (${sizeMB} MB)… Esc to cancel`,
        type: "info",
        progress: 0,
      });
      try {
        const result = await loadFileStreamWithFormatPrompt(
          app,
          file,
          pickFormat,
          {
            signal: abort.signal,
            onProgress: ({ bytesScanned, totalBytes, framesIndexedSoFar }) => {
              const pct = totalBytes
                ? Math.round((bytesScanned / totalBytes) * 100)
                : 0;
              app.events.emit("status-message", {
                text: `Indexing ${file.name}… ${pct}% — ${framesIndexedSoFar} frame(s). Esc to cancel`,
                type: "info",
                progress: pct,
              });
            },
          },
          mode,
          pickBondMapping,
          origin,
        );
        if (!result) {
          app.events.emit("status-message", {
            text: `Cancelled loading ${file.name}`,
            type: "info",
          });
          return "cancelled";
        }
        const ready = app.system.trajectory.indexedLength;
        app.events.emit("status-message", {
          text: `${ready} frame(s) ready — ${file.name}`,
          type: "info",
        });
        return "started";
      } finally {
        window.removeEventListener("keydown", onEscape);
      }
    }

    // Eager path. Binary formats (DCD) need raw bytes — `file.text()`
    // would corrupt the fixed-width Fortran record markers. For unknown
    // extensions we read as text; if the user later picks a binary
    // format from the prompt, loadBinaryTrajectory's payload guard
    // surfaces the mismatch with a directed error.
    const content =
      inferred !== null && isBinaryFormat(inferred)
        ? new Uint8Array(await file.arrayBuffer())
        : await file.text();
    const started = await loadFileWithFormatPrompt(
      app,
      content,
      file.name,
      pickFormat,
      mode,
      pickBondMapping,
      origin,
    );
    if (!started) {
      app.events.emit("status-message", {
        text: `Cancelled loading ${file.name}`,
        type: "info",
      });
      return "cancelled";
    }
    return "started";
  } catch (err) {
    if (
      err instanceof BondMappingCancelledError ||
      err instanceof CancellationError
    ) {
      app.events.emit("status-message", {
        text: `Cancelled loading ${target.name}`,
        type: "info",
      });
      return "cancelled";
    }
    // Re-throw so UI operation runners show molrs detail as the status
    // detail line (not a second generic "Failed to load <name>").
    throw toIoError(err, `Failed to load ${target.name}`);
  }
}

interface FormatPickerDialogProps {
  filename: string;
  reason: PickerReason;
  onPick: (format: FileFormat) => void;
  onCancel: () => void;
}

/**
 * Prefer a format when the basename contains a strong cue (e.g. "dump",
 * "traj", "poscar"). Used only as the initial Select value for unknown
 * extensions — the user always confirms before load.
 */
function guessFormatFromBasename(filename: string): FileFormat | null {
  const base = filename.trim().toLowerCase();
  const slash = Math.max(base.lastIndexOf("/"), base.lastIndexOf("\\"));
  const name = slash >= 0 ? base.slice(slash + 1) : base;

  if (
    /\b(dump|lammpstrj|lmptrj|lammpsdump)\b/.test(name) ||
    name.endsWith(".out")
  ) {
    return "lammps-dump";
  }
  if (/\b(data|lammpsdata)\b/.test(name) || name.endsWith(".lmp")) {
    return "lammps";
  }
  if (/\b(poscar|contcar)\b/.test(name)) return "poscar";
  if (/\bchgcar\b/.test(name)) return "chgcar";
  if (name.endsWith(".pdb") || name.endsWith(".ent")) return "pdb";
  if (name.endsWith(".xyz") || name.endsWith(".extxyz")) return "xyz";
  if (name.endsWith(".gro")) return "gro";
  if (name.endsWith(".cif") || name.endsWith(".mmcif")) return "cif";
  if (name.endsWith(".dcd")) return "dcd";
  if (name.endsWith(".trr")) return "trr";
  if (name.endsWith(".xtc")) return "xtc";
  if (name.endsWith(".mol2")) return "mol2";
  if (name.endsWith(".sdf") || name.endsWith(".mol")) return "sdf";
  if (name.endsWith(".cube") || name.endsWith(".cub")) return "cube";
  return null;
}

const FormatPickerDialog: React.FC<FormatPickerDialogProps> = ({
  filename,
  reason: _reason,
  onPick,
  onCancel,
}) => {
  const styles = useStyles();

  const guessed = useMemo(() => guessFormatFromBasename(filename), [filename]);
  // Read at render so formats a plugin registered are offered too.
  const formats = listFileFormats();
  const [selected, setSelected] = useState<FileFormat | "">(
    guessed ?? formats[0]?.format ?? "",
  );

  const handleConfirm = useCallback(() => {
    if (!selected) return;
    onPick(selected);
  }, [selected, onPick]);

  return (
    <Dialog open onOpenChange={(_, { open }) => !open && onCancel()}>
      <DialogSurface className={styles.dialogSurface}>
        <DialogBody>
          <DialogTitle
            action={
              <Tooltip content="Close dialog" relationship="label">
                <DialogTrigger action="close" disableButtonEnhancement>
                  <Button appearance="subtle" icon={<DismissRegular />} />
                </DialogTrigger>
              </Tooltip>
            }
          >
            Select file format
          </DialogTitle>
          <DialogContent>
            {/* Visually hidden: DialogContent requires a Description for a11y. */}
            <p className={styles.visuallyHidden}>
              Choose a parser for {filename}.
            </p>
            <div className={styles.content}>
              <div className={styles.truncated} title={filename}>
                {filename}
              </div>

              <Field
                className={styles.grid}
                label={{ children: "File format", className: styles.label }}
              >
                <Select
                  appearance="underline"
                  value={selected}
                  onChange={(_, { value: v }) => setSelected(v as FileFormat)}
                  id="file-format-select"
                  className={styles.select}
                >
                  {formats.map((d) => (
                    <option key={d.format} value={d.format}>
                      {d.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          </DialogContent>
          <DialogActions>
            <Button onClick={onCancel} appearance="secondary" size="small">
              Cancel
            </Button>
            <Button
              disabled={!selected}
              onClick={handleConfirm}
              appearance="primary"
              size="small"
            >
              Import
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
};
