#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadCampaignContext, parseArgs } from '../engine/lib.mjs';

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
  // editorial review (model.advice.v1) and Laya grading (decision.rubric.v1)
  // always inspect the full authoritative script/captions/copy even on Pass 0.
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

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = parseArgs(process.argv.slice(2));
  const product = args.product;
  const video = args.video;
  if (!product || !video) {
    console.error(
      'Usage: node aegis/make-submit.mjs --product <piton|aegis> --video <video-08> ' +
        '[--run run1] [--allow-fallback] [--agent aegis] [--github-identity gh:silaswester|cred:github-shorts-studio] ' +
        '[--graph-revision 1] [--graph-digest sha256:...] [--out file.json]',
    );
    process.exit(1);
  }
  const payload = buildSubmitPayload({
    product,
    video,
    run: args.run || 'run1',
    allowFallback: Boolean(args['allow-fallback']),
    agentId: args.agent || 'aegis',
    githubIdentity: args['github-identity'] || 'gh:silaswester',
    repository: args.repository || 'berryhill/shorts-studio',
    baseBranch: args['base-branch'] || 'main',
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
