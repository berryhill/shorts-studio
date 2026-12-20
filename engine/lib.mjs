import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(tok);
    }
  }
  return args;
}

export function repoRoot() {
  return process.cwd();
}

export function resolveToolsNodeModules() {
  const candidates = [
    process.env.SHORTS_TOOLS_NODE_MODULES,
    path.join(repoRoot(), 'node_modules'),
    '/home/silas/.local/share/shorts-studio-tools/node_modules',
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, '@argo-video', 'cli', 'bin', 'argo.js'))) {
      return dir;
    }
  }
  throw new Error(
    `Unable to locate @argo-video/cli in SHORTS_TOOLS_NODE_MODULES or local node_modules (checked: ${candidates.join(', ')})`
  );
}

export function resolveOutDir() {
  return process.env.SHORTS_OUT_DIR || '/home/silas/Videos/shorts';
}

export function resolveVideoOutDir(product, videoId) {
  return path.join(resolveOutDir(), product, videoId);
}

export function readJson(filePath) {
  const full = path.isAbsolute(filePath) ? filePath : path.join(repoRoot(), filePath);
  if (!fs.existsSync(full)) {
    throw new Error(`Missing JSON file: ${filePath}`);
  }
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

export function loadCampaignContext({ product, specPath }) {
  if (!product) throw new Error('--product is required');
  if (!specPath) throw new Error('--spec is required');
  const productConfigPath = path.join('campaigns', product, 'product.json');
  const guardrailsPath = path.join('campaigns', product, 'guardrails.json');
  const productConfig = readJson(productConfigPath);
  const guardrails = readJson(guardrailsPath);
  const spec = readJson(specPath);
  const videoId = spec.video_id;
  if (!videoId || typeof videoId !== 'string') {
    throw new Error(`Spec ${specPath} missing video_id`);
  }
  return {
    product,
    videoId,
    specPath,
    productConfigPath,
    guardrailsPath,
    productConfig,
    guardrails,
    spec,
  };
}

export function sha256Bytes(buf) {
  return 'sha256:' + crypto.createHash('sha256').update(buf).digest('hex');
}

export function sha256File(filePath) {
  const full = path.isAbsolute(filePath) ? filePath : path.join(repoRoot(), filePath);
  return sha256Bytes(fs.readFileSync(full));
}

export function resolveDemoFiles(dirArg) {
  const dir = path.isAbsolute(dirArg) ? dirArg : path.join(repoRoot(), dirArg);
  const demoPath = path.join(dir, 'demo.ts');
  const scenesPath = path.join(dir, 'scenes.json');
  const postCopyPath = path.join(dir, 'post-copy.md');
  const voScriptPath = path.join(dir, 'vo-script.txt');
  return { dir, demoPath, scenesPath, postCopyPath, voScriptPath };
}
