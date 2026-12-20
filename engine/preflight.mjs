#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import {
  loadCampaignContext,
  parseArgs,
  resolveOutDir,
  resolveToolsNodeModules,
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

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const allowFallback = Boolean(args['allow-fallback']);
  const ctx = loadCampaignContext({ product: args.product, specPath: args.spec });
  const { product, videoId, productConfig, spec } = ctx;

  // 1. Verify tooling binaries & @argo-video/cli availability
  const toolsNodeModules = resolveToolsNodeModules();
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
  execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });

  // 2. Verify live target reachability (browser-ui)
  const targetUrl = productConfig.health_url || productConfig.base_url;
  let httpStatus = null;
  if (productConfig.capture_mode !== 'terminal') {
    if (!targetUrl) {
      throw new Error(`campaigns/${product}/product.json missing base_url`);
    }
    const probe = await checkUrl(targetUrl);
    httpStatus = probe.status;
    if (httpStatus < 200 || httpStatus >= 400) {
      throw new Error(`Target ${targetUrl} returned HTTP ${httpStatus}`);
    }
  }

  // 3. Check hybrid human inputs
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
