import { afterEach, expect, rs, test } from "@rstest/core";
import { saveBlob } from "../src/save_file";

const blob = new Blob(["1\nHydrogen\nH 0 0 0\n"]);
const filename = "hydrogen.xyz";

afterEach(() => {
  rs.unstubAllGlobals();
});

function installPicker() {
  const writable = {
    write: rs.fn(async (_data: Blob) => {}),
    close: rs.fn(async () => {}),
    abort: rs.fn(async () => {}),
  };
  const showSaveFilePicker = rs.fn(async () => ({
    createWritable: async () => writable,
  }));
  rs.stubGlobal("window", { showSaveFilePicker });
  return { showSaveFilePicker, writable };
}

test("the picker writes the blob and closes once", async () => {
  const { showSaveFilePicker, writable } = installPicker();
  const types = [{ accept: { "chemical/x-xyz": [".xyz"] } }];
  await saveBlob(blob, filename, { types });
  expect(showSaveFilePicker).toHaveBeenCalledWith({
    suggestedName: filename,
    types,
  });
  expect(writable.write).toHaveBeenCalledWith(blob);
  expect(writable.close).toHaveBeenCalledTimes(1);
  expect(writable.abort).not.toHaveBeenCalled();
});

test.each([false, true])(
  "failed writes abort without committing and preserve the error (abort fails: %s)",
  async (abortFails) => {
    const { writable } = installPicker();
    const error = new Error("disk full");
    writable.write.mockRejectedValueOnce(error);
    if (abortFails) writable.abort.mockRejectedValueOnce(new Error("closed"));

    await expect(saveBlob(blob, filename)).rejects.toBe(error);
    expect(writable.abort).toHaveBeenCalledTimes(1);
    expect(writable.close).not.toHaveBeenCalled();
  },
);

test("picker cancellation propagates without starting a download", async () => {
  const { showSaveFilePicker } = installPicker();
  const cancelled = new DOMException("cancelled", "AbortError");
  showSaveFilePicker.mockRejectedValueOnce(cancelled);
  await expect(saveBlob(blob, filename)).rejects.toBe(cancelled);
});

test("without a picker the anchor downloads the requested file", async () => {
  const anchor = { href: "", download: "", click: rs.fn() };
  rs.stubGlobal("window", {});
  rs.stubGlobal("document", { createElement: () => anchor });
  await saveBlob(blob, filename);
  expect(anchor.download).toBe(filename);
  expect(anchor.href).toMatch(/^blob:/);
  expect(anchor.click).toHaveBeenCalledTimes(1);
});
