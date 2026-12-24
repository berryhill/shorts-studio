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
  }
  await page.mouse.up({ button: 'right' });
  await waitPainted(page);
}

test('framed-wall-layers', async ({ page, narration }) => {
  test.setTimeout(300_000);

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean((window as any).pitonBridge), null, { timeout: 30_000 });

  // 1. Create a fresh isolated project (never touch existing user projects)
  const suffix = String(Date.now()).slice(-4);
  const projectName = `Exterior Entry Wall ${suffix}`;
  const createBtn = page.getByRole('button', { name: /Create project/i }).first();
  await createBtn.waitFor({ state: 'visible', timeout: 20_000 });
  await createBtn.click();

  const dialog = page.getByRole('dialog', { name: 'Create project' });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  const nameInput = dialog.locator('input').first();
  await nameInput.fill(projectName);
  await dialog.getByRole('button', { name: /Create/i }).click();
  await dialog.waitFor({ state: 'hidden', timeout: 15_000 });
  await page.waitForURL(/\/projects\//, { timeout: 20_000 });

  // 2. Pre-build the realistic framed exterior wall + half-lite cedar entry door BEFORE recording
  //    so Frame 1 opens IMMEDIATELY on an unmistakable 3D architectural assembly!
  const setup = await page.evaluate(async () => {
    const b = (window as any).pitonBridge;
    const doorRes = await b.buildOpening({
      kind: 'single_hinged_door',
      name: 'Cedar Half-Lite Entry Door',
      widthMm: 914,
      heightMm: 2032,
      frameDepthMm: 140,
      glazingStyle: 'half_lite',
      finish: 'wood_cedar',
      glazing: 'low_e',
      swingHand: 'LHR',
      maxSwingDeg: 105,
      includeSwingKeepOut: false,
      runValidation: false,
    });
    if (!doorRes?.ok) {
      throw new Error(`buildOpening failed: ${doorRes?.error || 'unknown'}`);
    }

    const wallRes = await b.frameOpening({
      name: 'Framed Exterior Entry Wall',
      framingSystem: 'lumber_2x6',
      openingKind: 'door',
      wallLengthMm: 3000,
      wallHeightMm: 2438,
      roughOpeningWidthMm: 965,
      roughOpeningHeightMm: 2096,
      includeSheathing: true,
      insertOpeningAssemblyId: doorRes.data.assemblyId,
      runValidation: false,
    });
    if (!wallRes?.ok) {
      throw new Error(`frameOpening failed: ${wallRes?.error || 'unknown'}`);
    }
    return {
      doorAssemblyId: doorRes.data.assemblyId,
      wallAssemblyId: wallRes.data.assemblyId,
      totalOccurrences: wallRes.data.totalOccurrences,
      memberCounts: wallRes.data.memberCounts,
    };
  });
  console.log('Prebuilt framed wall:', JSON.stringify(setup));

  await page.waitForURL(/\/projects\/[^/]+\/documents\/[^/?#]+/, { timeout: 30_000 });

  // Wait for OCCT WASM assembly evaluation to finish solving all occurrences
  let solvedData: any = null;
  for (let i = 0; i < 60; i++) {
    const res = await page.evaluate(async () => {
      const b = (window as any).pitonBridge;
      return b.inspectAssembly({ includeFaces: false });
    });
    if (res?.ok && (res?.data?.assembly?.occurrences?.length ?? 0) >= 10) {
      solvedData = res.data;
      break;
    }
    await page.waitForTimeout(400);
  }
  if (!solvedData) {
    throw new Error('Framed wall assembly failed to solve with >= 10 occurrences');
  }

  // Configure 3 clean color-coded CAD Layers (auto-expands top-right Layers HUD!)
  const layersRes = await page.evaluate(async () => {
    const b = (window as any).pitonBridge;
    return b.manageAssemblyLayers({
      action: 'set',
      layers: [
        {
          id: 'sheathing',
          name: 'Exterior Sheathing',
          description: '1/2-inch exterior OSB/plywood sheathing panel',
          color: '#f59e0b',
          visible: true,
          queries: ['sheathing'],
        },
        {
          id: 'framing',
          name: '2x6 Wall Framing',
          description: 'King/jack studs, double laminated header, plates & cripples',
          color: '#38bdf8',
          visible: true,
          queries: ['stud', 'plate', 'header', 'cripple'],
        },
        {
          id: 'entry_door',
          name: 'Cedar Entry Door',
          description: 'Pre-hung half-lite cedar door, jamb frame & Low-E glass',
          color: '#34d399',
          visible: true,
          queries: ['door', 'jamb', 'slab', 'glazing', 'glass'],
        },
      ],
    });
  });
  if (!layersRes?.ok) {
    throw new Error(`manageAssemblyLayers failed: ${layersRes?.error || 'unknown'}`);
  }
  console.log('Layers configured:', JSON.stringify(layersRes.data.layers.map((l: any) => ({ id: l.id, matched: l.matchedCount }))));

  // Verify movable hinged door occurrence & outward swing direction BEFORE recording
  const doorMotionTarget = await page.evaluate(async () => {
    const b = (window as any).pitonBridge;
    const insp = await b.inspectAssembly({ includeFaces: false });
    const occs = insp?.data?.assembly?.occurrences || [];
    const movable =
      occs.find((o: any) => !o.fixed && o.dof > 0 && /slab|leaf|door/i.test(`${o.id} ${o.name}`)) ||
      occs.find((o: any) => !o.fixed && o.dof > 0);
    if (!movable) {
      throw new Error(`No movable door leaf found among ${occs.length} occurrences`);
    }
    const baseY = movable.worldCenterOfMass?.[1] ?? 0;
    const posRes = b.driveMotion({ occurrenceId: movable.id, mode: 'rotate', value: 75 });
    const posOcc = posRes?.data?.occurrences?.find((o: any) => o.id === movable.id);
    const posY = posOcc?.worldCenterOfMass?.[1] ?? baseY;
    b.driveMotion({ mode: 'reset' });
    const negRes = b.driveMotion({ occurrenceId: movable.id, mode: 'rotate', value: -75 });
    const negOcc = negRes?.data?.occurrences?.find((o: any) => o.id === movable.id);
    const negY = negOcc?.worldCenterOfMass?.[1] ?? baseY;
    b.driveMotion({ mode: 'reset' });
    // Exterior camera is at -Y: prefer the swing direction that moves the door toward -Y (outward toward viewer)
    const swingSign = negY < posY ? -1 : 1;
    return { occurrenceId: movable.id, name: movable.name, swingSign, baseY, posY, negY };
  });
  console.log('Door motion target:', JSON.stringify(doorMotionTarget));

  // Set realistic PBR wood grain + glass on dark-cad studio grid ONCE before recording (zero PMREM stalls mid-recording)
  await page.evaluate(() => {
    const b = (window as any).pitonBridge;
    b.setViewportStyle({
      displayMode: 'realistic',
      environment: 'dark-cad',
      showEdges: true,
      showGrid: true,
    });
  });

  // Enter Focus mode so the 3D wall + top-right Layers HUD fill the screen cleanly
  const focusBtn = page.locator('[data-testid="toggle-focus-mode"]').first();
  if (await focusBtn.isVisible().catch(() => false)) {
    const pressed = await focusBtn.getAttribute('aria-pressed');
    if (pressed !== 'true') {
      await focusBtn.click();
    }
  }
  await page.locator('[data-testid="layer-ghost-sheathing"]').waitFor({ state: 'visible', timeout: 10_000 });

  await page.evaluate(() => {
    const b = (window as any).pitonBridge;
    b.setCamera('iso');
    b.setCamera('fit');
  });
  await page.waitForTimeout(350);
  await waitPainted(page);

  // =========================================================================
  // START RECORDING — Frame 1 opens directly on the finished 3D framed wall!
  // =========================================================================
  await narration.startRecording(page);

  // SCENE 1 — m_hero_wall (~4.2s): Instant visual hook on finished exterior wall + glass cedar door
  narration.mark('m_hero_wall');
  await page.waitForTimeout(600);
  await smoothOrbit(page, -85, 8, 22, 110);
  await page.waitForTimeout(450);
  await waitPainted(page);

  // SCENE 2 — m_layers_xray (~5.0s): Live click top-right CAD Layers HUD (Ghost/X-Ray -> Hide Sheathing!)
  narration.mark('m_layers_xray');
  await page.waitForTimeout(350);
  const ghostSheathingBtn = page.locator('[data-testid="layer-ghost-sheathing"]');
  await ghostSheathingBtn.hover();
  await page.waitForTimeout(250);
  await ghostSheathingBtn.click();
  await waitPainted(page);
  // Hold translucent X-Ray sheathing with subtle slow orbit so viewers see studs glowing right through plywood
  await smoothOrbit(page, 60, -6, 16, 85);
  await page.waitForTimeout(450);

  // Now click Hide on Exterior Sheathing so the bare 2x6 timber framing pops razor-sharp
  const eyeSheathingBtn = page.locator('[data-testid="layer-eye-sheathing"]');
  await eyeSheathingBtn.hover();
  await page.waitForTimeout(220);
  await eyeSheathingBtn.click();
  await waitPainted(page);
  await smoothOrbit(page, 55, 6, 14, 80);
  await page.waitForTimeout(350);
  await waitPainted(page);

  // SCENE 3 — m_door_swing (~4.6s): Swing the cedar half-lite glass entry door live on its real hinges!
  narration.mark('m_door_swing');
  await page.waitForTimeout(200);
  const maxSwing = 92 * doorMotionTarget.swingSign;
  const openSteps = 20;
  for (let i = 1; i <= openSteps; i++) {
    const u = i / openSteps;
    const ease = u * u * (3 - 2 * u);
    const angle = maxSwing * ease;
    await page.evaluate(
      ({ occId, deg }) => {
        (window as any).pitonBridge.driveMotion({ occurrenceId: occId, mode: 'rotate', value: deg });
      },
      { occId: doorMotionTarget.occurrenceId, deg: angle }
    );
    await page.waitForTimeout(55);
    await waitPainted(page);
  }
  // Hold open with gentle showcase orbit showing clear doorway & glass pane
  await smoothOrbit(page, -65, -8, 14, 85);
  // Smoothly swing closed
  const closeSteps = 14;
  for (let i = 1; i <= closeSteps; i++) {
    const u = 1 - i / closeSteps;
    const ease = u * u * (3 - 2 * u);
    const angle = maxSwing * ease;
    await page.evaluate(
      ({ occId, deg }) => {
        (window as any).pitonBridge.driveMotion({ occurrenceId: occId, mode: 'rotate', value: deg });
      },
      { occId: doorMotionTarget.occurrenceId, deg: angle }
    );
    await page.waitForTimeout(45);
    await waitPainted(page);
  }
  await page.evaluate(() => (window as any).pitonBridge.driveMotion({ mode: 'reset' }));
  await waitPainted(page);

  // SCENE 4 — m_section_slice (~4.8s): Restore sheathing solid & sweep live horizontal XY section plane through header & studs!
  const showAllBtn = page.locator('[data-testid="layers-show-all-btn"]');
  if (await showAllBtn.isVisible().catch(() => false)) {
    await showAllBtn.click();
    await waitPainted(page);
  }
  await page.evaluate(() => {
    const b = (window as any).pitonBridge;
    b.setCamera('iso');
    b.setCamera('fit');
  });
  await page.waitForTimeout(180);
  await waitPainted(page);

  narration.mark('m_section_slice');
  const sliceSteps = 24;
  const zStart = 2460;
  const zEnd = 1180;
  for (let i = 0; i <= sliceSteps; i++) {
    const u = i / sliceSteps;
    const ease = u * u * (3 - 2 * u);
    const zOffset = Math.round(zStart + (zEnd - zStart) * ease);
    await page.evaluate((offset) => {
      (window as any).pitonBridge.setSectionView({ enabled: true, plane: 'XY', offset, flip: false });
    }, zOffset);
    await page.waitForTimeout(70);
    await waitPainted(page);
  }
  // Hold mid-wall cross-section and gently orbit so every multi-color stud, header/jamb & glass layer shines
  await smoothOrbit(page, -55, 22, 16, 85);
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    (window as any).pitonBridge.setSectionView({ enabled: false, plane: 'XY', offset: 1200, flip: false });
  });
  await waitPainted(page);

  // SCENE 5 — m_2d_blueprint (~4.4s): Click Export -> 2D Engineering Drawing (ISO A3) live!
  narration.mark('m_2d_blueprint');
  const exportBtn = page.locator('[data-testid="export-menu-button"]');
  await exportBtn.click();
  await page.waitForTimeout(220);
  const drawingMenuItem = page.getByRole('menuitem', { name: /2D Engineering Drawing/i }).first();
  await drawingMenuItem.waitFor({ state: 'visible', timeout: 10_000 });
  await drawingMenuItem.click();
  await page.locator('[data-testid="drawing-sheet-modal"] svg').first().waitFor({ state: 'visible', timeout: 30_000 });
  await waitPainted(page);
  // Pre-toggle sheathing X-Ray underneath the open modal so outro reveals an instant fully painted X-Ray wall!
  await page.evaluate(async () => {
    await (window as any).pitonBridge.manageAssemblyLayers({
      action: 'toggle',
      layerId: 'sheathing',
      state: 'transparent',
    });
  });
  await page.waitForTimeout(3800);
  await waitPainted(page);

  // SCENE 6 — m_outro (~5.2s): Close blueprint cleanly straight into the 3-pane Piton Studio workspace + X-Ray hero orbit!
  narration.mark('m_outro');
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="drawing-sheet-modal"]').waitFor({ state: 'hidden', timeout: 10_000 });
  if (await focusBtn.isVisible().catch(() => false)) {
    const pressed = await focusBtn.getAttribute('aria-pressed');
    if (pressed === 'true') {
      await focusBtn.click();
    }
  }
  await page.evaluate(() => {
    const b = (window as any).pitonBridge;
    b.setCamera('iso');
    b.setCamera('fit');
  });
  await waitPainted(page);
  await smoothOrbit(page, 95, -10, 26, 95);
  await page.waitForTimeout(550);
  await waitPainted(page);
});
