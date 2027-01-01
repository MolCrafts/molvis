import { posix } from "node:path";
import type { Uri } from "vscode";

export interface RecentFileChange {
  readonly oldUri: Uri;
  /** Absent for a deletion. */
  readonly newUri?: Uri;
}

// Use the same host and drive-letter normalization as the stored URI strings.
function resourceKey(uri: Uri): string {
  const resource =
    uri.query || uri.fragment ? uri.with({ query: "", fragment: "" }) : uri;
  return resource.toString().replace(/\/$/, "");
}

/** Match each original URI once. The first occurrence is the most recent. */
export function recentFilesAfterChanges(
  recent: readonly Uri[],
  changes: readonly RecentFileChange[],
): string[] | undefined {
  const next = new Set<string>();
  let changed = false;
  for (const uri of recent) {
    const resource = resourceKey(uri);
    const change = changes.find(({ oldUri }) => {
      const root = resourceKey(oldUri);
      return resource === root || resource.startsWith(`${root}/`);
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
