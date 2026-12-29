import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from '@argo-video/cli';

const MARIN_BBOX = '-122.5260,37.8290,-122.5190,37.8345';
const LIDAR_FILES = [
  {
    cacheName: 'usgs_marin_coast_dtm.tif',
    dropName: 'site_lidar_dtm.tif',
    url: `https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer/exportImage?bbox=${encodeURIComponent(MARIN_BBOX)}&bboxSR=4326&imageSR=4326&size=512,480&format=tiff&pixelType=F32&interpolation=RSP_BilinearInterpolation&noDataInterpretation=esriNoDataMatchAny&f=image`,
  },
  {
    cacheName: 'usgs_marin_coast_ortho.tif',
    dropName: 'site_aerial_ortho.tif',
    url: `https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer/exportImage?bbox=${encodeURIComponent(MARIN_BBOX)}&bboxSR=4326&imageSR=4326&size=512,480&format=tiff&pixelType=U8&interpolation=RSP_BilinearInterpolation&f=image`,
  },
];

async function ensureSiteLidarFiles(): Promise<Array<{ name: string; base64: string }>> {
  const cacheDir = path.join(os.tmpdir(), 'usgs-marin-coast');
  fs.mkdirSync(cacheDir, { recursive: true });
  const loaded: Array<{ name: string; base64: string }> = [];
  for (const item of LIDAR_FILES) {
    const filePath = path.join(cacheDir, item.cacheName);
    if (!fs.existsSync(filePath) || fs.statSync(filePath).size < 10_000) {
      let lastErr: unknown;
      for (let attempt = 1; attempt <= 4; attempt++) {
        try {
          const resp = await fetch(item.url, { headers: { 'User-Agent': 'PitonStudio/1.0' } });
          if (!resp.ok) throw new Error(`Failed to fetch LiDAR file ${item.cacheName}: HTTP ${resp.status}`);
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
    loaded.push({ name: item.dropName, base64: fs.readFileSync(filePath).toString('base64') });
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

async function waitForChatIdle(page: any, timeoutMs: number, minIdleMs = 2000, predicate?: () => Promise<boolean>): Promise<void> {
  const start = Date.now();
  let idleSince = 0;
  let predMet = !predicate;
  while (Date.now() - start < timeoutMs) {
    const clarifyBtn = page.locator('[data-testid="chat-clarification-accept"]').first();
    if (await clarifyBtn.isVisible().catch(() => false)) {
      await clarifyBtn.click().catch(() => {});
    }
    if (!predMet && predicate) {
      predMet = await predicate().catch(() => false);
    }
    const stopVisible = await page.locator('[data-testid="chat-stop-button"]').first().isVisible().catch(() => false);
    if (!stopVisible && (predMet || Date.now() - start > 35_000)) {
      if (idleSince === 0) idleSince = Date.now();
      if (Date.now() - idleSince >= minIdleMs) break;
    } else {
      idleSince = 0;
    }
    await page.waitForTimeout(250);
  }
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

async function smoothTerrainZoomIn(page: any, ticks: number, deltaPerTick = -110): Promise<void> {
  const canvas = page.locator('[data-testid="terrain-viewport"] canvas').first();
  const box = await canvas.boundingBox();
  if (!box) return;
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  for (let i = 0; i < ticks; i++) {
    await page.mouse.wheel(0, deltaPerTick);
    await page.waitForTimeout(35);
    await waitPainted(page);
  }
}

test('usgs-lidar-agent', async ({ page, narration }) => {
  test.setTimeout(600_000);

  const lidarFiles = await ensureSiteLidarFiles();

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => Boolean((window as any).pitonBridge), null, { timeout: 30_000 });

  const suffix = String(Date.now()).slice(-4);
  const projectName = `Coastal Ridge Site ${suffix}`;
  const createBtn = page.getByRole('button', { name: /Create project/i }).first();
  await createBtn.waitFor({ state: 'visible', timeout: 20_000 });
  await createBtn.click();

  const dialog = page.getByRole('dialog', { name: 'Create project' });
  await dialog.waitFor({ state: 'visible', timeout: 10_000 });
  await dialog.locator('input').first().fill(projectName);
  await dialog.getByRole('button', { name: /Create/i }).click();
  await dialog.waitFor({ state: 'hidden', timeout: 15_000 });
  await page.waitForURL(/\/projects\/[^/]+/, { timeout: 20_000 });

  const aiTab = page.getByRole('button', { name: /^Piton AI$/i }).first();
  if (await aiTab.isVisible().catch(() => false)) {
    await aiTab.click();
  }
  const composer = page.locator('textarea[placeholder*="Message Piton"]').first();
  await composer.waitFor({ state: 'visible', timeout: 20_000 });
  await page.locator('.chat-badge-mcp').first().waitFor({ state: 'visible', timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(400);
  await waitPainted(page);

  const chatPanel = page.locator('section.piton-chat').first();
  const chatBox = await chatPanel.boundingBox();
  if (!chatBox) throw new Error('Piton AI chat panel not visible');

  // =========================================================================
  // START RECORDING — 100% Input-Driven LiDAR Analysis + 3D Section Cutaway!
  // =========================================================================
  await narration.startRecording(page);

  // SCENE 1 — m_drag_drop_agent: Drag LiDAR GeoTIFFs straight onto Piton AI!
  narration.mark('m_drag_drop_agent');
  const startX = 140;
  const startY = 230;
  const dropX = chatBox.x + chatBox.width * 0.5;
  const dropY = chatBox.y + chatBox.height * 0.52;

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
        '<span><span>site_lidar_dtm.tif</span>' +
        '<span style="display:block;font-size:11px;font-weight:500;color:#94a3b8;">+ site_aerial_ortho.tif · 1m LiDAR GeoTIFF</span></span>';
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
          dt.items.add(new File([''], 'site_lidar_dtm.tif', { type: 'image/tiff' }));
          panel.dispatchEvent(new DragEvent('dragenter', { bubbles: true, cancelable: true, dataTransfer: dt }));
          panel.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        }
      },
      { x: cx, y: cy, shouldEnter: !enteredDropzone && cx >= chatBox.x - 10 }
    );
    if (!enteredDropzone && cx >= chatBox.x - 10) enteredDropzone = true;
    await page.waitForTimeout(45);
    await waitPainted(page);
  }

  await page.waitForTimeout(400);
  await waitPainted(page);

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
    { files: lidarFiles }
  );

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
  if (!terrainLoaded) throw new Error('Site LiDAR failed to load after chat drop');
  await waitPainted(page);

  // Gently push Three.js camera slightly closer while KEEPING the elevated 3D isometric angle
  // so 100% of the terrain surface, contours, ridges, and valleys stay clearly visible from above
  // (never tilt down toward the horizon where the front ridge/skirt blocks the terrain!).
  await smoothTerrainZoomIn(page, 3, -100);
  await page.waitForTimeout(450);
  await waitPainted(page);

  // =========================================================================
  // TURN 1 — User explicitly prompts Piton AI for Slope % + 10m contours!
  // =========================================================================
  await composer.click();
  await waitPainted(page);
  narration.mark('m_prompt_slope');

  await composer.pressSequentially('Map buildable slopes with 10m contours (keep 3D view).', { delay: 24 });
  await page.waitForTimeout(350);
  const sendBtn = page.locator('section.piton-chat button[type="submit"]').first();
  await sendBtn.click();
  await page.waitForTimeout(700);
  await waitPainted(page);

  narration.mark('m_show_slope');
  await waitForChatIdle(page, 180_000, 1800, async () => {
    const res = await page.evaluate(async () => (window as any).pitonBridge.inspectTerrain());
    return res?.data?.terrain?.display?.mode === 'slope';
  });
  await page.waitForTimeout(500);
  await waitPainted(page);

  // =========================================================================
  // TURN 2 — User explicitly prompts Piton AI to Slice a 3D Section Profile!
  // =========================================================================
  await composer.click();
  await waitPainted(page);
  narration.mark('m_prompt_section');

  await composer.pressSequentially('Cut a ridge-to-valley section profile and report the safest flat building pad in 2 short bullets.', { delay: 18 });
  await page.waitForTimeout(350);
  await sendBtn.click();
  await page.waitForTimeout(700);
  await waitPainted(page);

  narration.mark('m_show_section');
  await waitForChatIdle(page, 220_000, 2600, async () => {
    const res = await page.evaluate(async () => (window as any).pitonBridge.inspectTerrain());
    return Boolean(res?.data?.terrain?.section);
  });
  await page.waitForTimeout(750);
  await waitPainted(page);

  // =========================================================================
  // SCENE 6 — m_outro: Clean full 3-pane workspace + smooth elevated 3D hero orbit of sliced ridge
  // =========================================================================
  narration.mark('m_outro');
  await smoothTerrainOrbit(page, -68, 4, 36, 30);
  await page.waitForTimeout(450);
  await waitPainted(page);
});
