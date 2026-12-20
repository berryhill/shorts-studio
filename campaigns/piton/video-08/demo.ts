import { test, showOverlay, createHumanCursor, zoomTo, resetCamera } from '@argo-video/cli';

test('video-08', async ({ page, narration }) => {
  test.setTimeout(120_000);

  // Open existing multi-part project strictly read-only (zero DB mutations)
  await page.goto('/projects/31661277-b257-4bd5-9e59-62af39e77e74', { waitUntil: 'domcontentloaded' });
  const partBtn = page.getByRole('button', { name: 'Corner Connector 3-Way' }).first();
  await partBtn.waitFor({ state: 'visible', timeout: 30_000 });
  await partBtn.click();

  const canvas = page.locator('canvas').first();
  await canvas.waitFor({ state: 'visible', timeout: 30_000 });
  await page.waitForTimeout(4500);

  const focusBtn = page.getByRole('button', { name: /Focus/i }).first();
  if (await focusBtn.isVisible().catch(() => false)) {
    await focusBtn.click();
    await page.waitForTimeout(500);
  }

  await narration.startRecording(page);
  const cursor = await createHumanCursor(page, { seed: 'piton-v08', size: 32 });

  const orbit = async (dxTotal: number, dyAmp: number, steps: number, stepWaitMs: number) => {
    const box = await canvas.boundingBox();
    if (!box) return;
    const cx = box.x + box.width * 0.5;
    const cy = box.y + box.height * 0.5;
    await page.mouse.move(cx - dxTotal * 0.45, cy);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(
        cx - dxTotal * 0.45 + (dxTotal * i) / steps,
        cy - Math.sin((i / steps) * Math.PI) * dyAmp,
        { steps: 1 }
      );
      await page.waitForTimeout(stepWaitMs);
    }
    await page.mouse.up();
  };

  // Scene 1 (~6.5s): Hook + smooth 3D orbit
  narration.mark('m_drive_start');
  await showOverlay(page, 'm_drive_start', 2000);
  await orbit(300, 50, 14, 40);

  // Scene 2 (~6.5s): Zoom onto B-rep solid + orbit
  narration.mark('m_explode_start');
  await showOverlay(page, 'm_explode_start', 1800);
  await zoomTo(page, canvas, { scale: 1.35, durationMs: 1100, holdMs: 800 });
  await orbit(-240, 35, 12, 40);
  await resetCamera(page);

  // Scene 3 (~7.5s): Realistic shading + Iso/Top views
  narration.mark('m_sec_start');
  await showOverlay(page, 'm_sec_start', 1800);
  const realisticBtn = page.getByRole('button', { name: /^Realistic$/i }).first();
  if (await realisticBtn.isVisible().catch(() => false)) {
    await cursor.click(realisticBtn);
    await page.waitForTimeout(600);
  }
  await orbit(280, 50, 12, 40);
  const topBtn = page.getByRole('button', { name: /^Top$/i }).first();
  if (await topBtn.isVisible().catch(() => false)) {
    await cursor.click(topBtn);
    await page.waitForTimeout(700);
  }
  const isoBtn = page.getByRole('button', { name: /^Iso$/i }).first();
  if (await isoBtn.isVisible().catch(() => false)) {
    await cursor.click(isoBtn);
    await page.waitForTimeout(500);
  }

  // Scene 4 (~6.0s): Hero zoom finale
  narration.mark('m_pbr_start');
  await zoomTo(page, canvas, { scale: 1.3, durationMs: 1000, holdMs: 900 });
  await orbit(200, 25, 10, 40);
  await showOverlay(page, 'm_pbr_start', 2000);

  await cursor.dispose();
});
