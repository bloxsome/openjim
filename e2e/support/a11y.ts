import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

const NAME_MISMATCH = 'label-content-name-mismatch';

/**
 * Whether the name of a control has the words on it, next to each other and in their order. axe finds that out too, but runs
 * the texts of blocks together ("Sun" above "27" is "Sun27" to it), so what it reports is looked at again as it is laid out.
 */
const nameHasItsText = (page: Page, selector: string) =>
  page.locator(selector).evaluate((control) => {
    const words = (text: string) => ` ${text.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
    return words(control.getAttribute('aria-label') ?? '').includes(words((control as HTMLElement).innerText));
  });

/** What a page must meet: WCAG 2.2 level A and AA, as far as a machine can tell. */
const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/** Fails with each broken rule and the elements that break it, e.g. text too faint to read. `where` names the screen. */
export async function expectAccessible(page: Page, where: string): Promise<void> {
  // A panel that is still fading in is too faint for a moment. What is replaced meanwhile never finishes, and what repeats never ends.
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => Number.isFinite(a.effect?.getComputedTiming().endTime)).map((a) => a.finished)));
  const { violations } = await new AxeBuilder({ page }).withTags(RULES).analyze();
  const found: string[] = [];
  for (const { id, help, nodes } of violations) {
    for (const node of nodes) {
      const selector = node.target.join(' ');
      if (id === NAME_MISMATCH && (await nameHasItsText(page, selector))) continue;
      found.push(`${id}: ${selector} (${node.failureSummary?.split('\n')[1]?.trim() ?? help})`);
    }
  }
  expect(found, `accessibility of ${where}`).toEqual([]);
}
