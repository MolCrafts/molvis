import * as assert from "assert";
import { parsePluginSources } from "../../src/extension/pluginSources";

suite("molvis.plugins", () => {
  test("trims and deduplicates in order and identifies each ignored entry", () => {
    const lines: string[] = [];
    const plugins = parsePluginSources(
      [" a/b@v1 ", "", null, 7, "c/d", "a/b@v1", "  ", "a/b@v2"],
      { info: (line) => lines.push(line) },
    );
    assert.deepStrictEqual(plugins, ["a/b@v1", "c/d", "a/b@v2"]);
    assert.strictEqual(lines.length, 4);
    assert.match(lines[0], /molvis\.plugins\[1\].*""/);
    assert.match(lines[1], /molvis\.plugins\[2\].*null/);
    assert.match(lines[2], /molvis\.plugins\[3\].*7/);
    assert.match(lines[3], /molvis\.plugins\[6\].*" {2}"/);
  });

  test("empty and absent settings are silent and a malformed list is reported", () => {
    const lines: string[] = [];
    const logger = { info: (line: string) => lines.push(line) };
    assert.deepStrictEqual(parsePluginSources([], logger), []);
    assert.deepStrictEqual(parsePluginSources(undefined, logger), []);
    assert.strictEqual(lines.length, 0);
    assert.deepStrictEqual(parsePluginSources("a/b", logger), []);
    assert.match(lines[0], /molvis\.plugins.*array/);
  });
});
