import { posix } from "node:path";
import type { Uri } from "vscode";

export interface RecentFileChange {
  readonly oldUri: Uri;
  /** Absent for a deletion. */
  readonly newUri?: Uri;
}

/** Match each original URI once. The first occurrence is the most recent. */
export function recentFilesAfterChanges(
  recent: readonly Uri[],
  changes: readonly RecentFileChange[],
): string[] | undefined {
  const next = new Set<string>();
  let changed = false;
  for (const uri of recent) {
    const change = changes.find(({ oldUri }) => {
      if (oldUri.scheme !== uri.scheme || oldUri.authority !== uri.authority) {
        return false;
      }
      const root = oldUri.path.replace(/\/$/, "");
      return uri.path === root || uri.path.startsWith(`${root}/`);
    });
    const key = uri.toString();
    if (!change) {
      next.add(key);
      continue;
    }
    const { oldUri, newUri } = change;
    if (!newUri) {
      changed = true;
      continue;
    }

    const suffix = uri.path.slice(oldUri.path.length);
    const moved = suffix
      ? newUri.with({
          path: posix.join(newUri.path, suffix),
          query: uri.query,
          fragment: uri.fragment,
        })
      : newUri;
    const replacement = moved.toString();
    next.add(replacement);
    if (replacement !== key) changed = true;
  }
  return changed ? [...next] : undefined;
}
