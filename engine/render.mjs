#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startAegisSandbox } from './aegis-sandbox.mjs';
import {
  buildMasterAudioTrack,
  generateSceneVoiceovers,
} from './audio.mjs';
import { applyDesktopCinemaCamera } from './camera.mjs';
import { writeKineticAssSubtitles } from './captions.mjs';
import { renderPromptHookIntro } from './prompt-hook.mjs';
import {
  decodeVideoProxy,
  resolveExactSceneTimings,
  trimBuildSceneDeadAir,
} from './sync.mjs';
import {
  loadCampaignContext,
  parseArgs,
  repoRoot,
  resolveDemoFiles,
  resolveOutDir,
  resolveToolsNodeModules,
  resolveVideoOutDir,
  sha256File,
} from './lib.mjs';

function ffprobeInfo(mp4Path) {
  const raw = execFileSync(
    'ffprobe',
    [
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'format=duration,size:stream=width,height,r_frame_rate,codec_name',
      '-of', 'json',
      mp4Path,
    ],
    { encoding: 'utf8' },
  );
  const parsed = JSON.parse(raw);
  const stream = (parsed.streams || [])[0] || {};
  const [num, den] = String(stream.r_frame_rate || '0/1').split('/').map(Number);
  const fps = den ? num / den : 0;
  return {
    width: Number(stream.width || 0),
    height: Number(stream.height || 0),
    fps: Number(fps.toFixed(2)),
    codec: stream.codec_name || 'unknown',
    duration_sec: Number(Number(parsed.format?.duration || 0).toFixed(3)),
    size_bytes: Number(parsed.format?.size || fs.statSync(mp4Path).size),
  };
}

function measureBlackRatio(mp4Path, durationSec) {
  const res = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-i', mp4Path,
      '-vf', 'blackdetect=d=0.1:pix_th=0.10',
      '-an',
      '-f', 'null',
      '-',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'] },
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg blackdetect failed (exit ${res.status}): ${res.stderr || ''}`);
  }
  const stderr = res.stderr || '';
  let totalBlack = 0;
  for (const match of stderr.matchAll(/black_duration:([0-9.]+)/g)) {
    totalBlack += Number(match[1]);
  }
  return durationSec > 0 ? Number((totalBlack / durationSec).toFixed(4)) : 0;
}

function buildVerticalFilter(verticalMode, targetW, targetH) {
  if (verticalMode === 'native-portrait-1080x1920' || verticalMode === 'portrait-1080x1920') {
    return `scale=${targetW}:${targetH}:flags=lanczos,setsar=1`;
  }
  if (verticalMode === 'fit-framed-1080x1920') {
    return `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=#0f172a,setsar=1`;
  }
  return `crop=trunc(ih*${targetW}/${targetH}/2)*2:ih:(iw-trunc(ih*${targetW}/${targetH}/2)*2)/2:0,scale=${targetW}:${targetH}:flags=lanczos,setsar=1`;
}

function readTimingMs(stageDir, videoId) {
  const candidates = [
    path.join(stageDir, '.argo', videoId, '.timing.json'),
    path.join(stageDir, '.argo', videoId, 'timing.json'),
    path.join(stageDir, '.argo', `${videoId}.timing.json`),
  ];
  for (const p of candidates) {
    if (!fs.existsSync(p)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (raw && typeof raw === 'object') {
        const out = {};
        const entries = raw.marks || raw.scenes || raw;
        if (Array.isArray(entries)) {
          for (const e of entries) {
            if (e?.scene && Number.isFinite(e.timeMs ?? e.startMs ?? e.ms)) {
              out[e.scene] = Number(e.timeMs ?? e.startMs ?? e.ms);
            }
          }
        } else if (entries && typeof entries === 'object') {
          for (const [k, v] of Object.entries(entries)) {
            if (Number.isFinite(Number(v))) out[k] = Number(v);
            else if (v && typeof v === 'object' && Number.isFinite(v.startMs ?? v.timeMs)) {
              out[k] = Number(v.startMs ?? v.timeMs);
            }
          }
        }
        if (Object.keys(out).length > 0) return out;
      }
    } catch {
      // ignore malformed timing
    }
  }
  return null;
}

