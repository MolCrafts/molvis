import { fileURLToPath } from "node:url";
import { expect, test, type WebSocketRoute } from "@playwright/test";
import { accessibilityViolations } from "./axe";

import { loadWater } from "./structure";

for (const loaded of [true, false]) {
  test(`C7.4 controller loss keeps local preview actions ${loaded ? "enabled for a loaded structure" : "disabled without a structure"}`, async ({
    page,
    baseURL,
  }) => {
    const controller = new URL("/controller", baseURL);
    controller.protocol = "ws:";
    let onReady!: (route: WebSocketRoute) => void;
    const connected = new Promise<WebSocketRoute>((resolve) => {
      onReady = resolve;
    });
    await page.routeWebSocket(controller.href, (socket) => {
      socket.onMessage((raw) => {
        if (typeof raw !== "string") return;
        const message = JSON.parse(raw);
        // Like the Python server: ready, then the scene to restore (none here).
        // The page's reply shows that it runs the controller's requests.
        if (message.type === "hello") {
          socket.send(JSON.stringify({ type: "ready" }));
          socket.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              method: "scene.apply_state",
              params: { pipeline: [], frames: null },
            }),
          );
        }
        if (message.id === 1 && message.result?.success) onReady(socket);
      });
    });
    const query = new URLSearchParams({
      surface: "preview",
      ws_url: controller.href,
    });
    if (loaded) query.set("demo", "1");
    await page.goto(`/?${query}`);
    const socket = await connected;
    const toolbar = page.getByRole("toolbar");
    const checkActions = async () => {
      for (const name of [
        /^Reset view/,
        /^Zoom in/,
        /^Zoom out/,
        "Orthographic projection",
        "Spin",
        "Style",
        "Export",
      ]) {
        await expect(toolbar.getByRole("button", { name })).toBeEnabled({
          enabled: loaded,
        });
      }
    };
    await checkActions();
    await socket.close({ code: 1001, reason: "kernel stopped" });
    await expect(
      toolbar.getByRole("button", { name: "Reconnect" }),
    ).toBeEnabled();
    await checkActions();
  });
}

test("C5.1 load a structure and inspect a selection from its atom data", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  await page
    .getByRole("button", { name: "Source water.xyz · 3 frames" })
    .click();
  await expect(page.getByText("3 frames / 3 atoms")).toBeVisible();
  await page.getByRole("tab", { name: "Select (2)", exact: true }).click();
  await page.getByRole("button", { name: "Expression selection" }).click();
  await page
    .getByRole("textbox", { name: "Selection expression" })
    .fill("element == 'H'");
  await page.getByRole("button", { name: "Apply expression" }).click();
  await expect(page.getByText("2 / 3 · Å", { exact: true })).toBeVisible();
});

test("C8.2 every interaction mode opens from the keyboard with visible focus", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  let tab = page.getByRole("tab", { name: "View (1)", exact: true });
  await tab.focus();
  for (const mode of ["Select", "Edit", "Measure", "Move", "View"]) {
    await tab.press("ArrowDown");
    tab = page.getByRole("tab", { name: new RegExp(`^${mode} \\(`) });
    await expect(tab).toBeFocused();
    await tab.press("Enter");
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByRole("tabpanel", { name: mode, exact: true }),
    ).toBeVisible();
    expect(
      await tab.evaluate(
        (el) =>
          el.matches(":focus-visible") ||
          !!el.closest("[data-fui-focus-visible]"),
      ),
    ).toBe(true);
    const panel = page.getByRole("tabpanel", { name: mode, exact: true });
    if (mode === "Select") {
      await panel
        .getByRole("button", { name: "Expression selection" })
        .press("Enter");
      await expect(
        panel.getByRole("textbox", { name: "Selection expression" }),
      ).toBeVisible();
    } else if (mode === "Edit") {
      await panel
        .getByRole("button", { name: "SMILES", exact: true })
        .press("Enter");
      await expect(
        panel.getByRole("button", { name: "SMILES", exact: true }),
      ).toHaveAttribute("aria-expanded", "true");
    } else if (mode === "Measure") {
      await expect(
        panel.getByRole("region", { name: "Measurements" }),
      ).toContainText("Select atoms in order to measure.");
    } else if (mode === "Move") {
      const rotate = panel.getByRole("button", { name: /Rotate/ });
      await rotate.press("Enter");
      await expect(rotate).toHaveAttribute("aria-pressed", "true");
    } else {
      await panel
        .getByRole("button", { name: "Add source or modifier" })
        .press("Enter");
      await expect(
        page.getByRole("menu", { name: "Pipeline add menu" }),
      ).toBeVisible();
      await page.keyboard.press("Escape");
    }
    await tab.focus();
  }
});

