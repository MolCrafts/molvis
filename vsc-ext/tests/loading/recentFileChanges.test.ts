import * as assert from "node:assert/strict";
import type { Uri } from "vscode";
import { recentFilesAfterChanges } from "../../src/extension/loading/recentFileChanges";

function uri(path: string, scheme = "file", authority = ""): Uri {
  return {
    path,
    scheme,
    authority,
    with: (change: { path: string }) => uri(change.path, scheme, authority),
    // VS Code normalizes hosts and drive letters when serializing for storage.
    toString: () => {
      const storedPath = path.replace(/^\/[A-Z]:\//, (s) => s.toLowerCase());
      return `${scheme}://${authority.toLowerCase()}${storedPath}`;
    },
  } as Uri;
}

suite("Recent file changes", () => {
  for (const [name, stored, event, elsewhere] of [
    ["drive", uri("/c:/data"), uri("/C:/data"), uri("/d:/data")],
    [
      "UNC host",
      uri("/share/data", "file", "lab"),
      uri("/share/data", "file", "LAB"),
      uri("/share/data", "file", "other"),
    ],
    [
      "remote host",
      uri("/data", "vscode-remote", "ssh-remote+lab"),
      uri("/data", "vscode-remote", "ssh-remote+LAB"),
      uri("/Data", "vscode-remote", "ssh-remote+lab"),
    ],
  ] as const) {
    test(`matches a live ${name} against its stored spelling`, () => {
      const child = (folder: Uri, file: string) =>
        folder.with({ path: `${folder.path}/${file}` });
      const file = child(stored, "a.xyz");
      const other = child(elsewhere, "a.xyz");
      const recent = [file, other, child(stored, "sub/b.cif")];
      const moved = stored.with({ path: `${stored.path}-moved` });
      const oldFile = child(event, "a.xyz");
      const newFile = child(stored, "new.xyz");
      assert.equal(String(oldFile), String(file));
      assert.deepEqual(
        [
          recentFilesAfterChanges(recent, [
            { oldUri: oldFile, newUri: newFile },
          ]),
          recentFilesAfterChanges(recent, [{ oldUri: oldFile }]),
          recentFilesAfterChanges(recent, [{ oldUri: event, newUri: moved }]),
          recentFilesAfterChanges(recent, [{ oldUri: event }]),
        ],
        [
          [newFile, other, recent[2]].map(String),
          recent.slice(1).map(String),
          [child(moved, "a.xyz"), other, child(moved, "sub/b.cif")].map(String),
          [String(other)],
        ],
      );
    });
  }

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
