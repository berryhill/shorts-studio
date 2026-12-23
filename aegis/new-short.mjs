#!/usr/bin/env node
/**
 * Start a brand-new Short from a single 1-line idea prompt!
 *
 * Creates campaigns/<product>/specs/<video_id>.spec.json containing the prompt
 * (which drives BOTH the opening animated Prompt Hook card AND Aegis's
 * author_driver LLM), commits it cleanly to an isolated branch via a temporary
 * git worktree, pushes it, and optionally kicks off the full 4-node Aegis
 * shorts-factory-v2 pipeline (--run).
 *
 * Example:
 *   node aegis/new-short.mjs \
 *     --product piton \
 *     --prompt "Build a reinforced concrete pier foundation with rebar X-Ray and zero clashes — in Chrome." \
 *     --video pier-xray \
 *     --run
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../engine/lib.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(SCRIPT_DIR, '..');

function usage() {
  console.log(`Usage: node aegis/new-short.mjs --product <piton|aegis|...> --prompt "<1-line idea>" [options]

Options:
  --product <id>           Target product folder under campaigns/ (required)
  --prompt <text>          1-line video idea / prompt (required; shown in opening Prompt Hook & fed to Aegis author_driver)
  --video <slug>           Optional video ID slug (default: auto-generated from prompt, e.g. idea-pier-foundation)
  --badge <text>           Optional opening Prompt Hook eyebrow badge (default: "<PRODUCT> · PROMPT → LIVE BUILD")
  --voice <name>           Kokoro TTS voice (default: am_michael)
  --min-sec <n>            Min duration QC bound in seconds (default: 18)
  --max-sec <n>            Max duration QC bound in seconds (default: 32)
  --branch <name>          Git branch to push spec to (default: idea/<product>-<video>)
  --lock-scenes-from <p>   Lock exact vo_text + caption per scene from a prior approved scenes.json
  --run                    Immediately run through live Aegis shorts-factory-v2 via aegis/bootstrap.mjs
  --github-identity <id>   Passed through to bootstrap.mjs (default: gh:silaswester)
  --no-push                Only write spec locally in current working tree (skip branch/push)
  --help                   Show this help`);
}

function slugifyPrompt(text) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 2 && !['the', 'and', 'for', 'with', 'show', 'build', 'create', 'make', 'this', 'that', 'from', 'into'].includes(w))
    .slice(0, 4);
  const core = words.join('-') || `short-${Math.floor(Date.now() / 1000)}`;
  return `idea-${core}`.slice(0, 40);
}

function runCmd(bin, argv, opts = {}) {
  const res = spawnSync(bin, argv, { encoding: 'utf8', stdio: opts.stdio || 'pipe', cwd: opts.cwd });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`${bin} ${argv.join(' ')} failed (${res.status}):\n${(res.stderr || res.stdout || '').trim()}`);
  }
  return (res.stdout || '').trim();
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args.h) {
    usage();
    return;
  }
  const product = String(args.product || '').trim();
  const prompt = String(args.prompt || '').trim();
  if (!product || !prompt) {
    usage();
    process.exit(1);
  }

  const productJsonPath = path.join(REPO_DIR, 'campaigns', product, 'product.json');
  if (!fs.existsSync(productJsonPath)) {
    throw new Error(`Unknown product "${product}": missing ${productJsonPath}`);
  }
  const productCfg = JSON.parse(fs.readFileSync(productJsonPath, 'utf8'));

  const videoId = String(args.video || slugifyPrompt(prompt))
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!videoId) throw new Error('Could not derive valid --video slug');

  const branch = String(args.branch || `idea/${product}-${videoId}`);
  const badge = String(args.badge || `${product.toUpperCase()}  ·  PROMPT → LIVE BUILD`);
  const minSec = Number(args['min-sec'] || 18);
  const maxSec = Number(args['max-sec'] || 36);

  const nativePrompt = productCfg.prompt_mode === 'native-app';
  let lockedScenes;
  if (args['lock-scenes-from']) {
    const srcScenes = JSON.parse(fs.readFileSync(String(args['lock-scenes-from']), 'utf8'));
    lockedScenes = {};
    for (const s of srcScenes) {
      if (!s?.scene) continue;
      lockedScenes[s.scene] = {
        ...(s.vo_text || s.text ? { vo_text: String(s.vo_text || s.text).trim() } : {}),
        ...(s.caption ? { caption: String(s.caption).trim() } : {}),
      };
    }
  }
  const spec = {
    schema_version: 'shorts.prompt-spec.v1',
    product,
    video_id: videoId,
    title: prompt.slice(0, 80),
    prompt,
    ...(lockedScenes ? { locked_scenes: lockedScenes } : {}),
    prompt_hook: nativePrompt
      ? {
          enabled: false,
          mode: 'native-app',
          text: prompt,
        }
      : {
          enabled: true,
          mode: 'synthetic-card',
          text: prompt,
          badge,
          duration_sec: 2.4,
        },
    execution_mode: 'fully_autonomous',
    vertical_mode: productCfg.vertical_mode || 'native-portrait-1080x1920',
    human_inputs: [],
    audio_plan: {
      tts_voice: String(args.voice || 'am_michael'),
      tts_speed: 1.2,
      vo_target_lufs: -14,
      music_bed: { base_gain_db: -25, outro_gain_db: -18 },
      sfx_gain_db: -16,
    },
    qc_gates: {
      width: 1080,
      height: 1920,
      min_fps: 30,
      min_duration_sec: minSec,
      max_duration_sec: maxSec,
      max_file_size_mb: 30,
      max_black_frame_ratio: 0.02,
      require_contact_sheet: true,
      require_non_empty_captions: true,
      human_review_required_before_post: true,
    },
  };

  const relSpecPath = path.join('campaigns', product, 'specs', `${videoId}.spec.json`);
  const specJson = JSON.stringify(spec, null, 2) + '\n';

  if (args['no-push']) {
    const absPath = path.join(REPO_DIR, relSpecPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, specJson);
    console.log(JSON.stringify({ product, video_id: videoId, spec_path: absPath, pushed: false }, null, 2));
    return;
  }

  // Commit & push spec cleanly on an isolated branch using a temporary git worktree (never dirty main!)
  const tmpWt = fs.mkdtempSync(path.join(os.tmpdir(), `shorts-idea-${videoId}-`));
  try {
    runCmd('git', ['-C', REPO_DIR, 'fetch', 'origin', 'main']);
    runCmd('git', ['-C', REPO_DIR, 'worktree', 'add', '-B', branch, tmpWt, 'origin/main']);
    const wtSpec = path.join(tmpWt, relSpecPath);
    fs.mkdirSync(path.dirname(wtSpec), { recursive: true });
    fs.writeFileSync(wtSpec, specJson);
    runCmd('git', ['-C', tmpWt, 'add', relSpecPath]);
    runCmd('git', ['-C', tmpWt, 'commit', '-m', `feat(idea): add prompt spec ${product}/${videoId}`]);
    runCmd('git', ['-C', tmpWt, 'push', '-f', 'origin', branch]);
  } finally {
    spawnSync('git', ['-C', REPO_DIR, 'worktree', 'remove', '--force', tmpWt], { stdio: 'ignore' });
    spawnSync('git', ['-C', REPO_DIR, 'worktree', 'prune'], { stdio: 'ignore' });
    fs.rmSync(tmpWt, { recursive: true, force: true });
  }

  console.error(`Pushed prompt spec ${relSpecPath} to branch "${branch}".`);

  if (args.run) {
    const bootScript = path.join(SCRIPT_DIR, 'bootstrap.mjs');
    const bootArgs = [
      bootScript,
      '--base-branch',
      branch,
      '--github-identity',
      String(args['github-identity'] || 'gh:silaswester'),
      '--run',
      `${product}:${videoId}`,
    ];
    if (args['allow-fallback']) bootArgs.push('--allow-fallback');
    if (args['submit-only']) bootArgs.push('--submit-only');
    const res = spawnSync(process.execPath, bootArgs, { stdio: 'inherit' });
    process.exit(res.status ?? 1);
  }

  console.log(
    JSON.stringify(
      {
        product,
        video_id: videoId,
        branch,
        spec_path: relSpecPath,
        next_command: `node aegis/bootstrap.mjs --base-branch ${branch} --github-identity gh:silaswester --run ${product}:${videoId}`,
      },
      null,
      2,
    ),
  );
}

try {
  main();
} catch (err) {
  console.error(`ERROR: ${err.message}`);
  process.exit(1);
}
