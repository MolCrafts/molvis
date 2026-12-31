import type { OpenDialogOptions, QuickPickOptions, Uri } from "vscode";
import { isMrecUriPath } from "./pathUtils";
import { FILE_TYPE_DIRECTORY } from "./zarrDirectoryReaderCore";

interface StructureDialogs {
  showQuickPick(
    items: string[],
    options: QuickPickOptions,
  ): Thenable<string | undefined>;
  showOpenDialog(options: OpenDialogOptions): Thenable<Uri[] | undefined>;
  showWarningMessage(message: string): unknown;
}

export async function showStructureDialog(
  platform: NodeJS.Platform,
  dialogs: StructureDialogs,
  fs: { stat(uri: Uri): Thenable<{ type: number }> },
  filters: OpenDialogOptions["filters"],
): Promise<Uri | undefined> {
  // On Windows and Linux, enabling both flags opens a folder-only dialog.
  const combined = platform === "darwin";
  const folderLabel = "Open .mrec Folder";
  let folderOnly = false;
  if (!combined) {
    const choice = await dialogs.showQuickPick(["Open File", folderLabel], {
      title: "Open Structure",
    });
    if (!choice) return undefined;
    folderOnly = choice === folderLabel;
  }

  const canSelectFolders = combined || folderOnly;
  const picked = await dialogs.showOpenDialog({
    canSelectFiles: !folderOnly,
    canSelectFolders,
    canSelectMany: false,
    openLabel: "Open",
    title: folderOnly ? folderLabel : "Open Structure",
    filters: folderOnly ? undefined : filters,
  });
  const uri = picked?.[0];
  if (!uri || !canSelectFolders) return uri;

  // Only the combined picker needs a filesystem lookup to tell the two apart.
  const type = combined ? (await fs.stat(uri)).type : FILE_TYPE_DIRECTORY;
  if ((type & FILE_TYPE_DIRECTORY) !== 0 && !isMrecUriPath(uri, type)) {
    void dialogs.showWarningMessage(
      `Cannot open “${uri.fsPath}”. Select a .mrec folder.`,
    );
    return undefined;
  }
  return uri;
}
