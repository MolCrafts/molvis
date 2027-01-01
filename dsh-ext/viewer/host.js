/**
 * The page inside the MolVis iframe.
 *
 * The DSH page posts a file's bytes; this page hands them to `<molvis-viewer>`
 * as a Blob URL and reports back. Only the parent window of the same origin is
 * listened to.
 *
 *   parent -> frame   { type: "load", name, format, bytes, background }
 *                     { type: "theme", background }
 *   frame  -> parent  { type: "ready" }      listening, send the file
 *                     { type: "rendered" }   the structure is on screen
 *                     { type: "error", message }
 */
const CHANNEL = "molvis-dsh/1";

let viewer = null;
let sourceUrl = null;

function post(message) {
  window.parent.postMessage(
    { channel: CHANNEL, ...message },
    window.location.origin,
  );
}

function messageOf(error) {
  return error instanceof Error
    ? error.message
    : String(error ?? "MolVis failed");
}

function load({ format, bytes, background }) {
  viewer?.remove();
  if (sourceUrl !== null) URL.revokeObjectURL(sourceUrl);
  sourceUrl = URL.createObjectURL(new Blob([bytes]));

  const element = document.createElement("molvis-viewer");
  element.setAttribute("src", sourceUrl);
  if (format) element.setAttribute("format", format);
  element.setAttribute("controls", "view trajectory");
  element.setAttribute("width", "100%");
  element.setAttribute("height", "100%");
  if (background) element.setAttribute("background", background);
  element.addEventListener("molvis:ready", () => post({ type: "rendered" }));
  element.addEventListener("molvis:error", (event) =>
    post({ type: "error", message: messageOf(event.detail?.error) }),
  );
  viewer = element;
  document.body.append(element);
}

window.addEventListener("message", (event) => {
  if (event.source !== window.parent || event.origin !== window.location.origin)
    return;
  const message = event.data;
  if (
    message === null ||
    typeof message !== "object" ||
    message.channel !== CHANNEL
  )
    return;
  if (message.type === "load") load(message);
  else if (message.type === "theme" && viewer !== null && message.background)
    viewer.setAttribute("background", message.background);
});

// The MolVis build registers <molvis-viewer>. An element created before that is upgraded when it arrives.
import("./dist/main.js").catch((error) =>
  post({ type: "error", message: messageOf(error) }),
);
post({ type: "ready" });