for (const fixture of [
  { name: "water bond", distances: ["0.80 Å"] },
  {
    name: "dopamine at the frame camera",
    distances: ["2.78 Å", "7.81 Å", "2.48 Å"],
  },
])
  test(`Frame 07 · C9.1 distance tags clear their measured segments for ${fixture.name}`, async ({
    page,
    baseURL,
  }) => {
    // Babylon paints the tags on a transparent GUI texture. Measure the painted
    // background through its center so the clearance includes the tag padding.
    await page.addInitScript(() => {
      const observe = (
        prototype: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
      ) => {
        const paint = prototype.fillText;
        prototype.fillText = function (text, x, y, maxWidth) {
          paint.call(this, text, x, y, maxWidth);
          if (!text.endsWith(" Å")) return;
          const metrics = this.measureText(text);
          const matrix = this.getTransform();
          const a = matrix.transformPoint({
            x: x - metrics.actualBoundingBoxLeft,
            y: y - metrics.actualBoundingBoxAscent,
          });
          const b = matrix.transformPoint({
            x: x + metrics.actualBoundingBoxRight,
            y: y + metrics.actualBoundingBoxDescent,
          });
          const cx = Math.floor((a.x + b.x) / 2),
            cy = Math.floor((a.y + b.y) / 2);
          const { width, height } = this.canvas;
          const row = this.getImageData(0, cy, width, 1).data;
          const column = this.getImageData(cx, 0, 1, height).data;
          let left = cx,
            right = cx,
            top = cy,
            bottom = cy;
          while (left > 0 && row[4 * (left - 1) + 3]) left--;
          while (right + 1 < width && row[4 * (right + 1) + 3]) right++;
          while (top > 0 && column[4 * (top - 1) + 3]) top--;
          while (bottom + 1 < height && column[4 * (bottom + 1) + 3]) bottom++;
          Reflect.set(window, `painted-${text}`, {
            left: left / width,
            top: top / height,
            right: (right + 1) / width,
            bottom: (bottom + 1) / height,
          });
        };
      };
      observe(CanvasRenderingContext2D.prototype);
      observe(OffscreenCanvasRenderingContext2D.prototype);
    });
    // Use the controller's camera projection to locate the displayed atoms.
    // Picking and clearing both go through the canvas pointer handlers.
    const controller = new URL("/controller", baseURL);
    controller.protocol = "ws:";
    let onReady!: (route: WebSocketRoute) => void;
    const connected = new Promise<WebSocketRoute>((resolve) => {
      onReady = resolve;
    });
    await page.routeWebSocket(controller.href, (socket) => {
      socket.onMessage((raw) => {
        if (typeof raw === "string" && JSON.parse(raw).type === "hello") {
          socket.send(JSON.stringify({ type: "ready" }));
          onReady(socket);
        }
      });
    });
    if (fixture.distances.length === 1)
      await loadWater(page, baseURL, { controller });
    else {
      await page.goto(
        `/?${new URLSearchParams({ demo: "1", ws_url: controller.href })}`,
      );
      await expect(
        page.getByRole("button", { name: "Source Dopamine" }),
      ).toBeVisible();
    }
    await page.getByRole("tab", { name: "Measure (5)", exact: true }).click();
    const socket = await connected;
    const projection = new Promise<[number, number, number][]>(
      (resolve, reject) => {
        socket.onMessage((raw) => {
          if (typeof raw !== "string") return;
          const reply = JSON.parse(raw);
          if (reply.id !== 1) return;
          if (reply.error) reject(new Error(reply.error.message));
          else resolve(reply.result.points);
        });
      },
    );
    socket.send(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "camera.project",
        params: {
          indices: Array.from(
            { length: fixture.distances.length + 1 },
            (_, i) => i,
          ),
        },
      }),
    );
    const viewer = page.getByRole("region", {
      name: "MolVis molecular viewer",
    });
    const canvas = viewer.locator("canvas:visible");
    const points = await projection;
    for (const [x, y] of points) await canvas.click({ position: { x, y } });
    const scene = await canvas.boundingBox();
    if (!scene) throw Error("Missing stage canvas");
    for (const [index, value] of fixture.distances.entries()) {
      const measurement = viewer.getByRole("cell", {
        name: value,
        exact: true,
      });
      await expect(measurement).toBeVisible();
      const readout = await measurement.boundingBox();
      if (!readout) throw Error("Missing measurement box");
      const ink = await (
        await page.waitForFunction(
          (value) => Reflect.get(window, `painted-${value}`),
          value,
        )
      ).jsonValue();
      const [start, end] = points.slice(index, index + 2);
      const dx = end[0] - start[0],
        dy = end[1] - start[1];
      // Every corner of the painted text must be on the same side of the connector.
      const sides = [ink.left, ink.right].flatMap((x) =>
        [ink.top, ink.bottom].map(
          (y) =>
            ((x * scene.width - start[0]) * dy -
              (y * scene.height - start[1]) * dx) /
            Math.hypot(dx, dy),
        ),
      );
      expect(Math.max(Math.min(...sides), -Math.max(...sides))).toBeGreaterThan(
        1,
      );
      expect(readout.x).toBeGreaterThanOrEqual(scene.x + scene.width);
      expect(
        await measurement.evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBe(true);
    }
    await canvas.click({ position: { x: 24, y: 100 } });
    await expect(
      viewer.getByRole("cell", { name: fixture.distances[0], exact: true }),
    ).toBeHidden();
  });

