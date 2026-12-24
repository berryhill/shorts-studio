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
  const startY = box.y + box.height * 0.44;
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

async function scrubMotionRange(
  page: any,
  studyId: string,
  fromSec: number,
  toSec: number,
  steps: number,
  stepMs: number
): Promise<void> {
  for (let i = 0; i <= steps; i++) {
    const u = i / Math.max(1, steps);
    const tSec = Number((fromSec + (toSec - fromSec) * u).toFixed(3));
    await page.evaluate(
      ({ sid, t }) => {
        (window as any).pitonBridge.manageMotionStudy({
          action: 'scrub',
          studyId: sid,
          timeSec: t,
          showContacts: true,
        });
      },
      { sid: studyId, t: tSec }
    );
    await page.waitForTimeout(stepMs);
    await waitPainted(page);
  }
}

test('bench-vise-motion', async ({ page, narration }) => {
  test.setTimeout(300_000);

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean((window as any).pitonBridge), null, { timeout: 30_000 });

  // 1. Launch a fresh isolated Bench Vise starter project (creates a brand-new project; never mutates existing ones)
  const benchViseBtn = page.locator('[data-testid="starter-template-bench-vise"]').first();
  await benchViseBtn.waitFor({ state: 'visible', timeout: 20_000 });
  await benchViseBtn.click();
  await page.waitForURL(/\/projects\/[^/]+\/documents\/[^/?#]+/, { timeout: 60_000 });

  // Wait for OCCT WASM evaluation of the Bench Vise assembly
  let viseInfo: any = null;
  for (let i = 0; i < 60; i++) {
    const res = await page.evaluate(async () => {
      return (window as any).pitonBridge.inspectAssembly({ includeFaces: false });
    });
    if (res?.ok && (res?.data?.assembly?.occurrences?.length ?? 0) >= 6) {
      viseInfo = res.data;
      break;
    }
    await page.waitForTimeout(400);
  }
  if (!viseInfo) {
    throw new Error('Bench Vise starter assembly failed to solve with >= 6 occurrences');
  }

  const projectId = viseInfo.project.id;
  const viseDocId = viseInfo.assembly.id;

  // 2. Add a Machined Aluminum Workpiece Block (with center bore) to clamp between the jaws
  const workpieceId = await page.evaluate(async (pid: string) => {
    const b = (window as any).pitonBridge;
    const partRes = await b.createPart('Aluminum Workpiece Block', { projectId: pid });
    if (!partRes?.ok) throw new Error(`createPart failed: ${partRes?.error || 'unknown'}`);
    const propRes = await b.preview({
      type: 'steps',
      steps: [
        {
          type: 'feature',
          profiles: [
            {
              kind: 'rectangle',
              id: 'wp-rect',
              name: 'Block Profile',
              plane: 'XY',
              origin: [0, -24],
              width: 22,
              height: 48,
            },
          ],
          command: {
            type: 'extrude',
            units: 'mm',
            profileId: 'wp-rect',
            distance: 26,
            direction: 'forward',
            endCondition: 'blind',
          },
        },
        {
          type: 'feature',
          profiles: [
            {
              kind: 'circle',
              id: 'wp-bore',
              name: 'Center Bore',
              plane: 'XY',
              origin: [11, 0],
              diameter: 12,
            },
          ],
          command: {
            type: 'extrude',
            units: 'mm',
            profileId: 'wp-bore',
            targetBodyId: 'extrude1',
            operation: 'cut',
            direction: 'forward',
            endCondition: 'throughAll',
            distance: 30,
          },
        },
        {
          type: 'feature',
          profiles: [],
          command: {
            type: 'material',
            units: 'mm',
            materialName: '6061-T6 Aluminum',
            densityGPerCm3: 2.7,
          },
        },
      ],
    });
    if (!propRes?.ok) throw new Error(`preview workpiece failed: ${propRes?.error || 'unknown'}`);
    const commitRes = await b.commit(propRes.data.proposalKey);
    if (!commitRes?.ok) throw new Error(`commit workpiece failed: ${commitRes?.error || 'unknown'}`);
    return partRes.data.partId;
  }, projectId);

  // Re-open the Bench Vise assembly and patch in the Workpiece + Controlled Motion Study with BVH 3D Contact Stop!
  await page.evaluate(
    async ({ pid, asmId }) => {
      const b = (window as any).pitonBridge;
      const openRes = await b.openPart(asmId, pid);
      if (!openRes?.ok) throw new Error(`openPart(Bench Vise) failed: ${openRes?.error || 'unknown'}`);
    },
    { pid: projectId, asmId: viseDocId }
  );
  await page.waitForURL(new RegExp(`/projects/${projectId}/documents/${viseDocId}`), { timeout: 20_000 });
  await page.waitForTimeout(800);

  const studyId = 'clamp-cycle';
  const motionSetup = await page.evaluate(
    async ({ wpId, sid }) => {
      const b = (window as any).pitonBridge;
      const patchRes = await b.patchAssembly(
        {
          addOperations: [
            {
              kind: 'insert',
              id: 'workpiece',
              name: 'Aluminum Workpiece:1',
              partId: wpId,
              fixed: true,
              color: '#10b981',
              transform: { translationMm: [30.1, 0, 36], rotationDeg: [0, 0, 0] },
            },
            {
              kind: 'motionStudy',
              id: sid,
              name: 'Bench Vise Clamp + 3D Contact',
              durationSec: 6.0,
              fps: 30,
              phases: [
                { id: 'p-close', label: 'Close & Clamp', startSec: 0, endSec: 2.7 },
                { id: 'p-hold', label: '3D Contact Stop', startSec: 2.7, endSec: 4.1 },
                { id: 'p-release', label: 'Release Jaw', startSec: 4.1, endSec: 6.0 },
              ],
              initialOffsets: [
                {
                  occurrenceId: 'jaw-sub',
                  translationMm: [18, 0, 0],
                },
              ],
              motors: [
                {
                  id: 'm_jaw_close',
                  name: 'Drive Movable Jaw Closed',
                  occurrenceId: 'jaw-sub',
                  kind: 'linear',
                  axis: [-1, 0, 0],
                  startSec: 0.0,
                  endSec: 3.4,
                  displacementMm: 34,
                  profile: 'linear',
                  stopOnContact: true,
                },
                {
                  id: 'm_jaw_release',
                  name: 'Release Movable Jaw',
                  occurrenceId: 'jaw-sub',
                  kind: 'linear',
                  axis: [-1, 0, 0],
                  startSec: 4.1,
                  endSec: 6.0,
                  displacementMm: -24,
                  profile: 'harmonic',
                  stopOnContact: false,
                },
              ],
              couplings: [
                {
                  id: 'c_leadscrew',
                  name: 'Lead Screw Rotation',
                  driverOccurrenceId: 'jaw-sub::jaw',
                  driverKind: 'linear',
                  driverAxis: [-1, 0, 0],
                  followerOccurrenceIds: ['lead-screw'],
                  followerKind: 'rotary',
                  followerAxis: [1, 0, 0],
                  followerTargets: [
                    {
                      occurrenceId: 'lead-screw',
                      axis: [1, 0, 0],
                      pivot: [0, 0, 26],
                      ratio: 45,
                    },
                  ],
                  ratio: 45,
                },
              ],
              contactGroups: [
                {
                  id: 'jaw-workpiece',
                  name: 'Hardened Jaw ↔ Aluminum Block',
                  groupA: ['jaw-sub::jaw-plate'],
                  groupB: ['workpiece'],
                  response: 'stop',
                  contactToleranceMm: 0.45,
                  reportSnags: false,
                },
              ],
            },
          ],
        },
        { includeFaces: false }
      );
      if (!patchRes?.ok) throw new Error(`patchAssembly failed: ${patchRes?.error || 'unknown'}`);
      const commitRes = await b.commit(patchRes.data.proposalKey);
      if (!commitRes?.ok) throw new Error(`commit motionStudy failed: ${commitRes?.error || 'unknown'}`);
      return { committed: true };
    },
    { wpId: workpieceId, sid: studyId }
  );
  console.log('Motion study committed:', JSON.stringify(motionSetup));

  // Wait for assembly to finish re-evaluating with workpiece & motionStudy
  for (let i = 0; i < 40; i++) {
    const res = await page.evaluate(async () => (window as any).pitonBridge.inspectAssembly({ includeFaces: false }));
    if (res?.ok && (res?.data?.assembly?.occurrences?.length ?? 0) >= 7) {
      break;
    }
    await page.waitForTimeout(300);
  }

  // Bake & verify the 3D BVH Surface Contact Motion Study BEFORE recording!
  const runReport = await page.evaluate((sid: string) => {
    const b = (window as any).pitonBridge;
    const res = b.manageMotionStudy({
      action: 'run',
      studyId: sid,
      showContacts: true,
    });
    if (!res?.ok) throw new Error(`manageMotionStudy(run) failed: ${res?.error || 'unknown'}`);
    b.manageMotionStudy({ action: 'scrub', studyId: sid, timeSec: 0, showContacts: true });
    return {
      status: res.data.status,
      solveReport: res.data.solveReport,
    };
  }, studyId);
  console.log('Baked motion study report:', JSON.stringify(runReport));

  const arrestedSec =
    runReport?.solveReport?.motorSummaries?.find((m: any) => m.arrestedAtSec !== null)?.arrestedAtSec ?? 2.6;
  console.log('Detected 3D flush contact arrest at t =', arrestedSec);

  // Set crisp realistic PBR metal style ONCE before recording
  await page.evaluate(() => {
    const b = (window as any).pitonBridge;
    b.setViewportStyle({
      displayMode: 'realistic',
      environment: 'dark-cad',
      showEdges: true,
      showGrid: true,
    });
  });

  // Enter Focus mode so the Bench Vise + bottom Motion Timeline HUD fill the frame cleanly
  const focusBtn = page.locator('[data-testid="toggle-focus-mode"]').first();
  if (await focusBtn.isVisible().catch(() => false)) {
    const pressed = await focusBtn.getAttribute('aria-pressed');
    if (pressed !== 'true') {
      await focusBtn.click();
    }
  }
  await page.locator('[data-testid="assembly-motion-hud"]').waitFor({ state: 'visible', timeout: 10_000 });

  await page.evaluate(() => {
    const b = (window as any).pitonBridge;
    b.setCamera('iso');
    b.setCamera('fit');
  });
  await page.waitForTimeout(300);
  await waitPainted(page);

  // =========================================================================
  // START RECORDING — Frame 1 opens directly on the Bench Vise ALREADY MOVING!
  // =========================================================================
  await narration.startRecording(page);

  // SCENE 1 — m_motion_hook (~4.4s): Brass T-handle spins & blue movable jaw drives straight toward workpiece!
  narration.mark('m_motion_hook');
  const approachT = Math.max(0.8, Number((arrestedSec - 0.55).toFixed(2)));
  await scrubMotionRange(page, studyId, 0.0, approachT, 28, 70);
  await waitPainted(page);

  // SCENE 2 — m_contact_stop (~5.0s): Jaw slams FLUSH into Aluminum Workpiece -> 3D contact points light up + HUD flashes Flush Contact Stop!
  narration.mark('m_contact_stop');
  const holdEndT = Math.min(3.9, Number((arrestedSec + 1.05).toFixed(2)));
  await scrubMotionRange(page, studyId, approachT, holdEndT, 24, 65);
  // Subtle showcase orbit around the glowing 3D contact markers right on the jaw face!
  await smoothOrbit(page, -75, 10, 16, 75);
  await page.waitForTimeout(450);
  await waitPainted(page);

  // SCENE 3 — m_timeline_scrub (~4.4s): Scrub smoothly into the Release phase while orbiting back to show brass T-handle reversing!
  narration.mark('m_timeline_scrub');
  await scrubMotionRange(page, studyId, 4.1, 6.0, 22, 60);
  await smoothOrbit(page, 65, -8, 12, 70);
  await waitPainted(page);

  // SCENE 4 — m_section_inside (~4.5s): Live XZ centerline section sweep right through the bench vise, lead screw & bores!
  narration.mark('m_section_inside');
  const sliceSteps = 22;
  for (let i = 0; i <= sliceSteps; i++) {
    const u = i / sliceSteps;
    const ease = u * u * (3 - 2 * u);
    const yOff = Math.round(-36 + (0 - -36) * ease);
    await page.evaluate((offset) => {
      (window as any).pitonBridge.setSectionView({ enabled: true, plane: 'XZ', offset, flip: false });
    }, yOff);
    await page.waitForTimeout(65);
    await waitPainted(page);
  }
  await smoothOrbit(page, -55, 8, 14, 80);
  await page.waitForTimeout(350);
  await page.evaluate(() => {
    (window as any).pitonBridge.setSectionView({ enabled: false, plane: 'XZ', offset: 0, flip: false });
  });
  await waitPainted(page);

  // SCENE 5 — m_3d_print_plates (~4.4s): 1-click Export -> Print Plates (.3mf)... auto-packing every vise part onto 256x256 bed!
  narration.mark('m_3d_print_plates');
  const exportBtn = page.locator('[data-testid="export-menu-button"]');
  await exportBtn.click();
  await page.waitForTimeout(220);
  const printPlatesItem = page.locator('[data-testid="export-assembly-print-plates"]');
  await printPlatesItem.waitFor({ state: 'visible', timeout: 10_000 });
  await printPlatesItem.click();
  await page.locator('[data-testid="print-plate-svg-1"]').waitFor({ state: 'visible', timeout: 30_000 });
  // Pre-set motion pose cleanly to t=0.4s underneath the open modal (zero contact-toggle blink during outro!)
  await page.evaluate((sid: string) => {
    (window as any).pitonBridge.manageMotionStudy({
      action: 'scrub',
      studyId: sid,
      timeSec: 0.4,
      showContacts: false,
    });
  }, studyId);
  await waitPainted(page);
  await page.waitForTimeout(3700);
  await waitPainted(page);

  // SCENE 6 — m_outro (~5.0s): Close Print Plates modal cleanly straight into full 3-pane Piton Studio workspace with smooth jaw closure + hero orbit!
  narration.mark('m_outro');
  await page.keyboard.press('Escape');
  await page.locator('[data-testid="print-plates-modal"]').waitFor({ state: 'hidden', timeout: 10_000 });
  if (await focusBtn.isVisible().catch(() => false)) {
    const pressed = await focusBtn.getAttribute('aria-pressed');
    if (pressed === 'true') {
      await focusBtn.click();
    }
  }
  await page.waitForTimeout(350);
  await waitPainted(page);
  // Smoothly advance the vise motion during the outro without crossing a contact-state re-mount boundary
  for (let i = 1; i <= 18; i++) {
    const u = i / 18;
    const tSec = Number((0.4 + 1.8 * u).toFixed(3));
    await page.evaluate(
      ({ sid, t }) => {
        (window as any).pitonBridge.manageMotionStudy({
          action: 'scrub',
          studyId: sid,
          timeSec: t,
          showContacts: false,
        });
      },
      { sid: studyId, t: tSec }
    );
    await page.waitForTimeout(65);
    await waitPainted(page);
  }
  await smoothOrbit(page, 85, -8, 22, 85);
  await page.waitForTimeout(450);
  await waitPainted(page);
});
