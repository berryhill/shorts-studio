# Piton Studio Shorts Authoring Guide (For Aegis `author_driver` & Human Authors)

When authoring a brand-new **Piton Studio** 9:16 Short from a 1-line `spec.prompt`, produce 4 files strictly inside `campaigns/piton/<video_id>/`:
- `demo.ts` — Playwright `@argo-video/cli` script
- `scenes.json` — 6 scene entries with `vertical_mode: "cinema-desktop-1080x1920"`, `target_sec`, optional `tail_realtime_sec`, rock-steady `camera` keyframes (`[{ t, zoom, cx, cy }]`), `caption` (<=6 words), `vo_text` (1 punchy natural sentence, `<= 16` words), and `sfx` (`typing_send` | `mech_tick` | `air_whoosh` | `air_slice` | `confirm_chime`)
- `vo-script.txt` — concatenated plain-text VO
- `post-copy.md` — short social caption calling the product **Piton Studio**, linking **`https://pitonstudio.com`**, and obeying `campaigns/piton/guardrails.json`

## CRITICAL 1: Enable Piton Studio's Native Extrude & Assembly Fly-In Animations!
Piton Studio has built-in native **Sketch-Trace (280ms) → Boss Extrude Sweep (400ms) → Accent Pulse (350ms)** and **Assembly Fly-In (500ms) → Mate Pulse (250ms)** animations — normally skipped under headless `navigator.webdriver`. You MUST enable them BEFORE `page.goto`:
```ts
await page.addInitScript(() => {
  (window as any).__pitonForceBuildAnimations = true;
});
await page.goto('/?animate=1', { waitUntil: 'domcontentloaded' });
```
And on each AI build scene (`m_build_part1`, `m_build_part2`, `m_build_assembly`), set **`"tail_realtime_sec": 2.4`** in `scenes.json` and wait **`2200ms`** after geometry first renders on each Part/Assembly doc! `engine/render.mjs` automatically time-lapses the AI thinking head and plays the final `2.4s` (where the native Sketch-Trace + Boss Extrude Sweep + Assembly Fly-In happen!) at **pure 1.0x real time**!

## CRITICAL 2: Show Live Typing (NEVER Prepopulated!) & Part-by-Part → Assembly Flow
1. Create a fresh clean project via `getByRole('button', { name: /Create project/i })` → `getByRole('dialog', { name: 'Create project' })` (never touch existing user projects!).
2. **KEEP the left `Tree` (Parts/Assemblies files) sidebar OPEN — do NOT collapse `Tree`!** Open the right `Piton AI` tab (`getByRole('button', { name: /^Piton AI$/i })`), and wait until `textarea[placeholder*="Message Piton"]` is visible and **empty**. That way viewers see the real files/parts/assembly tree on the left growing live (`PRT ...` → `PRT ...` → `ASM ...`) while Piton AI builds!
3. Call `await narration.startRecording(page)`.
4. **Scene 1 — `m_ai_prompt` (`target_sec: 4.5`, `sfx: "typing_send"`):**
   - Start with the **EMPTY** composer!
   - `narration.mark('m_ai_prompt');`
   - `await composer.click(); await page.waitForTimeout(250);`
   - `await composer.pressSequentially(promptText, { delay: 30 });` (**NEVER** use `.fill()` on the Piton AI composer!)
   - Ask Piton AI to build **Part 1**, then **Part 2**, then **create the mated Assembly with explicit `explodeSteps` (large clear axial separation) and check for clashes**, committing each step cleanly without asking questions.
   - `await page.waitForTimeout(350); await sendBtn.click(); await page.waitForTimeout(700);`
   - **IMMEDIATELY call `narration.mark('m_build_part1')` right after `Send` + `700ms`!** NEVER wait for Piton AI inside `m_ai_prompt` — keeping `m_ai_prompt` strictly ~4.2s raw ensures it plays at **1.0x real time** so viewers actually watch every character get typed live!
5. **Scenes 2–4 — Live Part 1 → Part 2 → Mated Assembly (`tail_realtime_sec: 2.4` on each!):**
   - Poll `location.pathname`, `inspectPart()`, `inspectAssembly()`, and `[data-testid="chat-stop-button"]` inside a loop (`timeout: 360_000ms`, `test.setTimeout(480_000)`). Auto-accept `[data-testid="chat-clarification-accept"]` if visible.
   - **Scene 2 (`m_build_part1`, `target_sec: 5.0`, `tail_realtime_sec: 2.4`, `sfx: "air_whoosh"`):** Already marked right after `Send`. When Part 1's document opens and geometry renders (`inspectPart().ok` with non-empty mesh/revision), wait `2200ms` so Piton Studio's full native **Sketch-Trace + Boss Extrude Sweep** plays cleanly in the 1.0x real-time tail!
   - **Scene 3 (`m_build_part2`, `target_sec: 4.8`, `tail_realtime_sec: 2.4`, `sfx: "mech_tick"`):** Mark when Part 2's document URL opens. Wait `2200ms` after Part 2 geometry renders so its native Sketch-Trace + Extrude Sweep plays at 1.0x real time!
   - **Scene 4 (`m_build_assembly`, `target_sec: 5.0`, `tail_realtime_sec: 2.4`, `sfx: "air_slice"`):** Mark when the Assembly document URL opens (`inspectAssembly().ok && occs.length >= 2`). Wait `2200ms` after assembly geometry renders so Piton Studio's native **Assembly Fly-In + Mate Pulse** plays cleanly at 1.0x real time!
   - Guarantee all marks are emitted in order even if Piton AI finishes early.
