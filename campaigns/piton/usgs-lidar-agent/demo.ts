import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from '@argo-video/cli';

// Public-domain USGS 3DEP 1m LiDAR + USGS NAIP Aerial Orthophoto for Marin Headlands, California
const MARIN_BBOX = '-122.5260,37.8290,-122.5190,37.8345';
const USGS_FILES = [
  {
    name: 'usgs_marin_coast_dtm.tif',
    url: `https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage?bbox=${encodeURIComponent(MARIN_BBOX)}&bboxSR=4326&imageSR=4326&size=512,480&format=tiff&pixelType=F32&interpolation=RSP_BilinearInterpolation&noDataInterpretation=esriNoDataMatchAny&f=image`,
  },
  {
    name: 'usgs_marin_coast_ortho.tif',
    url: `https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage?bbox=${encodeURIComponent(MARIN_BBOX)}&bboxSR=4326&imageSR=4326&size=512,480&format=tiff&pixelType=U8&interpolation=RSP_BilinearInterpolation&f=image`,
  },
];

async function ensurePublicUsgsFiles(): Promise<Array<{ name: string; base64: string }>> {
  const cacheDir = path.join(os.tmpdir(), 'usgs-marin-coast');
  fs.mkdirSync(cacheDir, { recursive: true });
  const loaded: Array<{ name: string; base64: string }> = [];
  for (const item of USGS_FILES) {
    const filePath = path.join(cacheDir, item.name);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 10_000) {
      let lastErr: unknown;
      for (let attempt = 1; attempt <= 4; attempt++) {
        try {
          const resp = await fetch(item.url, { headers: { 'User-Agent': 'PitonStudio/1.0' } });
          if (!resp.ok) throw new Error(`Failed to fetch public USGS file ${item.name}: HTTP ${resp.status}`);
          const buf = Buffer.from(await resp.arrayBuffer());
          fs.writeFileSync(filePath, buf);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          if (attempt < 4) await new Promise((r) => setTimeout(r, 2000 * attempt));
        }
      }
      if (lastErr) throw lastErr;
    }
    loaded.push({ name: item.name, base64: fs.readFileSync(filePath).toString('base64') });
  }
  return loaded;
}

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
  const startY = box.y + box.height * 0.5;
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

