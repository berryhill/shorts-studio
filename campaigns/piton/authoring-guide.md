# Piton Shorts Authoring Guide (For Aegis `author_driver` & Human Authors)

When authoring a brand-new Piton 9:16 Short from a 1-line `spec.prompt`, produce 4 files strictly inside `campaigns/piton/<video_id>/`:
- `demo.ts` — Playwright `@argo-video/cli` script
- `scenes.json` — 4 scene entries with `vertical_mode: "cinema-desktop-1080x1920"`, `target_sec`, `camera` keyframes (`[{ t, zoom, cx, cy }]` where `zoom=1.0` shows full 16:9 desktop and `zoom=2.0..2.4` punches in tight & scans across the UI/viewport), `caption` (<=6 words), `vo_text` (1–2 punchy spoken sentences), and `sfx` (`typing_send` | `mech_tick` | `air_whoosh` | `air_slice` | `confirm_chime`)
- `vo-script.txt` — concatenated plain-text VO
- `post-copy.md` — short social caption obeying `campaigns/piton/guardrails.json`

## CRITICAL: Real Piton AI Prompt-to-Build Opening (REQUIRED for Prompt Specs!)
Do **NOT** rely on a fake generated HTML prompt card — Piton (`:8445`) has its own live **Piton AI** panel (`gemini-4-neon-xhigh · MCP`) right inside the app that ACTUALLY builds OCCT B-rep geometry live on screen!

Every Piton prompt Short MUST open by typing the real prompt directly into Piton's **real `Piton AI` chat composer** on a fresh empty project, clicking **Send**, and recording Piton AI live-building the 3D CAD model right into the viewport:

```ts
test.setTimeout(360_000);
await page.goto('/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1800);

// 1. Create a fresh clean project (never touch existing user projects; ensures clean Piton AI chat!)
await page.getByRole('button', { name: /Create project/i }).first().click();
const dlg = page.getByRole('dialog', { name: 'Create project' });
await dlg.waitFor({ state: 'visible', timeout: 15_000 });
await dlg.locator('input').first().fill(`Shorts: Pier X-Ray ${Date.now().toString(36).slice(-4)}`);
await dlg.locator('button[type="submit"], button:has-text("Create")').first().click();
await page.waitForURL(/\/projects\/[^/]+/, { timeout: 25_000 });
await page.waitForTimeout(1500);

// 2. Collapse left Tree sidebar and open the real Piton AI tab on the right
const treeBtn = page.getByRole('button', { name: /Tree/i }).first();
if (await treeBtn.isVisible().catch(() => false)) {
  await treeBtn.click();
  await page.waitForTimeout(300);
}
const aiTab = page.getByRole('button', { name: /^Piton AI$/i }).first();
if (await aiTab.isVisible().catch(() => false)) {
  await aiTab.click();
  await page.waitForTimeout(400);
}
const composer = page.locator('textarea[placeholder*="Message Piton"]').first();
await composer.waitFor({ state: 'visible', timeout: 15_000 });

// 3. Start recording on the real Piton app (1440x810 desktop)!
await narration.startRecording(page);

// SCENE 1 (target_sec: 4.8, sfx: "typing_send"): Zoom tight onto the real Piton AI composer & type live!
// Camera keyframes: [{ t: 0, zoom: 2.35, cx: 0.86, cy: 0.68 }, { t: 0.72, zoom: 2.35, cx: 0.86, cy: 0.65 }, { t: 1.0, zoom: 1.85, cx: 0.74, cy: 0.56 }]
narration.mark('m_ai_prompt');
await composer.click();
// Keep prompt concise & concrete with explicit defaults + "no clarifying questions" so Piton AI builds immediately!
await composer.type(
  'Build a 6-pier concrete foundation with W8x18 I-beams (900mm footings, 550mm pedestals, no clarifying questions), enable rebar-xray, and run interference check.',
  { delay: 22 },
);
await page.waitForTimeout(350);
await page.getByRole('button', { name: /^Send$/i }).first().click();
await page.waitForTimeout(1600); // capture real user message bubble + "Piton is working..."

// SCENE 2 (target_sec: 5.8, sfx: "air_whoosh"): Pull out wide to full desktop as Piton AI builds 179 solids live!
// Camera keyframes: [{ t: 0, zoom: 1.75, cx: 0.68, cy: 0.54 }, { t: 0.35, zoom: 1.04, cx: 0.50, cy: 0.50 }, { t: 1.0, zoom: 1.04, cx: 0.50, cy: 0.50 }]
narration.mark('m_ai_build');
// Wait up to 160s for real Piton AI to build geometry, navigate to /documents/, and finish its turn!
// (render.mjs automatically time-lapses this scene cleanly to target_sec = 5.8s!)
const buildDeadline = Date.now() + 160_000;
let builtOk = false;
while (Date.now() < buildDeadline) {
  // Auto-accept if Piton AI ever offers a clarification card
  const acceptBtn = page.locator('[data-testid="chat-clarification-accept"]').first();
  if (await acceptBtn.isVisible().catch(() => false)) {
    await acceptBtn.click();
    await page.waitForTimeout(1000);
  }
  const state = await page.evaluate(async () => {
    const r = await (window as any).pitonBridge?.inspectAssembly?.();
    const occs = r?.data?.assembly?.occurrences || r?.data?.occurrences || [];
    const stopBtn = Boolean(document.querySelector('[data-testid="chat-stop-button"]'));
    return {
      url: location.pathname,
      ok: Boolean(r?.ok),
      occLen: occs.length,
      stopBtn,
    };
  });
  if (state.url.includes('/documents/') && state.ok && state.occLen >= 4 && !state.stopBtn) {
    builtOk = true;
    break;
  }
  await page.waitForTimeout(2000);
}
if (!builtOk) {
  // Wait for /documents/ URL explicitly and verify assembly loaded
  await page.waitForURL(/\/projects\/.*\/documents\//, { timeout: 30_000 });
}
await page.waitForTimeout(1800); // hold on completed Piton AI reply + live 3D model side-by-side!
```