test("C5.2 C8.2 add, reorder by keyboard and remove a pipeline modifier", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  await page
    .getByRole("button", { name: "Add source or modifier" })
    .press("Enter");
  await page
    .getByRole("menuitem", { name: "Slice", exact: true })
    .press("Enter");
  await page
    .getByRole("button", { name: "Add source or modifier" })
    .press("Enter");
  await page
    .getByRole("menuitem", { name: "Replicate", exact: true })
    .press("Enter");
  const peer = page.getByRole("button", {
    name: "Reorder Replicate",
    exact: true,
  });
  await expect(peer).toBeVisible();
  const slice = page.getByRole("button", {
    name: "Reorder Slice",
    exact: true,
  });
  const handles = page.getByRole("button", { name: /^Reorder / });
  await expect(slice).toBeVisible();
  const order = () =>
    handles.evaluateAll((nodes) =>
      nodes.map((n) => n.getAttribute("aria-label")),
    );
  const before = await order();
  await slice.press("Space");
  const live = page.getByRole("status").filter({ hasText: /Draggable item/ });
  await expect(live).toContainText(/was (picked up|moved)/);
  await page.keyboard.press("ArrowDown");
  await expect
    .poll(async () => {
      const moved = (await live.textContent())?.match(
        /Draggable item (.+) was moved over droppable area (.+)\./,
      );
      return !!moved && moved[1] !== moved[2];
    })
    .toBe(true);
  await page.keyboard.press("Space");
  await expect.poll(order).not.toEqual(before);
  await page.getByRole("button", { name: "Slice", exact: true }).click();
  await page
    .getByRole("button", { name: "Remove selected modifier" })
    .press("Enter");
  await expect(slice).toHaveCount(0);
});

