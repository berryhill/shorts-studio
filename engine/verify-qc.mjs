#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  loadCampaignContext,
  parseArgs,
  resolveDemoFiles,
  resolveVideoOutDir,
  sha256File,
} from './lib.mjs';
import { decodeVideoProxy } from './sync.mjs';
import { resolveWhisperBin, verifyPronunciation } from './verify-pronunciation.mjs';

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

function median(nums) {
  if (!nums.length) return 0;
  const sorted = [...nums].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function measureViewportVisualSignal(mp4Path, durationSec) {
  const startSec = Math.min(4, Math.max(0, durationSec * 0.2));
  const spanSec = Math.max(2, durationSec - startSec - 1);
  const res = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-ss', String(Number(startSec.toFixed(2))),
      '-t', String(Number(spanSec.toFixed(2))),
      '-i', mp4Path,
      '-vf', 'fps=1,crop=iw*0.70:ih*0.32:iw*0.15:ih*0.24,signalstats,metadata=print:file=-',
      '-an',
      '-f', 'null',
      '-',
    ],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  if (res.status !== 0) {
    throw new Error(`ffmpeg signalstats failed (exit ${res.status}): ${res.stderr || ''}`);
  }
  const combined = `${res.stdout || ''}\n${res.stderr || ''}`;
  const ymax = [];
  const satmax = [];
  for (const m of combined.matchAll(/lavfi\.signalstats\.YMAX=([0-9.]+)/g)) {
    ymax.push(Number(m[1]));
  }
  for (const m of combined.matchAll(/lavfi\.signalstats\.SATMAX=([0-9.]+)/g)) {
    satmax.push(Number(m[1]));
  }
  return {
    samples: ymax.length,
    median_ymax: Number(median(ymax).toFixed(1)),
    median_satmax: Number(median(satmax).toFixed(1)),
  };
}

/**
 * Semantic motion gate for Piton Studio m_explode_verify scenes:
 * verifies that the 3D CAD viewport actually undergoes substantial visual change
 * (parts pulling apart + orbiting) instead of holding on an unexploded/static assembly.
 */
