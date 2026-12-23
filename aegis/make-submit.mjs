#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from '../engine/lib.mjs';

const SCRIPT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const AUTHORED_FILES = ['demo.ts', 'scenes.json', 'post-copy.md', 'vo-script.txt'];

export function buildSubmitPayload({
  product,
  video,
  run = 'run1',
  allowFallback = false,
  agentId = 'aegis',
  githubIdentity = 'gh:silaswester',
  repository = 'berryhill/shorts-studio',
  baseBranch = 'main',
  graphId = 'shorts-factory-v2',
  graphRevision = 1,
  graphDigest = 'sha256:' + '0'.repeat(64),
}) {
  if (!product || !video) {
    throw new Error('product and video are required');
  }
  const specPath = `campaigns/${product}/specs/${video}.spec.json`;
  const productConfigPath = `campaigns/${product}/product.json`;
  const guardrailsPath = `campaigns/${product}/guardrails.json`;
  if (!fs.existsSync(path.join(SCRIPT_REPO_ROOT, productConfigPath))) {
    throw new Error(`Missing product config: ${productConfigPath}`);
  }
  if (!fs.existsSync(path.join(SCRIPT_REPO_ROOT, guardrailsPath))) {
    throw new Error(`Missing guardrails config: ${guardrailsPath}`);
  }
  const vdir = `campaigns/${product}/${video}/`;

  const preflightCmd = ['node', 'engine/preflight.mjs', '--product', product, '--spec', specPath];
  const validateCmd = ['node', 'engine/validate-demo.mjs', '--product', product, '--spec', specPath, '--dir', vdir];
  const renderCmd = ['node', 'engine/render.mjs', '--product', product, '--spec', specPath, '--dir', vdir];
  const verifyCmd = ['node', 'engine/verify-qc.mjs', '--product', product, '--spec', specPath, '--dir', vdir];
  if (allowFallback) {
    preflightCmd.push('--allow-fallback');
    renderCmd.push('--allow-fallback');
  }

  // Include any already-authored campaign files in context_files so check-first
  // editorial review and verification always inspect the full authoritative script/captions/copy.
  const contextFiles = [productConfigPath, guardrailsPath, specPath];
  const guideRel = `campaigns/${product}/authoring-guide.md`;
  if (fs.existsSync(path.join(SCRIPT_REPO_ROOT, guideRel))) {
    contextFiles.push(guideRel);
  }
  for (const name of AUTHORED_FILES) {
    const rel = `${vdir}${name}`;
    if (fs.existsSync(path.join(SCRIPT_REPO_ROOT, rel))) {
      contextFiles.push(rel);
    }
  }

  const slug = `${product}-${video}-${run}`.replace(/[^a-zA-Z0-9_-]/g, '-');
  const payload = {
    graph: {
      schema_version: 'aegis.reference.revision.v1',
      id: graphId,
      revision: Number(graphRevision),
      digest: graphDigest,
    },
    submission_id: `sub-shorts-${slug}`,
    idempotency_key: `idem-shorts-${slug}`,
    snapshot_id: `snap-shorts-${slug}`,
    queue_item_id: `q-shorts-${slug}`,
    graph_run_id: `run-shorts-${slug}`,
    transition_id: `tr-shorts-${slug}`,
    rejection_id: `rej-shorts-${slug}`,
    max_attempts: 1,
    inputs: [
      { port_id: 'author_check_commands', type: 'array', value: [validateCmd] },
      { port_id: 'base_branch', type: 'string', value: baseBranch },
      { port_id: 'capture_render_commands', type: 'array', value: [renderCmd, verifyCmd] },
      { port_id: 'context_files', type: 'array', value: contextFiles },
      { port_id: 'github_identity', type: 'string', value: githubIdentity },
      { port_id: 'preflight_check_commands', type: 'array', value: [preflightCmd] },
      { port_id: 'repository', type: 'string', value: repository },
      { port_id: 'spec_file', type: 'string', value: specPath },
      { port_id: 'verify_qc_commands', type: 'array', value: [verifyCmd] },
      { port_id: 'writable_prefixes', type: 'array', value: [vdir] },
    ],
  };
  if (agentId) {
    payload.agent_id = agentId;
  }
  return payload;
}

