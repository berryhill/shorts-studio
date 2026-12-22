# Piton Shorts Authoring Guide (For Aegis `author_driver` & Human Authors)

When authoring a brand-new Piton 9:16 Short from a 1-line `spec.prompt`, produce 4 files strictly inside `campaigns/piton/<video_id>/`:
- `demo.ts` — Playwright `@argo-video/cli` script
- `scenes.json` — 4–5 scene entries with `vertical_mode: "cinema-desktop-1080x1920"`, `target_sec`, `camera` keyframes (`[{ t, zoom, cx, cy }]` where `zoom=1.0` shows full 16:9 desktop and `zoom=2.0..2.4` punches in tight & scans across the UI/viewport), `caption` (<=6 words), `vo_text` (1 short natural sentence, `<= 16` words), and `sfx` (`typing_send` | `mech_tick` | `air_whoosh` | `air_slice` | `confirm_chime`)
- `vo-script.txt` — concatenated plain-text VO
- `post-copy.md` — short social caption obeying `campaigns/piton/guardrails.json`

## CRITICAL: Show Piton AI Building Parts Live, Then Assembling Them!
Do **NOT** cut straight to a finished assembly! Viewers should watch **Piton AI** actually model the individual CAD **Parts** live on screen (time-lapsed smoothly by `render.mjs`), explaining each part as it builds, and THEN watch Piton AI **assemble** those parts into the mated final Assembly!

### Exact Live Piton AI Part-by-Part → Assembly Flow
1. Create a fresh clean project via `getByRole('button', { name: /Create project/i })` → `getByRole('dialog', { name: 'Create project' })` (never touch existing user projects!).
2. Collapse the left `Tree` sidebar (`getByRole('button', { name: /Tree/i })`) and ensure the right `Piton AI` tab is open (`getByRole('button', { name: /^Piton AI$/i })`).
3. Wait until `textarea[placeholder*="Message Piton"]` is visible and connected, then call `await narration.startRecording(page)`.
4. **Scene 1 (`m_ai_prompt`, `target_sec: 4.5`, `sfx: "typing_send"`, camera tight on real Piton AI composer `zoom: 2.35, cx: 0.86, cy: 0.66`):**
   - Type ONE clear prompt asking Piton AI to build **Part 1**, then **Part 2**, then **assemble them together with mates and check for clashes** — committing each step cleanly without asking questions.
   - Click `Send` and hold `1400ms` so the user bubble + `Piton is working...` appear clearly.
5. **Track Piton AI building each Part & the Final Assembly live (auto-sped up cleanly by `render.mjs`!):**
   - Because Piton's `createPart` and `createAssembly` automatically navigate the viewport to each `/projects/<p>/documents/<docId>` as Piton AI models it, poll `location.pathname` + `[data-testid="chat-stop-button"]` inside a loop (timeout `360_000ms`, `test.setTimeout(480_000)`):
     - Auto-accept any `[data-testid="chat-clarification-accept"]` button if it appears.
     - **Scene 2 (`m_build_part1`, `target_sec: 5.2`, `sfx: "air_whoosh"`, steady viewport `zoom: 1.48 -> 1.52, cx: 0.38, cy: 0.52`):** Mark when the 1st Part document URL opens (or Piton AI starts modeling Part 1) — VO explains Part 1 while the sped-up capture shows Piton AI creating the 3D geometry live!
     - **Scene 3 (`m_build_part2`, `target_sec: 5.2`, `sfx: "mech_tick"`, steady viewport `zoom: 1.52 -> 1.56, cx: 0.38, cy: 0.52`):** Mark when the 2nd Part document URL opens — VO explains the mating Part 2 being modeled live!
     - **Scene 4 (`m_build_assembly`, `target_sec: 5.6`, `sfx: "air_slice"`, steady viewport `zoom: 1.56 -> 1.60, cx: 0.38, cy: 0.52`):** Mark when the final Assembly document opens (and `inspectAssembly()` reports `res?.ok && occs.length >= 2`) — VO explains Piton mating the parts together into the final assembly!
     - Note: If Piton AI builds faster or uses fewer document URLs before stopping (`!stopBtn`), make sure EVERY scene mark in `scenes.json` is still emitted cleanly in order (e.g., open Part 1 & Part 2 briefly via the left Tree if needed, or mark sequentially before moving to inspection!) so `narration.mark(...)` is guaranteed for every scene.
