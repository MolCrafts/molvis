import * as path from "node:path";
import * as vscode from "vscode";
import { listFilesTreeDirectory } from "../loading/filesTree";
import { IgnoreStack } from "../loading/gitignore";
import {
  isMolecularPath,
  isSketchPath,
  workspaceMolecularIncludeGlob,
} from "../loading/molecularMatch";
import type { RecentFilesStore } from "../loading/recentFiles";

/**
 * Activity-bar Files tree: Recent + workspace molecular files.
 * Click opens Stage, or Sketch for MOL/SDF. Quick look is a context action.
 */

export type FilesNode =
  | { kind: "section"; id: "recent" | "workspace" }
  | { kind: "hidden"; count: number }
  | { kind: "page"; dir: vscode.Uri; start: number; names: readonly string[] }
  /**
   * A real directory, read only when the user opens it. `ignores` is the
   * `.gitignore` state inherited down to here, carried on the node so
   * descending never re-reads an ancestor.
   */
  | { kind: "dir"; uri: vscode.Uri; label: string; ignores: IgnoreStack }
  | { kind: "file"; uri: vscode.Uri; source: "recent" | "workspace" };

/**
 * Resolve a URI from a tree click or context-menu invocation.
 * Tree item `command.arguments` pass a {@link vscode.Uri}; view context
 * menus pass the {@link FilesNode} element (or a TreeItem with
 * `resourceUri`).
 */
export function uriFromFilesArg(arg: unknown): vscode.Uri | undefined {
  if (!arg) return undefined;
  if (arg instanceof vscode.Uri) return arg;
  if (typeof arg === "object" && arg !== null) {
    const node = arg as Partial<FilesNode> & {
      resourceUri?: vscode.Uri;
      uri?: vscode.Uri;
    };
    if (node.kind === "file" && node.uri instanceof vscode.Uri) {
      return node.uri;
    }
    if (node.resourceUri instanceof vscode.Uri) {
      return node.resourceUri;
    }
    if (node.uri instanceof vscode.Uri) {
      return node.uri;
    }
  }
  return undefined;
}

const REFRESH_DEBOUNCE_MS = 200;

