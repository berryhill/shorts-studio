import { execFileSync } from 'node:child_process';

/**
 * Compile piecewise smoothstep (3u^2 - 2u^3) ffmpeg expression over frame index `on`
 * for a list of sorted keyframes [{ frame, value }].
 */
function buildPiecewiseExpr(keyframes, fallbackValue) {
  if (!keyframes || keyframes.length === 0) return String(fallbackValue);
  if (keyframes.length === 1) return keyframes[0].value.toFixed(4);

  // Build nested if(lt(on, f1), interp01, if(lt(on, f2), interp12, ...))
  let expr = keyframes[keyframes.length - 1].value.toFixed(4);
  for (let i = keyframes.length - 2; i >= 0; i--) {
    const k0 = keyframes[i];
    const k1 = keyframes[i + 1];
    const df = Math.max(1, k1.frame - k0.frame);
    const dv = k1.value - k0.value;
    let segExpr;
    if (Math.abs(dv) < 1e-4) {
      segExpr = k0.value.toFixed(4);
    } else {
      // Smoothstep u = clip((on - f0) / df, 0, 1); s = u*u*(3 - 2*u)
      const u = `clip((on-${k0.frame})/${df},0,1)`;
      segExpr = `(${k0.value.toFixed(4)}+(${dv.toFixed(4)})*(${u})*(${u})*(3-2*(${u})))`;
    }
    if (i === 0) {
      expr = `if(lte(on,${k1.frame}),${segExpr},${expr})`;
    } else {
      expr = `if(lte(on,${k1.frame}),${segExpr},${expr})`;
    }
  }
  return expr;
}

/**
 * Default cinema camera trajectory when a scene doesn't declare explicit keyframes:
 * gentle establish -> punch-in scan -> breathe out.
 */
function defaultSceneCamera(index) {
  const presets = [
    [
      { t: 0.0, zoom: 1.02, cx: 0.50, cy: 0.50 },
      { t: 0.25, zoom: 1.05, cx: 0.50, cy: 0.50 },
      { t: 0.72, zoom: 2.05, cx: 0.56, cy: 0.50 },
      { t: 1.0, zoom: 1.95, cx: 0.47, cy: 0.50 },
    ],
    [
      { t: 0.0, zoom: 1.85, cx: 0.48, cy: 0.50 },
      { t: 0.45, zoom: 1.22, cx: 0.50, cy: 0.48 },
      { t: 0.80, zoom: 1.45, cx: 0.54, cy: 0.48 },
      { t: 1.0, zoom: 1.35, cx: 0.50, cy: 0.50 },
    ],
    [
      { t: 0.0, zoom: 1.35, cx: 0.50, cy: 0.50 },
      { t: 0.35, zoom: 2.25, cx: 0.48, cy: 0.50 },
      { t: 0.82, zoom: 2.15, cx: 0.55, cy: 0.50 },
      { t: 1.0, zoom: 1.85, cx: 0.50, cy: 0.50 },
    ],
    [
      { t: 0.0, zoom: 1.95, cx: 0.50, cy: 0.50 },
      { t: 0.50, zoom: 1.45, cx: 0.52, cy: 0.48 },
      { t: 1.0, zoom: 1.02, cx: 0.50, cy: 0.50 },
    ],
  ];
  return presets[index % presets.length];
}

/**
 * Transform a real 16:9 desktop capture (1920x1080) into a cinematic 9:16 (1080x1920)
 * video with smooth virtual camera pan, scan, and zoom in/out across the full desktop UI.
 *
 * Geometry:
 *  - Stage the 1920x1080 desktop centered inside a 1920x3414 (exact 9:16) ambient-blurred canvas
 *    at vertical offset `desktopY = 760` (upper-middle hero band so zoomed-out z=1.0 leaves
 *    clean dark space below for bold kinetic Shorts captions!).
 *  - At z=1.0: entire 1920x1080 desktop window fits unclipped across the full 1080px phone width.
 *  - At z=1.8..2.6: smoothly punches into the 3D viewport / UI focal point (cx, cy), filling the
 *    phone screen edge-to-edge while scanning smoothly left/right/in/out.
 */