function measureExplodeViewportMotion(mp4Path, receipt, scenes) {
  const hasExplodeScene = Array.isArray(scenes) && scenes.some((s) => s?.scene === 'm_explode_verify');
  const segs = Array.isArray(receipt?.retimed_segments) ? receipt.retimed_segments : [];
  if (!hasExplodeScene || segs.length === 0) return null;

  let cursor = 0;
  let exStart = -1;
  let exEnd = -1;
  for (const seg of segs) {
    const dur = Number(seg.target_dur_sec || 0);
    if (seg.scene === 'm_explode_verify') {
      exStart = cursor;
      exEnd = cursor + dur;
      break;
    }
    cursor += dur;
  }
  if (exStart < 0 || exEnd - exStart < 1.2) return null;

  const sampleFps = 5;
  const proxy = decodeVideoProxy(mp4Path, { sampleFps, width: 72, height: 128 });
  if (!proxy || proxy.count < 5) return null;

  const x0 = Math.floor(proxy.width * 0.12);
  const x1 = Math.floor(proxy.width * 0.88);
  const y0 = Math.floor(proxy.height * 0.22);
  const y1 = Math.floor(proxy.height * 0.56);

  const regionMad = (idxA, idxB) => {
    let sum = 0;
    let count = 0;
    const oA = idxA * proxy.frameBytes;
    const oB = idxB * proxy.frameBytes;
    for (let y = y0; y < y1; y++) {
      const row = y * proxy.width * 3;
      for (let x = x0; x < x1; x++) {
        const q = row + x * 3;
        sum +=
          Math.abs(proxy.buf[oA + q] - proxy.buf[oB + q]) +
          Math.abs(proxy.buf[oA + q + 1] - proxy.buf[oB + q + 1]) +
          Math.abs(proxy.buf[oA + q + 2] - proxy.buf[oB + q + 2]);
        count += 3;
      }
    }
    return count > 0 ? sum / count : 0;
  };

  const baseIdx = Math.max(0, Math.min(proxy.count - 1, Math.round((exStart + 0.15) * sampleFps)));
  let maxMad = 0;
  let peakSec = exStart + 0.15;
  for (let t = exStart + 0.8; t <= exEnd - 0.35; t += 0.2) {
    const idx = Math.max(0, Math.min(proxy.count - 1, Math.round(t * sampleFps)));
    const m = regionMad(baseIdx, idx);
    if (m > maxMad) {
      maxMad = m;
      peakSec = t;
    }
  }
  return {
    scene_start_sec: Number(exStart.toFixed(2)),
    scene_end_sec: Number(exEnd.toFixed(2)),
    max_viewport_mad: Number(maxMad.toFixed(2)),
    peak_at_sec: Number(peakSec.toFixed(2)),
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir) throw new Error('--dir is required');
  const ctx = loadCampaignContext({ product: args.product, specPath: args.spec });
  const { product, videoId, specPath, spec } = ctx;
  const files = resolveDemoFiles(args.dir);
  const outDir = resolveVideoOutDir(product, videoId);

  const receiptPath = path.join(outDir, 'qc-receipt.json');
  const finalMp4 = path.join(outDir, 'final.mp4');
  const coverPng = path.join(outDir, 'cover.png');
  const contactSheetPng = path.join(outDir, 'contact-sheet.png');

  const errors = [];
  for (const p of [files.demoPath, files.scenesPath, receiptPath, finalMp4, coverPng, contactSheetPng]) {
    if (!fs.existsSync(p)) {
      errors.push(`Missing required artifact: ${p}`);
    }
  }
  if (errors.length > 0) {
    throw new Error(errors.join('; '));
  }

  const receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
  const scenes = JSON.parse(fs.readFileSync(files.scenesPath, 'utf8'));

  // 1. Strict provenance binding against frozen candidate archive files
  const actualDemoSha = sha256File(files.demoPath);
  const actualScenesSha = sha256File(files.scenesPath);
  const actualSpecSha = sha256File(specPath);
  if (receipt.demo_sha256 !== actualDemoSha) {
    errors.push(`demo_sha256 mismatch (receipt=${receipt.demo_sha256} != candidate=${actualDemoSha})`);
  }
  if (receipt.scenes_sha256 !== actualScenesSha) {
    errors.push(`scenes_sha256 mismatch (receipt=${receipt.scenes_sha256} != candidate=${actualScenesSha})`);
  }
  if (receipt.spec_sha256 !== actualSpecSha) {
    errors.push(`spec_sha256 mismatch (receipt=${receipt.spec_sha256} != candidate=${actualSpecSha})`);
  }

  // 2. Output media SHA-256 verification
  const actualMp4Sha = sha256File(finalMp4);
  const actualCoverSha = sha256File(coverPng);
  const actualSheetSha = sha256File(contactSheetPng);
  if (receipt.final_mp4_sha256 !== actualMp4Sha) {
    errors.push(`final_mp4_sha256 mismatch (receipt=${receipt.final_mp4_sha256} != disk=${actualMp4Sha})`);
  }
  if (receipt.cover_png_sha256 !== actualCoverSha) {
    errors.push(`cover_png_sha256 mismatch`);
  }
  if (receipt.contact_sheet_sha256 !== actualSheetSha) {
    errors.push(`contact_sheet_sha256 mismatch`);
  }

  // 3. Independent ffprobe + blackdetect QC gates
  const qc = spec.qc_gates || {};
  const info = ffprobeInfo(finalMp4);
  const blackRatio = measureBlackRatio(finalMp4, info.duration_sec);

  if (qc.width && info.width !== qc.width) {
    errors.push(`width ${info.width} != expected ${qc.width}`);
  }
  if (qc.height && info.height !== qc.height) {
    errors.push(`height ${info.height} != expected ${qc.height}`);
  }
  if (qc.min_fps && info.fps < qc.min_fps) {
    errors.push(`fps ${info.fps} < min_fps ${qc.min_fps}`);
  }
  if (qc.min_duration_sec && info.duration_sec < qc.min_duration_sec) {
    errors.push(`duration ${info.duration_sec}s < min_duration_sec ${qc.min_duration_sec}s`);
  }
  if (qc.max_duration_sec && info.duration_sec > qc.max_duration_sec) {
    errors.push(`duration ${info.duration_sec}s > max_duration_sec ${qc.max_duration_sec}s`);
  }
  const maxBytes = (qc.max_file_size_mb || 30) * 1024 * 1024;
  if (info.size_bytes > maxBytes) {
    errors.push(`size ${info.size_bytes} bytes > max ${maxBytes}`);
  }
  const maxBlack = qc.max_black_frame_ratio ?? 0.02;
  if (blackRatio > maxBlack) {
    errors.push(`black_frame_ratio ${blackRatio} > max ${maxBlack}`);
  }

  // 4. Non-empty viewport visual signal gate (catches blank/unloaded 3D grid captures)
  const signal = measureViewportVisualSignal(finalMp4, info.duration_sec);
  const minYmax = qc.min_viewport_ymax ?? 140;
  const minSatmax = qc.min_viewport_satmax ?? 40;
  if (signal.samples > 0 && signal.median_ymax < minYmax && signal.median_satmax < minSatmax) {
    errors.push(
      `empty_viewport_detected: central viewport looks like a blank dark grid (median_ymax=${signal.median_ymax} < ${minYmax} and median_satmax=${signal.median_satmax} < ${minSatmax})`,
    );
  }

  // 5. Semantic explode visual motion gate (catches seated/unexploded Scene 5 regressions)
  const explodeMotion = measureExplodeViewportMotion(finalMp4, receipt, scenes);
  const minExplodeMad = qc.min_explode_viewport_mad ?? 6.0;
  if (explodeMotion && explodeMotion.max_viewport_mad < minExplodeMad) {
    errors.push(
      `explode_static_or_missing: m_explode_verify viewport visual delta ${explodeMotion.max_viewport_mad} < min ${minExplodeMad} (parts did not visibly pull apart)`,
    );
  }

  // 6. Automated Whisper TTS pronunciation verification gate (round-trip check on final.mp4)
  let pronunciationResult = null;
  const skipPronunciation = Boolean(args['skip-pronunciation']) || qc.skip_pronunciation_check === true;
  const hasVoText = Array.isArray(scenes) && scenes.some((s) => Boolean((s.vo_text || s.text || '').trim()));
  if (!skipPronunciation && hasVoText) {
    const whisperBin = resolveWhisperBin();
    if (whisperBin) {
      pronunciationResult = verifyPronunciation({
        mp4Path: finalMp4,
        scenes,
        model: qc.whisper_model || 'base.en',
        minMatchRatio: qc.min_pronunciation_match ?? 0.90,
        maxSuspectContentWords: qc.max_suspect_pronunciation_words ?? 1,
        whisperBin,
      });
      if (!pronunciationResult.verified) {
        errors.push(`pronunciation_check_failed: ${pronunciationResult.failure_reason || pronunciationResult.error}`);
      }
    } else {
      pronunciationResult = { verified: false, skipped: true, reason: 'whisper_binary_not_installed' };
    }
  }

  if (errors.length > 0) {
    console.error('verify-qc FAILED:\n- ' + errors.join('\n- '));
    process.exit(1);
  }

  process.stdout.write(
    JSON.stringify(
      {
        verified: true,
        product,
        video_id: videoId,
        width: info.width,
        height: info.height,
        fps: info.fps,
        duration_sec: info.duration_sec,
        size_bytes: info.size_bytes,
        black_frame_ratio: blackRatio,
        viewport_signal: signal,
        ...(explodeMotion ? { explode_motion: explodeMotion } : {}),
        ...(pronunciationResult ? { pronunciation: pronunciationResult } : {}),
        demo_sha256: actualDemoSha,
        final_mp4_sha256: actualMp4Sha,
      },
      null,
      2
    ) + '\n'
  );
}

main();
