/** Open the browser's file chooser in the originating command's user gesture. */
export function chooseFile(accept: string, open: (file: File) => void) {
  const picker = document.createElement("input");
  picker.type = "file";
  picker.accept = accept;
  picker.onchange = () => {
    const file = picker.files?.[0];
    if (file) open(file);
  };
  picker.click();
}
