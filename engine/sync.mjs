import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PROXY_W = 64;
const PROXY_H = 36;
const PROXY_FPS = 5;
const FRAME_BYTES = PROXY_W * PROXY_H * 3;

/**
 * Decode a video into a compact 64x36 RGB24 frame buffer at `sampleFps` (default 5 fps)
 * so both frame-exact thumbnail sync and empty-canvas head trimming run in ~1s in RAM.
 */
export function decodeVideoProxy(videoPath, { sampleFps = PROXY_FPS, width = PROXY_W, height = PROXY_H } = {}) {
  const buf = execFileSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      videoPath,
      '-vf',
      `fps=${sampleFps},scale=${width}:${height}:flags=fast_bilinear`,
      '-an',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    { maxBuffer: 192 * 1024 * 1024 },
  );
  const frameBytes = width * height * 3;
  const count = Math.floor(buf.length / frameBytes);
  return { buf, count, sampleFps, width, height, frameBytes };
}

function decodeImageProxy(imagePath, width = PROXY_W, height = PROXY_H) {
  const buf = execFileSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      imagePath,
      '-vf',
      `scale=${width}:${height}:flags=fast_bilinear`,
      '-frames:v',
      '1',
      '-f',
      'rawvideo',
      '-pix_fmt',
      'rgb24',
      'pipe:1',
    ],
    { maxBuffer: 4 * 1024 * 1024 },
  );
  return buf.length >= width * height * 3 ? buf.subarray(0, width * height * 3) : null;
}

function frameMad(bufA, offA, bufB, offB, len) {
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += Math.abs(bufA[offA + i] - bufB[offB + i]);
  }
  return sum / len;
}

function regionMad(bufA, offA, bufB, offB, width, x0, y0, x1, y1) {
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * width * 3;
    for (let x = x0; x < x1; x++) {
      const p = row + x * 3;
      sum +=
        Math.abs(bufA[offA + p] - bufB[offB + p]) +
        Math.abs(bufA[offA + p + 1] - bufB[offB + p + 1]) +
        Math.abs(bufA[offA + p + 2] - bufB[offB + p + 2]);
      count += 3;
    }
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Align Argo's wallclock `.timing.json` marks directly onto the actual recorded video PTS
 * using Argo's per-scene mark thumbnails (`.argo/<videoId>/thumbs/<scene>.jpg`), which
 * `cdp-screencast` captures on the exact CDP frame at each `narration.mark(scene)`.
 *
 * Completely eliminates cumulative CDP screencast clock drift (+6s to +25s on long AI runs).
 */
export function resolveExactSceneTimings({
  proxy,
  rawDurationSec,
  scenes,
  rawTimingMs,
  thumbsDir,
}) {
  if (!proxy || proxy.count === 0) {
    return { timingMs: rawTimingMs, diagnostics: [] };
  }
  const { buf, count, sampleFps, width, height, frameBytes } = proxy;
  const resolved = {};
  const diagnostics = [];
  let prevIdx = -1;
  let lastMatchedWallSec = 0;
  let lastMatchedVidSec = 0;

  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i].scene;
    const wallSec =
      rawTimingMs && Number.isFinite(rawTimingMs[scene])
        ? Math.max(0, rawTimingMs[scene] / 1000)
        : (i * rawDurationSec) / Math.max(1, scenes.length);

    const thumbPath = thumbsDir ? path.join(thumbsDir, `${scene}.jpg`) : '';
    const thumbBuf = thumbPath && fs.existsSync(thumbPath) ? decodeImageProxy(thumbPath, width, height) : null;

    if (i === 0 && wallSec <= 0.5) {
      resolved[scene] = Math.round(wallSec * 1000);
      prevIdx = Math.max(0, Math.round(wallSec * sampleFps));
      diagnostics.push({
        scene,
        method: 'anchor-zero',
        wall_sec: Number(wallSec.toFixed(3)),
        resolved_sec: Number(wallSec.toFixed(3)),
      });
      continue;
    }

    if (thumbBuf) {
      const minByWall = Math.floor(Math.max(0, wallSec * 0.85 - 3) * sampleFps);
      const minIdx = Math.min(count - 1, Math.max(prevIdx + 1, minByWall));
      const maxIdx = count - 1;

      let bestMad = Infinity;
      let bestIdx = minIdx;
      const mads = new Float32Array(maxIdx - minIdx + 1);
      for (let k = minIdx; k <= maxIdx; k++) {
        const m = frameMad(buf, k * frameBytes, thumbBuf, 0, frameBytes);
        mads[k - minIdx] = m;
        if (m < bestMad) {
          bestMad = m;
          bestIdx = k;
        }
      }

      if (bestMad <= 14.0) {
        // Pick the earliest frame within the best-match tolerance so we always land
        // on the start of the marked scene (never a later revisit of a similar frame).
        const tol = Math.max(bestMad + 1.5, 3.0);
        let firstIdx = bestIdx;
        for (let k = minIdx; k <= maxIdx; k++) {
          if (mads[k - minIdx] <= tol) {
            firstIdx = k;
            break;
          }
        }
        const vidSec = Math.min(rawDurationSec, firstIdx / sampleFps);
        resolved[scene] = Math.round(vidSec * 1000);
        prevIdx = firstIdx;
        lastMatchedWallSec = wallSec;
        lastMatchedVidSec = vidSec;
        diagnostics.push({
          scene,
          method: 'thumb-mad',
          wall_sec: Number(wallSec.toFixed(3)),
          resolved_sec: Number(vidSec.toFixed(3)),
          drift_sec: Number((vidSec - wallSec).toFixed(3)),
          mad: Number(bestMad.toFixed(2)),
        });
        continue;
      }
    }

    // Fallback when thumbnail missing or didn't match cleanly: extrapolate observed drift scale
    const scale = lastMatchedWallSec > 5 ? lastMatchedVidSec / lastMatchedWallSec : 1.0;
    const minSec = prevIdx >= 0 ? (prevIdx + 1) / sampleFps : 0;
    const estSec = Math.min(rawDurationSec - 0.25, Math.max(minSec, wallSec * scale));
    resolved[scene] = Math.round(estSec * 1000);
    prevIdx = Math.min(count - 1, Math.round(estSec * sampleFps));
    diagnostics.push({
      scene,
      method: 'wallclock-scaled',
      wall_sec: Number(wallSec.toFixed(3)),
      resolved_sec: Number(estSec.toFixed(3)),
      drift_sec: Number((estSec - wallSec).toFixed(3)),
    });
  }

  return { timingMs: resolved, diagnostics };
}

