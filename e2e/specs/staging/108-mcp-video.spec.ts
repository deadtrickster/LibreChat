import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { agentId, close, expectAlive, open, openChat, startChat } from './helpers';

/**
 * A clip an MCP tool returns, as Blender's `render_animation` does: the clip as an embedded
 * resource and one still beside it. The clip is a message attachment drawn as an inline player,
 * muted and looping, with the still as its poster and drawn nowhere else, and a download that
 * hands back the tool's bytes. One chat gets an MP4 (H.264), one a WebM (VP9).
 */

const SHOTS = process.env.E2E_SHOTS_DIR ?? '';
const VIEWPORTS = [
  { name: 'phone', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
] as const;
const THEMES = ['light', 'dark'] as const;
const CLIPS = [
  { format: 'mp4', cue: 'e2e-anim render the orbit', magic: 'ftyp', at: 4 },
  { format: 'webm', cue: 'e2e-anim-webm render the orbit', magic: '\x1aE\xdf\xa3', at: 0 },
] as const;

/** The clip's player once its bytes are in: the fixture is 320x180. */
async function expectPlayer(page: Page, filename: string): Promise<Locator> {
  const box = page.getByTestId('attachment-video');
  await expect(box, 'the clip is drawn as a player').toHaveCount(1, { timeout: 30_000 });
  await box.scrollIntoViewIfNeeded();
  const player = box.locator('video');
  await expect(player).toHaveAttribute('controls', '');
  await expect(player).toHaveAttribute('loop', '');
  await expect(player).toHaveAttribute('playsinline', '');
  await expect(player).toHaveAttribute('aria-label', filename);
  expect(await player.evaluate((el) => (el as HTMLVideoElement).muted), 'muted').toBe(true);
  await expect
    .poll(() => player.evaluate((el) => (el as HTMLVideoElement).readyState), {
      message: 'the browser reads the clip',
      timeout: 15_000,
    })
    .toBeGreaterThanOrEqual(1);
  expect(
    await player.evaluate((el) => [
      (el as HTMLVideoElement).videoWidth,
      (el as HTMLVideoElement).videoHeight,
    ]),
  ).toEqual([320, 180]);
  return player;
}

test('an MCP tool’s clip plays inline with its still as the poster, and downloads', async ({
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const alex = await open(browser, 'alex', { viewport: { width: 1440, height: 900 } });
  const cad = await agentId(alex, 'CAD designer');
  const chats: { format: string; id: string }[] = [];

  for (const clip of CLIPS) {
    const filename = `orbit.${clip.format}`;
    const id = await startChat(alex, clip.cue, {
      url: `/c/new?agent_id=${cad}`,
      until: 'Tool finished',
    });
    chats.push({ format: clip.format, id });

    // Stored as a message attachment of the clip's own type.
    const saved = JSON.stringify(await (await alex.api.get(`/api/messages/${id}`)).json());
    expect(saved, 'the clip is an attachment').toContain(`"filename":"${filename}"`);
    expect(saved).toContain(`"type":"video/${clip.format}"`);

    const player = await expectPlayer(alex.page, filename);

    // The poster is the tool's still, and the still is not drawn a second time.
    const poster = await player.getAttribute('poster');
    expect(poster, 'the still is the poster').toBeTruthy();
    const still = await alex.page.request.get(poster!);
    expect(still.ok()).toBeTruthy();
    expect((await still.body()).subarray(1, 4).toString('latin1')).toBe('PNG');
    await expect(alex.page.getByTestId('attachment-images')).toHaveCount(0);

    // The download hands back the tool's bytes.
    const button = alex.page.getByRole('button', { name: `Download ${filename}` });
    await expect(button).toBeVisible();
    const [download] = await Promise.all([alex.page.waitForEvent('download'), button.click()]);
    expect(download.suggestedFilename()).toBe(filename);
    const bytes = fs.readFileSync((await download.path())!);
    expect(bytes.subarray(clip.at, clip.at + 4).toString('latin1')).toBe(clip.magic);
  }

  await expectAlive(alex);
  await close(alex);

  for (const { format, id } of chats) {
    for (const vp of VIEWPORTS) {
      for (const theme of THEMES) {
        const s = await open(browser, 'alex', {
          viewport: { width: vp.width, height: vp.height },
          isMobile: vp.name === 'phone',
          hasTouch: vp.name === 'phone',
        });
        await s.context.addInitScript((value) => localStorage.setItem('color-theme', value), theme);
        await openChat(s, id);
        await expect(s.page.locator('html')).toHaveClass(
          theme === 'dark' ? /\bdark\b/ : /\blight\b/,
        );
        // Not played: the shot shows the poster, as the chat does until the person presses play.
        await expectPlayer(s.page, `orbit.${format}`);
        const wide = await s.page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        );
        expect(wide, `no sideways scroll at ${vp.width}px`).toBeLessThanOrEqual(0);
        await s.page
          .getByRole('button', { name: `Download orbit.${format}` })
          .scrollIntoViewIfNeeded();
        const name = `mcp-video-${format}-${vp.name}-${theme}-${vp.width}x${vp.height}`;
        await s.page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
        if (SHOTS) {
          fs.mkdirSync(SHOTS, { recursive: true });
          fs.copyFileSync(testInfo.outputPath(`${name}.png`), path.join(SHOTS, `${name}.png`));
        }
        await close(s);
      }
    }
  }
});
