import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { agentId, close, expectAlive, open, openChat, startChat } from './helpers';

/**
 * The Blender service, live: a chat asks for a simple scene, the blender skill loads, the scene is
 * built in the chat's own Blender, the EEVEE render comes back as a picture and the glb export as a
 * file that downloads. Runs only when up.sh was given the service (STAGING_BLENDER_MCP_URL).
 */

const SHOTS = process.env.E2E_SHOTS_DIR ?? '';
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;
const THEMES = ['light', 'dark'] as const;

/** The rendered picture in the answer: an image button whose image has loaded at full width. */
async function expectRender(page: Page) {
  const pictures = page.getByRole('button', { name: /^View .* in dialog$/ });
  await expect(pictures.first(), 'the render is shown as a picture').toBeVisible({ timeout: 30_000 });
  const img = pictures.first().locator('img');
  await img.scrollIntoViewIfNeeded();
  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth), {
      message: 'the render loads',
    })
    .toBe(640);
}

/** The glb attachment, behind the "N files" toggle when several files came back. */
async function glbButton(page: Page) {
  const toggle = page.getByRole('button', { name: /^Show \d+ files$/ });
  if (await toggle.count()) {
    await toggle.first().click();
  }
  return page.getByRole('button', { name: /red-ball\.glb/ }).first();
}

test('a chat builds a Blender scene, shows the render and downloads the glb', async ({
  browser,
}, testInfo) => {
  test.setTimeout(300_000);
  const alex = await open(browser, 'alex', { viewport: { width: 1440, height: 900 } });
  const tools = await alex.api.get('/api/mcp/tools');
  const listed = JSON.stringify(tools.ok() ? await tools.json() : {});
  test.skip(!listed.includes('_mcp_blender'), 'no Blender service on this stack');

  const blender = await agentId(alex, 'Blender studio');
  const id = await startChat(alex, 'e2e-blender make a simple scene: a red ball on a floor', {
    url: `/c/new?agent_id=${blender}`,
    until: 'Blender done',
  });

  // The skill was loaded before the first Blender call, and the scene went through the live service.
  const res = await alex.api.get(`/api/messages/${id}`);
  const saved = JSON.stringify(await res.json());
  expect(saved, 'the blender skill was loaded').toContain('blender');
  expect(saved.indexOf('"skill"'), 'skill call first').toBeLessThan(
    saved.indexOf('execute_blender_code'),
  );

  await expectRender(alex.page);

  const file = await glbButton(alex.page);
  await expect(file, 'the glb is offered').toBeVisible();
  const [download] = await Promise.all([alex.page.waitForEvent('download'), file.click()]);
  expect(download.suggestedFilename()).toBe('red-ball.glb');
  const bytes = fs.readFileSync((await download.path())!);
  expect(bytes.subarray(0, 4).toString('latin1'), 'a binary glTF').toBe('glTF');
  expect(bytes.length).toBeGreaterThan(1000);
  // A second chat has a Blender of its own: it starts from the factory scene, not the ball.
  const other = await startChat(alex, 'e2e-blender-look what is in the scene?', {
    url: `/c/new?agent_id=${blender}`,
    until: 'Blender scene objects',
  });
  const look = JSON.stringify(await (await alex.api.get(`/api/messages/${other}`)).json());
  expect(look, 'the second chat sees the factory cube').toContain('Cube');
  expect(look, 'and not the first chat\'s ball').not.toMatch(/Blender scene objects:[^"]*Ball/);

  await expectAlive(alex);
  await close(alex);

  // The finished chat at a phone and a desktop width, light and dark.
  for (const vp of VIEWPORTS) {
    for (const theme of THEMES) {
      const s = await open(browser, 'alex', {
        viewport: { width: vp.width, height: vp.height },
        isMobile: vp.name === 'phone',
        hasTouch: vp.name === 'phone',
      });
      await s.context.addInitScript((value) => localStorage.setItem('color-theme', value), theme);
      await openChat(s, id);
      await expect(s.page.locator('html')).toHaveClass(theme === 'dark' ? /\bdark\b/ : /\blight\b/);
      await expectRender(s.page);
      const wide = await s.page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(wide, `no sideways scroll at ${vp.width}px`).toBeLessThanOrEqual(0);
      const pictures = s.page.getByRole('button', { name: /^View .* in dialog$/ });
      await pictures.first().scrollIntoViewIfNeeded();
      const name = `blender-${vp.name}-${theme}-${vp.width}x${vp.height}`;
      await s.page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
      const glb = await glbButton(s.page);
      await glb.scrollIntoViewIfNeeded();
      await s.page.screenshot({ path: testInfo.outputPath(`${name}-files.png`) });
      if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true });
        for (const suffix of ['', '-files']) {
          fs.copyFileSync(
            testInfo.outputPath(`${name}${suffix}.png`),
            path.join(SHOTS, `${name}${suffix}.png`),
          );
        }
      }
      await close(s);
    }
  }
});
