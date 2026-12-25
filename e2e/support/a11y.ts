import { AxeBuilder } from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** What a page must meet: WCAG 2.2 level A and AA, as far as a machine can tell. */
const RULES = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/**
 * Fails with each broken rule and the elements that break it, e.g. text too faint to read. `where` names the screen;
 * `except` names rules that a known shortcoming of the screens still breaks.
 */
export async function expectAccessible(page: Page, where: string, except: string[] = []): Promise<void> {
  const { violations } = await new AxeBuilder({ page }).withTags(RULES).disableRules(except).analyze();
  const found = violations.flatMap((v) => v.nodes.map((node) => `${v.id}: ${node.target.join(' ')} (${node.failureSummary?.split('\n')[1]?.trim() ?? v.help})`));
  expect(found, `accessibility of ${where}`).toEqual([]);
}
