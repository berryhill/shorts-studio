import crypto from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { repoRoot } from "./lib.mjs";

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function waitHttpOk(urlStr, timeoutMs = 15000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const poll = () => {
      if (Date.now() - start > timeoutMs) {
        return reject(new Error(`Timeout waiting for ${urlStr}`));
      }
      const req = http.get(urlStr, (res) => {
        res.resume();
        if ((res.statusCode || 0) >= 200 && (res.statusCode || 0) < 400) {
          resolve(res.statusCode);
        } else {
          setTimeout(poll, 80);
        }
      });
      req.on("error", () => setTimeout(poll, 80));
      req.setTimeout(1500, () => {
        req.destroy();
        setTimeout(poll, 80);
      });
    };
    poll();
  });
}

function realHomeDir() {
  try {
    const h = os.userInfo().homedir;
    if (h && fs.existsSync(h)) return h;
  } catch {}
  return os.homedir();
}

function resolveAegisBin() {
  const home = realHomeDir();
  const candidates = [
    process.env.AEGIS_SANDBOX_BIN,
    path.join(home, ".local", "bin", "aegis"),
    path.join(os.homedir(), ".local", "bin", "aegis"),
    path.join(home, "go", "bin", "aegis"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return "aegis";
}

function resolveAegisRepo() {
  const home = realHomeDir();
  const candidates = [
    process.env.AEGIS_SANDBOX_REPO,
    path.join(home, ".hermes", "workspace", "codebases", "aegis"),
    path.join(os.homedir(), ".hermes", "workspace", "codebases", "aegis"),
    path.join(home, "code", "aegis"),
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "scripts", "demo-authority-init", "main.go"))) {
      return c;
    }
  }
  throw new Error("Could not locate Aegis source scripts/demo-*-init helpers");
}

function writeJson600(filePath, obj) {
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + "\n", { mode: 0o600 });
}

function patchGraphReferences(graphDoc, charterRefs, loopRefs) {
  const copy = structuredClone(graphDoc);
  for (const node of copy.revision.nodes || []) {
    if (node.charter?.id && charterRefs[node.charter.id]) {
      node.charter.revision = charterRefs[node.charter.id].revision;
      node.charter.digest = charterRefs[node.charter.id].digest;
    }
    if (node.loop?.id && loopRefs[node.loop.id]) {
      node.loop.revision = loopRefs[node.loop.id].revision;
      node.loop.digest = loopRefs[node.loop.id].digest;
    }
  }
  return copy;
}

/**
 * Boot a 100% real, isolated, zero-secret ephemeral Aegis v0.4.x Control Plane
 * seeded with real Charters, Runtimes, Loops, Multi-Charter Graph, encrypted
 * Vault placeholders, and an executed verified Queue run (with real PASS receipts).
 */
