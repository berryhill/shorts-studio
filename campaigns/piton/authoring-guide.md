# Piton Shorts Authoring Guide (For Aegis `author_driver` & Human Authors)

When authoring a brand-new Piton 9:16 Short from a 1-line `spec.prompt`, produce 4 files strictly inside `campaigns/piton/<video_id>/`:
- `demo.ts` — Playwright `@argo-video/cli` script
- `scenes.json` — 3–4 scene entries with `vertical_mode: "cinema-desktop-1080x1920"`, `target_sec`, optional `camera` keyframes (`[{ t, zoom, cx, cy }]` where `zoom=1.0` shows full 16:9 desktop and `zoom=2.0..2.4` punches in tight & scans across the viewport), `caption` (<=6 words), `vo_text` (1–2 punchy spoken sentences), and `sfx` (`mech_tick` | `air_whoosh` | `air_slice` | `confirm_chime`)
- `vo-script.txt` — concatenated plain-text VO
- `post-copy.md` — short social caption obeying `campaigns/piton/guardrails.json`

## Opening Prompt Hook (Automatic!)
`engine/render.mjs` automatically prepends a crisp 2.4s animated typing **Prompt Hook** card over a blurred preview of frame 0 whenever `spec.prompt` (or `scenes[0].prompt`) is set. Do NOT add custom HTML overlays in `demo.ts` — call `narration.mark('<scene_id>')` directly on visual beats.

## CRITICAL: Opening a Starter Project & Verifying Real 3D Geometry
Clicking an existing project link (`a[href*="/projects/"]`) lands on `/projects/<id>` (**an empty project page with an empty grid**). You MUST then click its top-level Assembly/Terrain document button and wait for `/projects/.../documents/...` + non-empty `inspectAssembly()` before recording!

Always follow this exact pattern:
```ts
await page.goto('/', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2000);
const existingProject = page.locator('a[href*="/projects/"]').filter({ hasText: /<Project Title>/i }).first();
if ((await existingProject.count()) > 0) {
  await existingProject.click();
  const docBtn = page.getByRole('button', { name: /<Assembly Document Name>/i }).first();
  await docBtn.waitFor({ state: 'visible', timeout: 20_000 });
  await docBtn.click();
} else {
  const tplBtn = page.locator('[data-testid="starter-template-<id>"]');
  await tplBtn.waitFor({ state: 'visible', timeout: 20_000 });
  await tplBtn.click();
}
await page.waitForURL(/\/projects\/.*\/documents\//, { timeout: 90_000 });
await page.locator('canvas').first().waitFor({ state: 'visible', timeout: 45_000 });
await page.waitForFunction(
  async () => {
    const res = await (window as any).pitonBridge?.inspectAssembly?.();
    const occs = res?.data?.assembly?.occurrences || res?.data?.occurrences || [];
    return Boolean(res?.ok && occs.length >= 4);
  },
  null,
  { timeout: 60_000 },
);
await page.waitForTimeout(3000); // allow all OCCT B-rep solids (e.g. top I-beams) to finish WebGL upload
// Wait until checkInterference() succeeds before asserting 0 clashes & starting capture
await page.waitForFunction(
  async () => {
    const clash = await (window as any).pitonBridge?.checkInterference?.();
    return Boolean(clash?.ok && (clash?.data?.checkedPairCount || 0) > 0);
  },
  null,
  { timeout: 60_000 },
);
```
**NEVER** check `Object.keys(info).length > 0`! Every `pitonBridge` call returns `{ ok: boolean, data?: ..., error?: ... }`, so `Object.keys` is ALWAYS non-empty even when `ok: false`!

## Available Live Starter Templates on Piton (`:8445`)
1. `bench-vise` (`[data-testid="starter-template-bench-vise"]`):
   - Project: `Nested Bench Vise` → Assembly button: `Bench Vise` (exclude `Sub-Assembly`)
   - 9 solids, 13 mates, `lead-screw` (`axis: [1,0,0], pivot: [30,0,26]`), `setExplodedView(0..1)`, `setSectionView({ enabled: true, plane: 'XZ', offset: 22..-6 })`, Studio PBR works great.