6. **Scene 5 — `m_explode_verify` (`target_sec: 5.0`, `sfx: "mech_tick"`) — REAL, UNMISTAKABLE EXPLODED VIEW:**
   - **BEFORE** calling `narration.mark('m_explode_verify')`: click `Focus`, run `setViewportStyle({ displayMode: 'shaded', environment: 'dark-cad', showGrid: true })`, `setCamera('iso')`, `setCamera('fit')`, and verify `inspectAssembly()` (`ok: true`, `occs.length >= 2`) + `checkInterference()` (`ok: true`, `interferenceCount === 0`) so setup takes zero seconds of the scene!
   - Call `narration.mark('m_explode_verify')`.
   - **IMMEDIATELY** ramp `setExplodedView(0 -> 1.0)` over `14` smooth steps (`60ms` each = `840ms`), **HOLD wide open at `1.0`** while doing a **SLOW, smooth turntable orbit** (`95px` total drag spread over `24` steps × `85ms` = `2.0s` — NEVER whip-spin fast!), then smoothly reassemble `1.0 -> 0` over `12` steps (`50ms` each)!
7. **Scene 6 — `m_outro` (`target_sec: 5.2`, `sfx: "confirm_chime"`) — REQUIRED BRAND OUTRO:**
   - Before `narration.mark('m_outro')`, click `Focus` again to exit Focus mode so the full 3-pane Piton Studio workspace (left Parts/Assemblies tree + center 3D model + right Piton AI) returns cleanly!
   - `narration.mark('m_outro')` — **SLOW, silky hero turntable orbit** (`85px` total drag spread over `26` steps × `95ms` = `~2.5s` with cubic ease-in-out — NEVER fast spinning!) while camera pulls smoothly out to full desktop (`zoom: 1.55 -> 1.02, cx: 0.50, cy: 0.50`), then hold steady `800ms`.
   - **Caption:** `PITONSTUDIO.COM · JAN 2027`
   - **VO (REQUIRED EXACT LINE):** `"Welcome to Piton Studio, to be open-sourced January 2027."`

## Camera Discipline (Rock-Steady Screen Studio — NO Ship Rocking!)
- **NEVER oscillate zoom in-out-in-out** across scenes (`validate-demo.mjs` rejects `> 2` zoom direction reversals!).
- Use this exact steady camera curve:
  1. `m_ai_prompt`: Hold **dead steady** on Piton AI (`zoom: 2.30, cx: 0.86, cy: 0.64`) from `t: 0` to `t: 0.82`, then **ONE** smooth transition (`t: 0.82 -> 1.0`) to `zoom: 1.32, cx: 0.36, cy: 0.50` (framing BOTH the left Parts/Assemblies file tree AND the center 3D viewport side-by-side!).
  2. `m_build_part1`, `m_build_part2`, `m_build_assembly`: **HOLD STEADY** framing the left file tree + 3D viewport (`cx: 0.36, cy: 0.50`, gentle monotonic zoom `1.32 -> 1.36 -> 1.40 -> 1.44` — **zero** zoom rocking!).
  3. `m_explode_verify` (Focus mode centered): Hold steady (`zoom: 1.55, cx: 0.50, cy: 0.50`).
  4. `m_outro` (full 3-pane workspace restored): Hold `zoom: 1.55` (`t: 0..0.20`), then **ONE** clean pull-out (`t: 0.20 -> 0.85`) to `zoom: 1.02, cx: 0.50, cy: 0.50` and hold steady (`t: 0.85..1.0`).

## Exact `window.pitonBridge` Contracts (Never Violate!)
- `inspectAssembly()`, `inspectPart()`, and `checkInterference()` are **async** (`await` them!) and return `{ ok: boolean, data?: ..., error?: string }`.
- **NEVER** check `Object.keys(info).length > 0` — always check `res?.ok`.
- `setAssemblyVisibility` presets are hyphenated: `'solid' | 'rebar-xray' | 'cage-only' | 'concrete-only'`.
- `setExplodedView(factor)` takes `0..1` (`1.0` = full exploded separation).

## Brand & Editorial Guardrails (Strictly Enforced!)
- Always say **"Piton Studio"** (never bare `"Piton"`) in VO, captions, and `post-copy.md`, and always include **`https://pitonstudio.com`** in `post-copy.md` + `PITONSTUDIO.COM` in the outro caption!
- Always end the final scene VO with: **`"Welcome to Piton Studio, to be open-sourced January 2027."`**
- **NEVER say "Chrome" or "browser"** anywhere (strictly forbidden!).
- Keep VO punchy (`<= 16` words/scene, captions `<= 6` words) and show-don't-tell — explain what each part is and how the assembly comes together without reciting spec-sheet dimensions.
- Note: `"Piton"` stays spelled `"Piton"` in text; `engine/audio.mjs` automatically pronounces `"Piton Studio"` as `"Pee-tahn Studio"` in TTS.
