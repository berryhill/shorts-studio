# Piton Studio Shorts Authoring Guide (For Aegis `author_driver` & Human Authors)

When authoring a brand-new **Piton Studio** 9:16 Short, produce 4 files strictly inside `campaigns/piton/<video_id>/`:
- `demo.ts` — Playwright `@argo-video/cli` script
- `scenes.json` — 5–6 scene entries with `vertical_mode: "cinema-desktop-1080x1920"`, `target_sec` (`4.0–5.5s` each so total is `24–32s`, strictly `< 36s`), optional `tail_realtime_sec`, rock-steady `camera` keyframes (`[{ t, zoom, cx, cy }]`, at most 2 zoom direction reversals), `caption` (`<= 6` words), `vo_text` (1 ultra-punchy natural sentence, **`<= 12` words**, ideally `8–11` words; final outro `<= 15` words), and `sfx` (`typing_send` | `mech_tick` | `air_whoosh` | `air_slice` | `confirm_chime`)
- `vo-script.txt` — concatenated plain-text VO
- `post-copy.md` — short social caption calling the product **Piton Studio**, linking **`https://pitonstudio.com`**, and obeying `campaigns/piton/guardrails.json`

## Supported Short Formats (Never Repeat the Same Format Back-to-Back!)
Choose the format that matches `spec.format` so every Piton Studio Short feels visually distinct and instantly recognizable in Frame 1:
1. **`layers-xray-showcase` (Visual Peel-Back & Blueprint):** Open directly on a recognizable finished 3D build in Frame 1 (NO empty-grid typing opener!), click the top-right **CAD Layers HUD** (`Ghost/X-Ray` + `Hide`) to strip away exterior sheathing/concrete and expose internal framing or rebar, drive real moving hardware (e.g., hinged door swing), cut a live multi-color **Section Slice**, pop open the **2D Engineering Drawing (ISO A3)** blueprint, and end on `m_outro`.
2. **`architectural-showcase` (Read-Only Full-Building Tour):** Open directly on a real multi-hundred-part architectural assembly (with strict read-only `page.route('**/api/workspace**')` mutation interception so saved user data is never touched), peel back Roof & Exterior Cladding via the top-right **CAD Layers HUD** to reveal full furnished interiors + MEP systems, smoothly explode or inspect blueprints, and end on `m_outro`.
3. **`terrain-showcase` (LiDAR Topography & Site Engineering):** Drag any LiDAR GeoTIFFs (generic labels like `site_lidar_dtm.tif` + `site_aerial_ortho.tif` — never narrow messaging to "public USGS LiDAR"!) straight onto Piton AI chat, keep the **elevated 3D isometric camera angle** (NEVER tilt down toward the horizon where the front perimeter skirt wall blocks the terrain — only a gentle 2–4 tick zoom-in!), run input-driven chat turns (`Slope %` buildability heatmap + `10m` contours, then real **3D Section A → B Cutaway** which slices the front half away with an electric-cyan laser to expose the stratified geological cross-section wall + matching cyan 2D elevation chart), and end on an elevated sliced 3D hero orbit beside the AI verdict (`m_outro`).
   - **Terrain Camera & Framing Invariants:**
     - During side-by-side chat + terrain scenes (`m_prompt_*`, `m_show_slope`), hold `zoom: 1.20–1.24, cx: 0.58–0.59, cy: 0.56` so **100% of the 3D terrain (`x ≈ 0.20..0.75`) AND 100% of Piton AI chat (`x ≈ 0.76..1.00`) stay uncropped** (never use `zoom ≥ 1.30, cx ≥ 0.65` which chops the left ridge off!).
     - On the live **3D Section Cutaway** reveal (`m_show_section`), punch full phone-width (`zoom: 1.66–1.68, cx: 0.475, cy: 0.74`) right onto the 3D viewport + cyan 2D `Section A → B` elevation chart so the animated laser slice and stratified 3D cliff wall fill the mobile screen with zero caption overlap (`cy: 0.74` keeps the drawer above bottom captions), then pull smoothly back to `zoom: 1.20–1.22, cx: 0.58–0.59` for `m_outro` (strictly `<= 2` zoom direction reversals).
     - **Every VO claim must visibly transform the 3D terrain on screen within `0.5s` of the beat** — never leave dead air or rely on tiny overlays that blend into the slope map.
4. **`motion-study` (Controlled Motion & Contact):** Open directly on a moving mechanism in Frame 1 (`piton_manage_motion` + Motion Timeline HUD), inspect real 3D contact/snag-free travel, tweak a parameter live, and replay.
5. **`two-part-assembly` (Default Prompt-to-Assembly):** The classic 6-scene live Piton AI prompt build (`m_ai_prompt → m_build_part1 → m_build_part2 → m_build_assembly → m_explode_verify → m_outro`) documented below.

