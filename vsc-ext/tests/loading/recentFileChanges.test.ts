import * as assert from "node:assert/strict";
import type { Uri } from "vscode";
import { recentFilesAfterChanges } from "../../src/extension/loading/recentFileChanges";

function uri(path: string, scheme = "file", authority = ""): Uri {
  return {
    path,
    scheme,
    authority,
    with: (change: { path: string }) => uri(change.path, scheme, authority),
    toString: () => `${scheme}://${authority}${path}`,
  } as Uri;
}

suite("Recent file changes", () => {
  test("renames files in place using each original path once per batch", () => {
    const a = uri("/a.xyz");
    const b = uri("/b.xyz");
    const c = uri("/c.xyz");
    const other = uri("/other.mol");
    assert.deepEqual(
      recentFilesAfterChanges(
        [other, a, b],
        [
          { oldUri: a, newUri: b },
          { oldUri: b, newUri: c },
        ],
      ),
      [other, b, c].map(String),
    );
  });

  test("moves every descendant on the same remote without matching a sibling prefix", () => {
    const remote = (path: string) =>
      uri(path, "vscode-remote", "ssh-remote+lab");
    const sibling = remote("/database/a.xyz");
    const elsewhere = uri("/data/a.xyz", "vscode-remote", "ssh-remote+other");
    const local = uri("/data/a.xyz");
    assert.deepEqual(
      recentFilesAfterChanges(
        [
          remote("/data/a.xyz"),
          sibling,
          remote("/data/sub/b.mol"),
          elsewhere,
          local,
        ],
        [{ oldUri: remote("/data"), newUri: remote("/new/run") }],
      ),
      [
        remote("/new/run/a.xyz"),
        sibling,
        remote("/new/run/sub/b.mol"),
        elsewhere,
        local,
      ].map(String),
    );
  });

  test("deletes files and whole folders in one event", () => {
    const keep = uri("/database/x.xyz");
    const file = uri("/other.sdf");
    assert.deepEqual(
      recentFilesAfterChanges(
        [file, uri("/data/a.xyz"), keep, uri("/data/sub/b.cif")],
        [{ oldUri: file }, { oldUri: uri("/data/") }],
      ),
      [String(keep)],
    );
    assert.deepEqual(recentFilesAfterChanges([file], [{ oldUri: file }]), []);
  });

  test("keeps the most recent position when a move collides", () => {
    const a = uri("/a.xyz");
    const b = uri("/b.xyz");
    const other = uri("/other.mol");
    for (const recent of [
      [a, other, b],
      [b, other, a],
    ]) {
      assert.deepEqual(
        recentFilesAfterChanges(recent, [{ oldUri: a, newUri: b }]),
        [b, other].map(String),
      );
    }
  });

  test("unrelated or unchanged paths need no write or notification", () => {
    const file = uri("/database/a.xyz");
    assert.equal(
      recentFilesAfterChanges([file], [{ oldUri: uri("/data") }]),
      undefined,
    );
    assert.equal(
      recentFilesAfterChanges(
        [file],
        [{ oldUri: uri("/a.xyz"), newUri: file }],
      ),
      undefined,
    );
    assert.equal(
      recentFilesAfterChanges([file], [{ oldUri: file, newUri: file }]),
      undefined,
    );
  });
});
