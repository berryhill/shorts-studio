import { test, showOverlay, createHumanCursor, zoomTo, resetCamera } from '@argo-video/cli';

test('video-01', async ({ page, narration }) => {
  test.setTimeout(90_000);

  // Load live Aegis Console fail-closed principal gate (zero credentials, strictly public view)
  await page.goto('/console', { waitUntil: 'domcontentloaded' });
  const heading = page.locator('#authentication-title').first();
  await heading.waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(1000);

  await narration.startRecording(page);
  const cursor = await createHumanCursor(page, { seed: 'aegis-v01', size: 28 });

  // Scene 1 (~4.5s): Hook on live Console
  narration.mark('hook');
  await showOverlay(page, 'hook', 2600);
  await cursor.moveTo(heading, { durationMs: 1100 });
  await page.waitForTimeout(800);

  // Scene 2 (~5.2s): Highlight the principal authentication boundary
  narration.mark('gate');
  const signInBtn = page.getByRole('button', { name: /Sign in as the Aegis principal/i }).first();
  if (await signInBtn.isVisible().catch(() => false)) {
    await cursor.moveTo(signInBtn, { durationMs: 1000 });
    await zoomTo(page, signInBtn, { scale: 1.25, durationMs: 1100, holdMs: 1100 });
  }
  await showOverlay(page, 'gate', 2200);
  await resetCamera(page);

  // Scene 3 (~3.8s): Clean outro
  narration.mark('outro');
  await page.mouse.wheel(0, 120);
  await page.waitForTimeout(900);
  await page.mouse.wheel(0, -120);
  await showOverlay(page, 'outro', 2600);

  await cursor.dispose();
});
