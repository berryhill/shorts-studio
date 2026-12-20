#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  loadCampaignContext,
  parseArgs,
  resolveDemoFiles,
  resolveToolsNodeModules,
} from './lib.mjs';

const UNIVERSAL_FORBIDDEN_PATTERNS = [
  { name: 'private_key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'github_pat', re: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  { name: 'openai_key', re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: 'host_home_path', re: /(?:\/home\/[a-z0-9_.-]+|\/Users\/[A-Za-z0-9_.-]+)/ },
];

function wordCount(str) {
  return String(str || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dir) throw new Error('--dir is required');
  const ctx = loadCampaignContext({ product: args.product, specPath: args.spec });
  const { product, videoId, productConfig, guardrails, spec } = ctx;
  const files = resolveDemoFiles(args.dir);

  const errors = [];
  for (const [label, filePath] of [
    ['demo.ts', files.demoPath],
    ['scenes.json', files.scenesPath],
  ]) {
    if (!fs.existsSync(filePath)) {
      errors.push(`Missing required file: ${label} (${filePath})`);
    }
  }
  if (errors.length > 0) {
    throw new Error(errors.join('; '));
  }

  const demoSrc = fs.readFileSync(files.demoPath, 'utf8');
  const scenesRaw = fs.readFileSync(files.scenesPath, 'utf8');
  let scenes;
  try {
    scenes = JSON.parse(scenesRaw);
  } catch (e) {
    throw new Error(`Invalid scenes.json: ${e.message}`);
  }
  if (!Array.isArray(scenes) || scenes.length === 0) {
    throw new Error('scenes.json must be a non-empty array');
  }

  // 1. Scene mark parity & caption word count checks
  const maxCaptionWords = guardrails.max_caption_words ?? 6;
  let observedMaxWords = 0;
  let captionCount = 0;
  for (const entry of scenes) {
    if (!entry.scene || typeof entry.scene !== 'string') {
      errors.push('Every scenes.json entry requires a string "scene" name');
      continue;
    }
    const markPattern = new RegExp(`narration\\.mark\\(\\s*['"\`]${entry.scene.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]\\s*\\)`);
    if (!markPattern.test(demoSrc)) {
      errors.push(`demo.ts missing narration.mark('${entry.scene}')`);
    }
    const overlayText = entry.overlay?.text || entry.overlay?.title || '';
    if (overlayText) {
      captionCount++;
      const wc = wordCount(overlayText);
      if (wc > observedMaxWords) observedMaxWords = wc;
      if (wc > maxCaptionWords) {
        errors.push(`Scene "${entry.scene}" overlay exceeds ${maxCaptionWords}-word cap (${wc} words): "${overlayText}"`);
      }
    }
  }
  if (spec.qc_gates?.require_non_empty_captions && captionCount === 0) {
    errors.push('qc_gates.require_non_empty_captions is true, but scenes.json has zero overlay captions');
  }
  if (!demoSrc.includes('narration.startRecording(')) {
    errors.push('demo.ts must call narration.startRecording(page)');
  }

  // 2. Guardrails forbidden terms + universal secret/PII/host-path scan across authored files
  const scanTargets = [
    ['demo.ts', demoSrc],
    ['scenes.json', scenesRaw],
  ];
  if (fs.existsSync(files.postCopyPath)) {
    scanTargets.push(['post-copy.md', fs.readFileSync(files.postCopyPath, 'utf8')]);
  }
  if (fs.existsSync(files.voScriptPath)) {
    scanTargets.push(['vo-script.txt', fs.readFileSync(files.voScriptPath, 'utf8')]);
  }
  for (const [label, content] of scanTargets) {
    for (const check of UNIVERSAL_FORBIDDEN_PATTERNS) {
      if (check.re.test(content)) {
        errors.push(`${label} matched forbidden pattern "${check.name}"`);
      }
    }
    for (const term of guardrails.forbidden_terms || []) {
      const re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
      if (re.test(content)) {
        errors.push(`${label} contains forbidden guardrail term "${term}"`);
      }
    }
  }

  // 3. Run @argo-video/cli `argo validate` in a clean temp staging workspace
  const toolsNodeModules = resolveToolsNodeModules();
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shorts-validate-'));
  try {
    fs.symlinkSync(toolsNodeModules, path.join(stageDir, 'node_modules'));
    fs.mkdirSync(path.join(stageDir, 'demos'), { recursive: true });
    fs.copyFileSync(files.demoPath, path.join(stageDir, 'demos', `${videoId}.demo.ts`));
    fs.copyFileSync(files.scenesPath, path.join(stageDir, 'demos', `${videoId}.scenes.json`));
    fs.writeFileSync(
      path.join(stageDir, 'argo.config.mjs'),
      `export default { baseURL: ${JSON.stringify(productConfig.base_url || 'http://127.0.0.1:8080')}, demosDir: 'demos', outputDir: 'videos' };\n`
    );
    const argoBin = path.join(toolsNodeModules, '@argo-video', 'cli', 'bin', 'argo.js');
    execFileSync(process.execPath, [argoBin, 'validate', videoId], {
      cwd: stageDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
  } catch (e) {
    errors.push(`argo validate failed: ${(e.stderr || e.stdout || e.message).toString().trim()}`);
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }

  if (errors.length > 0) {
    console.error('validate-demo FAILED:\n- ' + errors.join('\n- '));
    process.exit(1);
  }

  process.stdout.write(
    JSON.stringify(
      {
        valid: true,
        product,
        video_id: videoId,
        scenes_count: scenes.length,
        caption_count: captionCount,
        caption_max_words: observedMaxWords,
        guardrails_checked: (guardrails.forbidden_terms || []).length,
      },
      null,
      2
    ) + '\n'
  );
}

main();