## CRITICAL 1: Enable Piton Studio's Native Extrude & Assembly Fly-In Animations + Zero Compositor Lag!
Piton Studio has built-in native **Sketch-Trace (280ms) → Boss Extrude Sweep (400ms) → Accent Pulse (350ms)** and **Assembly Fly-In (500ms) → Mate Pulse (250ms)** animations — normally skipped under headless `navigator.webdriver`. You MUST enable them BEFORE `page.goto`:
```ts
await page.addInitScript(() => {
  (window as any).__pitonForceBuildAnimations = true;
});
await page.goto('/?animate=1', { waitUntil: 'domcontentloaded' });
```
- **Set `setViewportStyle({ displayMode: 'shaded', environment: 'dark-cad', showEdges: true, showGrid: true })` ONCE before `startRecording(page)`** — NEVER switch `environment` mid-recording (switching Three.js PMREM environment maps mid-recording stalls software Vulkan and desyncs timestamps!).
- **Flush Chrome's compositor (`waitPainted`) right before EVERY `narration.mark(...)` and right at the end of `demo.ts`:**
```ts
async function waitPainted(page: any) {
  await page.evaluate(
    () => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
  );
}
```
- On each AI build scene (`m_build_part1`, `m_build_part2`, `m_build_assembly`), set **`"tail_realtime_sec": 2.4`** in `scenes.json`! `engine/render.mjs` automatically time-lapses the AI thinking head and plays the final `2.4s` (where the native Sketch-Trace + Boss Extrude Sweep / Assembly Fly-In happen!) at **pure 1.0x real time**!

## CRITICAL 2: Live Typing, Left File Tree Open, & Exact 150ms URL-Only Part 1 → Part 2 → Assembly Marks
1. Create a fresh clean project via `getByRole('button', { name: /Create project/i })` → `getByRole('dialog', { name: 'Create project' })` (never touch existing user projects!).
2. **KEEP the left `Tree` (Parts/Assemblies files) sidebar OPEN — do NOT collapse `Tree`!** Open the right `Piton AI` tab (`getByRole('button', { name: /^Piton AI$/i })`), and wait until `textarea[placeholder*="Message Piton"]` is visible and **empty**. That way viewers see the real files/parts/assembly tree on the left growing live (`PRT ...` → `PRT ...` → `ASM ...`) while Piton AI builds!
3. Call `await waitPainted(page); await narration.startRecording(page);`.
4. **Scene 1 — `m_ai_prompt` (`target_sec: 4.2`, `sfx: "typing_send"`):**
   - Start with the **EMPTY** composer already focused (`await composer.click(); await waitPainted(page);`) **BEFORE** calling `narration.mark('m_ai_prompt')` so live typing starts on **Frame 1** with zero dead delay!
   - `narration.mark('m_ai_prompt');`
   - `await composer.pressSequentially(promptText, { delay: 14 });` (**NEVER** use `.fill()` on the Piton AI composer! Keep `promptText` ~160–200 chars so live typing takes ~2.5–3.0s at 1.0x real time!)
   - Ask Piton AI to build **Part 1**, then **Part 2**, then **create the mated Assembly with explicit `explodeSteps` (large clear axial separation) and check for clashes**, committing each step directly without asking questions.
   - `await page.waitForTimeout(300); await sendBtn.click(); await page.waitForTimeout(900);`
   - **IMMEDIATELY call `await waitPainted(page); narration.mark('m_build_part1');` right after `Send` + `900ms`!** NEVER wait for Piton AI inside `m_ai_prompt`!