After Scene 2 finishes (real Piton AI has built the assembly and navigated to `/projects/.../documents/...`):
- **Scene 3 (`m_inspect_3d`, `target_sec: 6.2`, `sfx: "air_slice"`):** Click `Focus` (`page.getByRole('button', { name: /Focus/i }).first().click()`) right BEFORE `narration.mark('m_inspect_3d')` so the full-bleed 3D CAD viewport snaps in cleanly! Then orbit & showcase `rebar-xray` / `cage-only` / live section slice (`setSectionView`) / exploded view (`setExplodedView`), punching the camera in (`zoom: 2.05..2.25`)!
- **Scene 4 (`m_verify_finale`, `target_sec: 5.5`, `sfx: "confirm_chime"`):** Verify `checkInterference()` (`const clash = await pitonBridge.checkInterference(); expect(clash?.ok).toBe(true); expect(clash?.data?.interferenceCount).toBe(0);`), switch to hero `rebar-xray` or `shaded` view, `setCamera('iso'); setCamera('fit');`, orbit smoothly while pulling back out (`zoom: 1.04`) to full desktop!

## Exact `window.pitonBridge` Contracts (Never Violate!)
- `window.pitonBridge.inspectAssembly()` and `checkInterference()` are **async** (`await` them!) and return `{ ok: boolean, data?: ..., error?: string }`.
- **NEVER** check `Object.keys(info).length > 0` — error envelopes also have keys! Always check `res?.ok && (res.data?.assembly?.occurrences?.length || res.data?.occurrences?.length || 0) >= 4`.
- `setAssemblyVisibility` presets are **HYPHENATED** (never underscores!): `'solid' | 'rebar-xray' | 'cage-only' | 'concrete-only'`.
- `setViewportStyle({ displayMode: 'engineering' | 'shaded' | 'realistic', environment: 'dark-cad' | 'daylight' | 'studio', showGrid: true })`.
  - **Performance tip on 150+ solid assemblies (like Pier Foundation's 179 solids):** Use `'shaded'` and `'engineering'` on `'dark-cad'` (avoid heavy `'realistic'` studio ray-env on 150+ solids) and keep orbit/section/explode loops to `5–7` steps (`40ms` wait).
- `setSectionView({ enabled: true, plane: 'XZ', offset: ... })` — for 6-pier foundation (bounds `X: -450..6450mm`, `Y: -450..4050mm`, `Z: 0..1148mm`), sweep `plane: 'XZ'` from `3600` down to `200` (or `plane: 'XY'` from `1100` down to `150`), then reset `{ enabled: false }`.
- `setCamera('iso')` + `setCamera('fit')` centers the entire assembly cleanly.

## Pre-Built Starter Templates (For Non-Prompt Demos Only)
When reusing an existing starter project instead of Piton AI:
- Clicking `a[href*="/projects/"]` lands on `/projects/<id>` (empty grid) — ALWAYS click its Assembly button and `await page.waitForURL(/\/projects\/.*\/documents\//)`:
  - `bench-vise` → Project `Nested Bench Vise` → Assembly `Bench Vise` (exclude `Sub-Assembly`)
  - `flange-coupling` → Project `Bolted Flange Coupling` → Assembly `Bolted Flange Coupling`
  - `modular-frame` → Project `20-ft Modular Steel Frame` → Assembly `Modular Frame 20ft ISO`
  - `azuero-terrain` → Project `Azuero Coastal Ridge` → Terrain `Coastal Ridge DTM`
  - `pier-foundation` → Project `Reinforced Pier & I-Beam Foundation` → Assembly `Pier & W8x18 I-Beam Foundation`
  - `architectural-openings` → Project `Framed Entry Door & Wall Showcase` → Assembly `Framed Entry Wall (2x6 + 36x80 Door)`

## Hard Guardrails & Editorial Voice (Show, Don't Over-Explain!)
- **NEVER say "Chrome"** anywhere in `demo.ts`, `scenes.json`, `vo-script.txt`, or `post-copy.md` (enforced forbidden term — say "in the browser" or don't mention a browser at all).
- **Do NOT over-explain the structure you build!** Let the 3D visuals do the talking. Never recite spec-sheet laundry lists (no footing dimensions, no rebar gauge numbers like `#4/#5/#3`, no exact pair counts like `15,931 pairs`, no "six concrete piers and W8x18 I-beams...").
- **Keep every `vo_text` ultra-punchy: 1 short natural sentence (`6–12` words, hard cap `16` words/scene):**
  - Good: `"One prompt. Watch Piton build the whole foundation live."`
  - Good: `"Flip on X-Ray to see straight through the concrete."`
  - Good: `"Slice right through it—zero clashes, ready to export."`
  - Bad: `"Six concrete piers with 900mm footings, 550mm pedestals, #4 mats, #5 dowels, and 15,931 checked pairs in Chrome."`
- Keep `target_sec` summing to `20–25s` across 4 scenes (total video `20–28s`, crisp Shorts pacing).
- Keep every `caption` `<= 6` words; every scene must have `vo_text`.
- Never include `PRIVATE KEY` literals, host `/home/...` paths, or forbidden terms from `campaigns/piton/guardrails.json`.