export async function startAegisSandbox() {
  const aegisBin = resolveAegisBin();
  const aegisRepo = resolveAegisRepo();
  const studioRoot = repoRoot();
  const aegisDir = path.join(studioRoot, "aegis");

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "aegis-sb-"));
  fs.chmodSync(root, 0o700);

  const stateDir = path.join(root, "state");
  const persistenceDir = path.join(stateDir, "persistence");
  const checkpointsDir = path.join(root, "checkpoints");
  const fixturesDir = path.join(root, "fixtures");
  const fakeHome = path.join(root, "home");
  const hermesInstall = path.join(root, "hermes-fixture");
  const hermesBinDir = path.join(hermesInstall, "venv", "bin");

  for (const d of [stateDir, persistenceDir, checkpointsDir, fixturesDir, fakeHome, hermesBinDir]) {
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  }

  const port = await findFreePort();
  const origin = `http://127.0.0.1:${port}`;
  const sockPath = path.join(root, "a.sock");
  const tokenPath = path.join(root, "api.token");
  fs.writeFileSync(tokenPath, crypto.randomBytes(48).toString("base64url") + "\n", { mode: 0o600 });

  const canaryPassword = crypto.randomBytes(18).toString("base64url");
  const userInfo = os.userInfo();
  const uid = String(userInfo.uid);
  const username = userInfo.username;

  // Fake Hermes gateway fixture (identical to Aegis verify-installed-fleet-vertical.py)
  const gatewayPath = path.join(hermesBinDir, "python");
  const gwScript = [
    "#!/bin/sh",
    "printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"method\":\"event\",\"params\":{\"type\":\"gateway.ready\",\"payload\":{}}}'",
    "IFS= read -r tools || exit 1",
    "printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":\"aegis-tools\",\"result\":{\"total\":0,\"sections\":[]}}'",
    "read create",
    "printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":\"create\",\"result\":{\"session_id\":\"sandbox-hermes-session\"}}'",
    "read prompt",
    "printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":\"prompt\",\"result\":{\"accepted\":true}}'",
    "printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"method\":\"event\",\"params\":{\"type\":\"message.start\",\"session_id\":\"sandbox-hermes-session\",\"payload\":{}}}'",
    "printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"method\":\"event\",\"params\":{\"type\":\"message.delta\",\"session_id\":\"sandbox-hermes-session\",\"payload\":{\"delta\":\"verified-candidate-receipt\"}}}'",
    "printf '%s\\n' '{\"jsonrpc\":\"2.0\",\"method\":\"event\",\"params\":{\"type\":\"message.complete\",\"session_id\":\"sandbox-hermes-session\",\"payload\":{\"status\":\"complete\",\"text\":\"verified-candidate-receipt\"}}}'",
    "while read rest; do :; done",
  ].join("\n") + "\n";
  fs.writeFileSync(gatewayPath, gwScript, { mode: 0o700 });

  const hermesExec = path.join(root, "hermes-fixture-bin");
  fs.writeFileSync(
    hermesExec,
    `#!/bin/sh\nif [ "\${1:-}" = "--version" ]; then\n  printf "Hermes Agent v0.18.2\\nInstall directory: ${hermesInstall}\\n"\n  exit 0\nfi\nexec sleep 3600\n`,
    { mode: 0o700 },
  );

  const agyStub = path.join(root, "agy-fixture-bin");
  fs.writeFileSync(agyStub, "#!/bin/sh\necho \"antigravity-cli 1.0.0\"\n", { mode: 0o700 });

  // 1. Initialize real Badger authority, principal auth, and bbolt KEK
  const goEnv = { ...process.env };
  execFileSync("go", ["run", "./scripts/demo-authority-init", path.join(persistenceDir, "authority-v1")], {
    cwd: aegisRepo,
    env: goEnv,
    stdio: "pipe",
  });

  const authInputPath = path.join(root, "principal-auth.json");
  writeJson600(authInputPath, { principal_id: "principal", password: canaryPassword });
  execFileSync("go", ["run", "./scripts/demo-principal-auth-init", authInputPath, stateDir], {
    cwd: aegisRepo,
    env: goEnv,
    stdio: "pipe",
  });
  fs.unlinkSync(authInputPath);

  const credDir = path.join(stateDir, "credentials");
  execFileSync("go", ["run", "./scripts/demo-credential-custody-init", credDir], {
    cwd: aegisRepo,
    env: goEnv,
    stdio: "pipe",
  });

  // 2. Write isolated aegis.yaml
  const configPath = path.join(root, "aegis.yaml");
  const configYaml = [
    `state_dir: ${stateDir}`,
    "runtime_default: hermes",
    `hermes_executable: ${hermesExec}`,
    "principal:",
    "  id: principal",
    "  name: Principal Operator",
    `  uid: "${uid}"`,
    `  user: ${username}`,
    "  auth_ttl: 15m",
    "api:",
    `  listen: 127.0.0.1:${port}`,
    `  unix_socket: ${sockPath}`,
    `  token_file: ${tokenPath}`,
    "  read_timeout: 15s",
    "  write_timeout: 30s",
    "  shutdown_timeout: 3s",
    "  max_body_bytes: 2097152",
    "  console:",
    `    origin: ${origin}`,
    "    max_page_size: 25",
    "audit:",
    `  checkpoint_dir: ${checkpointsDir}`,
    "credentials:",
    "  authority:",
    `    database: ${path.join(credDir, "authority.db")}`,
    "    deployment_id: deployment-sandbox-aegis-short",
    "    custody: host-file",
    `    kek_file: ${path.join(credDir, "authority.kek")}`,
  ].join("\n") + "\n";
  fs.writeFileSync(configPath, configYaml, { mode: 0o600 });

  const cliEnv = { ...process.env, HOME: fakeHome };
  delete cliEnv.AEGIS_PRINCIPAL_SESSION;
  delete cliEnv.AEGIS_AGENT_ID;
  delete cliEnv.AEGIS_AGENT_KEY_FILE;

  const runAegis = (args, opts = {}) => {
    const out = execFileSync(aegisBin, ["--config", configPath, ...args], {
      cwd: root,
      env: cliEnv,
      encoding: "utf8",
      input: opts.input,
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 30000,
    });
    return opts.raw ? out : JSON.parse(out);
  };

  // 3. Register real Runtimes (Antigravity + Laya)
  const rtAntigravityPath = path.join(fixturesDir, "rt-antigravity.json");
  writeJson600(rtAntigravityPath, {
    revision: {
      schema_version: "aegis.runtime.v1",
      runtime_id: "rt-antigravity",
      revision: 1,
      name: "Antigravity CLI Runtime",
      adapter_kind: "antigravity",
      ephemeral_policy: "aegis-owned-ephemeral",
      executable_path: agyStub,
      env_isolation: ["ANTIGRAVITY_DISABLE_SLASH_COMMANDS=1", "ANTIGRAVITY_SANDBOX=1", "ANTIGRAVITY_TOOL_PERMISSION=strict"],
      lanes: [
        { name: "neon-medium", provider: "antigravity", model: "gemini-4-neon", reasoning_effort: "medium" },
        { name: "neon-high", provider: "antigravity", model: "gemini-4-neon", reasoning_effort: "high" },
      ],
      owner_id: "principal",
    },
    initial_lifecycle: "enabled",
  });
  runAegis(["runtimes", "create", rtAntigravityPath]);

  const rtLayaPath = path.join(fixturesDir, "rt-gh-laya.json");
  writeJson600(rtLayaPath, {
    revision: {
      schema_version: "aegis.runtime.v1",
      runtime_id: "rt-gh-laya",
      revision: 1,
      name: "Laya Independent Verifier Runtime",
      adapter_kind: "laya-engine",
      ephemeral_policy: "controller-protected-process",
      env_isolation: ["DETERMINISTIC_VERDICT=1", "LAYA_PROTECTED_HOME=1", "NO_WORKSPACE_WRITE=1"],
      lanes: [{ name: "rubric", provider: "local", model: "laya-v1" }],
      owner_id: "principal",
    },
    initial_lifecycle: "enabled",
  });
  runAegis(["runtimes", "create", rtLayaPath]);

  // 4. Register a real proof-agent + provision + issue short-lived mandate so we can
  //    publish Loops/Graphs AND run a genuine verified Queue execution with PASS receipts!
  const nowIso = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const legacyCharterPath = path.join(fixturesDir, "agent-charter.json");
  writeJson600(legacyCharterPath, {
    schema_version: "aegis.dev/v1alpha1",
    agent_id: "aegis-verifier",
    name: "Aegis Verified Worker",
    revision: 1,
    runtime: { adapter: "hermes", runtime: "hermes-agent", version_constraint: ">=0.18.0", target: "aegis-owned-ephemeral" },
    stanzas: [
      {
        id: "principal",
        name: "Principal Operator Stanza",
        enabled: true,
        authentication: {
          methods: ["local-os"],
          selectors: [
            {
              kinds: ["human"],
              subject_ids: [`local-uid:${uid}`],
              principal_ids: ["principal"],
              issuers: ["local-os"],
              claims: {},
              environments: ["local"],
            },
          ],
          require_fresh: true,
          max_auth_age_seconds: 900,
        },
        grant: { capabilities: ["chat"], tools: ["no_mcp"] },
        scopes: { memory: ["ephemeral-session"], credentials: [] },
        session: { maximum_lifetime_seconds: 600, idle_timeout_seconds: 300, require_reauth: true, delegation: false },
        approval: { required_operations: ["provision"], maximum_lifetime_seconds: 300, single_use: true },
        information_flow: { cross_stanza: "deny" },
        hermes: { profile: "", persistent_home: false, mcp_servers: [], plugins: [], toolsets: ["no_mcp"], model: "verified-local", provider: "none" },
      },
    ],
    created_by: "principal",
    created_at: nowIso,
  });
  const importedCharter = runAegis(["charter", "import", legacyCharterPath]);

  const fleetFixture = {
    schema_version: "aegis.current-fleet.fixture.v1",
    fleet_id: "aegis-fleet",
    agents: [
      {
        source_id: "verified-worker",
        agent_id: "aegis-verifier",
        runtime: { adapter: "hermes", runtime: "hermes-agent", target: "aegis-owned-ephemeral" },
        ownership: { owner_id: "principal", accountability_id: "principal" },
        charter: { schema_version: "aegis.reference.revision.v1", id: "aegis-verifier", revision: 1, digest: importedCharter.digest },
        capability_declarations: ["fleet.execute"],
      },
    ],
  };
  const agentRegPath = path.join(fixturesDir, "agent-reg.json");
  writeJson600(agentRegPath, {
    fixture: fleetFixture,
    identity: { fleet_id: "aegis-fleet", kind: "current-fleet", source_id: "verified-worker" },
  });
  const registeredAgent = runAegis(["agents", "register", agentRegPath]);
  const agentRev = registeredAgent.agent.revision;

  const plan = runAegis(["plan", "preview", "aegis-verifier", "--revision", "1"]);
  const approval = runAegis(["approval", "request", plan.plan.id, "--ttl", "5m"]);
  runAegis(["approval", "approve", approval.id]);
  runAegis(["provision", plan.plan.id, approval.id]);
  const preview = runAegis(["session", "preview", "aegis-verifier", "--revision", "1", "--stanza", "principal"]);
  const session = runAegis(["session", "start", preview.mandate.id]);
  const authority = runAegis(["session", "authority", session.id]);

  // 5. Publish & activate all 4 real Charters v2 from shorts-studio/aegis/
  const charterRefs = {};
  for (const fname of ["ch-shorts-intake.json", "ch-shorts-author.json", "ch-shorts-renderer.json", "ch-shorts-verifier.json"]) {
    const doc = JSON.parse(fs.readFileSync(path.join(aegisDir, fname), "utf8"));
    const p = path.join(fixturesDir, fname);
    writeJson600(p, doc);
    const pub = runAegis(["charters", "publish", p]);
    const cid = pub.revision.charter_id;
    if (pub.lifecycle?.state !== "active") {
      runAegis(["charters", "activate", cid, "--revision", String(pub.revision.revision), "--reason", "sandbox demo"]);
    }
    charterRefs[cid] = { revision: pub.revision.revision, digest: pub.revision.digest };
  }

  // 6. Publish & activate all 4 real Loops v8 from shorts-studio/aegis/
  const loopRefs = {};
  for (const fname of ["shorts-spec-intake.json", "shorts-author-driver.json", "shorts-capture-render.json", "repo-verify-readonly.json"]) {
    const doc = JSON.parse(fs.readFileSync(path.join(aegisDir, fname), "utf8"));
    doc.agent_id = "aegis-verifier";
    doc.authority = authority;
    doc.publisher = { schema_version: "aegis.reference.revision.v1", id: "aegis-verifier", revision: 1, digest: agentRev.digest };
    const p = path.join(fixturesDir, fname);
    writeJson600(p, doc);
    const pub = runAegis(["loops", "publish", p]);
    const lid = pub.revision.loop_id;
    const actPath = path.join(fixturesDir, `act-${lid}.json`);
    writeJson600(actPath, {
      agent_id: "aegis-verifier",
      authority,
      publisher: { schema_version: "aegis.reference.revision.v1", id: "aegis-verifier", revision: 1, digest: agentRev.digest },
      loop: { schema_version: "aegis.reference.revision.v1", id: lid, revision: pub.revision.revision, digest: pub.revision.digest },
      state: "active",
      event_id: `activate-${lid}-r1`,
    });
    runAegis(["loops", "activate", lid, actPath]);
    loopRefs[lid] = { revision: pub.revision.revision, digest: pub.revision.digest };
  }

  // 7. Publish & activate real Multi-Charter Graph v2 (`shorts-factory-v2`)!
  const factoryDoc = patchGraphReferences(
    JSON.parse(fs.readFileSync(path.join(aegisDir, "shorts-factory.v2.json"), "utf8")),
    charterRefs,
    loopRefs,
  );
  factoryDoc.agent_id = "aegis-verifier";
  factoryDoc.authority = authority;
  const factoryPath = path.join(fixturesDir, "shorts-factory.v2.json");
  writeJson600(factoryPath, factoryDoc);
  const pubFactory = runAegis(["graphs", "publish", factoryPath]);
  runAegis(["graphs", "activate", "shorts-factory-v2", String(pubFactory.revision.revision), "--digest", pubFactory.revision.digest, "--reason", "sandbox demo"]);

  // 8. Store 3 encrypted placeholder records in real bbolt Credentials Vault (zero real secrets!)
  for (const [ref, kind] of [
    ["github/shorts-studio-deliver", "github_token"],
    ["runtime/antigravity-lane", "provider_api_key"],
    ["webhook/github-hmac", "webhook_secret"],
  ]) {
    runAegis(["secret", "put", ref, "--kind", kind, "--stdin"], {
      input: `sandbox-placeholder-not-a-real-secret-${ref}`,
      raw: true,
    });
  }

  // 9. Execute a REAL verified Queue run (fake Hermes gateway + real Artifact SHA-256 + PASS receipt!)
  const expectedDigest = "sha256:" + crypto.createHash("sha256").update("verified-candidate-receipt").digest("hex");
  const execLoopPath = path.join(fixturesDir, "verified-check-loop.json");
  writeJson600(execLoopPath, {
    authority,
    publisher: { schema_version: "aegis.reference.revision.v1", id: "aegis-verifier", revision: 1, digest: agentRev.digest },
    revision: {
      loop_id: "verified-check-loop",
      revision: 1,
      entry_step_id: "verify_artifact",
      inputs: [],
      outputs: [],
      steps: [
        {
          id: "verify_artifact",
          kind: "action",
          input_ports: [],
          output_ports: [],
          retry: { max_attempts: 1 },
          evidence_claims: [
            {
              claim: "verified-short-qc-receipt",
              media_type: "text/plain",
              expected_digest: expectedDigest,
              verifier_id: "aegis-artifact-verifier",
              policy_version: "aegis.dev/artifact-verification/v1",
            },
          ],
        },
        {
          id: "terminal_verified",
          kind: "terminal",
          input_ports: [],
          output_ports: [],
          retry: { max_attempts: 1 },
          terminal: { outcome: "succeeded", output_mappings: [] },
          evidence_claims: [],
        },
      ],
      transitions: [{ id: "t-verified", from_step_id: "verify_artifact", to_step_id: "terminal_verified", mappings: [] }],
      required_evidence: [{ claim: "verified-short-qc-receipt", producer_step_id: "verify_artifact" }],
    },
    idempotency_key: "sandbox-verified-loop-1",
  });
  const pubExecLoop = runAegis(["loops", "publish", execLoopPath]);
  const actExecLoopPath = path.join(fixturesDir, "act-verified-check-loop.json");
  writeJson600(actExecLoopPath, {
    authority,
    publisher: { schema_version: "aegis.reference.revision.v1", id: "aegis-verifier", revision: 1, digest: agentRev.digest },
    loop: { schema_version: "aegis.reference.revision.v1", id: "verified-check-loop", revision: 1, digest: pubExecLoop.revision.digest },
    event_id: "activate-verified-check-loop-1",
  });
  runAegis(["loops", "activate", "verified-check-loop", actExecLoopPath]);

  const execGraphPath = path.join(fixturesDir, "verified-delivery-graph.json");
  writeJson600(execGraphPath, {
    authority,
    revision: {
      graph_id: "verified-delivery-graph",
      revision: 1,
      inputs: [],
      outputs: [],
      nodes: [
        {
          id: "verify_and_deliver",
          participant: { schema_version: "aegis.reference.revision.v1", id: "aegis-verifier", revision: 1, digest: agentRev.digest },
          loop: { schema_version: "aegis.reference.revision.v1", id: "verified-check-loop", revision: 1, digest: pubExecLoop.revision.digest },
          inputs: [],
          outputs: [],
        },
      ],
      input_mappings: [],
      dependencies: [],
      output_mappings: [],
      admission_rules: [],
    },
    idempotency_key: "sandbox-verified-graph-1",
  });
  const pubExecGraph = runAegis(["graphs", "publish", execGraphPath]);

  const queueItemId = "q-aegis-verified-001";
  const subPath = path.join(fixturesDir, "submit-verified.json");
  writeJson600(subPath, {
    authority,
    graph: { schema_version: "aegis.reference.revision.v1", id: "verified-delivery-graph", revision: 1, digest: pubExecGraph.revision.digest },
    inputs: [],
    submission_id: "sub-aegis-verified-001",
    idempotency_key: "idem-aegis-verified-001",
    snapshot_id: "snap-aegis-verified-001",
    queue_item_id: queueItemId,
    graph_run_id: "run-aegis-verified-001",
    transition_id: "tr-queued-001",
    rejection_id: "rej-001",
    max_attempts: 1,
  });
  runAegis(["graphs", "submit", subPath]);

  const workPath = path.join(fixturesDir, "work-verified.json");
  writeJson600(workPath, {
    authority,
    queue_item_id: queueItemId,
    worker_id: "aegis-verified-worker",
    loop_execution_id: "lexec-aegis-verified-001",
    claim_id: "claim-aegis-verified-001",
    attempt_id: "att-aegis-verified-001",
    claim_transition_id: "tr-claimed-001",
    terminal_transition_id: "tr-terminal-001",
    disposition_id: "disp-aegis-verified-001",
    artifact_id: "art-aegis-verified-001",
    lease_duration: 60_000_000_000,
  });
  const processed = runAegis(["queue", "process", workPath]);
  if (processed?.disposition?.state !== "succeeded") {
    throw new Error(`Sandbox queue execution did not succeed: ${JSON.stringify(processed?.disposition)}`);
  }

  // 10. Start live Aegis Console server!
  const logFile = path.join(root, "serve.log");
  const logFd = fs.openSync(logFile, "w");
  const server = spawn(aegisBin, ["--config", configPath, "serve"], {
    cwd: root,
    env: cliEnv,
    stdio: ["ignore", logFd, logFd],
    detached: true,
  });
  server.unref();

  try {
    await waitHttpOk(`${origin}/console`, 15000);
  } catch (err) {
    try { server.kill("SIGTERM"); } catch {}
    const logs = fs.existsSync(logFile) ? fs.readFileSync(logFile, "utf8") : "";
    throw new Error(`Sandbox Aegis serve failed to start: ${err.message}\n${logs}`);
  }

  const stop = () => {
    try { if (server.pid) process.kill(-server.pid, "SIGKILL"); } catch {}
    try { server.kill("SIGKILL"); } catch {}
    try { fs.closeSync(logFd); } catch {}
    try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  };

  return {
    baseUrl: origin,
    canaryPassword,
    queueItemId,
    graphKey: "shorts-factory-v2:1",
    charterKey: "ch-shorts-author:1",
    stop,
  };
}