test('usgs-lidar-agent', async ({ page, narration }) => {
  test.setTimeout(600_000);

  // 1. Ensure public-domain USGS 3DEP 1m LiDAR + NAIP Aerial Orthophoto files are cached locally
  const usgsFiles = await ensurePublicUsgsFiles();

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean((window as any).pitonBridge), null, { timeout: 30_000 });

  // 2. Create a fresh isolated project (never touch existing user projects)
  const suffix = String(Date.now()).slice(-4);
  const projectName = `Marin Coast LiDAR ${suffix}`;
  const createBtn = page.getByRole('button', { name: /Create project/i }).first();
  await createBtn.waitFor({ state: 'visible', timeout: 20_000 });
  await createBtn.click();

  const dialog = page.getByRole('dialog', { name: 'Create project' });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  await dialog.locator('input').first().fill(projectName);
  await dialog.getByRole('button', { name: /Create/i }).click();
  await dialog.waitFor({ state: 'hidden', timeout: 15_000 });
  await page.waitForURL(/\/projects\/[^/]+/, { timeout: 20_000 });

  // Ensure Right Piton AI Agent tab is open & MCP relay is connected before recording!
  const aiTab = page.getByRole('button', { name: /^Piton AI$/i }).first();
  if (await aiTab.isVisible().catch(() => false)) {
    await aiTab.click();
  }
  const composer = page.locator('textarea[placeholder*="Message Piton"]').first();
  await composer.waitFor({ state: 'visible', timeout: 20_000 });
  // Wait for MCP badge so Piton AI agent is live & connected before recording starts
  await page.locator('.chat-badge-mcp').first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(400);
  await waitPainted(page);

  // Locate Piton AI chat panel for authentic drag-and-drop target
  const chatPanel = page.locator('section.piton-chat').first();
  const chatBox = await chatPanel.boundingBox();
  if (!chatBox) throw new Error('Piton AI chat panel not visible');

  // =========================================================================
  // START RECORDING — Live drag-and-drop of public USGS LiDAR into Piton AI!
  // =========================================================================
  await narration.startRecording(page);

  // SCENE 1 — m_drag_drop_agent: Drag public USGS LiDAR files straight onto Piton AI Agent!
  narration.mark('m_drag_drop_agent');
  const startX = 140;
  const startY = 230;
  const dropX = chatBox.x + chatBox.width * 0.5;
  const dropY = chatBox.y + chatBox.height * 0.52;

  // Render an authentic floating OS file-drag badge synced to the real mouse cursor while firing real DragEvents
  await page.evaluate(
    ({ x, y }) => {
      const ghost = document.createElement('div');
      ghost.id = '__piton_drag_ghost';
      ghost.style.cssText =
        'position:fixed;z-index:999999;pointer-events:none;transform:translate(14px,-18px);' +
        'background:rgba(15,23,42,0.94);border:1.5px solid #38bdf8;border-radius:10px;' +
        'padding:8px 12px;color:#f8fafc;font:600 13px/1.35 system-ui,-apple-system,sans-serif;' +
        'box-shadow:0 12px 30px rgba(0,0,0,0.55);display:flex;align-items:center;gap:8px;white-space:nowrap;';
      ghost.innerHTML =
        '<span style="display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;' +
        'border-radius:6px;background:#0ea5e9;color:#082f49;font-weight:800;font-size:11px;">TIF</span>' +
        '<span><span>usgs_marin_coast_dtm.tif</span>' +
        '<span style="display:block;font-size:11px;font-weight:500;color:#94a3b8;">+ usgs_marin_coast_ortho.tif · Public USGS 1m LiDAR</span></span>';
      ghost.style.left = `${x}px`;
      ghost.style.top = `${y}px`;
      document.body.appendChild(ghost);
    },
    { x: startX, y: startY }
  );
  await page.mouse.move(startX, startY);
  await waitPainted(page);
  await page.waitForTimeout(220);

  let enteredDropzone = false;
  const dragSteps = 22;
  for (let i = 1; i <= dragSteps; i++) {
    const u = i / dragSteps;
    const ease = u * u * (3 - 2 * u);
    const cx = startX + (dropX - startX) * ease;
    const cy = startY + (dropY - startY) * ease;
    await page.mouse.move(cx, cy);
    await page.evaluate(
      ({ x, y, shouldEnter }) => {
        const g = document.getElementById('__piton_drag_ghost');
        if (g) {
          g.style.left = `${x}px`;
          g.style.top = `${y}px`;
        }
        const panel = document.querySelector('section.piton-chat');
        if (panel && shouldEnter) {
          const dt = new DataTransfer();
          dt.items.add(new File([''], 'usgs_marin_coast_dtm.tif', { type: 'image/tiff' }));
          panel.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
          panel.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        }
      },
      { x: cx, y: cy, shouldEnter: !enteredDropzone && cx >= chatBox.x - 10 }
    );
    if (!enteredDropzone && cx >= chatBox.x - 10) {
      enteredDropzone = true;
    }
    await page.waitForTimeout(45);
    await waitPainted(page);
  }

  // Hold briefly over the lit-up Piton AI dropzone overlay ("Drop files, screenshots, or LiDAR terrain")
  await page.waitForTimeout(480);
  await waitPainted(page);

  // DROP the real public USGS 3DEP DTM + NAIP Ortho GeoTIFFs directly onto section.piton-chat!
  await page.evaluate(
    ({ files }) => {
      document.getElementById('__piton_drag_ghost')?.remove();
      const dt = new DataTransfer();
      for (const f of files) {
        const bin = atob(f.base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        dt.items.add(new File([bytes], f.name, { type: 'image/tiff' }));
      }
      const panel = document.querySelector('section.piton-chat');
      if (!panel) throw new Error('section.piton-chat missing on drop');
      panel.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    },
    { files: usgsFiles }
  );

  // Wait for Piton Studio to auto-create the Terrain doc, navigate to /documents/, and render DTM + Ortho!
  await page.waitForURL(/\/projects\/[^/]+\/documents\/[^/?#]+/, { timeout: 30_000 });
  await page.locator('[data-testid="terrain-viewport"] canvas').first().waitFor({ state: 'visible', timeout: 25_000 });
  let terrainLoaded = false;
  for (let i = 0; i < 60; i++) {
    const res = await page.evaluate(async () => (window as any).pitonBridge.inspectTerrain());
    if (res?.ok && res?.data?.terrain?.loaded && res?.data?.terrain?.ortho) {
      terrainLoaded = true;
      break;
    }
    await page.waitForTimeout(250);
  }
  if (!terrainLoaded) throw new Error('Public USGS Marin Coast LiDAR failed to load after chat drop');
  await waitPainted(page);
  await page.waitForTimeout(950);
  await waitPainted(page);

  // SCENE 2 — m_prompt_agent: Type prompt live into Piton AI ("BRO") and hit Send!
  await composer.click();
  await waitPainted(page);
  narration.mark('m_prompt_agent');

  const promptText =
    'Analyze this Marin Coast LiDAR right now in 3 steps (keep the 3D isometric view): 1) set 10m contours and slope mode, 2) trace 3 rainwater drainage drops from the high ridges, 3) cut a ridge-to-valley cross-section and summarize the best flat building zone. Run all tools now.';
  await composer.pressSequentially(promptText, { delay: 13 });
  await page.waitForTimeout(300);
  const sendBtn = page.locator('section.piton-chat button[type="submit"]').first();
  await sendBtn.click();
  await page.waitForTimeout(850);
  await waitPainted(page);

  // SCENE 3 — m_agent_slope: Watch Piton AI live tool execution -> Slope % Buildability Heatmap!
  narration.mark('m_agent_slope');

  let slopeSeenAt = 0;
  let drainageMarked = false;
  let drainageMarkedAt = 0;
  let sectionMarked = false;
  let idleSince = 0;
  const pollStart = Date.now();

  while (Date.now() - pollStart < 360_000) {
    const clarifyBtn = page.locator('[data-testid="chat-clarification-accept"]').first();
    if (await clarifyBtn.isVisible().catch(() => false)) {
      await clarifyBtn.click().catch(() => {});
    }

    const snap = await page
      .evaluate(async () => {
        const res = await (window as any).pitonBridge.inspectTerrain();
        const t = res?.data?.terrain;
        return t
          ? {
              mode: t.display?.mode,
              drainageCount: t.drainageTraces?.length ?? 0,
              hasSection: Boolean(t.section),
            }
          : null;
      })
      .catch(() => null);

    if (snap) {
      if (snap.mode === 'slope' && slopeSeenAt === 0) {
        slopeSeenAt = Date.now();
        console.log('Agent switched to slope mode');
      }
      if (snap.drainageCount >= 1 && !drainageMarked) {
        if (slopeSeenAt > 0 && Date.now() - slopeSeenAt < 1800) {
          await page.waitForTimeout(1800 - (Date.now() - slopeSeenAt));
        }
        await waitPainted(page);
        narration.mark('m_agent_drainage');
        drainageMarked = true;
        drainageMarkedAt = Date.now();
        console.log('Agent traced rainwater drainage:', snap.drainageCount);
      }
      if (snap.hasSection && !sectionMarked) {
        if (!drainageMarked) {
          await waitPainted(page);
          narration.mark('m_agent_drainage');
          drainageMarked = true;
          drainageMarkedAt = Date.now();
        }
        if (Date.now() - drainageMarkedAt < 2400) {
          await page.waitForTimeout(2400 - (Date.now() - drainageMarkedAt));
        }
        await waitPainted(page);
        narration.mark('m_agent_section');
        sectionMarked = true;
        console.log('Agent cut cross-section profile');
      }
    }

    const stopVisible = await page.locator('[data-testid="chat-stop-button"]').first().isVisible().catch(() => false);
    if (!stopVisible && (sectionMarked || Date.now() - pollStart > 35_000)) {
      if (idleSince === 0) idleSince = Date.now();
      const needIdle = sectionMarked ? 2600 : 10_000;
      if (Date.now() - idleSince >= needIdle) {
        break;
      }
    } else {
      idleSince = 0;
    }
    await page.waitForTimeout(250);
  }

  // Ordered fallback marks only if agent skipped any single step
  if (!drainageMarked) {
    await waitPainted(page);
    narration.mark('m_agent_drainage');
    await page.waitForTimeout(1500);
  }
  if (!sectionMarked) {
    await waitPainted(page);
    narration.mark('m_agent_section');
    await page.waitForTimeout(1500);
  }

  // Smooth slow showcase orbit inside m_agent_section with section profile + agent report visible!
  await smoothTerrainOrbit(page, 68, -6, 24, 30);
  await page.waitForTimeout(400);
  await waitPainted(page);

  // SCENE 6 — m_outro: Full 3-pane Piton Studio workspace (USGS LiDAR + Piton AI summary + STL export)
  narration.mark('m_outro');
  await smoothTerrainOrbit(page, -76, 6, 36, 30);
  await page.waitForTimeout(450);
  await waitPainted(page);
});
