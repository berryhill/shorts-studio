#!/usr/bin/env node
/**
 * Start a surgical refinement iteration (vN -> vN+1) on an existing Short via
 * Aegis Graph `shorts-iterate-v2`, recycling archived raw footage by default!
 *
 * Examples:
 *   # Fast ~15s post-production pass (VO / caption / camera / raw_window / source_take):
 *   node aegis/iterate-short.mjs \
 *     --product piton \
 *     --video my-short \
 *     --mode reuse-raw \
 *     --scenes m_build_assembly \
 *     --feedback "Change Scene 4 VO to 'Then we assemble both parts together and check for clashes.'" \
 *     --run
 *
 *   # Targeted re-shoot pass (only when raw footage itself needs a new take):
 *   node aegis/iterate-short.mjs \
 *     --product piton \
 *     --video my-short \
 *     --mode recapture \
 *     --scenes m_explode_verify \
 *     --feedback "Ensure 80mm axial explode distance and hold 400ms wide open." \
 *     --run
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, resolveVideoOutDir, sha256File } from '../engine/lib.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_DIR = path.resolve(SCRIPT_DIR, '..');

function usage() {
  console.log(`Usage: node aegis/iterate-short.mjs --product <piton|aegis> --video <slug> --feedback "<delta>" [options]

Options:
  --product <id>           Target product folder under campaigns/ (required)
  --video <slug>           Target video ID slug for this iteration (required)
  --from <source_slug>     Source video ID to seed baseline & raw-capture from (default: same as --video)
  --mode <mode>            reuse-raw (default, ~15s, locks demo.ts) | recapture (new versioned take)
  --feedback <text>        Exact surgical delta instruction (required)
  --scenes <s1,s2,...>     Comma-separated scene IDs allowed to change (all other scenes stay locked verbatim)
  --take <take-01>         Optional specific archived take to recycle in reuse-raw mode
  --round <n>              Optional iteration round integer (default: 2)
  --branch <name>          Git branch to push iteration baseline to (default: iter/<product>-<video>-r<round>)
  --run                    Immediately submit & run through live Aegis shorts-iterate-v2 via aegis/bootstrap.mjs
  --github-identity <id>   Passed through to bootstrap.mjs (default: gh:silaswester)
  --submit-only            Submit to Aegis Execution Queue without calling queue process
  --no-push                Only prepare files locally (skip git branch/push)
  --help                   Show this help`);
}

function runCmd(bin, argv, opts = {}) {
  const res = spawnSync(bin, argv, { encoding: 'utf8', stdio: opts.stdio || 'pipe', cwd: opts.cwd });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`${bin} ${argv.join(' ')} failed (${res.status}):\n${(res.stderr || res.stdout || '').trim()}`);
  }
  return (res.stdout || '').trim();
}

function parseNumericTimeout(demoSrc, re) {
  const m = demoSrc.match(re);
  if (!m) return null;
  const n = Number(String(m[1]).replace(/_/g, ''));
  return Number.isFinite(n) ? n : null;
}

function resolveBaselineFile(sourceOutDir, sourceCampaignDir, filename) {
  const fromOut = path.join(sourceOutDir, filename);
  if (fs.existsSync(fromOut)) return fromOut;
  const fromCampaign = path.join(sourceCampaignDir, filename);
  if (fs.existsSync(fromCampaign)) return fromCampaign;
  return null;
}

function loadBaselineSpec({ product, sourceVideo, targetVideo, targetScenes, scenes }) {
  const candidatePaths = [
    path.join(REPO_DIR, 'campaigns', product, 'specs', `${sourceVideo}.spec.json`),
    path.join(REPO_DIR, 'campaigns', product, 'specs', `${targetVideo}.spec.json`),
  ];
  let baseSpec = null;
  for (const p of candidatePaths) {
    if (fs.existsSync(p)) {
      baseSpec = JSON.parse(fs.readFileSync(p, 'utf8'));
      break;
    }
  }
  if (!baseSpec) {
    const productCfg = JSON.parse(fs.readFileSync(path.join(REPO_DIR, 'campaigns', product, 'product.json'), 'utf8'));
    const nativePrompt = productCfg.prompt_mode === 'native-app';
    baseSpec = {
      schema_version: 'shorts.prompt-spec.v1',
      product,
      video_id: targetVideo,
      title: `Iteration of ${sourceVideo}`,
      prompt: `Iterate ${sourceVideo} in ${productCfg.name || product}`,
      prompt_hook: nativePrompt ? { enabled: false, mode: 'native-app' } : { enabled: true, mode: 'synthetic-card' },
      execution_mode: 'fully_autonomous',
      vertical_mode: productCfg.vertical_mode || 'cinema-desktop-1080x1920',
      human_inputs: [],
      audio_plan: {
        tts_voice: 'am_michael',
        tts_speed: 1.2,
        vo_target_lufs: -14,
        music_bed: { base_gain_db: -25, outro_gain_db: -18 },
        sfx_gain_db: -16,
      },
      qc_gates: {
        width: 1080,
        height: 1920,
        min_fps: 30,
        min_duration_sec: 18,
        max_duration_sec: 36,
        max_file_size_mb: 30,
        max_black_frame_ratio: 0.02,
        require_contact_sheet: true,
        require_non_empty_captions: true,
        human_review_required_before_post: true,
      },
    };
  }

  const nextSpec = structuredClone(baseSpec);
  nextSpec.video_id = targetVideo;

  // Lock all UNTOUCHED scenes in spec.locked_scenes while unlocking targetScenes so
  // render.mjs applies surgical edits to targeted scenes without drifting untouched scenes!
  const targetSet = new Set(targetScenes);
  if (targetSet.size > 0 && Array.isArray(scenes)) {
    const locked = {};
    for (const s of scenes) {
      if (!s?.scene || targetSet.has(s.scene)) continue;
      locked[s.scene] = {
        ...(s.vo_text || s.text ? { vo_text: String(s.vo_text || s.text).trim() } : {}),
        ...(s.caption ? { caption: String(s.caption).trim() } : {}),
      };
    }
    nextSpec.locked_scenes = locked;
  } else {
    delete nextSpec.locked_scenes;
  }
  return nextSpec;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args.h) {
    usage();
    return;
  }

  const product = String(args.product || '').trim();
  const videoId = String(args.video || '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  const sourceVideo = String(args.from || videoId).trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  const mode = String(args.mode || 'reuse-raw').trim();
  const feedback = String(args.feedback || '').trim();
  const take = typeof args.take === 'string' && args.take.trim() ? args.take.trim() : null;
  const round = Math.max(2, Number(args.round || 2));
  const targetScenes = args.scenes
    ? String(args.scenes)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

  if (!product || !videoId || !feedback) {
    usage();
    process.exit(1);
  }
  if (!['reuse-raw', 'recapture'].includes(mode)) {
    throw new Error(`Invalid --mode "${mode}" (expected "reuse-raw" or "recapture")`);
  }

  const productJsonPath = path.join(REPO_DIR, 'campaigns', product, 'product.json');
  if (!fs.existsSync(productJsonPath)) {
    throw new Error(`Unknown product "${product}": missing ${productJsonPath}`);
  }

  const sourceOutDir = resolveVideoOutDir(product, sourceVideo);
  const sourceCampaignDir = path.join(REPO_DIR, 'campaigns', product, sourceVideo);
  const targetOutDir = resolveVideoOutDir(product, videoId);

  const demoSrcPath = resolveBaselineFile(sourceOutDir, sourceCampaignDir, 'demo.ts');
  const scenesSrcPath = resolveBaselineFile(sourceOutDir, sourceCampaignDir, 'scenes.json');
  const voSrcPath = resolveBaselineFile(sourceOutDir, sourceCampaignDir, 'vo-script.txt');
  const postSrcPath = resolveBaselineFile(sourceOutDir, sourceCampaignDir, 'post-copy.md');

  if (!demoSrcPath || !scenesSrcPath) {
    throw new Error(
      `Cannot seed iteration from ${product}/${sourceVideo}: missing baseline demo.ts or scenes.json in ${sourceOutDir} or ${sourceCampaignDir}`,
    );
  }

  // If cloning into a distinct video slug in reuse-raw mode, copy archived raw-capture cleanly
  // into targetOutDir/raw-capture so sourceOutDir is NEVER mutated!
  const sourceRawDir = path.join(sourceOutDir, 'raw-capture');
  const targetRawDir = path.join(targetOutDir, 'raw-capture');
  if (mode === 'reuse-raw') {
    if (sourceVideo !== videoId) {
      if (!fs.existsSync(path.join(sourceRawDir, 'video.mp4'))) {
        throw new Error(`--mode reuse-raw requires archived raw capture at ${path.join(sourceRawDir, 'video.mp4')}`);
      }
      if (!fs.existsSync(path.join(targetRawDir, 'video.mp4'))) {
        fs.mkdirSync(targetOutDir, { recursive: true });
        fs.cpSync(sourceRawDir, targetRawDir, { recursive: true });
        console.error(`Cloned archived raw-capture from ${sourceVideo} -> ${videoId} (source untouched).`);
      }
    } else if (!fs.existsSync(path.join(targetRawDir, 'video.mp4'))) {
      throw new Error(`--mode reuse-raw requires archived raw capture at ${path.join(targetRawDir, 'video.mp4')}`);
    }
  }

  const demoBytes = fs.readFileSync(demoSrcPath, 'utf8');
  const scenes = JSON.parse(fs.readFileSync(scenesSrcPath, 'utf8'));
  const voText = voSrcPath
    ? fs.readFileSync(voSrcPath, 'utf8')
    : scenes.map((s) => (s.vo_text || s.text || '').trim()).filter(Boolean).join('\n') + '\n';
  const postCopy = postSrcPath
    ? fs.readFileSync(postSrcPath, 'utf8')
    : `Built in Piton Studio.\n\nJoin the beta: https://pitonstudio.com\n`;

  const scenesById = {};
  for (const s of scenes) {
    if (!s?.scene) continue;
    scenesById[s.scene] = {
      caption: s.caption ?? null,
      vo_text: (s.vo_text || s.text || '').trim(),
      target_sec: s.target_sec ?? null,
      raw_window: s.raw_window ?? null,
      source_take: s.source_take ?? null,
      camera_override: Boolean(s.camera_override),
    };
  }

  const spec = loadBaselineSpec({ product, sourceVideo, targetVideo: videoId, targetScenes, scenes });

  // Stage files in temp dir first so locked_baseline hashes match exact committed bytes
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), `shorts-iter-seed-${videoId}-`));
  try {
    const seededDemo = path.join(stageDir, 'demo.ts');
    const seededScenes = path.join(stageDir, 'scenes.json');
    const seededVo = path.join(stageDir, 'vo-script.txt');
    const seededPost = path.join(stageDir, 'post-copy.md');
    fs.writeFileSync(seededDemo, demoBytes);
    fs.writeFileSync(seededScenes, JSON.stringify(scenes, null, 2) + '\n');
    fs.writeFileSync(seededVo, voText);
    fs.writeFileSync(seededPost, postCopy);

    const iterationManifest = {
      schema_version: 'shorts.iteration.v1',
      product,
      video_id: videoId,
      source_video_id: sourceVideo,
      iteration_round: round,
      mode,
      ...(take ? { take } : {}),
      feedback,
      target_scenes: targetScenes,
      locked_baseline: {
        demo_sha256: sha256File(seededDemo),
        scenes_sha256: sha256File(seededScenes),
        vo_script_sha256: sha256File(seededVo),
        post_copy_sha256: sha256File(seededPost),
        scene_ids: scenes.map((s) => s.scene),
        scenes_by_id: scenesById,
        has_explode_guard: demoBytes.includes('explodeSteps'),
        has_anim_flag: /__pitonForceBuildAnimations|animate=1/.test(demoBytes),
        min_test_timeout_ms: parseNumericTimeout(demoBytes, /test\.setTimeout\(\s*([0-9_]+)\s*\)/) || 0,
        min_poll_timeout_ms: parseNumericTimeout(demoBytes, /pollStart\s*<\s*([0-9_]+)/) || 0,
      },
    };

    const feedbackMd = [
      `# Iteration Round ${round}: ${product}/${videoId}`,
      '',
      `- **Mode:** \`${mode}\` (${mode === 'reuse-raw' ? 'recycles archived raw-capture; demo.ts is locked read-only' : 'shoots a new versioned take into raw-capture/takes/'})`,
      `- **Seeded From:** \`${sourceVideo}\``,
      `- **Allowed Target Scenes:** ${targetScenes.length > 0 ? targetScenes.map((s) => `\`${s}\``).join(', ') : '(any scene requested below)'}`,
      '',
      '## Requested Surgical Delta',
      feedback,
      '',
      '## Rules',
      '- Apply ONLY the minimal change requested above.',
      '- Preserve every untouched scene verbatim (checked by `engine/validate-iteration.mjs`).',
      '- Keep `vo-script.txt` synchronized with `scenes.json`.',
      '',
    ].join('\n');

    const branch = String(args.branch || `iter/${product}-${videoId}-r${round}`);
    const relSpecPath = path.join('campaigns', product, 'specs', `${videoId}.spec.json`);
    const relVdir = path.join('campaigns', product, videoId);

    const writeInto = (root) => {
      const specAbs = path.join(root, relSpecPath);
      const vdirAbs = path.join(root, relVdir);
      fs.mkdirSync(path.dirname(specAbs), { recursive: true });
      fs.mkdirSync(vdirAbs, { recursive: true });
      fs.writeFileSync(specAbs, JSON.stringify(spec, null, 2) + '\n');
      fs.copyFileSync(seededDemo, path.join(vdirAbs, 'demo.ts'));
      fs.copyFileSync(seededScenes, path.join(vdirAbs, 'scenes.json'));
      fs.copyFileSync(seededVo, path.join(vdirAbs, 'vo-script.txt'));
      fs.copyFileSync(seededPost, path.join(vdirAbs, 'post-copy.md'));
      fs.writeFileSync(path.join(vdirAbs, 'iteration.json'), JSON.stringify(iterationManifest, null, 2) + '\n');
      fs.writeFileSync(path.join(vdirAbs, 'feedback.md'), feedbackMd);
    };

    if (args['no-push']) {
      writeInto(REPO_DIR);
      console.log(
        JSON.stringify(
          {
            product,
            video_id: videoId,
            source_video_id: sourceVideo,
            mode,
            iteration_round: round,
            pushed: false,
            dir: path.join(REPO_DIR, relVdir),
            spec_path: path.join(REPO_DIR, relSpecPath),
          },
          null,
          2,
        ),
      );
      return;
    }

    // Commit & push baseline + iteration manifest cleanly on an isolated branch using a temporary git worktree
    const tmpWt = fs.mkdtempSync(path.join(os.tmpdir(), `shorts-iter-wt-${videoId}-`));
    try {
      runCmd('git', ['-C', REPO_DIR, 'fetch', 'origin', 'main']);
      runCmd('git', ['-C', REPO_DIR, 'worktree', 'add', '-B', branch, tmpWt, 'origin/main']);
      writeInto(tmpWt);
      runCmd('git', ['-C', tmpWt, 'add', relSpecPath, relVdir]);
      runCmd('git', ['-C', tmpWt, 'commit', '-m', `feat(iter): seed ${product}/${videoId} round ${round} (${mode})`]);
      runCmd('git', ['-C', tmpWt, 'push', '-f', 'origin', branch]);
    } finally {
      spawnSync('git', ['-C', REPO_DIR, 'worktree', 'remove', '--force', tmpWt], { stdio: 'ignore' });
      spawnSync('git', ['-C', REPO_DIR, 'worktree', 'prune'], { stdio: 'ignore' });
      fs.rmSync(tmpWt, { recursive: true, force: true });
    }

    console.error(`Pushed iteration baseline (${mode}) to branch "${branch}".`);

    if (args.run) {
      const bootScript = path.join(SCRIPT_DIR, 'bootstrap.mjs');
      const bootArgs = [
        bootScript,
        '--graph',
        'shorts-iterate-v2',
        '--mode',
        mode,
        '--base-branch',
        branch,
        '--github-identity',
        String(args['github-identity'] || 'gh:silaswester'),
        '--run',
        `${product}:${videoId}`,
      ];
      if (take) bootArgs.push('--take', take);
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
          source_video_id: sourceVideo,
          mode,
          iteration_round: round,
          branch,
          spec_path: relSpecPath,
          next_command: `node aegis/bootstrap.mjs --graph shorts-iterate-v2 --mode ${mode} --base-branch ${branch} --github-identity gh:silaswester --run ${product}:${videoId}`,
        },
        null,
        2,
      ),
    );
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(`ERROR: ${err.message}`);
  process.exit(1);
}
