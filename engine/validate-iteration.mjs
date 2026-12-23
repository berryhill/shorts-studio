#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import {
  loadCampaignContext,
  parseArgs,
  readJson,
  resolveDemoFiles,
  resolveVideoOutDir,
  sha256File,
} from './lib.mjs';

function resolveTakeMp4(rawArchiveDir, product, takeRef) {
  if (!takeRef) return path.join(rawArchiveDir, 'video.mp4');
  const localTake = path.join(rawArchiveDir, 'takes', String(takeRef), 'video.mp4');
  if (fs.existsSync(localTake)) return localTake;
  if (String(takeRef).includes('/')) {
    const [otherVideo, takeName] = String(takeRef).split('/', 2);
    return path.join(resolveVideoOutDir(product, otherVideo), 'raw-capture', 'takes', takeName, 'video.mp4');
  }
  return path.join(resolveVideoOutDir(product, String(takeRef)), 'raw-capture', 'video.mp4');
}

function parseNumericTimeout(demoSrc, re) {
  const m = demoSrc.match(re);
  if (!m) return null;
  const n = Number(String(m[1]).replace(/_/g, ''));
  return Number.isFinite(n) ? n : null;
}

function stableField(val) {
  if (val === undefined) return null;
  return JSON.stringify(val);
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir) throw new Error('--dir is required');
  if (!args.iteration) throw new Error('--iteration is required');
  const requireDelta = Boolean(args['require-delta']);

  const ctx = loadCampaignContext({ product: args.product, specPath: args.spec });
  const { product, videoId } = ctx;
  const files = resolveDemoFiles(args.dir);
  const iter = readJson(args.iteration);

  const errors = [];
  if (iter.schema_version !== 'shorts.iteration.v1') {
    errors.push(`Unsupported iteration schema_version "${iter.schema_version}" (expected "shorts.iteration.v1")`);
  }
  const mode = iter.mode;
  if (!['reuse-raw', 'recapture'].includes(mode)) {
    errors.push(`Invalid iteration mode "${mode}" (expected "reuse-raw" or "recapture")`);
  }
  if (!String(iter.feedback || '').trim()) {
    errors.push('iteration.json feedback must be non-empty');
  }

  for (const [label, fp] of [
    ['demo.ts', files.demoPath],
    ['scenes.json', files.scenesPath],
  ]) {
    if (!fs.existsSync(fp)) {
      errors.push(`Missing required file: ${label} (${fp})`);
    }
  }
  if (errors.length > 0) {
    console.error('validate-iteration FAILED:\n- ' + errors.join('\n- '));
    process.exit(1);
  }

  const baseline = iter.locked_baseline || {};
  const demoSha = sha256File(files.demoPath);
  const scenesSha = sha256File(files.scenesPath);
  const voSha = fs.existsSync(files.voScriptPath) ? sha256File(files.voScriptPath) : null;
  const postSha = fs.existsSync(files.postCopyPath) ? sha256File(files.postCopyPath) : null;
  const demoSrc = fs.readFileSync(files.demoPath, 'utf8');
  const scenes = readJson(files.scenesPath);

  if (!Array.isArray(scenes) || scenes.length === 0) {
    errors.push('scenes.json must be a non-empty array');
  }

  // 1. Mode boundary: reuse-raw MUST NOT mutate demo.ts
  if (mode === 'reuse-raw' && baseline.demo_sha256 && demoSha !== baseline.demo_sha256) {
    errors.push(
      `reuse-raw iteration modified demo.ts (expected ${baseline.demo_sha256}, got ${demoSha}) — revert demo.ts or use mode=recapture`,
    );
  }

  // 2. Scene list parity: preserve all baseline canonical scene IDs in exact order
  const currentSceneIds = Array.isArray(scenes) ? scenes.map((s) => s?.scene) : [];
  if (Array.isArray(baseline.scene_ids) && baseline.scene_ids.length > 0) {
    if (JSON.stringify(currentSceneIds) !== JSON.stringify(baseline.scene_ids)) {
      errors.push(
        `Scene list drifted from baseline (expected ${JSON.stringify(baseline.scene_ids)}, got ${JSON.stringify(currentSceneIds)})`,
      );
    }
  }

  // 3. Untouched-scene no-regression lock when target_scenes is specified
  const targetScenes = Array.isArray(iter.target_scenes)
    ? new Set(iter.target_scenes.map((s) => String(s).trim()).filter(Boolean))
    : new Set();
  const baseScenesById = baseline.scenes_by_id || {};
  if (targetScenes.size > 0 && Array.isArray(scenes)) {
    for (const s of scenes) {
      const sid = s?.scene;
      if (!sid || targetScenes.has(sid)) continue;
      const ref = baseScenesById[sid];
      if (!ref) continue;
      const checkFields = [
        ['caption', s.caption ?? null, ref.caption ?? null],
        ['vo_text', (s.vo_text || s.text || '').trim(), (ref.vo_text || '').trim()],
        ['target_sec', s.target_sec ?? null, ref.target_sec ?? null],
        ['raw_window', s.raw_window ?? null, ref.raw_window ?? null],
        ['source_take', s.source_take ?? null, ref.source_take ?? null],
        ['camera_override', Boolean(s.camera_override), Boolean(ref.camera_override)],
      ];
      for (const [field, curVal, baseVal] of checkFields) {
        if (stableField(curVal) !== stableField(baseVal)) {
          errors.push(
            `Untouched scene "${sid}" regressed field "${field}" (baseline=${stableField(baseVal)}, got=${stableField(curVal)}); only target_scenes ${JSON.stringify([...targetScenes])} may be edited`,
          );
        }
      }
    }
  }

  // 4. Recapture safety non-regression lock (never drop explodeSteps guard, animations, or timeout floor)
  if (mode === 'recapture') {
    if (baseline.has_explode_guard && !demoSrc.includes('explodeSteps')) {
      errors.push('recapture iteration dropped the assembly.explodeSteps verification guard from demo.ts');
    }
    if (baseline.has_anim_flag && !/__pitonForceBuildAnimations|animate=1/.test(demoSrc)) {
      errors.push('recapture iteration dropped __pitonForceBuildAnimations / ?animate=1 from demo.ts');
    }
    const minTestMs = Number(baseline.min_test_timeout_ms || 0);
    if (minTestMs > 0) {
      const curTestMs = parseNumericTimeout(demoSrc, /test\.setTimeout\(\s*([0-9_]+)\s*\)/);
      if (curTestMs !== null && curTestMs < minTestMs) {
        errors.push(`recapture iteration shrank test.setTimeout (${curTestMs}ms < baseline ${minTestMs}ms)`);
      }
    }
    const minPollMs = Number(baseline.min_poll_timeout_ms || 0);
    if (minPollMs > 0) {
      const curPollMs = parseNumericTimeout(demoSrc, /pollStart\s*<\s*([0-9_]+)/);
      if (curPollMs !== null && curPollMs < minPollMs) {
        errors.push(`recapture iteration shrank AI poll timeout (${curPollMs}ms < baseline ${minPollMs}ms)`);
      }
    }
  }

  // 5. Verify any referenced source_take exists on disk
  const rawArchiveDir = path.join(resolveVideoOutDir(product, videoId), 'raw-capture');
  if (Array.isArray(scenes)) {
    for (const s of scenes) {
      if (!s?.source_take) continue;
      const takeMp4 = resolveTakeMp4(rawArchiveDir, product, s.source_take);
      if (!fs.existsSync(takeMp4)) {
        errors.push(`Scene "${s.scene}" references missing source_take "${s.source_take}" (${takeMp4})`);
      }
    }
  }

  // 6. Require at least one actual file delta relative to baseline when --require-delta is set
  const changedFiles = [];
  if (baseline.demo_sha256 && demoSha !== baseline.demo_sha256) changedFiles.push('demo.ts');
  if (baseline.scenes_sha256 && scenesSha !== baseline.scenes_sha256) changedFiles.push('scenes.json');
  if (baseline.vo_script_sha256 && voSha && voSha !== baseline.vo_script_sha256) changedFiles.push('vo-script.txt');
  if (baseline.post_copy_sha256 && postSha && postSha !== baseline.post_copy_sha256) changedFiles.push('post-copy.md');
  if (requireDelta && changedFiles.length === 0) {
    errors.push(
      'No iteration changes applied yet (demo.ts, scenes.json, vo-script.txt, and post-copy.md are identical to locked_baseline); apply the requested surgical feedback delta before passing',
    );
  }

  if (errors.length > 0) {
    console.error('validate-iteration FAILED:\n- ' + errors.join('\n- '));
    process.exit(1);
  }

  process.stdout.write(
    JSON.stringify(
      {
        valid: true,
        product,
        video_id: videoId,
        mode,
        iteration_round: iter.iteration_round || 2,
        target_scenes: [...targetScenes],
        changed_files: changedFiles,
        demo_preserved: !baseline.demo_sha256 || demoSha === baseline.demo_sha256,
      },
      null,
      2,
    ) + '\n',
  );
}

main();