2. `flange-coupling` (`[data-testid="starter-template-flange-coupling"]`):
   - Project: `Bolted Flange Coupling` → Assembly button: `Bolted Flange Coupling`
   - 16 solids, 6-hole hex bolts/nuts, exploded trails.
3. `modular-frame` (`[data-testid="starter-template-modular-frame"]`):
   - Project: `20-ft Modular Steel Frame` → Assembly button: `Modular Frame 20ft ISO`
   - 20 solids, 21 global parameters.
4. `azuero-terrain` (`[data-testid="starter-template-azuero-terrain"]`):
   - Project: `Azuero Coastal Ridge` → Terrain button: `Coastal Ridge DTM`
   - LiDAR DTM + ortho + GPU contours + slope heat-map + drainage.
5. `pier-foundation` (`[data-testid="starter-template-pier-foundation"]`):
   - Project: `Reinforced Pier & I-Beam Foundation` → Top Assembly button: `Pier & W8x18 I-Beam Foundation` (exclude `Pier Unit Pier Assembly`)
   - 179 solids (6 concrete spread footings & pedestals, #4 footing mats, #5 L-dowels, #3 stirrups, J-anchor bolts, steel base plates, W8x18 I-beams), bounds `X: -450..6450mm`, `Y: -450..4050mm`, `Z: 0..1148mm`.
   - Exact visibility presets (HYPHENATED, never underscores!): `setAssemblyVisibility({ preset: 'solid' })`, `setAssemblyVisibility({ preset: 'rebar-xray' })`, `setAssemblyVisibility({ preset: 'cage-only' })`, `setAssemblyVisibility({ preset: 'concrete-only' })`. Assert `expect(res.ok).toBe(true)`.
   - Exact `checkInterference()` assertion: `const clash = await pitonBridge.checkInterference(); expect(clash?.ok).toBe(true); expect(clash?.data?.interferenceCount).toBe(0);` (15,931 pairs, 0 clashes).
   - **SwiftShader speed tip (179 solids):** Use `displayMode: 'shaded'` (for solid concrete + red/orange steel) and `displayMode: 'engineering'` (for `rebar-xray` & `cage-only`) on `environment: 'dark-cad'` — avoid heavy `realistic` studio ray-env on 150+ solid models! Keep orbit/section/explode loops to `6–8` steps (`40ms` wait) and set `test.setTimeout(300_000)`. Section sweep: `plane: 'XZ'` from `3600` down to `200` (or `plane: 'XY'` from `1100` down to `150`).
6. `architectural-openings` (`[data-testid="starter-template-architectural-openings"]`):
   - Project: `Framed Entry Door & Wall Showcase` → Top Assembly button: `Framed Entry Wall (2x6 + 36x80 Door)`
   - 2x6 wall framing + Low-E glass pre-hung entry door with live hinge swing (`driveMotion`).

## Rules for Reliable 24–30s Captures (Headless WebGL)
- Set `test.setTimeout(300_000)` at the start of every Piton test.
- Always click Focus mode (`await page.getByRole('button', { name: /Focus/i }).first().click()`) before `narration.startRecording(page)` so both sidebars collapse cleanly.
- `window.pitonBridge.inspectAssembly()` and `checkInterference()` are **async** (await them!); `driveMotion`, `setExplodedView`, `setSectionView`, `setViewportStyle`, `setAssemblyVisibility`, `setCamera` are synchronous and return `{ ok: boolean, data?: ... }`.
- Switch major visual modes (`setViewportStyle` / `setAssemblyVisibility`) **right before** `narration.mark(...)` + `waitForTimeout(350)` so the cut snaps cleanly on the caption + SFX beat.
- Set `target_sec` per scene summing to `20–26s` (plus the 2.4s Prompt Hook = `22.4–28.4s` total).
- Never use `PRIVATE KEY` literals, `/home/...` host paths, or forbidden terms from `campaigns/piton/guardrails.json`.
