import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";

/**
 * C8.1: WCAG 2.1 AA violations on the page, one line each.
 *
 * A surface that is still fading in is measured at partial opacity, so the
 * scan waits for finite animations to end.
 */
export async function accessibilityViolations(page: Page): Promise<string[]> {
  await page.evaluate(async () => {
    const frame = () =>
      new Promise((resolve) => requestAnimationFrame(resolve));
    for (let waited = 0; waited < 120; waited++) {
      await frame();
      // A document does not list the animations inside its shadow roots.
      const roots: (Document | ShadowRoot)[] = [document];
      for (const root of roots)
        for (const element of root.querySelectorAll("*"))
          if (element.shadowRoot) roots.push(element.shadowRoot);
      const running = roots
        .flatMap((root) => root.getAnimations())
        .filter(
          (animation) =>
            animation.playState === "running" &&
            Number.isFinite(
              animation.effect?.getComputedTiming().endTime as number,
            ),
        );
      // An overlay starts its animation a frame after it mounts.
      if (running.length === 0 && waited >= 2) return;
      await Promise.all(
        running.map((animation) => animation.finished.catch(() => undefined)),
      );
    }
  });
  const scan = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const failures: string[] = [];
  for (const { id, nodes } of scan.violations) {
    // Axe cannot see Tabster's focusin redirect. Resolve all the reported nodes
    // before focusing any of them: focus can mount a tooltip and change the
    // positional selectors Axe generated for the other nodes.
    const candidates = nodes.filter(
      (node) =>
        id === "aria-hidden-focus" &&
        node.html.includes("data-tabster-dummy") &&
        node.target.length === 1 &&
        typeof node.target[0] === "string",
    );
    const verified = candidates.length
      ? await page.evaluate(
          (selectors) => {
            const previous = document.activeElement;
            const elements = selectors.map((selector) =>
              document.querySelector(selector),
            );
            const forwarded = elements.map((element) => {
              if (
                !(element instanceof HTMLElement) ||
                !element.matches(
                  'i:empty[data-tabster-dummy][role="none"][aria-hidden="true"]',
                )
              )
                return false;
              element.focus({ preventScroll: true });
              const next = document.activeElement;
              return (
                next instanceof HTMLElement &&
                next !== element &&
                !next.closest('[aria-hidden="true"]')
              );
            });
            if (previous instanceof HTMLElement)
              previous.focus({ preventScroll: true });
            return forwarded;
          },
          candidates.map((node) => String(node.target[0])),
        )
      : [];
    for (const node of nodes) {
      if (verified[candidates.indexOf(node)]) continue;
      failures.push(`${id}: ${node.html} (${node.failureSummary})`);
    }
  }
  return failures;
}
