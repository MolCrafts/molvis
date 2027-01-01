# Mobile web and PWA

The React host (`page/`) is installable as a Progressive Web App and tuned for
phone-sized viewports. Embeds (notebook cells, VS Code webviews) do **not**
register the service worker; only the standalone `#root` document does.

## Install

1. Serve the page over **HTTPS** with the same COOP/COEP headers the dev server
   sets (`Cross-Origin-Opener-Policy: same-origin`,
   `Cross-Origin-Embedder-Policy: require-corp`). SharedArrayBuffer / WASM
   isolation depends on them.
2. Open the app in Chrome (Android / desktop) or Safari (iOS).
3. **Install** from the toolbar download icon when Chrome offers it, or
   **Settings → App**. On iOS: Safari Share → **Add to Home Screen**
   (toolbar shows a short guide).

Manifest: `page/public/manifest.webmanifest`. Service worker:
`page/public/sw.js`.

## Open from URL

| Query                                   | Effect                                                                                                            |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `https://<host>/?pdb=1CRN`              | Fetch RCSB `1CRN.pdb`                                                                                             |
| `https://<host>/?url=https://…/mol.pdb` | Fetch that URL (CORS required)                                                                                    |
| `?background=%23112233`                 | Set the canvas colour with six or eight hex digits (RGBA with eight). Omit the leading `#` or encode it as `%23`. |
| `?surface=preview`                      | Choose `full` (default), `preview` (read-only) or `canvas` (no controls).                                         |
| `?demo`, `?demo=1`, `?demo=true`        | Show the dopamine demo on an empty canvas. Use `?demo=0` or `?demo=false` to disable it.                          |

The page also checks these options in `window.__MOLVIS_VSCODE_INIT__.mount`.
An invalid background or surface leaves that setting at its default and logs a
console warning with the option name and value.

For a four-character RCSB ID in a link or the **Open structure** dialog,
MolVis tries the PDB file first. If RCSB returns HTTP 404, MolVis requests
the same entry as mmCIF (`.cif`). This lets you open large entries available
only as mmCIF. If a link contains an invalid ID or a URL that does not use
HTTP or HTTPS, the error identifies the value to correct.

## Open a structure by platform

| Platform                              | Best path                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------- |
| **Any browser**                       | Open file, or paste a PDB id / URL                                        |
| **Desktop Chrome / Edge (installed)** | Right-click → **Open with → MolVis** (`file_handlers` + `launchQueue`)    |
| **Android (installed)**               | System **Share → MolVis** (`share_target`) — more reliable than Open with |
| **iOS**                               | Open file from Files. **No** Open with, **no** Share to PWA               |
| **WeChat**                            | Attachments stay in WeChat. ··· → open in Safari/browser → Open file      |

## WeChat (微信)

WeChat’s in-app browser **cannot** register as a file handler for chat
attachments. Clicking a `.pdb` in a chat opens WeChat’s own preview, not MolVis.

What works:

1. **Open in system browser** (⋯ menu) → Open file.
2. On Android after install outside WeChat: Share from Downloads → MolVis.

A dismissible banner appears when `MicroMessenger` is in the user agent.

## Layout notes

- Below 1280px (1580px on coarse pointers) side panels become edge drawers.
- Coarse pointers start with the tools drawer **closed** so the canvas is
  full-bleed.
- Safe-area insets pad the chrome under notches / home indicators
  (`viewport-fit=cover`).