export function applyDesktopCinemaCamera({
  inMp4,
  outMp4,
  durationSec,
  scenes,
  timingMsByScene,
  targetW = 1080,
  targetH = 1920,
  fps = 30,
  desktopW = 1920,
  desktopH = 1080,
}) {
  const canvasW = desktopW;
  const canvasH = Math.round((desktopW * targetH) / targetW / 2) * 2; // 3414 for 1920 -> 9:16
  const desktopY = Math.round(canvasH * 0.225); // ~768px -> desktop spans y=22.5%..54.1% at z=1.0 (hero_cad_box!)

  const zKeys = [];
  const cxKeys = [];
  const cyKeys = [];

  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    const startSec =
      timingMsByScene && Number.isFinite(timingMsByScene[s.scene])
        ? Math.max(0, timingMsByScene[s.scene] / 1000)
        : (i * durationSec) / Math.max(1, scenes.length);
    const next = scenes[i + 1];
    const endSec =
      next && timingMsByScene && Number.isFinite(timingMsByScene[next.scene])
        ? Math.min(durationSec, timingMsByScene[next.scene] / 1000)
        : durationSec;
    const segDur = Math.max(0.2, endSec - startSec);
    const camList = Array.isArray(s.camera) && s.camera.length > 0 ? s.camera : defaultSceneCamera(i);

    for (const kf of camList) {
      const tNorm = Math.max(0, Math.min(1, Number(kf.t ?? 0)));
      const frame = Math.round((startSec + segDur * tNorm) * fps);
      const zoom = Math.max(1.0, Math.min(3.5, Number(kf.zoom ?? 1.0)));
      const cx = Math.max(0.1, Math.min(0.9, Number(kf.cx ?? 0.5)));
      const cy = Math.max(0.1, Math.min(0.9, Number(kf.cy ?? 0.5)));
      // Deduplicate identical frame indices by keeping latest transition point cleanly
      if (zKeys.length > 0 && zKeys[zKeys.length - 1].frame >= frame) {
        const bumped = zKeys[zKeys.length - 1].frame + 1;
        zKeys.push({ frame: bumped, value: zoom });
        cxKeys.push({ frame: bumped, value: cx });
        cyKeys.push({ frame: bumped, value: cy });
      } else {
        zKeys.push({ frame, value: zoom });
        cxKeys.push({ frame, value: cx });
        cyKeys.push({ frame, value: cy });
      }
    }
  }

  const zExpr = buildPiecewiseExpr(zKeys, 1.0);
  const cxExpr = buildPiecewiseExpr(cxKeys, 0.5);
  const cyExpr = buildPiecewiseExpr(cyKeys, 0.5);

  // Focal Y in canvas space blends from canvas center (canvasH*0.5 at z=1.0)
  // to the desktop focal point (desktopY + desktopH*cy at z>=1.6) so zoom-out frames cleanly
  // while zoom-in locks directly onto the target point inside the 1920x1080 desktop!
  const blendExpr = `clip((zoom-1.0)/0.55,0,1)`;
  const targetCanvasY = `(${(canvasH * 0.5).toFixed(1)}*(1-(${blendExpr}))+(${desktopY}+${desktopH}*(${cyExpr}))*(${blendExpr}))`;
  const xExpr = `clip((${desktopW}*(${cxExpr}))-iw/zoom/2,0,iw-iw/zoom)`;
  const yExpr = `clip((${targetCanvasY})-ih/zoom/2,0,ih-ih/zoom)`;

  // Fast ambient blur: downscale to 120x214 -> blur -> upscale to 1920x3414 (200x faster than full-res gblur!)
  // Add a subtle 4px crisp slate frame around the desktop window so zoomed-out views look like Screen Studio.
  const fc = [
    `[0:v]scale=${desktopW}:${desktopH}:flags=lanczos,split=2[fg][bg]`,
    `[bg]scale=120:214:flags=bilinear,gblur=sigma=6,scale=${canvasW}:${canvasH}:flags=bilinear,eq=brightness=-0.24:saturation=0.82[ambient]`,
    `[fg]pad=w=${desktopW + 8}:h=${desktopH + 8}:x=4:y=4:color=#334155[framed]`,
    `[ambient][framed]overlay=x=(W-w)/2:y=${desktopY - 4}[staged]`,
    `[staged]zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=1:s=${targetW}x${targetH}:fps=${fps}[vout]`,
  ].join(';');

  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      inMp4,
      '-filter_complex',
      fc,
      '-map',
      '[vout]',
      '-t',
      durationSec.toFixed(3),
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '16',
      '-pix_fmt',
      'yuv420p',
      outMp4,
    ],
    { stdio: 'inherit' },
  );
}