5. **Scenes 2–4 — Exact 150ms URL-Only State Machine (NEVER guess `inspectPart()` mesh fields or sleep `2200ms` inside the loop!):**
   - Piton Studio URLs are `/projects/<projectId>/documents/<docId>` (NOT `/part` or `/assembl`). Every created Part or Assembly opens a new unique `<docId>`!
   - Use this exact **150ms polling state machine** (`timeout: 540_000ms` = 9 min, `test.setTimeout(660_000)` = 11 min — NEVER use a 360s timeout that cuts Piton AI off mid-Assembly!):
     ```ts
     const seenDocs: string[] = [];
     let part2Marked = false;
     let assemblyMarked = false;
     let idleSince = 0;
     let aiCompleted = false;
     const pollStart = Date.now();
     while (Date.now() - pollStart < 540_000) {
       const clarifyBtn = page.locator('[data-testid="chat-clarification-accept"]').first();
       if (await clarifyBtn.isVisible().catch(() => false)) {
         await clarifyBtn.click().catch(() => {});
       }
       const docMatch = new URL(page.url()).pathname.match(/\/projects\/[^/]+\/documents\/([^/?#]+)/);
       if (docMatch && !seenDocs.includes(docMatch[1])) {
         seenDocs.push(docMatch[1]);
         if (seenDocs.length === 2 && !part2Marked) {
           await waitPainted(page);
           narration.mark('m_build_part2');
           part2Marked = true;
         } else if (seenDocs.length === 3 && !assemblyMarked) {
           await waitPainted(page);
           narration.mark('m_build_assembly');
           assemblyMarked = true;
         }
       }
       const stopVisible = await page.locator('[data-testid="chat-stop-button"]').first().isVisible().catch(() => false);
       if (!stopVisible && (seenDocs.length >= 3 || Date.now() - pollStart > 45_000)) {
         if (idleSince === 0) idleSince = Date.now();
         const needIdleMs = seenDocs.length >= 3 ? 3000 : 10000;
         if (Date.now() - idleSince >= needIdleMs) {
           aiCompleted = true;
           break;
         }
       } else {
         idleSince = 0;
       }
       await page.waitForTimeout(150);
     }
     ```
   - Do NOT put `2200ms` sleeps inside the loop — `seenDocs` catches every Part 1 → Part 2 → Assembly transition within 150ms, and `trimBuildSceneDeadAir` automatically captures the native Sketch-Trace / Extrude-Sweep / Fly-In window (~2.3s stretched smoothly across `4.4–4.6s`)!
   - Guarantee ordered fallback marks (`m_build_part2`, `m_build_assembly`) after the loop only if fewer than 3 docs opened.
6. **Scene 5 — `m_explode_verify` (`target_sec: 4.6`, `sfx: "mech_tick"`) — GUARANTEED REAL, UNMISTAKABLE EXPLODED VIEW:**
   - **BEFORE** calling `narration.mark('m_explode_verify')`:
     1. Click `Focus` and run `setCamera('iso')` + `setCamera('fit')`.
     2. **Poll `inspectAssembly()` up to 25s (every 400ms) until OCCT WASM finishes solving (`res?.ok && (res?.data?.assembly?.occurrences?.length ?? 0) >= 2`)** — newly opened Assemblies take ~2–4s to solve in OCCT WASM, so calling `checkInterference()` immediately before `res.data.assembly.occurrences.length >= 2` returns `"At least 2 active components are required"`!
     3. **HARD FAIL if `!solved` (`throw new Error('Assembly not solved with >= 2 occurrences')`)** — NEVER swallow an aborted Piton AI turn and silently record a half-built single-part video!
     4. **Commit any uncommitted staged Assembly preview** (`if (res.data.pendingPreview?.proposalKey) await bridge.commit(res.data.pendingPreview.proposalKey)`), then **VERIFY `explodeSteps`**: check `res.data.assembly.explodeSteps` has at least 1 step with `Math.abs(distanceMm) >= 30`. If Piton AI omitted or under-sized `explodeSteps`, deterministically call `bridge.patchAssembly({ addOperations: [{ kind: 'explodeStep', id: 'explode_pull_out', name: 'Pull Component Out', occurrenceIds: [movableOcc.id], direction, distanceMm }] })` + `bridge.commit(patchRes.data.proposalKey)` (deriving `direction` from `movableOcc.freeMotion?.axis` or cylindrical face axis), re-run `inspectAssembly()`, and **HARD FAIL if `(finalAsm?.data?.assembly?.explodeSteps?.length ?? 0) === 0`**! Never silently run `setExplodedView()` on a `0`-`explodeStep` assembly!
     5. Re-run `setCamera('iso')` + `setCamera('fit')`, call `checkInterference()` (`res?.ok`), and **`await waitPainted(page); await page.waitForTimeout(250); await waitPainted(page);`** so Focus mode is 100% painted before the mark!
   - Call `narration.mark('m_explode_verify');`.
   - Hold `150ms` showing the mated clash-free assembly, then smoothly ramp `setExplodedView(0 -> 1.0)` over `16` steps (`55ms` each + `waitPainted`), **HOLD wide open at `1.0`** (`350ms` + **SLOW, smooth turntable orbit** `90px` over `24` steps × `80ms` = `~1.9s` — NEVER whip-spin fast!), then smoothly reassemble `1.0 -> 0` over `12` steps (`50ms` each), then `await waitPainted(page);`.
7. **Scene 6 — `m_outro` (`target_sec: 5.5`, `sfx: "confirm_chime"`) — REQUIRED BRAND OUTRO WITH BETA CTA:**
   - Before `narration.mark('m_outro')`, click `Focus` again to exit Focus mode so the full 3-pane Piton Studio workspace (left Parts/Assemblies tree + center 3D model + right Piton AI) returns cleanly, then `await waitPainted(page); await page.waitForTimeout(200); await waitPainted(page);`!
   - `narration.mark('m_outro');` — **SLOW, silky hero turntable orbit** (`85px` total drag spread over `26` steps × `95ms` = `~2.5s` with cubic ease-in-out — NEVER fast spinning!) while camera pulls smoothly out to full desktop (`zoom: 1.55 -> 1.02, cx: 0.50, cy: 0.50`), then hold steady `600ms` and finish with `await waitPainted(page);`.
   - **Caption (REQUIRED EXACT TEXT, 5 words):** `JOIN THE BETA: PITONSTUDIO.COM`
   - **VO (REQUIRED EXACT LINE):** `"Welcome to Piton Studio, to be open-sourced January 2027. Join the beta at pitonstudio.com."`