function escapeFfmpegFilterPath(p) {
  return String(p).replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function listAvailableTakes(rawArchiveDir) {
  const takesRoot = path.join(rawArchiveDir, 'takes');
  if (!fs.existsSync(takesRoot)) return [];
  return fs
    .readdirSync(takesRoot)
    .filter((name) => fs.existsSync(path.join(takesRoot, name, 'video.mp4')))
    .sort();
}

function resolveTakeDir(rawArchiveDir, product, takeRef) {
  if (!takeRef) return rawArchiveDir;
  const localTake = path.join(rawArchiveDir, 'takes', String(takeRef));
  if (fs.existsSync(path.join(localTake, 'video.mp4'))) return localTake;
  if (String(takeRef).includes('/')) {
    const [otherVideo, takeName] = String(takeRef).split('/', 2);
    return path.join(resolveVideoOutDir(product, otherVideo), 'raw-capture', 'takes', takeName);
  }
  return path.join(resolveVideoOutDir(product, String(takeRef)), 'raw-capture');
}

function writeRawSnapshot(destDir, rawCapturedMp4, wallTimingMs, thumbsDir) {
  fs.mkdirSync(destDir, { recursive: true });
  fs.copyFileSync(rawCapturedMp4, path.join(destDir, 'video.mp4'));
  if (wallTimingMs) {
    fs.writeFileSync(path.join(destDir, 'timing.json'), JSON.stringify(wallTimingMs, null, 2) + '\n');
  }
  const destThumbs = path.join(destDir, 'thumbs');
  fs.rmSync(destThumbs, { recursive: true, force: true });
  if (thumbsDir && fs.existsSync(thumbsDir)) {
    fs.cpSync(thumbsDir, destThumbs, { recursive: true });
  }
}

/**
 * Archive raw capture into immutable versioned takes (`raw-capture/takes/take-0N/`)
 * while keeping top-level `raw-capture/{video.mp4,timing.json,thumbs}` synced to the latest take.
 * Migrates any pre-existing unversioned `raw-capture/video.mp4` to `take-01` before writing `take-02`.
 */
function archiveVersionedTake(rawArchiveDir, rawCapturedMp4, wallTimingMs, thumbsDir) {
  const takesRoot = path.join(rawArchiveDir, 'takes');
  fs.mkdirSync(takesRoot, { recursive: true });

  let existingTakes = listAvailableTakes(rawArchiveDir);
  if (existingTakes.length === 0 && fs.existsSync(path.join(rawArchiveDir, 'video.mp4'))) {
    const migratedDir = path.join(takesRoot, 'take-01');
    fs.mkdirSync(migratedDir, { recursive: true });
    fs.copyFileSync(path.join(rawArchiveDir, 'video.mp4'), path.join(migratedDir, 'video.mp4'));
    if (fs.existsSync(path.join(rawArchiveDir, 'timing.json'))) {
      fs.copyFileSync(path.join(rawArchiveDir, 'timing.json'), path.join(migratedDir, 'timing.json'));
    }
    if (fs.existsSync(path.join(rawArchiveDir, 'thumbs'))) {
      fs.cpSync(path.join(rawArchiveDir, 'thumbs'), path.join(migratedDir, 'thumbs'), { recursive: true });
    }
    existingTakes = ['take-01'];
  }

  let maxNum = 0;
  for (const name of existingTakes) {
    const m = name.match(/^take-(\d+)$/);
    if (m) maxNum = Math.max(maxNum, Number(m[1]));
  }
  const nextTake = `take-${String(maxNum + 1).padStart(2, '0')}`;
  writeRawSnapshot(path.join(takesRoot, nextTake), rawCapturedMp4, wallTimingMs, thumbsDir);
  writeRawSnapshot(rawArchiveDir, rawCapturedMp4, wallTimingMs, thumbsDir);
  return { activeTake: nextTake, availableTakes: listAvailableTakes(rawArchiveDir) };
}

/**
 * Speed-normalize captured WebGL video per scene segment so software-WebGL captures
 * play at crisp, silky-smooth broadcast pacing matched to each scene's target_sec
 * (and never shorter than its spoken VO clip + breathing margin).
 * Supports per-scene `source_take` recycling across versioned takes or sibling videos.
 */
function retimeVideoPerScene({
  rawMp4,
  outMp4,
  rawDurationSec,
  scenes,
  rawTimingMs,
  proxy,
  resolveSceneSource,
  voClipsByScene,
  targetFps,
  stageDir,
}) {
  const segments = [];
  for (let i = 0; i < scenes.length; i++) {
    const s = scenes[i];
    const sceneSrc = s.source_take && resolveSceneSource ? resolveSceneSource(s.source_take) : null;
    const segRawMp4 = sceneSrc ? sceneSrc.rawMp4 : rawMp4;
    const segRawDurTotal = sceneSrc ? sceneSrc.rawDurationSec : rawDurationSec;
    const segTimingMs = sceneSrc ? sceneSrc.rawTimingMs : rawTimingMs;
    const segProxy = sceneSrc ? sceneSrc.proxy : proxy;

    const rawStart =
      segTimingMs && Number.isFinite(segTimingMs[s.scene])
        ? Math.max(0, segTimingMs[s.scene] / 1000)
        : (i * segRawDurTotal) / Math.max(1, scenes.length);
    const baseStartSec = Math.min(Math.max(0, segRawDurTotal - 0.35), rawStart);
    const next = scenes[i + 1];
    const rawEnd =
      next && segTimingMs && Number.isFinite(segTimingMs[next.scene])
        ? Math.min(segRawDurTotal, segTimingMs[next.scene] / 1000)
        : segRawDurTotal;
    const baseEndSec = Math.min(segRawDurTotal, Math.max(baseStartSec + 0.25, rawEnd));
    const voDur = voClipsByScene.get(s.scene)?.durationSec || 0;
    const requestedTarget = Number(s.target_sec || 0);
    // +0.35s guarantees markSec + 0.08 >= previous VO cursorSec (voDur + 0.30) with zero VO cascade lag
    const targetDur = Math.max(requestedTarget || (baseEndSec - baseStartSec), voDur > 0 ? voDur + 0.35 : 0.5);
    const tailReal = Math.max(0, Number(s.tail_realtime_sec || 0));

    let startSec = baseStartSec;
    let endSec = baseEndSec;
    let trimInfo = null;
    if (Array.isArray(s.raw_window) && s.raw_window.length === 2) {
      startSec = Math.max(0, Math.min(segRawDurTotal - 0.25, Number(s.raw_window[0])));
      endSec = Math.max(startSec + 0.25, Math.min(segRawDurTotal, Number(s.raw_window[1])));
      trimInfo = {
        activeStart: startSec,
        activeEnd: endSec,
        popSec: Number(startSec.toFixed(3)),
        settleSec: Number(endSec.toFixed(3)),
        mode: 'explicit-raw-window',
      };
    } else if (segProxy && tailReal > 0 && baseEndSec - baseStartSec > 3.5) {
      trimInfo = trimBuildSceneDeadAir({
        proxy: segProxy,
        startSec: baseStartSec,
        endSec: baseEndSec,
        targetDur,
      });
      if (trimInfo) {
        startSec = trimInfo.activeStart;
        endSec = trimInfo.activeEnd;
      }
    }
    const rawDur = Math.max(0.25, endSec - startSec);
    segments.push({
      scene: s.scene,
      sourceTake: s.source_take || null,
      rawMp4: segRawMp4,
      baseStartSec,
      baseEndSec,
      startSec,
      endSec,
      rawDur,
      targetDur,
      tailReal,
      trimInfo,
    });
  }

  const normalizedTimingMs = {};
  const segPaths = [];
  let cursorSec = 0;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const segPath = path.join(stageDir, `seg-${i}.mp4`);
    // When a long AI build scene specifies tail_realtime_sec (e.g. 2.4s), time-lapse
    // the thinking head cleanly and play the final tailReal seconds (where Piton's
    // native Sketch-Trace + Extrude-Sweep / Assembly Fly-In animation occurs!) at 1.0x real time.
    const useSplitTail =
      seg.tailReal > 0.3 &&
      seg.rawDur > seg.targetDur + 0.8 &&
      seg.rawDur > seg.tailReal + 0.6 &&
      seg.targetDur > seg.tailReal + 0.6;

    if (useSplitTail) {
      const splitSec = seg.endSec - seg.tailReal;
      const headRaw = Math.max(0.25, splitSec - seg.startSec);
      const headTarget = Math.max(0.5, seg.targetDur - seg.tailReal);
      const headPts = (headTarget / headRaw).toFixed(6);
      const fc = [
        `[0:v]trim=start=${seg.startSec.toFixed(3)}:end=${splitSec.toFixed(3)},setpts=(PTS-STARTPTS)*${headPts},fps=${targetFps}[h]`,
        `[0:v]trim=start=${splitSec.toFixed(3)}:end=${seg.endSec.toFixed(3)},setpts=PTS-STARTPTS,fps=${targetFps}[t]`,
        `[h][t]concat=n=2:v=1:a=0[vout]`,
      ].join(';');
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          seg.rawMp4,
          '-an',
          '-filter_complex',
          fc,
          '-map',
          '[vout]',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '16',
          '-pix_fmt',
          'yuv420p',
          segPath,
        ],
        { stdio: 'inherit' },
      );
    } else {
      const ptsFactor = (seg.targetDur / seg.rawDur).toFixed(6);
      // Exact input-decoded trim -> setpts -> fps per segment (zero -ss/-to/-t ambiguity)
      execFileSync(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          seg.rawMp4,
          '-an',
          '-vf',
          `trim=start=${seg.startSec.toFixed(3)}:end=${seg.endSec.toFixed(3)},setpts=(PTS-STARTPTS)*${ptsFactor},fps=${targetFps}`,
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-crf',
          '16',
          '-pix_fmt',
          'yuv420p',
          segPath,
        ],
        { stdio: 'inherit' },
      );
    }
    const actualDur = ffprobeInfo(segPath).duration_sec;
    normalizedTimingMs[seg.scene] = Math.round(cursorSec * 1000);
    cursorSec += actualDur;
    segPaths.push(segPath);
  }

  // Filter-graph concat cleanly joins re-encoded segments with zero H.264 bitstream header warnings
  const concatInputs = segPaths.flatMap((p) => ['-i', p]);
  const concatFilter = `${segPaths.map((_, i) => `[${i}:v:0]`).join('')}concat=n=${segPaths.length}:v=1:a=0[vout]`;
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      ...concatInputs,
      '-filter_complex',
      concatFilter,
      '-map',
      '[vout]',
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

  return {
    normalizedTimingMs,
    durationSec: ffprobeInfo(outMp4).duration_sec,
    segments: segments.map((seg) => ({
      scene: seg.scene,
      ...(seg.sourceTake ? { source_take: seg.sourceTake } : {}),
      mark_start_sec: Number(seg.baseStartSec.toFixed(3)),
      mark_end_sec: Number(seg.baseEndSec.toFixed(3)),
      raw_start_sec: Number(seg.startSec.toFixed(3)),
      raw_end_sec: Number(seg.endSec.toFixed(3)),
      raw_dur_sec: Number(seg.rawDur.toFixed(3)),
      target_dur_sec: Number(seg.targetDur.toFixed(3)),
      tail_realtime_sec: seg.tailReal,
      ...(seg.trimInfo
        ? {
            action_pop_sec: seg.trimInfo.popSec,
            action_settle_sec: seg.trimInfo.settleSec,
            ...(seg.trimInfo.completeEndSec !== undefined ? { complete_end_sec: seg.trimInfo.completeEndSec } : {}),
            ...(seg.trimInfo.peakCadFrac !== undefined ? { peak_cad_frac: seg.trimInfo.peakCadFrac } : {}),
            ...(seg.trimInfo.mode ? { trim_mode: seg.trimInfo.mode } : {}),
          }
        : {}),
    })),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir) throw new Error('--dir is required');
  const allowFallback = Boolean(args['allow-fallback']);
  const reuseRaw = Boolean(args['reuse-raw']);
  const takeArg = typeof args.take === 'string' && args.take.trim() ? args.take.trim() : null;
  const ctx = loadCampaignContext({ product: args.product, specPath: args.spec });
  const { product, videoId, specPath, productConfig, spec } = ctx;
  const files = resolveDemoFiles(args.dir);

  if (!fs.existsSync(files.demoPath) || !fs.existsSync(files.scenesPath)) {
    throw new Error(`Missing demo.ts or scenes.json in ${args.dir}`);
  }

  const rawScenes = JSON.parse(fs.readFileSync(files.scenesPath, 'utf8'));
  const lockedScenes = spec.locked_scenes && typeof spec.locked_scenes === 'object' ? spec.locked_scenes : null;
  const scenes = lockedScenes
    ? rawScenes.map((s) => {
        const lock = lockedScenes[s.scene];
        if (!lock) return s;
        return {
          ...s,
          ...(lock.vo_text ? { vo_text: lock.vo_text, text: lock.vo_text } : {}),
          ...(lock.caption ? { caption: lock.caption } : {}),
        };
      })
    : rawScenes;
  const hasKineticCaptions = scenes.some((s) => Boolean(s.caption || s.vo_text));
  const hasVoText = scenes.some((s) => Boolean((s.vo_text || s.text || '').trim()));
  const wantsSceneRetiming = scenes.some((s) => Number(s.target_sec) > 0);

  const toolsNodeModules = resolveToolsNodeModules();
  const outDir = resolveVideoOutDir(product, videoId);
  fs.mkdirSync(outDir, { recursive: true });

  const qc = spec.qc_gates || {};
  const targetW = qc.width || 1080;
  const targetH = qc.height || 1920;
  const targetFps = Math.max(30, qc.min_fps || 30);

  const verticalMode =
    scenes.find((s) => s.vertical_mode)?.vertical_mode ||
    spec.vertical_mode ||
    productConfig.vertical_mode ||
    'focus-crop-1080x1920';

  let captureW = Number(spec.capture_width || 1440);
  let captureH = Number(spec.capture_height || 810);
  let dsf = 1;
  if (verticalMode === 'native-portrait-1080x1920') {
    captureW = 1080;
    captureH = 1920;
    dsf = 1;
  } else if (verticalMode === 'portrait-1080x1920') {
    captureW = 540;
    captureH = 960;
    dsf = 2;
  }

  // 1. Run @argo-video/cli in isolated temp stage directory (or reuse archived raw capture via --reuse-raw)
  const rawArchiveDir = path.join(outDir, 'raw-capture');
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), `shorts-render-${product}-${videoId}-`));
  let aegisSandbox = null;
  try {
    let rawCapturedMp4 = null;
    let wallTimingMs = null;
    let thumbsDir = null;
    let activeTake = takeArg || null;
    let availableTakes = listAvailableTakes(rawArchiveDir);

    if (reuseRaw) {
      const chosenDir = resolveTakeDir(rawArchiveDir, product, takeArg);
      const chosenMp4 = path.join(chosenDir, 'video.mp4');
      if (!fs.existsSync(chosenMp4)) {
        throw new Error(`--reuse-raw requested, but archived raw capture is missing: ${chosenMp4}`);
      }
      rawCapturedMp4 = chosenMp4;
      const archivedTiming = path.join(chosenDir, 'timing.json');
      if (fs.existsSync(archivedTiming)) {
        wallTimingMs = JSON.parse(fs.readFileSync(archivedTiming, 'utf8'));
      }
      if (fs.existsSync(path.join(chosenDir, 'thumbs'))) {
        thumbsDir = path.join(chosenDir, 'thumbs');
      }
      if (!activeTake && availableTakes.length > 0) {
        activeTake = availableTakes[availableTakes.length - 1];
      }
    } else {
      fs.symlinkSync(toolsNodeModules, path.join(stageDir, 'node_modules'));
      fs.mkdirSync(path.join(stageDir, 'demos'), { recursive: true });
      fs.copyFileSync(files.demoPath, path.join(stageDir, 'demos', `${videoId}.demo.ts`));
      const argoScenes = scenes.map((s) => {
        const clean = { scene: s.scene };
        if (s.overlay) clean.overlay = s.overlay;
        return clean;
      });
      fs.writeFileSync(path.join(stageDir, 'demos', `${videoId}.scenes.json`), JSON.stringify(argoScenes, null, 2));

      if (spec.sandbox === 'aegis-ephemeral') {
        aegisSandbox = await startAegisSandbox();
      }
      const captureBaseUrl = aegisSandbox ? aegisSandbox.baseUrl : productConfig.base_url;
      const argoConfig = `export default {
  baseURL: ${JSON.stringify(captureBaseUrl)},
  demosDir: 'demos',
  outputDir: 'videos',
  video: {
    width: ${captureW},
    height: ${captureH},
    fps: ${targetFps},
    browser: 'chromium',
    captureMode: 'jpeg-stitch',
    jpegQuality: 80,
    deviceScaleFactor: ${dsf},
    cursorHighlight: { mode: 'click' },
    contextOptions: {
      ignoreHTTPSErrors: true,
      launchOptions: {
        args: [
          '--use-gl=angle',
          '--use-angle=vulkan',
          '--enable-features=Vulkan',
          '--enable-webgl',
          '--ignore-gpu-blocklist'
        ]
      }
    }
  },
  export: {
    preset: 'ultrafast',
    crf: 18
  },
  overlays: {
    autoBackground: true
  }
};
`;
      fs.writeFileSync(path.join(stageDir, 'argo.config.mjs'), argoConfig);

      const argoBin = path.join(toolsNodeModules, '@argo-video', 'cli', 'bin', 'argo.js');
      const useDirectRecord =
        wantsSceneRetiming ||
        hasKineticCaptions ||
        hasVoText ||
        verticalMode === 'cinema-desktop-1080x1920';
      execFileSync(process.execPath, [argoBin, useDirectRecord ? 'record' : 'pipeline', videoId], {
        cwd: stageDir,
        stdio: 'inherit',
        env: {
          ...process.env,
          ...(aegisSandbox
            ? {
                AEGIS_SANDBOX_CANARY: aegisSandbox.canaryPassword,
                AEGIS_SANDBOX_QUEUE_ITEM: aegisSandbox.queueItemId,
              }
            : {}),
          PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || '/home/silas/.cache/ms-playwright',
        },
      });

      const rawCandidates = useDirectRecord
        ? [
            path.join(stageDir, '.argo', videoId, 'video.mp4'),
            path.join(stageDir, '.argo', videoId, 'video.webm'),
            path.join(stageDir, 'videos', `${videoId}.mp4`),
          ]
        : [
            path.join(stageDir, 'videos', `${videoId}.mp4`),
            path.join(stageDir, '.argo', videoId, 'video.mp4'),
          ];
      rawCapturedMp4 = rawCandidates.find((p) => fs.existsSync(p));
      if (!rawCapturedMp4) {
        throw new Error(`Expected argo output missing; checked: ${rawCandidates.join(', ')}`);
      }
      wallTimingMs = readTimingMs(stageDir, videoId);
      thumbsDir = path.join(stageDir, '.argo', videoId, 'thumbs');

      // Archive raw desktop capture + marks + thumbnails into immutable versioned takes/take-0N/
      // while refreshing top-level raw-capture/ so future iterations recycle takes in ~15s!
      const archived = archiveVersionedTake(rawArchiveDir, rawCapturedMp4, wallTimingMs, thumbsDir);
      activeTake = archived.activeTake;
      availableTakes = archived.availableTakes;
    }

    const rawInfo = ffprobeInfo(rawCapturedMp4);
    let videoProxy = null;
    let rawTimingMs = wallTimingMs;
    let syncDiagnostics = null;
    if (wantsSceneRetiming) {
      videoProxy = decodeVideoProxy(rawCapturedMp4);
      const synced = resolveExactSceneTimings({
        proxy: videoProxy,
        rawDurationSec: rawInfo.duration_sec,
        scenes,
        rawTimingMs: wallTimingMs,
        thumbsDir,
      });
      rawTimingMs = synced.timingMs;
      syncDiagnostics = synced.diagnostics;
    }

    // Optional per-scene source_take cache (allows splicing best scenes across versioned takes!)
    const extraTakeCache = new Map();
    const resolveSceneSource = (takeRef) => {
      if (!takeRef) return null;
      if (extraTakeCache.has(takeRef)) return extraTakeCache.get(takeRef);
      const takeDir = resolveTakeDir(rawArchiveDir, product, takeRef);
      const takeMp4 = path.join(takeDir, 'video.mp4');
      if (!fs.existsSync(takeMp4)) {
        throw new Error(`Scene references missing source_take "${takeRef}": ${takeMp4}`);
      }
      const takeInfo = ffprobeInfo(takeMp4);
      const takeTimingPath = path.join(takeDir, 'timing.json');
      const takeWallTiming = fs.existsSync(takeTimingPath)
        ? JSON.parse(fs.readFileSync(takeTimingPath, 'utf8'))
        : null;
      const takeThumbs = fs.existsSync(path.join(takeDir, 'thumbs')) ? path.join(takeDir, 'thumbs') : null;
      const takeProxy = decodeVideoProxy(takeMp4);
      const takeSynced = resolveExactSceneTimings({
        proxy: takeProxy,
        rawDurationSec: takeInfo.duration_sec,
        scenes,
        rawTimingMs: takeWallTiming,
        thumbsDir: takeThumbs,
      });
      const entry = {
        rawMp4: takeMp4,
        rawDurationSec: takeInfo.duration_sec,
        proxy: takeProxy,
        rawTimingMs: takeSynced.timingMs,
      };
      extraTakeCache.set(takeRef, entry);
      return entry;
    };

    // 2. Check human inputs & optional staged human VO WAV
    const productOutRoot = path.join(resolveOutDir(), product);
    let fallbackUsed = false;
    for (const inp of spec.human_inputs || []) {
      if (inp.required && !fs.existsSync(path.join(productOutRoot, inp.path))) {
        if (!allowFallback) {
          throw new Error(`Missing required human input: ${inp.path}`);
        }
        fallbackUsed = true;
      }
    }
    const humanVoRel = spec.audio_plan?.vo_human_wav;
    const humanVoPath = humanVoRel ? path.join(productOutRoot, humanVoRel) : null;
    const hasHumanVo = Boolean(humanVoPath && fs.existsSync(humanVoPath));

    // 3. Generate Kokoro-82M neural VO clips first so scene retiming guarantees zero VO overlap
    let voClips = [];
    let voMode = 'none';
    if (hasHumanVo) {
      voMode = 'human-wav';
    } else if (hasVoText) {
      voMode = 'kokoro-82m-local';
      voClips = await generateSceneVoiceovers({
        scenes,
        toolsNodeModules,
        outDir: stageDir,
        voice: spec.audio_plan?.tts_voice || 'am_michael',
        speed: spec.audio_plan?.tts_speed || 1.08,
      });
    }
    const voClipsByScene = new Map(voClips.map((c) => [c.scene, c]));

    // 4. Optional per-scene speed normalization (silky-smooth motion + exact duration)
    let activeVideoMp4 = rawCapturedMp4;
    let timingMsByScene = rawTimingMs;
    let timelineDurationSec = rawInfo.duration_sec;
    let retimedSegments = null;
    if (wantsSceneRetiming) {
      const retimedMp4 = path.join(stageDir, 'retimed.mp4');
      const retimed = retimeVideoPerScene({
        rawMp4: rawCapturedMp4,
        outMp4: retimedMp4,
        rawDurationSec: rawInfo.duration_sec,
        scenes,
        rawTimingMs,
        proxy: videoProxy,
        resolveSceneSource,
        voClipsByScene,
        targetFps,
        stageDir,
      });
      activeVideoMp4 = retimedMp4;
      timingMsByScene = retimed.normalizedTimingMs;
      timelineDurationSec = retimed.durationSec;
      retimedSegments = retimed.segments;
    }

    // 4a. Optional Desktop Cinema Pan-and-Zoom Camera (1920x1080 desktop -> dynamic 1080x1920 scan/zoom)
    let alreadyVertical1080x1920 = false;
    if (verticalMode === 'cinema-desktop-1080x1920') {
      const cinemaMp4 = path.join(stageDir, 'cinema-desktop.mp4');
      applyDesktopCinemaCamera({
        inMp4: activeVideoMp4,
        outMp4: cinemaMp4,
        durationSec: timelineDurationSec,
        scenes,
        timingMsByScene,
        targetW,
        targetH,
        fps: targetFps,
        desktopW: captureW,
        desktopH: captureH,
      });
      activeVideoMp4 = cinemaMp4;
      timelineDurationSec = ffprobeInfo(cinemaMp4).duration_sec;
      alreadyVertical1080x1920 = true;
    }

    // 4b. Optional synthetic Prompt / Idea Hook intro (skipped when product/spec uses native in-app AI prompt!)
    const nativePromptMode =
      spec.prompt_hook?.enabled === false ||
      spec.prompt_hook?.mode === 'native-app' ||
      (productConfig.prompt_mode === 'native-app' && spec.prompt_hook?.enabled !== true);
    const promptHookText = nativePromptMode
      ? ''
      : spec.prompt ||
        spec.prompt_hook?.text ||
        scenes.find((s) => s.prompt)?.prompt ||
        '';
    const promptHookBadge =
      spec.prompt_hook?.badge ||
      `${(productConfig.product_id || product).toUpperCase()}  ·  PROMPT → LIVE BUILD`;
    let introDurationSec = 0;
    let promptHookMeta = null;
    if (promptHookText) {
      const firstFrameJpg = path.join(stageDir, 'first-frame.jpg');
      execFileSync('ffmpeg', [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-i', activeVideoMp4,
        '-frames:v', '1',
        '-q:v', '3',
        firstFrameJpg,
      ]);
      const hookMp4 = path.join(stageDir, 'prompt-hook.mp4');
      promptHookMeta = await renderPromptHookIntro({
        promptText: promptHookText,
        badgeText: promptHookBadge,
        firstFrameJpgPath: firstFrameJpg,
        toolsNodeModules,
        stageDir,
        outMp4Path: hookMp4,
        width: targetW,
        height: targetH,
        fps: targetFps,
        durationSec: Number(spec.prompt_hook?.duration_sec || 2.4),
      });
      if (promptHookMeta) {
        let mainVerticalMp4 = activeVideoMp4;
        if (!alreadyVertical1080x1920) {
          mainVerticalMp4 = path.join(stageDir, 'main-scaled.mp4');
          execFileSync('ffmpeg', [
            '-y', '-hide_banner', '-loglevel', 'error',
            '-i', activeVideoMp4,
            '-an',
            '-vf', `${buildVerticalFilter(verticalMode, targetW, targetH)},fps=${targetFps}`,
            '-c:v', 'libx264',
            '-preset', 'ultrafast',
            '-crf', '16',
            '-pix_fmt', 'yuv420p',
            mainVerticalMp4,
          ]);
        }
        const withIntroMp4 = path.join(stageDir, 'with-intro.mp4');
        execFileSync('ffmpeg', [
          '-y', '-hide_banner', '-loglevel', 'error',
          '-i', hookMp4,
          '-i', mainVerticalMp4,
          '-filter_complex', '[0:v:0][1:v:0]concat=n=2:v=1:a=0[vout]',
          '-map', '[vout]',
          '-c:v', 'libx264',
          '-preset', 'ultrafast',
          '-crf', '16',
          '-pix_fmt', 'yuv420p',
          withIntroMp4,
        ]);
        alreadyVertical1080x1920 = true;
        introDurationSec = ffprobeInfo(hookMp4).duration_sec;
        const shiftedTiming = {};
        for (let i = 0; i < scenes.length; i++) {
          const sid = scenes[i].scene;
          const prevMs =
            timingMsByScene && Number.isFinite(timingMsByScene[sid])
              ? timingMsByScene[sid]
              : Math.round(((i * timelineDurationSec) / Math.max(1, scenes.length)) * 1000);
          shiftedTiming[sid] = prevMs + Math.round(introDurationSec * 1000);
        }
        timingMsByScene = shiftedTiming;
        activeVideoMp4 = withIntroMp4;
        timelineDurationSec = ffprobeInfo(withIntroMp4).duration_sec;
      }
    }

    // 5. Build studio audio track synced to normalized scene marks (including typing clicks)
    const sfxEvents = [];
    if (promptHookMeta) {
      for (const kt of promptHookMeta.keyClickTimesSec || []) {
        sfxEvents.push({ cue: 'key_click', atSec: kt, gainDb: -19 });
      }
      sfxEvents.push({ cue: 'mech_tick', atSec: promptHookMeta.sendClickSec, gainDb: -14 });
    }
    for (let i = 0; i < scenes.length; i++) {
      const s = scenes[i];
      if (!s.sfx) continue;
      const cue = typeof s.sfx === 'string' ? s.sfx : s.sfx.cue;
      const offsetSec = typeof s.sfx === 'object' && Number.isFinite(s.sfx.at) ? s.sfx.at : 0.08;
      const markSec =
        timingMsByScene && Number.isFinite(timingMsByScene[s.scene])
          ? timingMsByScene[s.scene] / 1000
          : introDurationSec + (i * (timelineDurationSec - introDurationSec)) / Math.max(1, scenes.length);
      if (cue === 'typing_send') {
        const typingSpan = Math.min(2.3, Number(s.typing_sec || 2.1));
        const clicks = 13;
        for (let k = 0; k < clicks; k++) {
          const kt = markSec + 0.06 + (k / Math.max(1, clicks - 1)) * typingSpan;
          sfxEvents.push({ cue: 'key_click', atSec: kt, gainDb: -19 });
        }
        sfxEvents.push({ cue: 'mech_tick', atSec: markSec + 0.06 + typingSpan + 0.14, gainDb: -13 });
      } else {
        sfxEvents.push({ cue, atSec: markSec + offsetSec });
      }
    }

    const masterAudioWav = path.join(stageDir, 'master-audio.wav');
    let voPlacements = [];
    const useStudioAudio = hasHumanVo || voClips.length > 0 || sfxEvents.length > 0;
    if (useStudioAudio) {
      const mixed = buildMasterAudioTrack({
        durationSec: timelineDurationSec,
        timingMsByScene,
        voClips,
        humanVoPath: hasHumanVo ? humanVoPath : null,
        sfxEvents,
        stageDir,
        outWavPath: masterAudioWav,
        musicBaseDb: spec.audio_plan?.music_bed?.base_gain_db ?? -25,
        sfxDb: spec.audio_plan?.sfx_gain_db ?? -16,
      });
      voPlacements = mixed.voPlacements;
    }

    // 6. Burn kinetic ASS subtitles directly into safe zone
    let vf = alreadyVertical1080x1920
      ? `scale=${targetW}:${targetH}:flags=lanczos,setsar=1`
      : buildVerticalFilter(verticalMode, targetW, targetH);
    let captionsMode = 'argo-overlay';
    if (hasKineticCaptions) {
      const assPath = path.join(stageDir, 'captions.ass');
      const count = writeKineticAssSubtitles({
        outPath: assPath,
        durationSec: timelineDurationSec,
        scenes,
        timingMsByScene,
        voPlacements,
        width: targetW,
        height: targetH,
      });
      if (count > 0) {
        vf = `${vf},ass=${escapeFfmpegFilterPath(assPath)}`;
        captionsMode = 'ass-kinetic';
      }
    }

    // 7. Encode final 1080x1920 MP4
    const finalMp4 = path.join(outDir, 'final.mp4');
    const bedFallback = path.join(repoRoot(), 'assets', 'bed-108bpm.mp3');
    const ffArgs = ['-y', '-hide_banner', '-loglevel', 'error', '-i', activeVideoMp4];
    if (useStudioAudio) {
      ffArgs.push('-i', masterAudioWav);
    } else if (fs.existsSync(bedFallback)) {
      ffArgs.push('-stream_loop', '-1', '-i', bedFallback);
    }
    ffArgs.push(
      '-vf', vf,
      '-r', String(targetFps),
      '-c:v', 'libx264',
      '-preset', 'fast',
      '-crf', '18',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
    );
    if (useStudioAudio) {
      ffArgs.push('-map', '0:v:0', '-map', '1:a:0', '-c:a', 'aac', '-b:a', '192k', '-shortest');
    } else if (fs.existsSync(bedFallback)) {
      ffArgs.push('-map', '0:v:0', '-map', '1:a:0', '-af', 'volume=-25dB', '-c:a', 'aac', '-b:a', '192k', '-shortest');
    } else {
      ffArgs.push('-an');
    }
    ffArgs.push(finalMp4);
    execFileSync('ffmpeg', ffArgs, { stdio: 'inherit' });

    // 8. Extract hero cover.png (prefer section slice beat) and 4x3 contact-sheet.png
    const info = ffprobeInfo(finalMp4);
    const coverPng = path.join(outDir, 'cover.png');
    const contactSheetPng = path.join(outDir, 'contact-sheet.png');
    let coverSec = Math.max(0.2, info.duration_sec * 0.5);
    if (timingMsByScene?.m_sec_start !== undefined) {
      coverSec = Math.min(info.duration_sec - 0.5, timingMsByScene.m_sec_start / 1000 + 3.2);
    }
    execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-ss', coverSec.toFixed(2),
      '-i', finalMp4,
      '-frames:v', '1',
      coverPng,
    ]);

    const sampleFps = Math.max(0.1, 12 / Math.max(1, info.duration_sec)).toFixed(4);
    execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', finalMp4,
      '-vf', `fps=${sampleFps},scale=270:480:flags=lanczos,tile=4x3:padding=6:margin=6:color=#0f172a`,
      '-frames:v', '1',
      contactSheetPng,
    ]);

    // 9. Copy review files into output bundle (preserve effective locked VO/captions)
    fs.copyFileSync(files.demoPath, path.join(outDir, 'demo.ts'));
    if (lockedScenes) {
      fs.writeFileSync(path.join(outDir, 'scenes.json'), JSON.stringify(scenes, null, 2) + '\n');
      fs.writeFileSync(
        path.join(outDir, 'vo-script.txt'),
        scenes.map((s) => (s.vo_text || s.text || '').trim()).filter(Boolean).join('\n') + '\n',
      );
    } else {
      fs.copyFileSync(files.scenesPath, path.join(outDir, 'scenes.json'));
      if (fs.existsSync(files.voScriptPath)) {
        fs.copyFileSync(files.voScriptPath, path.join(outDir, 'vo-script.txt'));
      }
    }
    if (fs.existsSync(files.postCopyPath)) {
      fs.copyFileSync(files.postCopyPath, path.join(outDir, 'post-copy.md'));
    }

    // 10. Write provenance-bound qc-receipt.json
    const blackRatio = measureBlackRatio(finalMp4, info.duration_sec);
    const receipt = {
      schema_version: 'shorts.qc-receipt.v1',
      product,
      video_id: videoId,
      vertical_mode: verticalMode,
      vo_mode: voMode,
      vo_scene_count: voClips.length,
      sfx_count: sfxEvents.length,
      captions_mode: captionsMode,
      prompt_hook_enabled: Boolean(promptHookMeta),
      prompt_hook_text: promptHookText || undefined,
      retimed: wantsSceneRetiming,
      reuse_raw: reuseRaw,
      active_take: activeTake || undefined,
      available_takes: availableTakes.length > 0 ? availableTakes : undefined,
      raw_duration_sec: rawInfo.duration_sec,
      wall_timing_ms: wallTimingMs || undefined,
      raw_timing_ms: rawTimingMs || undefined,
      sync_diagnostics: syncDiagnostics || undefined,
      retimed_segments: retimedSegments || undefined,
      fallback_used: fallbackUsed,
      demo_sha256: sha256File(files.demoPath),
      scenes_sha256: sha256File(files.scenesPath),
      spec_sha256: sha256File(specPath),
      final_mp4_sha256: sha256File(finalMp4),
      cover_png_sha256: sha256File(coverPng),
      contact_sheet_sha256: sha256File(contactSheetPng),
      width: info.width,
      height: info.height,
      fps: info.fps,
      codec: info.codec,
      duration_sec: info.duration_sec,
      size_bytes: info.size_bytes,
      black_frame_ratio: blackRatio,
      output_dir: outDir,
    };
    fs.writeFileSync(path.join(outDir, 'qc-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
    process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
  } finally {
    if (aegisSandbox) {
      try {
        aegisSandbox.stop();
      } catch {}
    }
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err?.stack || err?.message || String(err));
  process.exit(1);
});
