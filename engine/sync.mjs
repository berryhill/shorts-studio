import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PROXY_W = 64;
const PROXY_H = 36;
const PROXY_FPS = 5;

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
 * Fraction of pixels in the center 3D viewport region that contain bright/rendered CAD geometry
 * (vs Piton's dark-cad background & faint grid lines, which stay below RGB max ~65).
 */
function regionBrightCadFrac(buf, off, width, x0, y0, x1, y1, threshold = 72) {
  let bright = 0;
  let total = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * width * 3;
    for (let x = x0; x < x1; x++) {
      const p = row + x * 3;
      const r = buf[off + p];
      const g = buf[off + p + 1];
      const b = buf[off + p + 2];
      if (r > threshold || g > threshold || b > threshold) {
        bright++;
      }
      total++;
    }
  }
  return total > 0 ? bright / total : 0;
}

/**
 * Align Argo's wallclock `.timing.json` marks directly onto the actual recorded video PTS
 * using Argo's per-scene mark thumbnails (`.argo/<videoId>/thumbs/<scene>.jpg`), while
 * preventing backward jumps onto earlier visually-similar blank dark-grid frames.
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

    // Estimate expected video PTS monotonically from the last verified mark
    const scale =
      lastMatchedWallSec > 10
        ? Math.max(0.95, Math.min(1.15, lastMatchedVidSec / lastMatchedWallSec))
        : 1.0;
    const expectedSec =
      lastMatchedWallSec > 0
        ? lastMatchedVidSec + (wallSec - lastMatchedWallSec) * scale
        : wallSec;
    const expectedIdx = Math.min(count - 1, Math.max(prevIdx + 1, Math.round(expectedSec * sampleFps)));

    if (thumbBuf) {
      // Never search far backwards onto an earlier scene's blank dark grid,
      // and never cut Scene 1 (m_ai_prompt typing + Send) early!
      const backAllowanceSec = i === 1 ? 0.15 : 3.5;
      const minByExpected = Math.floor(Math.max(0, expectedSec - backAllowanceSec) * sampleFps);
      const minByPrev = prevIdx >= 0 ? prevIdx + Math.round(sampleFps * (i === 1 ? 0.5 : 1.5)) : 0;
      const minIdx = Math.min(count - 1, Math.max(minByPrev, minByExpected));
      const maxIdx = Math.min(count - 1, Math.max(minIdx, Math.ceil((expectedSec + 22.0) * sampleFps)));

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
        // Among equally strong matches (within tight +0.8 MAD), pick the frame CLOSEST to
        // expectedIdx instead of the earliest frame — prevents snapping onto earlier dark grids!
        const tol = Math.max(bestMad + 0.8, 2.2);
        let chosenIdx = bestIdx;
        let bestDist = Math.abs(bestIdx - expectedIdx);
        for (let k = minIdx; k <= maxIdx; k++) {
          if (mads[k - minIdx] <= tol) {
            const dist = Math.abs(k - expectedIdx);
            if (dist < bestDist) {
              bestDist = dist;
              chosenIdx = k;
            }
          }
        }
        const vidSec = Math.min(rawDurationSec, chosenIdx / sampleFps);
        resolved[scene] = Math.round(vidSec * 1000);
        prevIdx = chosenIdx;
        lastMatchedWallSec = wallSec;
        lastMatchedVidSec = vidSec;
        diagnostics.push({
          scene,
          method: 'thumb-mad',
          wall_sec: Number(wallSec.toFixed(3)),
          expected_sec: Number(expectedSec.toFixed(3)),
          resolved_sec: Number(vidSec.toFixed(3)),
          drift_sec: Number((vidSec - wallSec).toFixed(3)),
          mad: Number(bestMad.toFixed(2)),
        });
        continue;
      }
    }

    // Fallback when thumbnail missing or didn't match cleanly: extrapolate observed drift scale
    const minSec = prevIdx >= 0 ? (prevIdx + 1) / sampleFps : 0;
    const estSec = Math.min(rawDurationSec - 0.25, Math.max(minSec, expectedSec));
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
 * For AI build scenes (`tail_realtime_sec > 0`), isolate the FINAL contiguous window where
 * real 3D CAD geometry renders and completes in the center viewport — stripping:
 *   1. Leading empty-grid AI thinking dead air
 *   2. Mid-scene "Loading review geometry" revision reloads
 *   3. Trailing Focus-resize / empty-grid flashes right before the next scene
 *
 * Guarantees the viewer sees the part build/appear AND finish completely on screen while
 * the voiceover describes it (never a 0.5s flash at the tail of 4 seconds of blank grid!).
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
  const totalFrames = endIdx - startIdx + 1;
  if (totalFrames < Math.ceil(3.0 * sampleFps)) return null;

  // Center 3D viewport crop (excludes left Tree sidebar, right Piton AI panel, top ribbon & bottom bar)
  const x0 = Math.floor(width * 0.28);
  const x1 = Math.floor(width * 0.68);
  const y0 = Math.floor(height * 0.26);
  const y1 = Math.floor(height * 0.78);

  // Measure bright CAD geometry presence across every frame of this build segment
  const cadFrac = new Float32Array(totalFrames);
  let peakCadFrac = 0;
  for (let k = startIdx; k <= endIdx; k++) {
    const f = regionBrightCadFrac(buf, k * frameBytes, width, x0, y0, x1, y1, 72);
    cadFrac[k - startIdx] = f;
    if (f > peakCadFrac) peakCadFrac = f;
  }

  // Primary path: bright CAD geometry present in dark-cad viewport (steel, brass, assemblies, concrete)
  if (peakCadFrac >= 0.012) {
    const completeFloor = Math.max(0.008, peakCadFrac * 0.58);
    const activeFloor = Math.max(0.005, peakCadFrac * 0.22);
    const minStableFrames = Math.max(3, Math.round(0.8 * sampleFps));

    // 1. Find the LAST contiguous run of complete 3D geometry (skips any trailing Focus/reload blank flash!)
    let lastCompleteIdx = -1;
    let streak = 0;
    for (let k = endIdx - 1; k >= startIdx; k--) {
      if (cadFrac[k - startIdx] >= completeFloor) {
        streak++;
        if (streak >= minStableFrames) {
          lastCompleteIdx = k + streak - 1;
          break;
        }
      } else {
        streak = 0;
      }
    }

    if (lastCompleteIdx >= startIdx) {
      // 2. Walk backwards from lastCompleteIdx across the FINAL contiguous non-empty geometry run
      //    (tolerating up to 1 single dropped frame) so we automatically skip BOTH leading blank
      //    AI thinking AND any earlier draft's "Loading review geometry" black-out!
      let runStartIdx = lastCompleteIdx;
      let missRun = 0;
      for (let k = lastCompleteIdx; k >= startIdx; k--) {
        if (cadFrac[k - startIdx] >= activeFloor) {
          runStartIdx = k;
          missRun = 0;
        } else {
          missRun++;
          if (missRun >= 2) break;
        }
      }

      // 3. Find where geometry finishes changing inside [runStartIdx .. lastCompleteIdx]
      let settleIdx = lastCompleteIdx;
      const refOff = lastCompleteIdx * frameBytes;
      for (let k = lastCompleteIdx - 1; k >= runStartIdx; k--) {
        const d = regionMad(buf, k * frameBytes, buf, refOff, width, x0, y0, x1, y1);
        if (d > 2.2) {
          settleIdx = Math.min(lastCompleteIdx, k + 1);
          break;
        }
      }

      const popSec = runStartIdx / sampleFps;
      const settleSec = settleIdx / sampleFps;
      const completeEndSec = lastCompleteIdx / sampleFps;

      // Short 0.45s lead-in so viewer sees Piton AI commit -> part pops/builds right on Beat 1!
      const activeStart = Math.max(startSec, popSec - 0.45);
      // Hold cleanly on the finished completed 3D part/assembly (never extending past completeEndSec!)
      const desiredEnd = Math.max(settleSec + 2.4, activeStart + Math.max(targetDur, 4.4));
      const activeEnd = Math.min(completeEndSec, Math.max(settleSec + 0.6, desiredEnd));

      if (activeEnd - activeStart >= 0.8) {
        return {
          activeStart,
          activeEnd,
          popSec: Number(popSec.toFixed(3)),
          settleSec: Number(settleSec.toFixed(3)),
          completeEndSec: Number(completeEndSec.toFixed(3)),
          peakCadFrac: Number(peakCadFrac.toFixed(4)),
          mode: 'cad-bright-run',
        };
      }
    }
  }

  // Fallback for non-dark-cad UIs: diff against settled end frame
  if (endIdx - startIdx < Math.ceil((targetDur + 2.0) * sampleFps)) return null;
  const refEndIdx = Math.max(startIdx, endIdx - 2);
  const diffToEnd = new Float32Array(endIdx - startIdx + 1);
  let maxDiffToEnd = 0;
  for (let k = startIdx; k <= refEndIdx; k++) {
    const d = regionMad(buf, k * frameBytes, buf, refEndIdx * frameBytes, width, x0, y0, x1, y1);
    diffToEnd[k - startIdx] = d;
    if (d > maxDiffToEnd) maxDiffToEnd = d;
  }
  if (maxDiffToEnd < 4.5) return null;

  let settleIdx = refEndIdx;
  const settleThreshold = Math.min(2.5, maxDiffToEnd * 0.15);
  for (let k = refEndIdx; k >= startIdx; k--) {
    if (diffToEnd[k - startIdx] > settleThreshold) {
      settleIdx = Math.min(refEndIdx, k + 1);
      break;
    }
  }

  const preBuildThreshold = Math.max(4.5, maxDiffToEnd * 0.35);
  const plateauNeed = Math.max(6, Math.round(1.8 * sampleFps));
  let popIdx = startIdx;
  let staticRun = 0;
  for (let k = settleIdx; k > startIdx; k--) {
    const stepDelta = regionMad(buf, k * frameBytes, buf, (k - 1) * frameBytes, width, x0, y0, x1, y1);
    if (diffToEnd[k - startIdx] >= preBuildThreshold && stepDelta < 1.2) {
      staticRun++;
      if (staticRun >= plateauNeed) {
        popIdx = Math.min(settleIdx, k + plateauNeed);
        break;
      }
    } else {
      staticRun = 0;
    }
  }

  const popSec = popIdx / sampleFps;
  const settleSec = settleIdx / sampleFps;
  const activeStart = Math.max(startSec, popSec - 0.25);
  const minWindow = Math.max(targetDur, 4.2);
  const activeEnd = Math.min(endSec, Math.max(settleSec + 1.4, activeStart + minWindow));
  if (activeEnd - activeStart < 1.2) return null;

  return {
    activeStart,
    activeEnd,
    popSec: Number(popSec.toFixed(3)),
    settleSec: Number(settleSec.toFixed(3)),
    maxDiff: Number(maxDiffToEnd.toFixed(2)),
    mode: 'diff-fallback',
  };
}
