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
  { name: 'private_key', re: new RegExp('-----BEGIN [A-Z ]*PRIVATE ' + 'KEY-----') },
  { name: 'github_pat', re: /\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/ },
  { name: 'openai_key', re: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: 'host_home_path', re: /(?:\/home\/[a-z0-9_.-]+|\/Users\/[A-Za-z0-9_.-]+)/ },
];

const PITON_ACTION_REQUIREMENTS = {
  motion_ramp: { token: 'driveMotion', label: 'live kinematics (pitonBridge.driveMotion)' },
  explode_ramp: { token: 'setExplodedView', label: 'exploded view (pitonBridge.setExplodedView)' },
  section_sweep: { token: 'setSectionView', label: 'multi-color section slice (pitonBridge.setSectionView)' },
  style_and_orbit: { token: 'setViewportStyle', label: 'PBR viewport style (pitonBridge.setViewportStyle)' },
};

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

  // 1. Scene mark parity, caption word cap, and punchy VO word cap checks
  const maxCaptionWords = guardrails.max_caption_words ?? 6;
  const maxVoWords = guardrails.max_vo_words_per_scene ?? 0;
  let observedMaxWords = 0;
  let captionCount = 0;
  const sceneIds = new Set();
  for (let idx = 0; idx < scenes.length; idx++) {
    const entry = scenes[idx];
    const isLastScene = idx === scenes.length - 1;
    if (!entry.scene || typeof entry.scene !== 'string') {
      errors.push('Every scenes.json entry requires a string "scene" name');
      continue;
    }
    sceneIds.add(entry.scene);
    const markPattern = new RegExp(
      `narration\\.mark\\(\\s*['"\`]${entry.scene.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}['"\`]\\s*\\)`,
    );
    if (!markPattern.test(demoSrc)) {
      errors.push(`demo.ts missing narration.mark('${entry.scene}')`);
    }
    const captionText = entry.caption || entry.overlay?.text || entry.overlay?.title || '';
    if (captionText) {
      captionCount++;
      const wc = wordCount(captionText);
      if (wc > observedMaxWords) observedMaxWords = wc;
      if (wc > maxCaptionWords) {
        errors.push(`Scene "${entry.scene}" caption exceeds ${maxCaptionWords}-word cap (${wc} words): "${captionText}"`);
      }
    }
    const voText = (entry.vo_text || entry.text || '').trim();
    const sceneMaxVoWords = isLastScene && maxVoWords > 0 ? Math.max(maxVoWords, 15) : maxVoWords;
    if (sceneMaxVoWords > 0 && voText) {
      const vwc = wordCount(voText);
      if (vwc > sceneMaxVoWords) {
        errors.push(
          `Scene "${entry.scene}" vo_text is too wordy (${vwc} words > max ${sceneMaxVoWords}); keep it punchy and show-don't-tell: "${voText}"`,
        );
      }
    }
  }
  if (spec.qc_gates?.require_non_empty_captions && captionCount === 0) {
    errors.push('qc_gates.require_non_empty_captions is true, but scenes.json has zero captions');
  }
  if (!demoSrc.includes('narration.startRecording(')) {
    errors.push('demo.ts must call narration.startRecording(page)');
  }

  // 1b. Anti-ship-rocking camera check: prevent seasick zoom in-out-in-out oscillation
  const zoomTrack = [];
  for (const entry of scenes) {
    if (!Array.isArray(entry.camera)) continue;
    for (const kf of entry.camera) {
      if (Number.isFinite(Number(kf?.zoom))) {
        zoomTrack.push(Number(kf.zoom));
      }
    }
  }
  if (zoomTrack.length >= 4) {
    let dir = 0;
    let anchor = zoomTrack[0];
    let reversals = 0;
    for (let i = 1; i < zoomTrack.length; i++) {
      const z = zoomTrack[i];
      const delta = z - anchor;
      if (Math.abs(delta) < 0.12) continue;
      const nextDir = delta > 0 ? 1 : -1;
      if (dir !== 0 && nextDir !== dir) {
        reversals++;
      }
      dir = nextDir;
      anchor = z;
    }
    if (reversals > 2) {
      errors.push(
        `scenes.json camera zoom oscillates too much (${reversals} zoom direction reversals > max 2 — causes seasick rocking); hold steady on each framing and use at most 2 purposeful camera moves`,
      );
    }
  }

  // 2. Spec-step fidelity checks (prevent placeholder demos from passing validation)
  for (const step of spec.capture_plan?.steps || []) {
    if (step.marker_start && !sceneIds.has(step.marker_start)) {
      errors.push(`scenes.json missing required spec marker "${step.marker_start}" (step "${step.id}")`);
    }
    const req = PITON_ACTION_REQUIREMENTS[step.action];
    if (req && !demoSrc.includes(req.token)) {
      errors.push(`demo.ts missing required spec action "${step.action}": expected ${req.label}`);
    }
  }
  if (spec.audio_plan?.vo_script && !scenes.some((s) => Boolean((s.vo_text || s.text || '').trim()))) {
    errors.push('spec.audio_plan.vo_script is defined, but scenes.json has zero vo_text/text narration entries');
  }

  // 2b. Piton-specific anti-empty-viewport & bridge-API contract checks
  if (product === 'piton') {
    if (/\brebar_xray\b/.test(demoSrc)) {
      errors.push('demo.ts uses invalid preset "rebar_xray" (underscore); Piton requires hyphenated "rebar-xray"');
    }
    if (/Object\.keys\s*\(/.test(demoSrc) && demoSrc.includes('inspectAssembly')) {
      errors.push(
        'demo.ts must NOT use Object.keys() on pitonBridge.inspectAssembly() (error envelopes also have keys); check res?.ok && (res.data?.assembly?.occurrences?.length || res.data?.occurrences?.length || 0) >= 4',
      );
    }
    if (demoSrc.includes('pitonBridge') && !/(?:\\\/|\/)documents(?:\\\/|\/)/.test(demoSrc)) {
      errors.push(
        'demo.ts must navigate into a Piton document (/projects/.../documents/...) and await page.waitForURL(/\\/projects\\/.*\\/documents\\//) so it never records an empty project page',
      );
    }
    if (demoSrc.includes('inspectAssembly') && !/\.ok\b/.test(demoSrc)) {
      errors.push('demo.ts must verify res?.ok on pitonBridge responses before starting capture');
    }
    if (
      demoSrc.includes('inspectAssembly') &&
      demoSrc.includes('occurrences') &&
      (!/\.data\??\.assembly\??\.occurrences/.test(demoSrc) ||
        /(?:^|[^a-zA-Z0-9_.])(?:res|asm|info|assembly)\??\.assembly\??\.occurrences/.test(demoSrc))
    ) {
      errors.push(
        'demo.ts must read pitonBridge.inspectAssembly() occurrences via res?.data?.assembly?.occurrences (never omit .data — res?.assembly?.occurrences is always undefined)',
      );
    }
    const wantsNativeAiPrompt =
      Boolean(spec.prompt) &&
      (spec.prompt_hook?.mode === 'native-app' ||
        spec.prompt_hook?.enabled === false ||
        (productConfig.prompt_mode === 'native-app' && spec.prompt_hook?.enabled !== true));
    if (wantsNativeAiPrompt && !demoSrc.includes('Message Piton')) {
      errors.push(
        'demo.ts must type the prompt into the real Piton AI chat composer (textarea[placeholder*="Message Piton"]) and click Send — do not skip the real Piton AI panel',
      );
    }
    if (wantsNativeAiPrompt && !/(?:pressSequentially|\.type\()/.test(demoSrc)) {
      errors.push(
        'demo.ts must type the prompt character-by-character using pressSequentially() or .type() so viewers see live typing (never use .fill() on the Piton AI composer)',
      );
    }
    if (wantsNativeAiPrompt && !/__pitonForceBuildAnimations|animate=1/.test(demoSrc)) {
      errors.push(
        'demo.ts must enable Piton Studio native build animations via page.addInitScript(() => { (window as any).__pitonForceBuildAnimations = true; }) and ?animate=1 so sketch-trace, boss extrude sweep, and assembly fly-in animations play live',
      );
    }
    if (wantsNativeAiPrompt) {
      const preRec = demoSrc.split('narration.startRecording')[0] || '';
      if (/name:\s*\/Tree\/i/.test(preRec) && /\.click\(\)/.test(preRec.slice(preRec.search(/name:\s*\/Tree\/i/)))) {
        errors.push(
          'demo.ts must NOT collapse the left Tree (Parts/Assemblies files) sidebar before recording — keep it open so viewers see PRT/ASM files appear live',
        );
      }
      // Enforce alternating showcase of BOTH Piton AI agent (Scene 1 close-up + Part 2) AND unclipped Left Tree (Part 1 + Assembly)
      for (const entry of scenes) {
        const sid = String(entry.scene || '');
        const cams = Array.isArray(entry.camera) ? entry.camera : [];
        if (/^m_ai_prompt$/i.test(sid)) {
          const first = cams[0];
          const z = Number(first?.zoom ?? 1.0);
          const cx = Number(first?.cx ?? 0.5);
          if (!first || z < 1.65 || cx < 0.74) {
            errors.push(
              `Prompt scene "m_ai_prompt" must start zoomed into the Piton AI agent on the right (got zoom=${z}, cx=${cx}). Use [{ "t": 0.0, "zoom": 1.85, "cx": 0.82, "cy": 0.64 }, { "t": 0.78, "zoom": 1.85, "cx": 0.82, "cy": 0.64 }, { "t": 1.0, "zoom": 1.34, "cx": 0.34, "cy": 0.50 }]`,
            );
          }
          continue;
        }
        if (/^m_build_part2$/i.test(sid)) {
          if (cams.length === 0) {
            errors.push(
              'Build scene "m_build_part2" must declare camera keyframes framing the 3D viewport + right Piton AI agent: [{ "t": 0.0, "zoom": 1.35, "cx": 0.66, "cy": 0.50 }, { "t": 1.0, "zoom": 1.36, "cx": 0.66, "cy": 0.50 }]',
            );
            continue;
          }
          for (const kf of cams) {
            const z = Number(kf?.zoom ?? 1.0);
            const cx = Number(kf?.cx ?? 0.5);
            const rightEdge = cx + 1 / (2 * Math.max(1.0, z));
            if (rightEdge < 0.98 || z > 1.4) {
              errors.push(
                `Build scene "m_build_part2" camera (zoom=${z}, cx=${cx}, rightEdge=${rightEdge.toFixed(3)}) must frame the center 3D viewport + right Piton AI agent side-by-side! Set cx to 0.66 and zoom to 1.35..1.36, e.g. [{ "t": 0.0, "zoom": 1.35, "cx": 0.66, "cy": 0.50 }, { "t": 1.0, "zoom": 1.36, "cx": 0.66, "cy": 0.50 }]`,
              );
              break;
            }
          }
          continue;
        }
        if (!/^m_build_/i.test(sid)) continue;
        if (cams.length === 0) {
          errors.push(`Build scene "${sid}" must declare explicit camera keyframes framing the left Files/Parts/Assemblies sidebar (zoom: 1.34..1.36, cx: 0.34)`);
          continue;
        }
        for (const kf of cams) {
          const z = Number(kf?.zoom ?? 1.0);
          const cx = Number(kf?.cx ?? 0.5);
          const leftEdge = cx - 1 / (2 * Math.max(1.0, z));
          if (leftEdge > 0.02 || z > 1.4) {
            errors.push(
              `Build scene "${sid}" camera (zoom=${z}, cx=${cx}, leftEdge=${leftEdge.toFixed(3)}) clips the left Files/Parts/Assemblies sidebar! Fix by setting cx to 0.34 (NOT 0.48) and zoom to 1.34..1.36, e.g. [{ "t": 0.0, "zoom": 1.34, "cx": 0.34, "cy": 0.50 }, { "t": 1.0, "zoom": 1.36, "cx": 0.34, "cy": 0.50 }]`,
            );
            break;
          }
        }
      }
    }
    const mentionsExplode = scenes.some((s) =>
      /\bexplod/i.test(`${s.caption || ''} ${s.vo_text || ''} ${s.text || ''}`),
    );
    if (mentionsExplode && !demoSrc.includes('setExplodedView')) {
      errors.push('scenes.json mentions exploded view, but demo.ts never calls pitonBridge.setExplodedView(...)');
    }
    if (wantsNativeAiPrompt) {
      const lastScene = scenes[scenes.length - 1] || {};
      const lastVo = String(lastScene.vo_text || lastScene.text || '');
      const lastCaption = String(lastScene.caption || '');
      if (
        !/piton studio/i.test(lastVo) ||
        !/january\s+2027/i.test(lastVo) ||
        !/pitonstudio\.com/i.test(lastVo) ||
        !/join the beta/i.test(`${lastCaption} ${lastVo}`)
      ) {
        errors.push(
          'Final scene must include "Join the beta: pitonstudio.com" and the required brand outro: "Welcome to Piton Studio, to be open-sourced January 2027. Join the beta at pitonstudio.com."',
        );
      }
      for (const entry of scenes) {
        const spoken = `${entry.caption || ''} ${entry.vo_text || ''} ${entry.text || ''}`;
        if (/\bb-?rep\b|\bocct\b|\bse\(3\)\b/i.test(spoken)) {
          errors.push(
            `Scene "${entry.scene}" uses heavy CAD jargon (B-rep/OCCT/SE(3)) in spoken VO/captions; use plain everyday language ("we make the parts, then we assemble them")`,
          );
        }
      }
      if (fs.existsSync(files.postCopyPath)) {
        const postCopy = fs.readFileSync(files.postCopyPath, 'utf8');
        if (!/pitonstudio\.com/i.test(postCopy)) {
          errors.push('post-copy.md must link to pitonstudio.com');
        }
      }
    }
  }

  // 3. Guardrails forbidden terms + universal secret/PII/host-path scan across authored files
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

  // 4. Run @argo-video/cli `argo validate` in a clean temp staging workspace
  const toolsNodeModules = resolveToolsNodeModules();
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shorts-validate-'));
  try {
    fs.symlinkSync(toolsNodeModules, path.join(stageDir, 'node_modules'));
    fs.mkdirSync(path.join(stageDir, 'demos'), { recursive: true });
    fs.copyFileSync(files.demoPath, path.join(stageDir, 'demos', `${videoId}.demo.ts`));
    const argoScenes = scenes.map((s) => {
      const clean = { scene: s.scene };
      if (s.overlay) clean.overlay = s.overlay;
      return clean;
    });
    fs.writeFileSync(path.join(stageDir, 'demos', `${videoId}.scenes.json`), JSON.stringify(argoScenes, null, 2));
    fs.writeFileSync(
      path.join(stageDir, 'argo.config.mjs'),
      `export default { baseURL: ${JSON.stringify(productConfig.base_url || 'http://127.0.0.1:8080')}, demosDir: 'demos', outputDir: 'videos' };\n`,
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
      2,
    ) + '\n',
  );
}

main();
