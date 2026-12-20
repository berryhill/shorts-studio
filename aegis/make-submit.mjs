#!/usr/bin/env node
import fs from 'node:fs';
import { loadCampaignContext, parseArgs } from '../engine/lib.mjs';

const args = parseArgs(process.argv.slice(2));
const product = args.product;
const video = args.video;
if (!product || !video) {
  console.error('Usage: node aegis/make-submit.mjs --product <piton|aegis> --video <video-03> [--run run1] [--allow-fallback] [--graph-digest sha256:...] [--out file.json]');
  process.exit(1);
}
const run = args.run || 'run1';
const specPath = `campaigns/${product}/specs/${video}.spec.json`;
const ctx = loadCampaignContext({ product, specPath });
const allowFallback = Boolean(args['allow-fallback']);
const vdir = `campaigns/${product}/${video}/`;
const digest = args['graph-digest'] || 'sha256:' + '0'.repeat(64);

const preflightCmd = ['node', 'engine/preflight.mjs', '--product', product, '--spec', specPath];
const validateCmd = ['node', 'engine/validate-demo.mjs', '--product', product, '--spec', specPath, '--dir', vdir];
const renderCmd = ['node', 'engine/render.mjs', '--product', product, '--spec', specPath, '--dir', vdir];
const verifyCmd = ['node', 'engine/verify-qc.mjs', '--product', product, '--spec', specPath, '--dir', vdir];
if (allowFallback) {
  preflightCmd.push('--allow-fallback');
  renderCmd.push('--allow-fallback');
}

const slug = `${product}-${video}-${run}`;
const payload = {
  agent_id: 'principal',
  graph: {
    schema_version: 'aegis.reference.revision.v1',
    id: 'shorts-factory-v2',
    revision: 1,
    digest,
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
    { port_id: 'base_branch', type: 'string', value: 'main' },
    { port_id: 'capture_render_commands', type: 'array', value: [renderCmd, verifyCmd] },
    {
      port_id: 'context_files',
      type: 'array',
      value: [ctx.productConfigPath, ctx.guardrailsPath, specPath],
    },
    { port_id: 'github_identity', type: 'string', value: 'cred:github-shorts-studio' },
    { port_id: 'preflight_check_commands', type: 'array', value: [preflightCmd] },
    { port_id: 'repository', type: 'string', value: 'berryhill/shorts-studio' },
    { port_id: 'spec_file', type: 'string', value: specPath },
    { port_id: 'verify_qc_commands', type: 'array', value: [verifyCmd] },
    { port_id: 'writable_prefixes', type: 'array', value: [vdir] },
  ],
};

const jsonOut = JSON.stringify(payload, null, 2) + '\n';
if (args.out) {
  fs.writeFileSync(args.out, jsonOut);
} else {
  process.stdout.write(jsonOut);
}