6. **Scene 5 (`m_inspect_finale`, `target_sec: 5.2`, `sfx: "confirm_chime"`):**
   - Click `Focus` to hide sidebars, run `checkInterference()` (`expect(clash?.ok).toBe(true); expect(clash?.data?.interferenceCount).toBe(0);`), smoothly ramp `setExplodedView(0 -> 0.7 -> 0)` or sweep `setSectionView`, and orbit while pulling smoothly out (`zoom: 1.04`) to full desktop!

## Camera Discipline (Rock-Steady Screen Studio — NO Ship Rocking!)
- **NEVER oscillate zoom in-out-in-out** across scenes (`validate-demo.mjs` rejects `> 2` zoom direction reversals!).
- Hold the camera **ROCK STEADY** on each subject, moving ONLY on purposeful transitions:
  1. **Scene 1 (`m_ai_prompt`):** Hold **dead steady** zoomed onto real Piton AI (`zoom: 2.35, cx: 0.86, cy: 0.64`) from `t: 0` to `t: 0.80`, then **ONE** smooth transition (`t: 0.80 -> 1.0`) to `zoom: 1.48, cx: 0.38, cy: 0.52` (framing the 3D CAD viewport cleanly on the left while Piton AI sits on the right).
  2. **Scenes 2, 3, 4 (Part 1, Part 2, Final Assembly):** **HOLD STEADY** on the 3D CAD viewport (`cx: 0.38, cy: 0.52`, gentle monotonic zoom `1.48 -> 1.52 -> 1.56 -> 1.60` — **zero** jumping back out and zooming back in between parts!).
  3. **Scene 5 (`m_inspect_finale`, Focus mode centered):** Hold steady (`zoom: 1.60, cx: 0.50, cy: 0.50`) from `t: 0` to `t: 0.68` while orbiting & exploding, then **ONE** clean pull-out (`t: 0.68 -> 1.0`) to `zoom: 1.02, cx: 0.50, cy: 0.50` to show the full desktop.

## Exact `window.pitonBridge` Contracts (Never Violate!)
- `window.pitonBridge.inspectAssembly()` and `checkInterference()` are **async** (`await` them!) and return `{ ok: boolean, data?: ..., error?: string }`.
- **NEVER** check `Object.keys(info).length > 0` — error envelopes also have keys! Always check `res?.ok && (res.data?.assembly?.occurrences?.length || res.data?.occurrences?.length || 0) >= 2`.
- `setAssemblyVisibility` presets are **HYPHENATED** (never underscores!): `'solid' | 'rebar-xray' | 'cage-only' | 'concrete-only'`.
- `setViewportStyle({ displayMode: 'engineering' | 'shaded' | 'realistic', environment: 'dark-cad' | 'daylight' | 'studio', showGrid: true })`.
  - Use `'shaded'` and `'engineering'` on `'dark-cad'` for fast captures; keep orbit/explode/section loops to `5–7` steps (`40ms` wait).
- `setCamera('iso')` + `setCamera('fit')` centers any Part or Assembly cleanly.

## Hard Guardrails & Editorial Voice (Show, Don't Over-Explain!)
- **NEVER say "Chrome" or "browser" / "in the browser"** anywhere in `demo.ts`, `scenes.json`, `vo-script.txt`, or `post-copy.md` (strictly forbidden terms enforced by `validate-demo.mjs`!).
- **Do NOT over-explain specs!** Let the 3D visuals do the talking. Never recite dimensions, rebar gauges (`#4/#5/#3`), or pair counts (`15,931 pairs`) in VO or captions.
- **Explain the build story cleanly (`6–12` words per scene, hard cap `16` words/scene):**
  - Good: `"One prompt. Watch Piton build each part live."`
  - Good: `"First, the machined housing—holes and chamfers cut automatically."`
  - Good: `"Next, the matching pin, sized to fit cleanly."`
  - Good: `"Then Piton mates both parts into the finished assembly."`
  - Good: `"Exploded view, live section, zero clashes."`
- Note: `"Piton"` is spelled `"Piton"` everywhere in text/captions; `engine/audio.mjs` automatically pronounces it `"Pee-tahn"` in TTS.
- Keep `target_sec` summing to `22–26s` across 4–5 scenes, every `caption` `<= 6` words, and never include `PRIVATE KEY` literals, `/home/...` paths, or forbidden terms.