export function buildIterateSubmitPayload({
  product,
  video,
  mode = 'reuse-raw',
  take = null,
  run = 'iter1',
  allowFallback = false,
  agentId = 'aegis',
  githubIdentity = 'gh:silaswester',
  repository = 'berryhill/shorts-studio',
  baseBranch = 'main',
  graphId = 'shorts-iterate-v2',
  graphRevision = 1,
  graphDigest = 'sha256:' + '0'.repeat(64),
}) {
  if (!product || !video) {
    throw new Error('product and video are required');
  }
  if (!['reuse-raw', 'recapture'].includes(mode)) {
    throw new Error(`Invalid iteration mode "${mode}" (expected "reuse-raw" or "recapture")`);
  }
  const specPath = `campaigns/${product}/specs/${video}.spec.json`;
  const productConfigPath = `campaigns/${product}/product.json`;
  const guardrailsPath = `campaigns/${product}/guardrails.json`;
  if (!fs.existsSync(path.join(SCRIPT_REPO_ROOT, productConfigPath))) {
    throw new Error(`Missing product config: ${productConfigPath}`);
  }
  if (!fs.existsSync(path.join(SCRIPT_REPO_ROOT, guardrailsPath))) {
    throw new Error(`Missing guardrails config: ${guardrailsPath}`);
  }

  const vdir = `campaigns/${product}/${video}/`;
  const iterPath = `${vdir}iteration.json`;
  const feedbackPath = `${vdir}feedback.md`;

  const preflightCmd = [
    'node',
    'engine/preflight.mjs',
    '--product',
    product,
    '--spec',
    specPath,
    '--dir',
    vdir,
    '--iteration',
    iterPath,
  ];
  const validateDemoCmd = ['node', 'engine/validate-demo.mjs', '--product', product, '--spec', specPath, '--dir', vdir];
  const validateIterCmd = [
    'node',
    'engine/validate-iteration.mjs',
    '--product',
    product,
    '--spec',
    specPath,
    '--dir',
    vdir,
    '--iteration',
    iterPath,
    '--require-delta',
  ];
  const renderCmd = ['node', 'engine/render.mjs', '--product', product, '--spec', specPath, '--dir', vdir];
  const verifyCmd = ['node', 'engine/verify-qc.mjs', '--product', product, '--spec', specPath, '--dir', vdir];

  if (mode === 'reuse-raw') {
    preflightCmd.push('--reuse-raw');
    renderCmd.push('--reuse-raw');
  }
  if (take) {
    preflightCmd.push('--take', String(take));
    renderCmd.push('--take', String(take));
  }
  if (allowFallback) {
    preflightCmd.push('--allow-fallback');
    renderCmd.push('--allow-fallback');
  }

  // Controller-enforced exact writable_files:
  // In reuse-raw mode, demo.ts is physically EXCLUDED so the LLM cannot regress capture logic!
  const writableFiles =
    mode === 'reuse-raw'
      ? [`${vdir}scenes.json`, `${vdir}vo-script.txt`, `${vdir}post-copy.md`]
      : [`${vdir}demo.ts`, `${vdir}scenes.json`, `${vdir}vo-script.txt`, `${vdir}post-copy.md`];

  const renderWritablePrefixes = mode === 'reuse-raw' ? writableFiles : [vdir];

  const contextFiles = [
    productConfigPath,
    guardrailsPath,
    specPath,
    iterPath,
    feedbackPath,
    `${vdir}scenes.json`,
    `${vdir}vo-script.txt`,
    `${vdir}post-copy.md`,
    `${vdir}demo.ts`,
  ];
  const guideRel = `campaigns/${product}/authoring-guide.md`;
  if (fs.existsSync(path.join(SCRIPT_REPO_ROOT, guideRel))) {
    contextFiles.push(guideRel);
  }

  const slug = `iter-${product}-${video}-${run}`.replace(/[^a-zA-Z0-9_-]/g, '-');
  const payload = {
    graph: {
      schema_version: 'aegis.reference.revision.v1',
      id: graphId,
      revision: Number(graphRevision),
      digest: graphDigest,
    },
    submission_id: `sub-shorts-${slug}`,
    idempotency_key: `idem-shorts-${slug}`,
    snapshot_id: `snap-shorts-${slug}`,
    queue_item_id: `q-shorts-${slug}`,
    graph_run_id: `run-shorts-${slug}`,
    transition_id: `tr-shorts-${slug}`,
    rejection_id: `rej-shorts-${slug}`,
    max_attempts: 1,
    inputs: [
      { port_id: 'audit_check_commands', type: 'array', value: [preflightCmd] },
      { port_id: 'base_branch', type: 'string', value: baseBranch },
      { port_id: 'context_files', type: 'array', value: contextFiles },
      { port_id: 'github_identity', type: 'string', value: githubIdentity },
      { port_id: 'patch_check_commands', type: 'array', value: [validateDemoCmd, validateIterCmd] },
      { port_id: 'render_commands', type: 'array', value: [renderCmd, verifyCmd] },
      { port_id: 'render_writable_prefixes', type: 'array', value: renderWritablePrefixes },
      { port_id: 'repository', type: 'string', value: repository },
      { port_id: 'spec_file', type: 'string', value: specPath },
      { port_id: 'verify_qc_commands', type: 'array', value: [validateIterCmd, verifyCmd] },
      { port_id: 'writable_files', type: 'array', value: writableFiles },
    ],
  };
  if (agentId) {
    payload.agent_id = agentId;
  }
  return payload;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const product = args.product;
  const video = args.video;
  if (!product || !video) {
    console.error(
      'Usage: node aegis/make-submit.mjs --product <piton|aegis> --video <video-08> ' +
        '[--graph shorts-factory-v2|shorts-iterate-v2] [--mode reuse-raw|recapture] [--feedback "..."] [--take take-01] ' +
        '[--run run1] [--allow-fallback] [--agent aegis] [--github-identity gh:silaswester] ' +
        '[--graph-revision 1] [--graph-digest sha256:...] [--out file.json]',
    );
    process.exit(1);
  }
  const graphId = args.graph || 'shorts-factory-v2';
  const payload =
    graphId === 'shorts-iterate-v2'
      ? buildIterateSubmitPayload({
          product,
          video,
          mode: args.mode || 'reuse-raw',
          take: args.take || null,
          run: args.run || 'iter1',
          allowFallback: Boolean(args['allow-fallback']),
          agentId: args.agent || 'aegis',
          githubIdentity: args['github-identity'] || 'gh:silaswester',
          repository: args.repository || 'berryhill/shorts-studio',
          baseBranch: args['base-branch'] || 'main',
          graphId,
          graphRevision: Number(args['graph-revision'] || 1),
          graphDigest: args['graph-digest'] || 'sha256:' + '0'.repeat(64),
        })
      : buildSubmitPayload({
          product,
          video,
          run: args.run || 'run1',
          allowFallback: Boolean(args['allow-fallback']),
          agentId: args.agent || 'aegis',
          githubIdentity: args['github-identity'] || 'gh:silaswester',
          repository: args.repository || 'berryhill/shorts-studio',
          baseBranch: args['base-branch'] || 'main',
          graphId,
          graphRevision: Number(args['graph-revision'] || 1),
          graphDigest: args['graph-digest'] || 'sha256:' + '0'.repeat(64),
        });
  const jsonOut = JSON.stringify(payload, null, 2) + '\n';
  if (args.out) {
    fs.writeFileSync(args.out, jsonOut);
  } else {
    process.stdout.write(jsonOut);
  }
}
