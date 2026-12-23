#!/usr/bin/env node
/**
 * Idempotent live bootstrap + execution runner for shorts-factory-v2 on Aegis.
 *
 * Prerequisites:
 *   eval "$(/home/silas/.local/bin/aegis --config /home/silas/.aegis/aegis.yaml auth login)"
 *   node aegis/bootstrap.mjs --run piton:video-08,aegis:video-01
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../engine/lib.mjs';
import { buildIterateSubmitPayload, buildSubmitPayload } from './make-submit.mjs';

const AEGIS_DIR = path.dirname(fileURLToPath(import.meta.url));

const CHARTER_FILES = [
  'ch-shorts-intake.json',
  'ch-shorts-author.json',
  'ch-shorts-renderer.json',
  'ch-shorts-verifier.json',
];

const LOOP_FILES = [
  'shorts-spec-intake.json',
  'shorts-author-driver.json',
  'shorts-patch-driver.json',
  'shorts-capture-render.json',
  'repo-verify-readonly.json',
];

const GRAPH_FILES = [
  'shorts-factory.v2.json',
  'shorts-iterate.v2.json',
];

function usage() {
  console.log(`Usage: node aegis/bootstrap.mjs [options]

Options:
  --aegis-bin <path>             Aegis binary (default: /home/silas/.local/bin/aegis)
  --config <path>                Aegis config YAML (default: /home/silas/.aegis/aegis.yaml)
  --target <url>                 Owning Aegis Console origin (default: https://silas-workstation.taild7c550.ts.net:8444)
  --agent <id>                   Registered Agent ID for Loop publication (default: auto-select enabled aegis / external-client)
  --antigravity-runtime <id>     Antigravity runtime ID (default: rt-antigravity)
  --author-lane <name>           Antigravity lane for author_driver (default: neon-medium)
  --render-lane <name>           Antigravity lane for capture_and_render (default: neon-medium)
  --laya-runtime <id>            Laya runtime ID (default: rt-gh-laya)
  --rubric-lane <name>           Laya lane for preflight/rubric/verify (default: rubric)
  --github-identity <id>         GitHub identity for repo steps (default: gh:silaswester; or cred:github-shorts-studio)
  --repository <owner/repo>      Shorts repo (default: berryhill/shorts-studio)
  --base-branch <branch>         Base branch (default: main)
  --graph <id>                   Graph to submit --run against: shorts-factory-v2 (default) | shorts-iterate-v2
  --mode <mode>                  Iteration mode for shorts-iterate-v2: reuse-raw (default) | recapture
  --take <take-01>               Optional archived take name for shorts-iterate-v2 reuse-raw
  --run <p:v,p:v>                Comma-separated videos to submit + process (e.g. piton:video-08,aegis:video-01)
  --run-id <slug>                Run ID suffix for queue items (default: r<unix_seconds>)
  --allow-fallback               Allow hybrid specs to render live UI when raw clips are absent
  --lease-minutes <1..60>        Queue process lease duration in minutes (default: 15)
  --submit-only                  Submit --run items to Execution Queue without calling queue process
  --inspect <item1,item2>        Inspect existing Queue item(s) and print durable nodes/steps/errors
  --dry-run                      Verify auth, runtimes, and agents without mutating Aegis state
  --help                         Show this help`);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function writeTmpJson(tmpDir, name, data) {
  const out = path.join(tmpDir, name);
  fs.writeFileSync(out, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  return out;
}

const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
function sleepMs(ms) {
  if (ms > 0) Atomics.wait(SLEEP_BUF, 0, 0, ms);
}

function makeAegisRunner({ aegisBin, configPath, target, paceMs = 450 }) {
  const baseArgs = ['--config', configPath, '--target', target];
  let lastCallAt = 0;
  return function aegisJson(subArgs, { allowFail = false, timeoutMs = 120_000, maxRetries429 = 5 } = {}) {
    for (let attempt = 0; attempt <= maxRetries429; attempt++) {
      const wait = lastCallAt + paceMs - Date.now();
      if (wait > 0) sleepMs(wait);
      lastCallAt = Date.now();

      const res = spawnSync(aegisBin, [...baseArgs, ...subArgs], {
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 16 * 1024 * 1024,
      });
      if (res.error) {
        if (allowFail) return { ok: false, status: -1, stderr: res.error.message, stdout: '' };
        throw new Error(`aegis ${subArgs.join(' ')} failed to spawn: ${res.error.message}`);
      }
      const stdout = (res.stdout || '').trim();
      const stderr = (res.stderr || '').trim();
      if (res.status !== 0) {
        const is429 = /\bHTTP 429\b|\b429\b.*Too Many Requests/i.test(stderr + '\n' + stdout);
        if (is429 && attempt < maxRetries429) {
          const backoffMs = 1500 * (attempt + 1);
          console.error(`      [rate-limit 429] backing off ${backoffMs}ms before retrying: aegis ${subArgs.slice(0, 3).join(' ')}`);
          sleepMs(backoffMs);
          continue;
        }
        if (allowFail) return { ok: false, status: res.status, stdout, stderr };
        throw new Error(`aegis ${subArgs.join(' ')} exited ${res.status}:\n${stderr || stdout}`);
      }
      try {
        return { ok: true, status: 0, data: stdout ? JSON.parse(stdout) : null, stdout, stderr };
      } catch (err) {
        if (allowFail) return { ok: false, status: 0, stdout, stderr: err.message };
        throw new Error(`aegis ${subArgs.join(' ')} returned non-JSON output:\n${stdout}`);
      }
    }
    throw new Error(`aegis ${subArgs.join(' ')} exhausted 429 retries`);
  };
}

function portsSignature(ports = []) {
  return [...ports]
    .map((p) => `${p.id}:${p.type}:${Boolean(p.required)}`)
    .sort()
    .join(',');
}

function patchCharterRuntimes(charterDoc, rtMap) {
  const copy = structuredClone(charterDoc);
  for (const stanza of copy.revision.stanzas || []) {
    for (const ar of stanza.allowed_runtimes || []) {
      if (ar.runtime_id === 'rt-antigravity') {
        ar.runtime_id = rtMap.antigravityRuntime;
        const lanes = new Set(ar.lanes || []);
        lanes.add(rtMap.authorLane);
        lanes.add(rtMap.renderLane);
        ar.lanes = [...lanes].sort();
      } else if (ar.runtime_id === 'rt-gh-laya') {
        ar.runtime_id = rtMap.layaRuntime;
        const lanes = new Set(ar.lanes || []);
        lanes.add(rtMap.rubricLane);
        ar.lanes = [...lanes].sort();
      }
    }
  }
  return copy;
}

function charterMatchesLocal(existingRev, localRev) {
  if (!existingRev || existingRev.charter_id !== localRev.charter_id) return false;
  const exStanzas = existingRev.stanzas || [];
  const loStanzas = localRev.stanzas || [];
  if (exStanzas.length !== loStanzas.length) return false;
  for (const lo of loStanzas) {
    const ex = exStanzas.find((s) => s.id === lo.id);
    if (!ex || !ex.enabled) return false;
    const exCaps = [...(ex.grant?.capabilities || [])].sort().join(',');
    const loCaps = [...(lo.grant?.capabilities || [])].sort().join(',');
    if (exCaps !== loCaps) return false;
    const exTools = [...(ex.grant?.tools || [])].sort().join(',');
    const loTools = [...(lo.grant?.tools || [])].sort().join(',');
    if (exTools !== loTools) return false;
    const exToolsets = [...(ex.grant?.toolsets || [])].sort().join(',');
    const loToolsets = [...(lo.grant?.toolsets || [])].sort().join(',');
    if (exToolsets !== loToolsets) return false;
    const exCreds = [...(ex.scopes?.credentials || [])].sort().join(',');
    const loCreds = [...(lo.scopes?.credentials || [])].sort().join(',');
    if (exCreds !== loCreds) return false;
    const exRts = (ex.allowed_runtimes || [])
      .map((r) => `${r.runtime_id}:${[...(r.lanes || [])].sort().join('|')}`)
      .sort()
      .join(';');
    const loRts = (lo.allowed_runtimes || [])
      .map((r) => `${r.runtime_id}:${[...(r.lanes || [])].sort().join('|')}`)
      .sort()
      .join(';');
    if (exRts !== loRts) return false;
  }
  return true;
}

function canonicalLoopFingerprint(rev) {
  // Compare behavioral structure (inputs, outputs, entry_step_id, steps, transitions, repository)
  // ignoring server-computed digest/revision fields and omitempty zero-values.
  const normalize = (obj) => {
    if (Array.isArray(obj)) return obj.map(normalize);
    if (obj && typeof obj === 'object') {
      const out = {};
      for (const k of Object.keys(obj).sort()) {
        const v = obj[k];
        if (v === undefined || v === null || v === '' || v === false) continue;
        if (Array.isArray(v) && v.length === 0) continue;
        const nv = normalize(v);
        if (nv && typeof nv === 'object' && !Array.isArray(nv) && Object.keys(nv).length === 0) continue;
        out[k] = nv;
      }
      return out;
    }
    return obj;
  };
  return JSON.stringify(
    normalize({
      schema_version: rev.schema_version,
      loop_id: rev.loop_id,
      entry_step_id: rev.entry_step_id,
      inputs: rev.inputs,
      outputs: rev.outputs,
      repository: rev.repository,
      steps: rev.steps,
      transitions: rev.transitions,
      required_evidence: rev.required_evidence,
    }),
  );
}

function selectPublisherAgent(agents, requestedAgent) {
  const list = Array.isArray(agents) ? agents : [];
  const enabled = list.filter((a) => a?.revision?.lifecycle === 'enabled');
  if (requestedAgent) {
    const exact = enabled.find((a) => a.revision.agent_id === requestedAgent);
    if (!exact) {
      const ids = enabled.map((a) => a.revision.agent_id).join(', ') || '(none)';
      throw new Error(`Requested --agent "${requestedAgent}" not found among enabled agents: ${ids}`);
    }
    return exact.revision.agent_id;
  }
  const preferred =
    enabled.find((a) => a.revision.agent_id === 'aegis') ||
    enabled.find((a) => a.revision.source?.kind === 'aegis-system') ||
    enabled.find((a) => a.revision.runtime?.adapter === 'external-client') ||
    enabled[0];
  if (!preferred) {
    throw new Error('No enabled registered Agent found in `aegis agents list` to publish Loops.');
  }
  return preferred.revision.agent_id;
}

function verifyRuntimes(runtimes, rtMap) {
  const list = Array.isArray(runtimes) ? runtimes : [];
  const byId = new Map(list.map((r) => [r?.revision?.runtime_id, r]));
  const required = [
    { id: rtMap.antigravityRuntime, lanes: [rtMap.authorLane, rtMap.renderLane] },
    { id: rtMap.layaRuntime, lanes: [rtMap.rubricLane] },
  ];
  const errors = [];
  for (const req of required) {
    const rt = byId.get(req.id);
    if (!rt) {
      errors.push(`Runtime "${req.id}" is not registered.`);
      continue;
    }
    if (rt.lifecycle?.state !== 'enabled') {
      errors.push(`Runtime "${req.id}" is "${rt.lifecycle?.state || 'unknown'}" (expected "enabled").`);
    }
    const laneNames = new Set((rt.revision?.lanes || []).map((l) => l.name));
    for (const lane of req.lanes) {
      if (!laneNames.has(lane)) {
        errors.push(`Runtime "${req.id}" does not declare lane "${lane}" (available: ${[...laneNames].join(', ') || 'none'}).`);
      }
    }
  }
  if (errors.length > 0) {
    const summary = list
      .map(
        (r) =>
          `  - ${r.revision?.runtime_id} [${r.lifecycle?.state}] lanes=[${(r.revision?.lanes || [])
            .map((l) => l.name)
            .join(', ')}]`,
      )
      .join('\n');
    throw new Error(
      `Required Aegis Runtimes/Lanes missing:\n${errors.map((e) => `  * ${e}`).join('\n')}\n\nRegistered runtimes on target:\n${summary || '  (none)'}\n\nPass --antigravity-runtime / --author-lane / --render-lane / --laya-runtime / --rubric-lane if your live IDs differ.`,
    );
  }
}

function parseRunTargets(runArg) {
  if (!runArg) return [];
  return String(runArg)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const [product, video] = entry.split(':');
      if (!product || !video) {
        throw new Error(`Invalid --run item "${entry}" (expected <product>:<video>, e.g. piton:video-08)`);
      }
      return { product, video };
    });
}

function summarizeQueueView(view, product = null, video = null) {
  const opSteps = view?.operation_steps || {};
  const nodes = (view?.graph_nodes || []).map((n) => {
    const nodeId = n?.admission?.execution?.graph_node_id || n?.node_id || null;
    const attemptId = n?.admission?.attempt?.attempt_id || null;
    const steps = (attemptId && opSteps[attemptId]) || [];
    return {
      node_id: nodeId,
      attempt_id: attemptId,
      state: n?.disposition?.state || null,
      reason_code: n?.disposition?.reason_code || null,
      receipt_count: (n?.receipts || []).length,
      steps: steps.map((s) => ({
        step_id: s.step_id,
        visit: s.visit,
        terminal: s.terminal,
        failure_code: s.failure_code || undefined,
        observations: s.observations || undefined,
      })),
    };
  });
  const dbgNodes = (view?.debugger?.nodes || []).map((dn) => ({
    node_id: dn.node_id,
    state: dn.state,
    reason_code: dn.reason_code || dn.disposition_reason || undefined,
    failure_code: dn.failure_code || undefined,
  }));
  const base = {
    product,
    video,
    queue_item_id: view?.item?.item_id,
    projection_state: view?.projection?.state,
    disposition_state: view?.disposition?.state || null,
    disposition_reason_code: view?.disposition?.reason_code || null,
    debugger_reason: view?.debugger?.disposition_reason || null,
    graph_nodes: nodes,
    debugger_nodes: dbgNodes.length ? dbgNodes : undefined,
    unmapped_operation_steps:
      Object.keys(opSteps).length > 0 && nodes.every((n) => (n.steps || []).length === 0)
        ? opSteps
        : undefined,
  };
  if (product && video) {
    const outDir = path.join(process.env.SHORTS_OUT_DIR || '/home/silas/Videos/shorts', product, video);
    const receiptPath = path.join(outDir, 'qc-receipt.json');
    const mp4Path = path.join(outDir, 'final.mp4');
    let qcReceipt = null;
    if (fs.existsSync(receiptPath)) {
      try {
        qcReceipt = readJson(receiptPath);
      } catch {
        qcReceipt = null;
      }
    }
    Object.assign(base, {
      output_dir: outDir,
      final_mp4_exists: fs.existsSync(mp4Path),
      qc_receipt_present: Boolean(qcReceipt),
      qc_dimensions: qcReceipt ? `${qcReceipt.width}x${qcReceipt.height}` : null,
      qc_fps: qcReceipt?.fps ?? null,
      qc_duration_sec: qcReceipt?.duration_sec ?? null,
      qc_size_bytes: qcReceipt?.size_bytes ?? null,
      qc_black_frame_ratio: qcReceipt?.black_frame_ratio ?? null,
      qc_final_mp4_sha256: qcReceipt?.final_mp4_sha256 ?? null,
    });
  }
  return base;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || args.h) {
    usage();
    return;
  }

  const aegisBin = args['aegis-bin'] || '/home/silas/.local/bin/aegis';
  const configPath = args.config || '/home/silas/.aegis/aegis.yaml';
  const target = args.target || 'https://silas-workstation.taild7c550.ts.net:8444';
  const githubIdentity = args['github-identity'] || 'gh:silaswester';
  const repository = args.repository || 'berryhill/shorts-studio';
  const baseBranch = args['base-branch'] || 'main';
  const selectedGraphId = args.graph || 'shorts-factory-v2';
  const iterateMode = args.mode || 'reuse-raw';
  const iterateTake = typeof args.take === 'string' && args.take.trim() ? args.take.trim() : null;
  const runTargets = parseRunTargets(args.run);
  const runId = args['run-id'] || `r${Math.floor(Date.now() / 1000)}`;
  const allowFallback = Boolean(args['allow-fallback']);
  const submitOnly = Boolean(args['submit-only']);
  const dryRun = Boolean(args['dry-run']);
  const leaseMinutes = Math.min(60, Math.max(1, Number(args['lease-minutes'] || 15)));
  const leaseDurationNs = leaseMinutes * 60 * 1_000_000_000;

  const rtMap = {
    antigravityRuntime: args['antigravity-runtime'] || 'rt-antigravity',
    authorLane: args['author-lane'] || 'neon-medium',
    renderLane: args['render-lane'] || 'neon-medium',
    layaRuntime: args['laya-runtime'] || 'rt-gh-laya',
    rubricLane: args['rubric-lane'] || 'rubric',
  };

  const hasPrincipalSession = Boolean((process.env.AEGIS_PRINCIPAL_SESSION || '').trim());
  const hasAgentPoP = Boolean(
    (process.env.AEGIS_AGENT_ID || '').trim() && (process.env.AEGIS_AGENT_KEY_FILE || '').trim(),
  );
  if (!hasPrincipalSession && !hasAgentPoP) {
    console.error(
      `Aegis authentication required.\nRun in your shell first:\n  eval "$(${aegisBin} --config ${configPath} auth login)"\nThen re-run:\n  node aegis/bootstrap.mjs ${process.argv.slice(2).join(' ')}`,
    );
    process.exit(1);
  }

  const aegisJson = makeAegisRunner({ aegisBin, configPath, target });

  if (args.inspect) {
    const ids = String(args.inspect)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const reports = ids.map((id) => summarizeQueueView(aegisJson(['queue', 'show', id]).data));
    console.log(JSON.stringify(reports.length === 1 ? reports[0] : reports, null, 2));
    return;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shorts-aegis-bootstrap-'));

  try {
    console.error(`[1/6] Checking live Aegis Runtimes & Agents at ${target} ...`);
    const runtimes = aegisJson(['runtimes', 'list']).data || [];
    verifyRuntimes(runtimes, rtMap);
    const agents = aegisJson(['agents', 'list']).data || [];
    const agentId = selectPublisherAgent(agents, args.agent);
    console.error(
      `      OK: runtimes (${rtMap.antigravityRuntime}[${rtMap.authorLane},${rtMap.renderLane}], ${rtMap.layaRuntime}[${rtMap.rubricLane}]), publisher agent="${agentId}"`,
    );

    const existingCharters = new Map();
    for (const c of aegisJson(['charters', 'list']).data || []) {
      const id = c?.revision?.charter_id;
      if (!id) continue;
      const prev = existingCharters.get(id);
      if (!prev || (c.revision?.revision || 0) > (prev.revision?.revision || 0)) {
        existingCharters.set(id, c);
      }
    }
    const existingLoops = new Map();
    for (const lv of aegisJson(['loops', 'list']).data || []) {
      const id = lv?.revision?.loop_id;
      if (!id) continue;
      const prev = existingLoops.get(id);
      if (!prev || (lv.revision?.revision || 0) > (prev.revision?.revision || 0)) {
        existingLoops.set(id, lv);
      }
    }
    const existingGraphs = new Map();
    for (const gv of aegisJson(['graphs', 'list']).data || []) {
      const id = gv?.revision?.graph_id;
      if (!id) continue;
      const prev = existingGraphs.get(id);
      if (!prev || (gv.revision?.revision || 0) > (prev.revision?.revision || 0)) {
        existingGraphs.set(id, gv);
      }
    }

    if (dryRun) {
      console.log(
        JSON.stringify(
          {
            dry_run: true,
            target,
            agent_id: agentId,
            runtimes: rtMap,
            github_identity: githubIdentity,
            existing_charters: [...existingCharters.keys()],
            existing_loops: [...existingLoops.keys()],
            existing_graphs: [...existingGraphs.keys()],
            planned_runs: runTargets,
          },
          null,
          2,
        ),
      );
      return;
    }

    // 2. Publish & activate all 4 Charters idempotently.
    console.error('[2/6] Publishing / verifying 4 Charters ...');
    const charterRefs = {};
    for (const file of CHARTER_FILES) {
      const raw = patchCharterRuntimes(readJson(path.join(AEGIS_DIR, file)), rtMap);
      const id = raw.revision.charter_id;
      const existing = existingCharters.get(id);

      if (existing && charterMatchesLocal(existing.revision, raw.revision)) {
        const rev = existing.revision.revision;
        const digest = existing.revision.digest;
        if (existing.lifecycle?.state !== 'active' || existing.lifecycle?.active_revision !== rev) {
          aegisJson(['charters', 'activate', id, '--revision', String(rev), '--reason', 'shorts-factory-v2 bootstrap']);
          console.error(`      activated existing ${id}:r${rev} (${digest.slice(0, 19)}...)`);
        } else {
          console.error(`      reused active ${id}:r${rev} (${digest.slice(0, 19)}...)`);
        }
        charterRefs[id] = { revision: rev, digest };
        continue;
      }

      if (existing) {
        raw.revision.revision = existing.revision.revision + 1;
        raw.revision.previous_digest = existing.revision.digest;
      }
      const payloadFile = writeTmpJson(tmpDir, file, raw);
      const published = aegisJson(['charters', 'publish', payloadFile]).data;
      const rev = published.revision.revision;
      const digest = published.revision.digest;
      if (published.lifecycle?.state !== 'active') {
        aegisJson(['charters', 'activate', id, '--revision', String(rev), '--reason', 'shorts-factory-v2 bootstrap']);
      }
      console.error(`      published & active ${id}:r${rev} (${digest.slice(0, 19)}...)`);
      charterRefs[id] = { revision: rev, digest };
    }

    // 3. Publish & activate all 5 Loops idempotently.
    console.error(`[3/6] Publishing / verifying ${LOOP_FILES.length} Loops ...`);
    const loopRefs = {};
    for (const file of LOOP_FILES) {
      const raw = readJson(path.join(AEGIS_DIR, file));
      const id = raw.revision.loop_id;
      const existing = existingLoops.get(id);

      const reuseSharedVerifier =
        id === 'repo-verify-readonly' &&
        existing &&
        portsSignature(existing.revision.inputs) === portsSignature(raw.revision.inputs) &&
        portsSignature(existing.revision.outputs) === portsSignature(raw.revision.outputs);

      const exactMatch =
        existing && canonicalLoopFingerprint(existing.revision) === canonicalLoopFingerprint(raw.revision);

      if (existing && (exactMatch || reuseSharedVerifier)) {
        const rev = existing.revision.revision;
        const digest = existing.revision.digest;
        if (existing.lifecycle?.state !== 'active' || existing.lifecycle?.active_revision !== rev) {
          const hist = existing.lifecycle_history || [];
          const actPayload = {
            agent_id: agentId,
            loop: {
              schema_version: 'aegis.reference.revision.v1',
              id,
              revision: rev,
              digest,
            },
            state: 'active',
            event_id: `activate-${id}-r${rev}-${digest.slice(7, 19)}`,
          };
          if (hist.length > 0 && hist[hist.length - 1]?.digest) {
            actPayload.expected_previous_digest = hist[hist.length - 1].digest;
          }
          const actFile = writeTmpJson(tmpDir, `activate-${id}-r${rev}.json`, actPayload);
          aegisJson(['loops', 'activate', id, actFile]);
          console.error(`      activated existing ${id}:r${rev} (${digest.slice(0, 19)}...)`);
        } else {
          console.error(`      reused active ${id}:r${rev} (${digest.slice(0, 19)}...)`);
        }
        loopRefs[id] = { revision: rev, digest };
        continue;
      }

      raw.agent_id = agentId;
      if (existing) {
        const nextRev = existing.revision.revision + 1;
        raw.revision.revision = nextRev;
        raw.revision.previous_digest = existing.revision.digest;
        raw.expected_previous_digest = existing.revision.digest;
        raw.idempotency_key = `publish-${id}-r${nextRev}-${Date.now()}`;
      } else {
        raw.idempotency_key = `publish-${id}-r${raw.revision.revision || 1}`;
      }

      const payloadFile = writeTmpJson(tmpDir, file, raw);
      const published = aegisJson(['loops', 'publish', payloadFile]).data;
      const rev = published.revision.revision;
      const digest = published.revision.digest;

      const hist = existing?.lifecycle_history || [];
      const actPayload = {
        agent_id: agentId,
        loop: {
          schema_version: 'aegis.reference.revision.v1',
          id,
          revision: rev,
          digest,
        },
        state: 'active',
        event_id: `activate-${id}-r${rev}-${digest.slice(7, 19)}`,
      };
      if (hist.length > 0 && hist[hist.length - 1]?.digest) {
        actPayload.expected_previous_digest = hist[hist.length - 1].digest;
      }
      const actFile = writeTmpJson(tmpDir, `activate-${id}-r${rev}.json`, actPayload);
      aegisJson(['loops', 'activate', id, actFile]);
      console.error(`      published & active ${id}:r${rev} (${digest.slice(0, 19)}...)`);
      loopRefs[id] = { revision: rev, digest };
    }

    // 4. Publish & activate all Shorts Studio Graphs (shorts-factory-v2 & shorts-iterate-v2) with exact live digests.
    console.error(`[4/6] Publishing / verifying ${GRAPH_FILES.length} Graphs (${GRAPH_FILES.join(', ')}) ...`);
    const graphNodesMatch = (existingNodes = [], targetNodes = []) => {
      if (existingNodes.length !== targetNodes.length) return false;
      for (const tn of targetNodes) {
        const en = existingNodes.find((n) => n.id === tn.id);
        if (
          !en ||
          en.loop?.id !== tn.loop.id ||
          en.loop?.revision !== tn.loop.revision ||
          en.loop?.digest !== tn.loop.digest ||
          en.charter?.id !== tn.charter.id ||
          en.charter?.revision !== tn.charter.revision ||
          en.charter?.digest !== tn.charter.digest ||
          en.stanza_id !== tn.stanza_id ||
          en.runtime_id !== tn.runtime_id ||
          en.lane !== tn.lane
        ) {
          return false;
        }
      }
      return true;
    };

    const graphRefs = {};
    for (const graphFileName of GRAPH_FILES) {
      const graphDoc = readJson(path.join(AEGIS_DIR, graphFileName));
      // Graph v2 publication is principal-owned; omit agent_id to avoid workspace lookup issues.
      delete graphDoc.agent_id;
      for (const node of graphDoc.revision.nodes) {
        const lRef = loopRefs[node.loop.id];
        const cRef = charterRefs[node.charter.id];
        node.loop.revision = lRef.revision;
        node.loop.digest = lRef.digest;
        node.charter.revision = cRef.revision;
        node.charter.digest = cRef.digest;
        if (node.runtime_id === 'rt-antigravity') {
          node.runtime_id = rtMap.antigravityRuntime;
          if (node.id === 'author_driver' || node.id === 'patch_minimal') node.lane = rtMap.authorLane;
          else if (node.id === 'capture_and_render' || node.id === 'render_iteration') node.lane = rtMap.renderLane;
        } else if (node.runtime_id === 'rt-gh-laya') {
          node.runtime_id = rtMap.layaRuntime;
          if (node.lane === 'rubric') node.lane = rtMap.rubricLane;
        }
      }

      const graphId = graphDoc.revision.graph_id;
      const existingGraph = existingGraphs.get(graphId);
      let gRef;
      if (existingGraph && graphNodesMatch(existingGraph.revision?.nodes, graphDoc.revision.nodes)) {
        const rev = existingGraph.revision.revision;
        const digest = existingGraph.revision.digest;
        if (existingGraph.lifecycle?.state !== 'active' || existingGraph.lifecycle?.active_revision !== rev) {
          aegisJson([
            'graphs',
            'activate',
            graphId,
            String(rev),
            '--digest',
            digest,
            '--reason',
            `${graphId} bootstrap`,
          ]);
          console.error(`      activated existing ${graphId}:r${rev} (${digest.slice(0, 19)}...)`);
        } else {
          console.error(`      reused active ${graphId}:r${rev} (${digest.slice(0, 19)}...)`);
        }
        gRef = { id: graphId, revision: rev, digest };
      } else {
        if (existingGraph) {
          const nextRev = existingGraph.revision.revision + 1;
          graphDoc.revision.revision = nextRev;
          graphDoc.revision.previous_digest = existingGraph.revision.digest;
          graphDoc.expected_previous_digest = existingGraph.revision.digest;
          graphDoc.idempotency_key = `publish-${graphId}-r${nextRev}-${Date.now()}`;
        } else {
          graphDoc.idempotency_key = `publish-${graphId}-r1`;
        }
        const graphFile = writeTmpJson(tmpDir, graphFileName, graphDoc);
        const published = aegisJson(['graphs', 'publish', graphFile]).data;
        const rev = published.revision.revision;
        const digest = published.revision.digest;
        aegisJson([
          'graphs',
          'activate',
          graphId,
          String(rev),
          '--digest',
          digest,
          '--reason',
          `${graphId} bootstrap`,
        ]);
        console.error(`      published & active ${graphId}:r${rev} (${digest.slice(0, 19)}...)`);
        gRef = { id: graphId, revision: rev, digest };
      }
      graphRefs[graphId] = gRef;
    }

    const graphRef = graphRefs[selectedGraphId];
    if (!graphRef) {
      throw new Error(`Unknown --graph "${selectedGraphId}" (available: ${Object.keys(graphRefs).join(', ')})`);
    }

    // 5. Optional submission & execution of --run targets.
    const runs = [];
    if (runTargets.length > 0) {
      console.error(`[5/6] Submitting ${runTargets.length} Graph run(s) to ${graphRef.id} (github_identity=${githubIdentity}) ...`);
      for (const { product, video } of runTargets) {
        const submitPayload =
          graphRef.id === 'shorts-iterate-v2'
            ? buildIterateSubmitPayload({
                product,
                video,
                mode: iterateMode,
                take: iterateTake,
                run: runId,
                allowFallback,
                agentId,
                githubIdentity,
                repository,
                baseBranch,
                graphId: graphRef.id,
                graphRevision: graphRef.revision,
                graphDigest: graphRef.digest,
              })
            : buildSubmitPayload({
                product,
                video,
                run: runId,
                allowFallback,
                agentId,
                githubIdentity,
                repository,
                baseBranch,
                graphId: graphRef.id,
                graphRevision: graphRef.revision,
                graphDigest: graphRef.digest,
              });
        const submitFile = writeTmpJson(tmpDir, `submit-${product}-${video}.json`, submitPayload);
        const decision = aegisJson(['graphs', 'submit', submitFile]).data;
        if (!decision?.accepted) {
          const rej = decision?.rejection || decision;
          throw new Error(
            `Submission rejected for ${product}:${video}: ${rej?.reason_code || 'unknown'} — ${rej?.reason || JSON.stringify(rej)}`,
          );
        }
        const itemId = decision.accepted.queue_item.item_id;
        console.error(`      queued ${product}:${video} -> ${itemId}`);

        if (submitOnly) {
          runs.push({ product, video, queue_item_id: itemId, state: 'queued' });
          continue;
        }

        console.error(`[6/6] Processing ${itemId} (lease=${leaseMinutes}m) ...`);
        const procFile = writeTmpJson(tmpDir, `process-${product}-${video}.json`, {
          queue_item_id: itemId,
          lease_duration: leaseDurationNs,
        });
        // Execution timeout: 35m matching Aegis server /v1/queue/:item/process deadline.
        aegisJson(['queue', 'process', procFile], { timeoutMs: 35 * 60 * 1000 });
        const view = aegisJson(['queue', 'show', itemId]).data;
        const summary = summarizeQueueView(view, product, video);
        console.error(
          `      done ${product}:${video}: projection=${summary.projection_state} disposition=${summary.disposition_state} (${summary.disposition_reason_code || 'ok'}) mp4=${summary.qc_dimensions || 'missing'} (${summary.qc_duration_sec ?? '?'}s)`,
        );
        runs.push(summary);
        if (summary.disposition_state !== 'succeeded') {
          console.log(
            JSON.stringify(
              {
                target,
                agent_id: agentId,
                github_identity: githubIdentity,
                charters: charterRefs,
                loops: loopRefs,
                graph: graphRef,
                runs,
              },
              null,
              2,
            ),
          );
          throw new Error(
            `Run ${itemId} (${product}:${video}) finished with disposition=${summary.disposition_state} (${summary.disposition_reason_code}); stopping fail-fast`,
          );
        }
      }
    } else {
      console.error('[5/6] No --run targets requested (bootstrap definitions complete).');
    }

    const result = {
      target,
      agent_id: agentId,
      github_identity: githubIdentity,
      charters: charterRefs,
      loops: loopRefs,
      graph: graphRef,
      graphs: graphRefs,
      runs,
    };
    console.log(JSON.stringify(result, null, 2));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (err) {
  console.error(`ERROR: ${err.message}`);
  process.exit(1);
}
