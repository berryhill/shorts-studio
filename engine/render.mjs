#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
    { encoding: 'utf8' }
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
    { encoding: 'utf8', stdio: ['ignore', 'ignore', 'pipe'] }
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
  if (verticalMode === 'portrait-1080x1920') {
    return `scale=${targetW}:${targetH}:flags=lanczos,setsar=1`;
  }
  if (verticalMode === 'fit-framed-1080x1920') {
    return `scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:color=#0f172a,setsar=1`;
  }
  // Default: focus-crop-1080x1920 — full-bleed center crop of 16:9 viewport (no letterbox blur bars)
  return `crop=trunc(ih*${targetW}/${targetH}/2)*2:ih:(iw-trunc(ih*${targetW}/${targetH}/2)*2)/2:0,scale=${targetW}:${targetH}:flags=lanczos,setsar=1`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir) throw new Error('--dir is required');
  const allowFallback = Boolean(args['allow-fallback']);
  const ctx = loadCampaignContext({ product: args.product, specPath: args.spec });
  const { product, videoId, specPath, productConfig, spec } = ctx;
  const files = resolveDemoFiles(args.dir);

  if (!fs.existsSync(files.demoPath) || !fs.existsSync(files.scenesPath)) {
    throw new Error(`Missing demo.ts or scenes.json in ${args.dir}`);
  }

  const toolsNodeModules = resolveToolsNodeModules();
  const outDir = resolveVideoOutDir(product, videoId);
  fs.mkdirSync(outDir, { recursive: true });

  const qc = spec.qc_gates || {};
  const targetW = qc.width || 1080;
  const targetH = qc.height || 1920;
  const targetFps = Math.max(30, qc.min_fps || 30);
  const verticalMode = spec.vertical_mode || productConfig.vertical_mode || 'focus-crop-1080x1920';

  const captureW = verticalMode === 'portrait-1080x1920' ? 540 : 1920;
  const captureH = verticalMode === 'portrait-1080x1920' ? 960 : 1080;
  const dsf = verticalMode === 'portrait-1080x1920' ? 2 : 1;

  // 1. Run @argo-video/cli in isolated temp stage directory
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), `shorts-render-${product}-${videoId}-`));
  let rawCapturedMp4;
  try {
    fs.symlinkSync(toolsNodeModules, path.join(stageDir, 'node_modules'));
    fs.mkdirSync(path.join(stageDir, 'demos'), { recursive: true });
    fs.copyFileSync(files.demoPath, path.join(stageDir, 'demos', `${videoId}.demo.ts`));
    fs.copyFileSync(files.scenesPath, path.join(stageDir, 'demos', `${videoId}.scenes.json`));

    const argoConfig = `export default {
  baseURL: ${JSON.stringify(productConfig.base_url)},
  demosDir: 'demos',
  outputDir: 'videos',
  video: {
    width: ${captureW},
    height: ${captureH},
    fps: ${targetFps},
    browser: 'chromium',
    captureMode: 'jpeg-stitch',
    deviceScaleFactor: ${dsf},
    cursorHighlight: { mode: 'click' },
    contextOptions: { ignoreHTTPSErrors: true }
  },
  export: {
    preset: 'fast',
    crf: 18
  },
  overlays: {
    autoBackground: true
  }
};
`;
    fs.writeFileSync(path.join(stageDir, 'argo.config.mjs'), argoConfig);

    const argoBin = path.join(toolsNodeModules, '@argo-video', 'cli', 'bin', 'argo.js');
    execFileSync(process.execPath, [argoBin, 'pipeline', videoId], {
      cwd: stageDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH || '/home/silas/.cache/ms-playwright',
      },
    });

    rawCapturedMp4 = path.join(stageDir, 'videos', `${videoId}.mp4`);
    if (!fs.existsSync(rawCapturedMp4)) {
      throw new Error(`Expected argo output missing: ${rawCapturedMp4}`);
    }

    // 2. Check optional music bed & VO / hybrid clip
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

    const bedPath = path.join(repoRoot(), 'assets', 'bed-108bpm.mp3');
    const hasBed = fs.existsSync(bedPath);
    const finalMp4 = path.join(outDir, 'final.mp4');
    const vf = buildVerticalFilter(verticalMode, targetW, targetH);

    const ffArgs = ['-y', '-hide_banner', '-loglevel', 'error', '-i', rawCapturedMp4];
    if (hasBed) {
      ffArgs.push('-stream_loop', '-1', '-i', bedPath);
    }
    ffArgs.push('-vf', vf, '-r', String(targetFps), '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart');
    if (hasBed) {
      ffArgs.push('-map', '0:v:0', '-map', '1:a:0', '-af', 'volume=-22dB', '-c:a', 'aac', '-b:a', '192k', '-shortest');
    } else {
      ffArgs.push('-an');
    }
    ffArgs.push(finalMp4);
    execFileSync('ffmpeg', ffArgs, { stdio: 'inherit' });

    // 3. Extract cover.png (midpoint hero frame) and 4x3 contact-sheet.png
    const info = ffprobeInfo(finalMp4);
    const coverPng = path.join(outDir, 'cover.png');
    const contactSheetPng = path.join(outDir, 'contact-sheet.png');
    const midSec = Math.max(0.2, info.duration_sec * 0.5).toFixed(2);
    execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-ss', midSec, '-i', finalMp4, '-frames:v', '1', coverPng]);

    const sampleFps = Math.max(0.1, 12 / Math.max(1, info.duration_sec)).toFixed(4);
    execFileSync('ffmpeg', [
      '-y', '-hide_banner', '-loglevel', 'error',
      '-i', finalMp4,
      '-vf', `fps=${sampleFps},scale=270:480:flags=lanczos,tile=4x3:padding=6:margin=6:color=#0f172a`,
      '-frames:v', '1',
      contactSheetPng,
    ]);

    // 4. Copy iteration & review files into output bundle
    fs.copyFileSync(files.demoPath, path.join(outDir, 'demo.ts'));
    fs.copyFileSync(files.scenesPath, path.join(outDir, 'scenes.json'));
    if (fs.existsSync(files.postCopyPath)) {
      fs.copyFileSync(files.postCopyPath, path.join(outDir, 'post-copy.md'));
    }
    if (fs.existsSync(files.voScriptPath)) {
      fs.copyFileSync(files.voScriptPath, path.join(outDir, 'vo-script.txt'));
    }

    // 5. Write provenance-bound qc-receipt.json
    const blackRatio = measureBlackRatio(finalMp4, info.duration_sec);
    const receipt = {
      schema_version: 'shorts.qc-receipt.v1',
      product,
      video_id: videoId,
      vertical_mode: verticalMode,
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
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

main();