/**
 * For long AI build scenes (`tail_realtime_sec > 0` and `rawDur > targetDur + 2.0`),
 * walk backwards from the settled finished 3D model inside `[startSec .. endSec]`
 * to strip dead empty-canvas AI thinking before the model appears AND dead post-build
 * idle waiting after it settles — so the live Sketch-Trace / Boss Extrude Sweep /
 * Assembly Fly-In plays immediately on Beat 1 of the spoken VO!
 */
export function trimBuildSceneDeadAir({
  proxy,
  startSec,
  endSec,
  targetDur,
}) {
  if (!proxy || proxy.count === 0) return null;
  const { buf, count, sampleFps, width, height, frameBytes } = proxy;
  const startIdx = Math.max(0, Math.min(count - 1, Math.floor(startSec * sampleFps)));
  const endIdx = Math.max(startIdx, Math.min(count - 1, Math.floor(endSec * sampleFps)));
  if (endIdx - startIdx < Math.ceil((targetDur + 2.0) * sampleFps)) return null;

  // Center 3D viewport crop (avoids left Tree sidebar, right Piton AI panel, and top toolbar/banner)
  const x0 = Math.floor(width * 0.28);
  const x1 = Math.floor(width * 0.68);
  const y0 = Math.floor(height * 0.28);
  const y1 = Math.floor(height * 0.78);

  // Reference settled model near the end of this build segment (0.4s before doc switch)
  const refEndIdx = Math.max(startIdx, endIdx - 2);
  const diffToEnd = new Float32Array(endIdx - startIdx + 1);
  let maxDiffToEnd = 0;
  for (let k = startIdx; k <= refEndIdx; k++) {
    const d = regionMad(buf, k * frameBytes, buf, refEndIdx * frameBytes, width, x0, y0, x1, y1);
    diffToEnd[k - startIdx] = d;
    if (d > maxDiffToEnd) maxDiffToEnd = d;
  }

  // If the 3D center never changed meaningfully across this segment, don't trim
  if (maxDiffToEnd < 4.5) return null;

  // 1. Walk backwards from refEndIdx to find when the finished 3D model finished settling
  let settleIdx = refEndIdx;
  const settleThreshold = Math.min(2.5, maxDiffToEnd * 0.15);
  for (let k = refEndIdx; k >= startIdx; k--) {
    if (diffToEnd[k - startIdx] > settleThreshold) {
      settleIdx = Math.min(refEndIdx, k + 1);
      break;
    }
  }

  // 2. Walk backwards from settleIdx across the build animation until we hit a static
  // pre-build plateau (>= 1.8s = 9 frames) that clearly differs from the finished model.
  const preBuildThreshold = Math.max(4.5, maxDiffToEnd * 0.35);
  const plateauNeed = Math.max(6, Math.round(1.8 * sampleFps));
  let popIdx = startIdx;
  let staticRun = 0;
  for (let k = settleIdx; k > startIdx; k--) {
    const stepDelta = regionMad(buf, k * frameBytes, buf, (k - 1) * frameBytes, width, x0, y0, x1, y1);
    if (diffToEnd[k - startIdx] >= preBuildThreshold && stepDelta < 1.2) {
      staticRun++;
      if (staticRun >= plateauNeed) {
        // Transition from static empty-canvas plateau into build animation occurred at k + plateauNeed
        popIdx = Math.min(settleIdx, k + plateauNeed);
        break;
      }
    } else {
      staticRun = 0;
    }
  }

  const popSec = popIdx / sampleFps;
  const settleSec = settleIdx / sampleFps;
  const leadInSec = 0.25;
  const activeStart = Math.max(startSec, popSec - leadInSec);
  const minWindow = Math.max(targetDur, 4.2);
  const activeEnd = Math.min(endSec, Math.max(settleSec + 1.4, activeStart + minWindow));

  if (activeEnd - activeStart < 1.2) return null;
  return {
    activeStart,
    activeEnd,
    popSec: Number(popSec.toFixed(3)),
    settleSec: Number(settleSec.toFixed(3)),
    maxDiff: Number(maxDiffToEnd.toFixed(2)),
  };
}