test("C5.1 C8.4 trajectory controls seek frames and announce playback state", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  const frame = page.getByRole("slider", { name: "Trajectory frame" });
  const transport = page.getByRole("toolbar", { name: "Trajectory playback" });
  await transport.getByRole("button", { name: "Last frame" }).click();
  await expect(frame).toHaveValue("2");
  await transport
    .getByRole("button", { name: "Previous frame" })
    .press("Enter");
  await expect(frame).toHaveValue("1");
  await page
    .getByRole("combobox", { name: "Playback speed" })
    .selectOption("2");
  await transport
    .getByRole("button", { name: "Play trajectory" })
    .press("Enter");
  await expect(transport.getByRole("status")).toHaveText("Playing at 2×");
  await transport
    .getByRole("button", { name: "Pause trajectory" })
    .press("Enter");
  await expect(transport.getByRole("status")).toHaveText("Paused at 2×");
});
for (const theme of ["light", "dark"] as const) {
  test(`C8.1 loaded tools and compute panels meet WCAG AA in ${theme} mode`, async ({
    page,
    baseURL,
  }) => {
    await page.setViewportSize(
      theme === "dark"
        ? { width: 2560, height: 1291 }
        : { width: 1440, height: 900 },
    );
    await page.emulateMedia({ colorScheme: theme });
    await loadWater(page, baseURL);
    await page
      .getByRole("button", { name: "Source water.xyz · 3 frames" })
      .click();
    expect(await accessibilityViolations(page)).toEqual([]);
    await page.getByRole("button", { name: "Close tools panel" }).click();
    await page.getByRole("button", { name: "Open compute panel" }).click();
    await expect(
      page.getByRole("tab", { name: "Compute", exact: true }),
    ).toBeVisible();
    expect(await accessibilityViolations(page)).toEqual([]);
  });
}

test("C5.1 C8.2 the Edit tools arm molecular stamps from SMILES and a PubChem record", async ({
  page,
  baseURL,
}) => {
  await loadWater(page, baseURL);
  await page.getByRole("tab", { name: "Edit (3)", exact: true }).press("Enter");
  await page
    .getByRole("button", { name: "Double bond", exact: true })
    .press("Enter");
  await expect(
    page.getByRole("button", { name: "Double bond", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("button", { name: "SMILES", exact: true })
    .press("Enter");
  const smiles = page.getByRole("textbox", { name: "SMILES string" });
  await smiles.fill("CO");
  await smiles.press("Enter");
  // A SMILES string enters flat; the pipeline's modifiers make it 3D.
  await expect(
    page.getByRole("status").filter({ hasText: "Molecule ready" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Download", exact: true })
    .press("Enter");
  const url =
    "https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/2244/record/SDF?record_type=3d";
  await page.route(url, (route) =>
    route.fulfill({
      path: fileURLToPath(
        new URL("../../docs/assets/aspirin.sdf", import.meta.url),
      ),
      contentType: "chemical/x-mdl-sdfile",
    }),
  );
  const compound = page.getByRole("textbox", { name: "Name/CID" });
  await compound.fill("2244");
  const response = page.waitForResponse(url);
  await compound.press("Enter");
  expect((await response).status()).toBe(200);
  await expect(
    page.getByRole("status").filter({ hasText: "3D structure ready" }),
  ).toBeVisible();
  const canvas = page
    .getByRole("region", { name: "MolVis molecular viewer" })
    .locator("canvas:visible")
    .first();
  await canvas.click({ position: { x: 160, y: 150 } });
  await expect(page.getByRole("button", { name: /^Undo \(/ })).toBeEnabled();
});
