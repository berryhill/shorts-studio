#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import {
  loadCampaignContext,
  parseArgs,
  readJson,
  resolveDemoFiles,
  resolveOutDir,
  resolveToolsNodeModules,
  resolveVideoOutDir,
} from './lib.mjs';

function checkUrl(targetUrl, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.request(
      parsed,
      {
        method: 'GET',
        timeout: timeoutMs,
        rejectUnauthorized: false,
      },
      (res) => {
        res.resume();
        resolve({ status: res.statusCode ?? 0 });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error(`Timeout reaching ${targetUrl}`));
    });
    req.on('error', reject);
    req.end();
  });
}

function resolveTakeDir(rawArchiveDir, product, takeRef) {
  if (!takeRef) return rawArchiveDir;
  const localTake = path.join(rawArchiveDir, 'takes', takeRef);
  if (fs.existsSync(path.join(localTake, 'video.mp4'))) return localTake;
  if (String(takeRef).includes('/')) {
    const [otherVideo, takeName] = String(takeRef).split('/', 2);
    return path.join(resolveVideoOutDir(product, otherVideo), 'raw-capture', 'takes', takeName);
  }
  return path.join(resolveVideoOutDir(product, String(takeRef)), 'raw-capture');
}

function listAvailableTakes(rawArchiveDir) {
  const takesRoot = path.join(rawArchiveDir, 'takes');
  if (!fs.existsSync(takesRoot)) return [];
  return fs
    .readdirSync(takesRoot)
    .filter((name) => fs.existsSync(path.join(takesRoot, name, 'video.mp4')))
    .sort();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const allowFallback = Boolean(args['allow-fallback']);
  const reuseRaw = Boolean(args['reuse-raw']);
  const takeArg = typeof args.take === 'string' && args.take.trim() ? args.take.trim() : null;
  const iterationArg = typeof args.iteration === 'string' && args.iteration.trim() ? args.iteration.trim() : null;
  const ctx = loadCampaignContext({ product: args.product, specPath: args.spec });
  const { product, videoId, productConfig, spec } = ctx;

  // 1. Verify tooling binaries & @argo-video/cli availability
  const toolsNodeModules = resolveToolsNodeModules();
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });

  // 2. Verify live target reachability (browser-ui) unless recycling archived raw footage (--reuse-raw)
  const targetUrl = productConfig.health_url || productConfig.base_url;
  let httpStatus = null;
  if (!reuseRaw && productConfig.capture_mode !== 'terminal') {
    if (!targetUrl) {
      throw new Error(`campaigns/${product}/product.json missing base_url`);
    }
    const probe = await checkUrl(targetUrl);
    httpStatus = probe.status;
    if (httpStatus < 200 || httpStatus >= 400) {
      throw new Error(`Target ${targetUrl} returned HTTP ${httpStatus}`);
    }
  }

  // 3. When recycling raw capture (--reuse-raw), verify archived master take(s) exist on disk
  const rawArchiveDir = path.join(resolveVideoOutDir(product, videoId), 'raw-capture');
  const availableTakes = listAvailableTakes(rawArchiveDir);
  let rawCapturePresent = fs.existsSync(path.join(rawArchiveDir, 'video.mp4'));
  const dirArg = typeof args.dir === 'string' && args.dir.trim() ? args.dir.trim() : path.join('campaigns', product, videoId);
  const demoFiles = resolveDemoFiles(dirArg);

  if (reuseRaw) {
    const defaultTakeDir = resolveTakeDir(rawArchiveDir, product, takeArg);
    const defaultMp4 = path.join(defaultTakeDir, 'video.mp4');
    if (!fs.existsSync(defaultMp4)) {
      throw new Error(
        `--reuse-raw requested for ${product}/${videoId}, but archived raw capture is missing: ${defaultMp4}`
      );
    }
    rawCapturePresent = true;
    if (fs.existsSync(demoFiles.scenesPath)) {
      const scenes = readJson(demoFiles.scenesPath);
      if (Array.isArray(scenes)) {
        for (const s of scenes) {
          if (!s?.source_take) continue;
          const sceneTakeMp4 = path.join(resolveTakeDir(rawArchiveDir, product, s.source_take), 'video.mp4');
          if (!fs.existsSync(sceneTakeMp4)) {
            throw new Error(
              `Scene "${s.scene}" references source_take "${s.source_take}", but file is missing: ${sceneTakeMp4}`
            );
          }
        }
      }
    }
  }

  // 4. Optional iteration baseline manifest verification (used by shorts-iterate-v2 audit_baseline)
  let iterationSummary = null;
  if (iterationArg) {
    const iter = readJson(iterationArg);
    if (iter.schema_version !== 'shorts.iteration.v1') {
      throw new Error(`Invalid iteration manifest schema_version in ${iterationArg}: ${iter.schema_version}`);
    }
    if (!['reuse-raw', 'recapture'].includes(iter.mode)) {
      throw new Error(`Invalid iteration mode "${iter.mode}" in ${iterationArg} (expected reuse-raw or recapture)`);
    }
    if (!String(iter.feedback || '').trim()) {
      throw new Error(`Iteration manifest ${iterationArg} requires non-empty feedback`);
    }
    for (const [label, fp] of [
      ['demo.ts', demoFiles.demoPath],
      ['scenes.json', demoFiles.scenesPath],
    ]) {
      if (!fs.existsSync(fp)) {
        throw new Error(`Iteration baseline missing ${label} at ${fp}`);
      }
    }
    iterationSummary = {
      source_video_id: iter.source_video_id || videoId,
      iteration_round: iter.iteration_round || 2,
      mode: iter.mode,
      target_scenes: iter.target_scenes || [],
      baseline_demo_sha256: iter.locked_baseline?.demo_sha256 || null,
    };
  }

  // 5. Check hybrid human inputs
  const productOutRoot = path.join(resolveOutDir(), product);
  const missingRequired = [];
  const presentOptional = [];
  for (const inp of spec.human_inputs || []) {
    const candidate = path.join(productOutRoot, inp.path);
    const exists = fs.existsSync(candidate);
    if (inp.required && !exists) {
      missingRequired.push(inp.path);
    } else if (!inp.required && exists) {
      presentOptional.push(inp.path);
    }
  }
  if (missingRequired.length > 0 && !allowFallback) {
    throw new Error(
      `Missing required human inputs for ${product}/${videoId}: ${missingRequired.join(', ')} (pass --allow-fallback for dry-run)`
    );
  }

  const receipt = {
    ok: true,
    product,
    video_id: videoId,
    execution_mode: spec.execution_mode || 'fully_autonomous',
    capture_mode: productConfig.capture_mode || 'browser-ui',
    reuse_raw: reuseRaw,
    active_take: takeArg || (availableTakes.length > 0 ? availableTakes[availableTakes.length - 1] : null),
    available_takes: availableTakes,
    raw_capture_present: rawCapturePresent,
    iteration: iterationSummary,
    target_url: targetUrl || null,
    http_status: httpStatus,
    tools_ready: Boolean(toolsNodeModules),
    fallback_used: missingRequired.length > 0 && allowFallback,
    missing_required_inputs: missingRequired,
    present_optional_inputs: presentOptional,
  };
  process.stdout.write(JSON.stringify(receipt, null, 2) + '\n');
}

main().catch((err) => {
  console.error(`preflight FAILED: ${err.message}`);
  process.exit(1);
});
