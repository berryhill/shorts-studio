import { test, expect } from '@argo-video/cli';

declare global {
  interface Window {
    pitonBridge?: {
      inspectAssembly?: () => Promise<{
        ok: boolean;
        data?: {
          assembly?: { occurrences?: Array<{ id: string; name: string }> };
          occurrences?: Array<{ id: string; name: string }>;
        };
      }>;
      checkInterference?: () => Promise<{ ok: boolean; data?: { interferenceCount: number; checkedPairCount: number } }>;
      driveMotion?: (req: {
        occurrenceId?: string;
        mode: 'rotate' | 'translate' | 'reset';
        value?: number;
        axis?: [number, number, number];
        pivot?: [number, number, number];
      }) => { ok: boolean; data?: { solveTimeMs?: number } };
      setExplodedView?: (factor: number) => { ok: boolean };
      setSectionView?: (opts: {
        enabled: boolean;
        plane?: 'XY' | 'XZ' | 'YZ';
        offset?: number;
        flip?: boolean;
      }) => { ok: boolean };
      setViewportStyle?: (opts: {
        displayMode?: 'engineering' | 'shaded' | 'realistic';
        environment?: 'dark-cad' | 'daylight' | 'studio';
        showEdges?: boolean | null;
        showGrid?: boolean | null;
      }) => { ok: boolean };
      setCamera?: (action: string) => { ok: boolean };
    };
  }
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

test('video-08', async ({ page, narration }) => {
  test.setTimeout(240_000);

  // 1. Open existing Nested Bench Vise starter project (or create once if absent)
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);

  const existingProject = page.locator('a[href*="/projects/"]').filter({ hasText: /Nested Bench Vise/i }).first();
  if ((await existingProject.count()) > 0) {
    await existingProject.click();
    const asmBtn = page.getByRole('button', { name: /Bench Vise/i }).filter({ hasNotText: /Sub-Assembly/i }).first();
    await asmBtn.waitFor({ state: 'visible', timeout: 20_000 });
    await asmBtn.click();
  } else {
    const tplBtn = page.locator('[data-testid="starter-template-bench-vise"]');
    await tplBtn.waitFor({ state: 'visible', timeout: 20_000 });
    await tplBtn.click();
  }

  await page.waitForURL(/\/projects\/.*\/documents\//, { timeout: 90_000 }).catch(() => {});
  const canvas = page.locator('canvas').first();
  await canvas.waitFor({ state: 'visible', timeout: 45_000 });

  await page.waitForFunction(
    async () => {
      const res = await window.pitonBridge?.inspectAssembly?.();
      const occs = res?.data?.assembly?.occurrences ?? res?.data?.occurrences ?? [];
      return Boolean(res?.ok && occs.length >= 6);
    },
    null,
    { timeout: 60_000 },
  );
  await page.waitForTimeout(1000);

  // Pre-capture spec assertions: 0 clashes + lead-screw driveMotion works
  const precheck = await page.evaluate(async () => {
    const b = window.pitonBridge;
    const clash = await b?.checkInterference?.();
    const drive = b?.driveMotion?.({
      occurrenceId: 'lead-screw',
      mode: 'rotate',
      value: 720,
      axis: [1, 0, 0],
      pivot: [30, 0, 26],
    });
    b?.driveMotion?.({ occurrenceId: 'lead-screw', mode: 'reset' });
    b?.setExplodedView?.(0);
    b?.setSectionView?.({ enabled: false });
    b?.setViewportStyle?.({ displayMode: 'engineering', environment: 'dark-cad', showGrid: true });
    return {
      interferenceCount: clash?.ok ? clash.data?.interferenceCount : -1,
      driveOk: Boolean(drive?.ok),
    };
  });
  expect(precheck.interferenceCount).toBe(0);
  expect(precheck.driveOk).toBe(true);

  // Enter Focus mode so both sidebars collapse cleanly on 1080x1920 portrait
  const focusBtn = page.getByRole('button', { name: /Focus/i }).first();
  if (await focusBtn.isVisible().catch(() => false)) {
    await focusBtn.click();
    await page.waitForTimeout(500);
  }

  const zoomCloser = async (wheelTicks = 5) => {
    const box = await canvas.boundingBox();
    if (!box) return;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.45);
    for (let i = 0; i < wheelTicks; i++) {
      await page.mouse.wheel(0, -140);
      await page.waitForTimeout(60);
    }
  };

  // Fit model cleanly centered on 1920x1080 desktop viewport (cinema camera handles zoom/pan!)
  await page.evaluate(() => {
    window.pitonBridge?.setCamera?.('iso');
    window.pitonBridge?.setCamera?.('fit');
  });
  await page.waitForTimeout(450);
  await zoomCloser(2);
  await page.waitForTimeout(400);

  const dragOrbit = async (dxTotal: number, dyTotal: number, steps: number, stepMs: number) => {
    const box = await canvas.boundingBox();
    if (!box) return;
    const cx = box.x + box.width * 0.5;
    const cy = box.y + box.height * 0.44;
    await page.mouse.move(cx - dxTotal * 0.5, cy);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      const u = easeInOutCubic(i / steps);
      await page.mouse.move(
        cx - dxTotal * 0.5 + dxTotal * u,
        cy + dyTotal * Math.sin(u * Math.PI),
        { steps: 1 },
      );
      await page.waitForTimeout(stepMs);
    }
    await page.mouse.up();
  };

  // Start clean video capture (render.mjs retimes each scene smoothly to exact target_sec!)
  await narration.startRecording(page);

  // =========================================================================
  // SCENE 1 (target 5.6s): Live SE(3) Kinematics — lead-screw 0 -> 1080 -> 360 deg
  // =========================================================================
  narration.mark('m_drive_start');
  const driveUp = 11;
  for (let i = 1; i <= driveUp; i++) {
    const deg = 1080 * easeInOutCubic(i / driveUp);
    await page.evaluate((v) => {
      window.pitonBridge?.driveMotion?.({
        occurrenceId: 'lead-screw',
        mode: 'rotate',
        value: v,
        axis: [1, 0, 0],
        pivot: [30, 0, 26],
      });
    }, deg);
    await page.waitForTimeout(30);
  }
  const driveBack = 8;
  for (let i = 1; i <= driveBack; i++) {
    const deg = 1080 - 720 * easeInOutCubic(i / driveBack);
    await page.evaluate((v) => {
      window.pitonBridge?.driveMotion?.({
        occurrenceId: 'lead-screw',
        mode: 'rotate',
        value: v,
        axis: [1, 0, 0],
        pivot: [30, 0, 26],
      });
    }, deg);
    await page.waitForTimeout(30);
  }
  await dragOrbit(90, -16, 6, 30);

  // =========================================================================
  // SCENE 2 (target 6.6s): Smooth Exploded View ramp 0 -> 1.0 + orbit + reassemble
  // =========================================================================
  narration.mark('m_explode_start');
  await page.evaluate(() => {
    window.pitonBridge?.driveMotion?.({ occurrenceId: 'lead-screw', mode: 'reset' });
  });
  const expOut = 10;
  for (let i = 1; i <= expOut; i++) {
    const f = easeInOutCubic(i / expOut);
    await page.evaluate((val) => {
      window.pitonBridge?.setExplodedView?.(val);
    }, f);
    await page.waitForTimeout(30);
  }
  await dragOrbit(-140, 20, 7, 30);
  const expIn = 7;
  for (let i = 1; i <= expIn; i++) {
    const f = 1 - easeInOutCubic(i / expIn);
    await page.evaluate((val) => {
      window.pitonBridge?.setExplodedView?.(val);
    }, f);
    await page.waitForTimeout(30);
  }

  // =========================================================================
  // SCENE 3 (target 6.4s): Multi-Color OCCT Section Slice sweep XZ +22 -> -6 -> +2
  // (starts already biting cleanly into solid geometry — zero paper-thin frames)
  // =========================================================================
  narration.mark('m_sec_start');
  const secSweep = 10;
  for (let i = 0; i <= secSweep; i++) {
    const offset = 22 - 28 * easeInOutCubic(i / secSweep);
    await page.evaluate((off) => {
      window.pitonBridge?.setSectionView?.({ enabled: true, plane: 'XZ', offset: off, flip: false });
    }, offset);
    await page.waitForTimeout(35);
  }
  const secCenter = 5;
  for (let i = 1; i <= secCenter; i++) {
    const offset = -6 + 8 * easeInOutCubic(i / secCenter);
    await page.evaluate((off) => {
      window.pitonBridge?.setSectionView?.({ enabled: true, plane: 'XZ', offset: off, flip: false });
    }, offset);
    await page.waitForTimeout(35);
  }
  await dragOrbit(120, -18, 7, 30);

  // =========================================================================
  // SCENE 4 (target 5.8s): Studio PBR Realistic Finale + Hero Orbit
  // Switch viewport BEFORE marking m_pbr_start so white studio snaps right on beat!
  // =========================================================================
  await page.evaluate(() => {
    window.pitonBridge?.setSectionView?.({ enabled: false });
    window.pitonBridge?.setViewportStyle?.({
      displayMode: 'realistic',
      environment: 'studio',
      showGrid: true,
    });
    window.pitonBridge?.setCamera?.('iso');
    window.pitonBridge?.setCamera?.('fit');
  });
  await page.waitForTimeout(400);
  await zoomCloser(2);
  await page.waitForTimeout(150);
  narration.mark('m_pbr_start');
  await dragOrbit(190, -24, 10, 35);
  await page.waitForTimeout(350);
});
