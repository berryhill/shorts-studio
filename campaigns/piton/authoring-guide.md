# Piton Shorts Authoring Guide (For Aegis `author_driver` & Human Authors)

When authoring a brand-new Piton 9:16 Short from a 1-line `spec.prompt`, produce 4 files strictly inside `campaigns/piton/<video_id>/`:
- `demo.ts` — Playwright `@argo-video/cli` script
- `scenes.json` — 3–4 scene entries with `vertical_mode: "cinema-desktop-1080x1920"`, `target_sec`, optional `camera` keyframes (`[{ t, zoom, cx, cy }]` where `zoom=1.0` shows full 16:9 desktop and `zoom=2.0..2.4` punches in tight & scans across the viewport), `caption` (<=6 words), `vo_text` (1–2 punchy spoken sentences), and `sfx` (`mech_tick` | `air_whoosh` | `air_slice` | `confirm_chime`)
- `vo-script.txt` — concatenated plain-text VO
- `post-copy.md` — short social caption obeying `campaigns/piton/guardrails.json`

## Opening Prompt Hook (Automatic!)
`engine/render.mjs` automatically prepends a crisp 2.4s animated typing **Prompt Hook** card over a blurred preview of frame 0 whenever `spec.prompt` (or `scenes[0].prompt`) is set. Do NOT add custom HTML overlays in `demo.ts` — call `narration.mark('<scene_id>')` directly on visual beats.

## Available Live Starter Templates on Piton (`:8445`)
Reuse an existing project by matching its title in `a[href*="/projects/"]` when present, else click its starter card:
1. `bench-vise` (`[data-testid="starter-template-bench-vise"]`, title `Nested Bench Vise`, assembly `Bench Vise`): 9 solids, 13 mates, `lead-screw` (`axis: [1,0,0], pivot: [30,0,26]`), `setExplodedView(0..1)`, `setSectionView({ enabled: true, plane: 'XZ', offset: 22..-6 })`.
2. `flange-coupling` (`[data-testid="starter-template-flange-coupling"]`, title `Bolted Flange Coupling`): 16 solids, 6-hole hex bolts/nuts, exploded trails.
3. `modular-frame` (`[data-testid="starter-template-modular-frame"]`, title `20-ft Modular Steel Frame`): 20 solids, 21 global parameters.
4. `azuero-terrain` (`[data-testid="starter-template-azuero-terrain"]`, title `Azuero Coastal Ridge`): LiDAR DTM + ortho + GPU contours + slope heat-map + drainage.
5. `pier-foundation` (`[data-testid="starter-template-pier-foundation"]`, title `Reinforced Pier & I-Beam Foundation`): 6 concrete spread footings & piers, #4 mats, #5 L-dowels, #3 stirrups, W8x18 I-beams, Rebar X-Ray (`setAssemblyVisibility({ preset: 'rebar_xray' })`), 0 clashes.
6. `architectural-openings` (`[data-testid="starter-template-architectural-openings"]`, title `Framed Entry Door & Wall Showcase`): 2x6 wall framing + Low-E glass pre-hung entry door with live hinge swing (`driveMotion`).

## Rules for Reliable 24–30s Captures (Headless WebGL)
- Always call `await page.getByRole('button', { name: /Focus/i }).first().click()` before `narration.startRecording(page)` so both sidebars collapse cleanly on `1080x1920`.
- Remember `window.pitonBridge.inspectAssembly()` and `checkInterference()` are **async** (await them!); `driveMotion`, `setExplodedView`, `setSectionView`, `setViewportStyle`, `setAssemblyVisibility`, `setCamera` are synchronous.
- Switch major visual modes (`setViewportStyle` / `setAssemblyVisibility`) **right before** `narration.mark(...)` + `waitForTimeout(300)` so the cut snaps cleanly on the caption + SFX beat.
- Keep animation loops concise (`10–16` steps, `40–45ms` wait) and set `target_sec` per scene summing to `20–26s` (plus the 2.4s Prompt Hook = `22.4–28.4s` total).
- Never use `PRIVATE KEY` literals, `/home/...` host paths, or forbidden terms from `campaigns/piton/guardrails.json`.
