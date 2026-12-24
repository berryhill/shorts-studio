import { test } from '@argo-video/cli';

const STUDIO_PROJECT_ID = '3a9b5c68-af48-4b29-8077-1a2f06e06149';
const STUDIO_DOC_ID = 'f7c2d99b-2855-4caf-a514-debc2cb72c60';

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

async function smoothOrbit(
  page: any,
  deltaX: number,
  deltaY: number,
  steps: number,
  stepMs: number
): Promise<void> {
  const canvas = page.locator('canvas').first();
  const box = await canvas.boundingBox();
  if (!box) {
    await page.waitForTimeout(steps * stepMs);
    return;
  }
  const startX = box.x + box.width * 0.5;
  const startY = box.y + box.height * 0.5;
  await page.mouse.move(startX, startY);
  await page.mouse.down({ button: 'right' });
  for (let i = 1; i <= steps; i++) {
    const u = i / steps;
    const ease = u * u * (3 - 2 * u);
    await page.mouse.move(startX + deltaX * ease, startY + deltaY * ease);
    await page.waitForTimeout(stepMs);
    await waitPainted(page);
  }
  await page.mouse.up({ button: 'right' });
  await waitPainted(page);
}

test('studio-v2-1', async ({ page, narration }) => {
  test.setTimeout(600_000);

  // STRICT READ-ONLY GUARD: Intercept every mutating request to /api/workspace and /api/projects
  // so Matt's real Studio V2.1 project in Server SQLite is 100% untouched (all layer toggles stay in RAM).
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

  await page.route('**/api/projects/**', async (route) => {
    const method = route.request().method();
    if (method === 'GET' || method === 'HEAD') {
      await route.continue();
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok: true, readonlyIntercepted: true }),
    });
  });

  // 1. Open Studio V0.2.1 directly in read-only mode (no ?animate=1 so zero pop-in artifacts)
  await page.goto(`/projects/${STUDIO_PROJECT_ID}/documents/${STUDIO_DOC_ID}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForURL(/\/projects\/[^/]+\/documents\/[^/?#]+/, { timeout: 30_000 });
  await page.waitForFunction(() => Boolean((window as any).pitonBridge), null, { timeout: 60_000 });

  // Wait for OCCT WASM to solve all 585 occurrences of Parametric Modular Frame — V0.2.1
  let solvedData: any = null;
  for (let i = 0; i < 120; i++) {
    const res = await page.evaluate(async () => {
      const b = (window as any).pitonBridge;
      return b.inspectAssembly({ includeFaces: false });
    });
    if (res?.ok && (res?.data?.assembly?.occurrences?.length ?? 0) >= 500) {
      solvedData = res.data;
      break;
    }
    await page.waitForTimeout(500);
  }
  if (!solvedData) {
    throw new Error('Studio V0.2.1 assembly failed to solve with >= 500 occurrences');
  }
  const explodeStepCount = solvedData?.assembly?.explodeSteps?.length ?? 0;
  if (explodeStepCount === 0) {
    throw new Error('Studio V0.2.1 assembly has zero explodeSteps');
  }
  console.log(
    'Studio V2.1 ready:',
    JSON.stringify({
      occurrences: solvedData.assembly.occurrences.length,
      explodeSteps: explodeStepCount,
    })
  );

  // 2. Crisp fast shaded mode (no 2048px CPU PCF shadows; showEdges: false halves draw calls across 585 parts)
  await page.evaluate(() => {
    const b = (window as any).pitonBridge;
    b.setViewportStyle({
      displayMode: 'shaded',
      environment: 'dark-cad',
      showEdges: false,
      showGrid: true,
    });
  });
  await waitPainted(page);

  // 3. Configure 5 clean, unclipped architectural CAD Layers in RAM (zero SQLite writes!)
  const layersRes = await page.evaluate(async () => {
    const b = (window as any).pitonBridge;
    return b.manageAssemblyLayers({
      action: 'set',
      layers: [
        {
          id: 'roof',
          name: 'Roof & Rafters',
          description: '15-deg standing-seam roof, insulation & roof rafters',
          color: '#f59e0b',
          visible: true,
          queries: ['roof-assembly::', 'roof-rafters::'],
        },
        {
          id: 'envelope',
          name: 'Walls & Glass',
          description: 'Aluzinc cladding, birch interior skins, windows & 9ft slider',
          color: '#94a3b8',
          visible: true,
          queries: ['ext-cladding::', 'int-birch-walls::', 'ext-windows-slider::'],
        },
        {
          id: 'interior',
          name: 'Loft & Interior',
          description: 'Queen loft bed, teak ladder, 7ft kitchenette, bath & teak floor',
          color: '#34d399',
          visible: true,
          queries: [
            'loft-floor-ceiling::',
            'loft-queen-bed::',
            'loft-ladder::',
            'loft-railing::',
            'kitchenette::',
            'bathroom::',
            'teak-floor::',
          ],
        },
        {
          id: 'mep',
          name: 'Plumbing & Gas',
          description: 'DWV/PEX-A plumbing, 100A electrical & 50lb LP propane',
          color: '#38bdf8',
          visible: true,
          queries: ['plumbing::', 'lp-gas::', 'electrical::'],
        },
        {
          id: 'structure',
          name: 'Steel Structure',
          description: 'Modular steel walls, weldless floor grid & CFS framing',
          color: '#fb7185',
          visible: true,
          queries: [
            'low-wall::',
            'left-end-wall::',
            'high-wall::',
            'right-end-wall::',
            'floor-grid::',
            'cfs-',
          ],
        },
      ],
    });
  });
  if (!layersRes?.ok) {
    throw new Error(`manageAssemblyLayers failed: ${layersRes?.error || 'unknown'}`);
  }
  console.log(
    'Layers configured in RAM:',
    JSON.stringify(layersRes.data.layers.map((l: any) => ({ id: l.id, matched: l.matchedCount })))
  );

  // Enter Focus mode so Studio V2.1 + top-right Layers 5 HUD fill the frame cleanly
  const focusBtn = page.locator('[data-testid="toggle-focus-mode"]').first();
  if (await focusBtn.isVisible().catch(() => false)) {
    const pressed = await focusBtn.getAttribute('aria-pressed');
    if (pressed !== 'true') {
      await focusBtn.click();
    }
  }
  await page.locator('[data-testid="layer-eye-roof"]').waitFor({ state: 'visible', timeout: 15_000 });
  await page.evaluate(() => {
    const b = (window as any).pitonBridge;
    b.setCamera('iso');
    b.setCamera('fit');
  });
  await page.waitForTimeout(350);
  await waitPainted(page);

  // =========================================================================
  // START RECORDING — Frame 1 opens directly on the finished 585-part studio!
  // =========================================================================
  await narration.startRecording(page);

  // SCENE 1 — m_hero_studio (~4.5s): Instant visual hook + velvety slow orbit around exterior
  narration.mark('m_hero_studio');
  await page.waitForTimeout(200);
  await smoothOrbit(page, -48, 4, 30, 40);
  await page.waitForTimeout(200);
  await waitPainted(page);

  // SCENE 2 — m_peel_interior (~4.8s): Live click Roof & Rafters -> Walls & Glass to peel back shell
  narration.mark('m_peel_interior');
  await page.waitForTimeout(180);
  const eyeRoof = page.locator('[data-testid="layer-eye-roof"]');
  await eyeRoof.hover();
  await page.waitForTimeout(140);
  await eyeRoof.click();
  await waitPainted(page);
  await page.waitForTimeout(240);

  const eyeWalls = page.locator('[data-testid="layer-eye-envelope"]');
  await eyeWalls.hover();
  await page.waitForTimeout(140);
  await eyeWalls.click();
  await waitPainted(page);
  await page.waitForTimeout(180);

  // Smooth gentle orbit showing furnished interior inside the orange X-braced steel frame
  await smoothOrbit(page, 38, -5, 26, 40);
  await page.waitForTimeout(200);
  await waitPainted(page);

  // SCENE 3 — m_solo_living (~4.8s): Click SOLO on Loft & Interior for crisp architectural dollhouse reveal!
  narration.mark('m_solo_living');
  await page.waitForTimeout(160);
  const soloInterior = page.locator('[data-testid="layer-solo-interior"]');
  await soloInterior.hover();
  await page.waitForTimeout(140);
  await soloInterior.click();
  await waitPainted(page);
  await page.waitForTimeout(200);

  // Silky smooth turntable orbit around floating Queen loft bed, teak ladder, 7ft kitchenette & corner bath!
  await smoothOrbit(page, -58, 8, 34, 35);
  await page.waitForTimeout(220);
  await waitPainted(page);

  // SCENE 4 — m_mep_xray (~4.8s): Exit solo -> Hide Loft & Interior + Ghost Steel Structure to spotlight MEP!
  narration.mark('m_mep_xray');
  await page.waitForTimeout(150);
  // Clicking soloInterior again exits solo and returns to roof+walls hidden (so only interior, mep, structure visible)
  await soloInterior.click();
  await waitPainted(page);
  await page.waitForTimeout(140);

  const eyeInterior = page.locator('[data-testid="layer-eye-interior"]');
  await eyeInterior.hover();
  await page.waitForTimeout(120);
  await eyeInterior.click();
  await waitPainted(page);
  await page.waitForTimeout(160);

  const ghostStructure = page.locator('[data-testid="layer-ghost-structure"]');
  await ghostStructure.hover();
  await page.waitForTimeout(120);
  await ghostStructure.click();
  await waitPainted(page);
  await page.waitForTimeout(180);

  // Slow continuous orbit across exterior propane cylinder, tankless heater, PEX/DWV plumbing & 100A panel
  await smoothOrbit(page, 52, -4, 28, 40);
  await page.waitForTimeout(220);
  await waitPainted(page);

  // Prepare Scene 5 cleanly BEFORE mark: click All so full building restores cleanly with zero mid-scene snap
  const showAllBtn = page.locator('[data-testid="layers-show-all-btn"]');
  if (await showAllBtn.isVisible().catch(() => false)) {
    await showAllBtn.click();
    await waitPainted(page);
  }
  await page.waitForTimeout(200);
  await waitPainted(page);

  // SCENE 5 — m_explode_house (~4.8s): Smooth architectural exploded view separating roof, walls, loft & plumbing!
  narration.mark('m_explode_house');
  await page.waitForTimeout(150);
  const maxExplode = 0.80;
  const expOpenSteps = 16;
  for (let i = 1; i <= expOpenSteps; i++) {
    const u = i / expOpenSteps;
    const ease = u * u * (3 - 2 * u);
    await page.evaluate((f) => {
      (window as any).pitonBridge.setExplodedView(f);
    }, maxExplode * ease);
    await page.waitForTimeout(35);
    await waitPainted(page);
  }
  // Slow showcase orbit while exploded wide open
  await smoothOrbit(page, 34, -5, 16, 40);
  // Smoothly glide back together
  const expCloseSteps = 12;
  for (let i = 1; i <= expCloseSteps; i++) {
    const u = 1 - i / expCloseSteps;
    const ease = u * u * (3 - 2 * u);
    await page.evaluate((f) => {
      (window as any).pitonBridge.setExplodedView(f);
    }, maxExplode * ease);
    await page.waitForTimeout(35);
    await waitPainted(page);
  }
  await page.evaluate(() => (window as any).pitonBridge.setExplodedView(0));
  await waitPainted(page);

  // Prepare Scene 6 cleanly BEFORE mark: exit Focus mode so full 3-pane Piton Studio workspace reveals cleanly
  if (await focusBtn.isVisible().catch(() => false)) {
    const pressed = await focusBtn.getAttribute('aria-pressed');
    if (pressed === 'true') {
      await focusBtn.click();
    }
  }
  await page.waitForTimeout(350);
  await waitPainted(page);

  // SCENE 6 — m_outro (~5.4s): Full 3-pane Piton Studio workspace with calm slow hero turntable orbit
  narration.mark('m_outro');
  await smoothOrbit(page, -44, -6, 28, 45);
  await page.waitForTimeout(300);
  await waitPainted(page);
});