export class MolvisFilesViewProvider
  implements vscode.TreeDataProvider<FilesNode>, vscode.Disposable
{
  public static readonly viewType = "molvis.files";

  private readonly _onDidChangeTreeData = new vscode.EventEmitter<
    FilesNode | undefined | null
  >();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private readonly disposables: vscode.Disposable[] = [];
  private refreshTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly recentFiles: RecentFilesStore) {
    this.disposables.push(this.recentFiles.onDidChange(() => this.refresh()));
    this.disposables.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.queueRefresh()),
    );
    const watcher = vscode.workspace.createFileSystemWatcher(
      workspaceMolecularIncludeGlob(),
    );
    this.disposables.push(
      watcher,
      watcher.onDidCreate((uri) => {
        if (isMolecularPath(uri.fsPath)) this.queueRefresh();
      }),
      watcher.onDidDelete((uri) => {
        if (isMolecularPath(uri.fsPath)) this.queueRefresh();
      }),
    );
  }

  refresh(): void {
    this._onDidChangeTreeData.fire(undefined);
  }

  queueRefresh(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.refreshTimer = setTimeout(() => this.refresh(), REFRESH_DEBOUNCE_MS);
  }

  /** Kept for the `molvis.refreshFiles` command; the tree holds no scan to redo. */
  async refreshWorkspace(): Promise<void> {
    this.refresh();
  }

  getTreeItem(element: FilesNode): vscode.TreeItem {
    if (element.kind === "hidden") {
      return new vscode.TreeItem(
        `${element.count} more molecular ${element.count === 1 ? "file" : "files"} below`,
        vscode.TreeItemCollapsibleState.None,
      );
    }

    if (element.kind === "page") {
      const { dir, start, names } = element;
      const item = new vscode.TreeItem(
        names.length === 1
          ? `File ${start + 1}`
          : `Files ${start + 1}–${start + names.length}`,
        vscode.TreeItemCollapsibleState.Collapsed,
      );
      item.id = `page:${dir.toString()}:${start}`;
      item.description =
        names.length === 1 ? names[0] : `${names[0]} … ${names.at(-1)}`;
      return item;
    }

    if (element.kind === "section") {
      const item = new vscode.TreeItem(
        element.id === "recent" ? "Recent" : "Workspace",
        vscode.TreeItemCollapsibleState.Expanded,
      );
      item.id = `section:${element.id}`;
      item.iconPath = new vscode.ThemeIcon(
        element.id === "recent" ? "history" : "root-folder",
      );
      if (element.id === "recent") {
        item.description = String(this.recentFiles.list().length);
      }
      item.contextValue = `molvis.section.${element.id}`;
      return item;
    }

    if (element.kind === "dir") {
      const item = new vscode.TreeItem(
        element.label,
        vscode.TreeItemCollapsibleState.Collapsed,
      );
      item.id = `dir:${element.uri.toString()}`;
      item.resourceUri = element.uri;
      item.iconPath = vscode.ThemeIcon.Folder;
      item.contextValue = "molvis.folder";
      return item;
    }

    const name = path.basename(element.uri.fsPath) || element.uri.path;
    const item = new vscode.TreeItem(
      name,
      vscode.TreeItemCollapsibleState.None,
    );
    item.iconPath = new vscode.ThemeIcon("file");
    item.resourceUri = element.uri;
    item.tooltip = element.uri.fsPath || element.uri.toString(true);
    const sketch = isSketchPath(element.uri.fsPath);
    item.contextValue = [
      "molvis.file",
      element.source === "recent" ? "recent" : undefined,
      sketch ? "sketch" : undefined,
    ]
      .filter(Boolean)
      .join(".");
    item.id = `${element.source}:${element.uri.toString()}`;
    if (element.source === "recent") {
      item.description = workspaceRelativeDir(element.uri);
    }
    item.command = {
      command: sketch ? "molvis.openSketch" : "molvis.openStage",
      title: sketch ? "Open Sketch" : "Open Stage",
      arguments: [element.uri],
    };
    return item;
  }

  /**
   * Read only the directory being expanded. File ranges use the names
   * from that same listing and need no further filesystem calls.
   */
  async getChildren(element?: FilesNode): Promise<FilesNode[]> {
    if (!element) {
      const nodes: FilesNode[] = [];
      if (this.recentFiles.list().length > 0) {
        nodes.push({ kind: "section", id: "recent" });
      }
      if ((vscode.workspace.workspaceFolders ?? []).length > 0) {
        nodes.push({ kind: "section", id: "workspace" });
      }
      return nodes;
    }

    if (element.kind === "section" && element.id === "recent") {
      return this.recentFiles
        .list()
        .map((uri) => ({ kind: "file" as const, uri, source: "recent" }));
    }

    if (element.kind === "section" && element.id === "workspace") {
      const folders = vscode.workspace.workspaceFolders ?? [];
      if (folders.length === 1) {
        return this.readDir(folders[0].uri, IgnoreStack.empty(), "");
      }
      return Promise.all(
        folders.map(async (folder) => ({
          kind: "dir" as const,
          uri: folder.uri,
          label: folder.name,
          ignores: IgnoreStack.empty(),
        })),
      );
    }

    if (element.kind === "dir") {
      return this.readDir(
        element.uri,
        element.ignores,
        workspaceRelativePath(element.uri),
      );
    }

    if (element.kind === "page") {
      return workspaceFiles(element.dir, element.names);
    }

    return [];
  }

  dispose(): void {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    for (const d of this.disposables) d.dispose();
    this._onDidChangeTreeData.dispose();
  }

  /**
   * The children of one directory: sub-directories worth opening, and the
   * molecular files sitting in it.
   *
   * `.gitignore` is honoured on top of the built-in list — a generated tree
   * the user already told git to forget has no business in a file picker —
   * and the directory's own `.gitignore` joins the inherited rules before
   * anything here is judged by them.
   */
  private async readDir(
    dir: vscode.Uri,
    inherited: IgnoreStack,
    dirRel: string,
  ): Promise<FilesNode[]> {
    let entries: [string, vscode.FileType][];
    try {
      entries = await vscode.workspace.fs.readDirectory(dir);
    } catch {
      // An unreadable directory is a row that shows nothing, not a broken tree.
      return [];
    }

    const ignores = await this.withGitignore(dir, inherited, dirRel, entries);
    const { dirs, files, hidden, pages } = listFilesTreeDirectory(
      entries,
      ignores,
      dirRel,
    );
    const nodes: FilesNode[] = dirs.map((label) => ({
      kind: "dir",
      uri: vscode.Uri.joinPath(dir, label),
      label,
      ignores,
    }));
    nodes.push(...workspaceFiles(dir, files));
    if (hidden > 0) nodes.push({ kind: "hidden", count: hidden });
    for (const page of pages) nodes.push({ kind: "page", dir, ...page });
    return nodes;
  }

  /** `inherited` plus this directory's own `.gitignore`, when it has one. */
  private async withGitignore(
    dir: vscode.Uri,
    inherited: IgnoreStack,
    dirRel: string,
    entries: readonly [string, vscode.FileType][],
  ): Promise<IgnoreStack> {
    const has = entries.some(
      ([name, type]) =>
        name === ".gitignore" && (type & vscode.FileType.File) !== 0,
    );
    if (!has) return inherited;
    try {
      const bytes = await vscode.workspace.fs.readFile(
        vscode.Uri.joinPath(dir, ".gitignore"),
      );
      return inherited.extend(dirRel, new TextDecoder().decode(bytes));
    } catch {
      return inherited;
    }
  }
}

function workspaceFiles(
  dir: vscode.Uri,
  names: readonly string[],
): FilesNode[] {
  return names.map((name) => ({
    kind: "file",
    uri: vscode.Uri.joinPath(dir, name),
    source: "workspace",
  }));
}

function workspaceRelativePath(uri: vscode.Uri): string {
  const folders = vscode.workspace.workspaceFolders;
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (!folder) return uri.fsPath.replaceAll("\\", "/");
  const rel = path
    .relative(folder.uri.fsPath, uri.fsPath)
    .replaceAll("\\", "/");
  if (folders && folders.length > 1) {
    return rel ? `${folder.name}/${rel}` : folder.name;
  }
  return rel || path.basename(uri.fsPath);
}

function workspaceRelativeDir(uri: vscode.Uri): string {
  const rel = workspaceRelativePath(uri);
  const slash = rel.lastIndexOf("/");
  return slash <= 0 ? "." : rel.slice(0, slash);
}
