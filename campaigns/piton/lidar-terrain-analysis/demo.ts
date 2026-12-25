import { test } from '@argo-video/cli';

async function waitPainted(page: any): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((r) => {
        const timer = setTimeout(r, 250);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            clearTimeout(timer);
            r();
          })
        );
      })
  );
}

async function smoothTerrainOrbit(
  page: any,
  deltaX: number,
  deltaY: number,
  steps: number,
  stepMs: number
): Promise<void> {
  const canvas = page.locator('[data-testid="terrain-viewport"] canvas').first();
  const box = await canvas.boundingBox();
  if (!box) {
    await page.waitForTimeout(steps * stepMs);
    return;
  }
  const startX = box.x + box.width * 0.5;
  const startY = box.y + box.height * 0.48;
  await page.mouse.move(startX, startY);
  await page.mouse.down({ button: 'left' });
  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    const ease = u * u * (3 - 2 * u);
    await page.mouse.move(startX + deltaX * ease, startY + deltaY * ease);
    await page.waitForTimeout(stepMs);
    await waitPainted(page);
  }
  await page.mouse.up({ button: 'left' });
  await waitPainted(page);
}

test('lidar-terrain-analysis', async ({ page, narration }) => {
  test.setTimeout(300_000);

  // STRICT READ-ONLY GUARD: Intercept workspace writes in RAM so zero test projects clutter SQLite.
  let virtualWorkspaceVersion = 1;
  await page.route('**/api/workspace**', async (route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD') {
      await route.continue();
      return;
    }
    let nextVersion = ++virtualWorkspaceVersion;
    try {
      const body = route.request().postDataJSON() as any;
      if (body && Number.isSafeInteger(body.expectedVersion)) {
        nextVersion = body.expectedVersion + 1;
        virtualWorkspaceVersion = nextVersion;
      }
    } catch {
      // ignore non-JSON body
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: { ETag: `"v${nextVersion}"` },
      body: JSON.stringify({
        ok: true,
        version: nextVersion,
        updatedAt: new Date().toISOString(),
        changed: false,
      }),
    });
  });

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean((window as any).pitonBridge), null, { timeout: 30_000 });

  // 1. Pre-load the real Azuero Coastal LiDAR parcel (DTM + Ortho + Parcels + Contours) BEFORE recording
  //    so Frame 1 opens IMMEDIATELY on vivid 3D topography!
  const created = await page.evaluate(async () => {
    const b = (window as any).pitonBridge;
    return b.createTerrain('Azuero Coastal Parcel', {
      projectName: 'LiDAR Terrain Showcase',
      loadSample: true,
      commit: true,
    });
  });
  if (!created?.ok) {
    throw new Error(`createTerrain failed: ${created?.error || 'unknown'}`);
  }
  await page.waitForURL(/\/projects\/[^/]+\/documents\/[^/?#]+/, { timeout: 30_000 });
  await page.locator('[data-testid="terrain-viewport"] canvas').first().waitFor({ state: 'visible', timeout: 20_000 });

  const insp = await page.evaluate(async () => (window as any).pitonBridge.inspectTerrain());
  if (!insp?.ok || !insp?.data?.terrain?.loaded) {
    throw new Error('Terrain failed to load before capture');
  }
  console.log(
    'LiDAR terrain ready:',
    JSON.stringify({
      areaHa: insp.data.terrain.stats?.areaHa,
      reliefM: insp.data.terrain.stats?.reliefM,
      parcels: insp.data.terrain.parcels?.length,
    })
  );

  // Enter Focus mode BEFORE recording and zoom gently closer so the 3D hillside fills the frame
  const focusBtn = page.locator('[data-testid="toggle-focus-mode"]').first();
  if (await focusBtn.isVisible().catch(() => false)) {
    const pressed = await focusBtn.getAttribute('aria-pressed');
    if (pressed !== 'true') {
      await focusBtn.click();
    }
  }
  await page.waitForTimeout(450);
  await waitPainted(page);

  const canvas = page.locator('[data-testid="terrain-viewport"] canvas').first();
  const box = await canvas.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.wheel(0, -180);
    await waitPainted(page);
    await page.mouse.wheel(0, -140);
    await waitPainted(page);
  }
  // Start at a dramatic three-quarter angle facing the ridge, valley & parcels
  await smoothTerrainOrbit(page, 65, -14, 10, 20);
  await page.waitForTimeout(350);
  await waitPainted(page);

  // =========================================================================
  // START RECORDING — Frame 1 opens directly on the 3D LiDAR Coastal Hillside!
  // =========================================================================
  await narration.startRecording(page);

  // SCENE 1 — m_hero_lidar (~4.4s): Velvety drone-like orbit over real Ortho + Contours + Parcels
  narration.mark('m_hero_lidar');
  await smoothTerrainOrbit(page, 95, -8, 42, 24);
  await page.waitForTimeout(180);
  await waitPainted(page);

  // SCENE 2 — m_slope_heatmap (~4.5s): Live click "Slope %" -> green buildable benches vs red cliffs!
  narration.mark('m_slope_heatmap');
  const slopeBtn = page.locator('[data-testid="terrain-mode-slope"]');
  await slopeBtn.hover();
  await page.waitForTimeout(140);
  await slopeBtn.click();
  await waitPainted(page);
  await page.waitForTimeout(220);
  await smoothTerrainOrbit(page, -90, 10, 38, 24);
  await page.waitForTimeout(180);
  await waitPainted(page);

  // SCENE 3 — m_elevation_relief (~4.4s): Live click "Elevation" -> emerald valley to ridge peaks!
  narration.mark('m_elevation_relief');
  const elevBtn = page.locator('[data-testid="terrain-mode-elevation"]');
  await elevBtn.hover();
  await page.waitForTimeout(140);
  await elevBtn.click();
  await waitPainted(page);
  await page.waitForTimeout(220);
  await smoothTerrainOrbit(page, 88, -10, 38, 24);
  await page.waitForTimeout(180);
  await waitPainted(page);

  // Switch cleanly back to Ortho + Relief right BEFORE Scene 4 mark so drainage pops crisp cyan over green hills
  await page.locator('[data-testid="terrain-mode-ortho-hillshade"]').click();
  await waitPainted(page);
  await page.waitForTimeout(200);
  await waitPainted(page);

  // SCENE 4 — m_rain_drainage (~4.8s): Drop 4 glowing blue rainwater runoff paths sequentially down the ridges!
  narration.mark('m_rain_drainage');
  const dropPoints: [number, number][] = [
    [-35, 35],
    [5, 48],
    [40, 28],
    [-65, -8],
  ];
  for (const pt of dropPoints) {
    await page.evaluate((point) => {
      (window as any).pitonBridge.analyzeTerrain({ action: 'drainage', point });
    }, pt);
    await waitPainted(page);
    await page.waitForTimeout(360);
  }
  await smoothTerrainOrbit(page, -76, 12, 34, 24);
  await page.waitForTimeout(180);
  await waitPainted(page);

  // SCENE 5 — m_section_profile (~4.8s): Cut live Section A -> B across ridge for orange Elevation Profile chart!
  narration.mark('m_section_profile');
  await page.evaluate(() => {
    (window as any).pitonBridge.analyzeTerrain({
      action: 'section',
      pointA: [-72, 48],
      pointB: [68, -42],
      samples: 120,
    });
  });
  await page.locator('[data-testid="terrain-section-profile"]').waitFor({ state: 'visible', timeout: 10_000 });
  await waitPainted(page);
  await page.waitForTimeout(250);
  await smoothTerrainOrbit(page, 62, -6, 32, 24);
  await page.waitForTimeout(220);
  await waitPainted(page);

  // Prepare Scene 6 cleanly BEFORE mark: close section drawer & exit Focus mode so 3-pane Site Analysis is 100% painted
  const closeSectionBtn = page.locator('[data-testid="terrain-section-profile"] button', { hasText: 'Close' }).first();
  if (await closeSectionBtn.isVisible().catch(() => false)) {
    await closeSectionBtn.click();
    await waitPainted(page);
  }
  if (await focusBtn.isVisible().catch(() => false)) {
    const pressed = await focusBtn.getAttribute('aria-pressed');
    if (pressed === 'true') {
      await focusBtn.click();
    }
  }
  await page.locator('[data-testid="terrain-site-summary"]').waitFor({ state: 'visible', timeout: 10_000 });
  await page.waitForTimeout(500);
  await waitPainted(page);
  await waitPainted(page);

  // SCENE 6 — m_outro (~5.5s): Full 3-pane Piton Studio Terrain Workspace (STL Export + 3D Land + Site Analysis!)
  narration.mark('m_outro');
  await smoothTerrainOrbit(page, -84, -4, 42, 26);
  await page.waitForTimeout(300);
  await waitPainted(page);
});
