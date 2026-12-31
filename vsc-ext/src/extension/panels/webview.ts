import type * as vscode from "vscode";
import type { HostToWebviewMessage } from "../../protocol";

type MessageTarget = Pick<vscode.Webview, "postMessage">;

// Commands, text editor opens and drops all deliver files here. Only a
// payload changes the reload source, never a read attempt or cancellation.
const loadedUris = new WeakMap<MessageTarget, vscode.Uri>();

export function currentSourceUri(
  webview: MessageTarget,
  initialUri?: vscode.Uri,
): vscode.Uri | undefined {
  return loadedUris.get(webview) ?? initialUri;
}

export async function sendToWebview(
  webview: MessageTarget,
  message: HostToWebviewMessage,
  sourceUri?: vscode.Uri,
): Promise<void> {
  const delivered = await webview.postMessage(message);
  if (delivered && sourceUri) loadedUris.set(webview, sourceUri);
}