## Camera Discipline (Handled Deterministically by `engine/camera.mjs`!)
- Just use the exact 6 canonical scene IDs (`m_ai_prompt`, `m_build_part1`, `m_build_part2`, `m_build_assembly`, `m_explode_verify`, `m_outro`) in `scenes.json`! You may omit `camera` (or include the canonical arrays below) — `engine/camera.mjs` automatically locks the exact rock-steady Screen-Studio choreography starting **RIGHT FIRST**, then smoothly panning back and forth:
  1. `m_ai_prompt`: Calm framing on right Piton AI agent typing the full prompt + hitting Send (`zoom: 1.36 -> 1.40, cx: 0.78`).
  2. `m_build_part1`: **RIGHT FIRST** — 3D Part 1 building live + right `Piton AI` panel (`cx: 0.66, zoom: 1.36`).
  3. `m_build_part2`: Smooth horizontal pan **LEFT** — unclipped Left `Files / Parts` sidebar + 3D Part 2 completing cleanly (`cx: 0.34, zoom: 1.36`).
  4. `m_build_assembly`: Smooth horizontal pan **BACK RIGHT** — mated 3D Assembly + right `Piton AI` panel (`cx: 0.66, zoom: 1.36`).
  5. `m_explode_verify`: Focus mode centered (`zoom: 1.35, cx: 0.50`) so the exploded pin stays 100% inside the frame.
  6. `m_outro`: Clean pull-out (`zoom: 1.35 -> 1.02, cx: 0.50`) revealing all 3 panes with calm slow hero orbit.

## Exact `window.pitonBridge` Contracts (Never Violate!)
- `inspectAssembly()`, `inspectPart()`, and `checkInterference()` are **async** (`await` them!) and return `{ ok: boolean, data?: ..., error?: string }`.
- **EXACT `inspectAssembly()` envelope:** `{ ok: true, data: { project, assembly: { occurrences: [...], operations: [...], explodeSteps: [...] } } }`.
  - **ALWAYS read `res?.data?.assembly?.occurrences`** — NEVER omit `.data` (`res?.assembly?.occurrences` and `res?.occurrences` are ALWAYS `undefined`!).
  - Wait up to 15s (polling every 400ms) for `res?.ok && (res?.data?.assembly?.occurrences?.length ?? 0) >= 2` before calling `checkInterference()` because OCCT WASM takes ~2–4s to solve newly opened Assemblies.
- **NEVER** check `Object.keys(info).length > 0` — always check `res?.ok`.
- `setAssemblyVisibility` presets are hyphenated: `'solid' | 'rebar-xray' | 'cage-only' | 'concrete-only'`.
- `setExplodedView(factor)` takes `0..1` (`1.0` = full exploded separation).

## Brand & Editorial Guardrails (Strictly Enforced!)
- Always say **"Piton Studio"** (never bare `"Piton"`) in VO, captions, and `post-copy.md`, and always include **`JOIN THE BETA: PITONSTUDIO.COM`** on the outro caption, **`Join the beta: https://pitonstudio.com`** in `post-copy.md`, and **`Join the beta at pitonstudio.com`** in the spoken outro VO!
- Always end the final scene VO with: **`"Welcome to Piton Studio, to be open-sourced January 2027. Join the beta at pitonstudio.com."`**
- **Use plain, normal everyday English in VO and captions — NO CAD jargon!** Never say `B-rep`, `OCCT`, `SE(3)`, `topology`, or overly technical wording in spoken VO. Speak like a real maker/builder explaining simply: e.g., *"First, we make the steel bracket."*, *"Next, we make the brass pin."*, *"Then we assemble the parts together—zero clashes."*, *"Pop open an exploded view to check the fit."*
- **NEVER say "Chrome" or "browser"** anywhere (strictly forbidden!).
- Keep build-scene VO **ultra-punchy (`<= 12` words/scene, target `7–11` words**, captions `<= 6` words; the final outro scene allows up to 15 words for the beta CTA) so 6 scenes fit comfortably in `26–32s` (well under `36s`).
- Note: `"Piton"` and `"pitonstudio.com"` stay spelled normally in text; `engine/audio.mjs` automatically pronounces `"Piton Studio"` as `"Pee-tahn Studio"` and `"pitonstudio.com"` as `"Pee-tahn studio dot com"` in TTS.
