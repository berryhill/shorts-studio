#!/usr/bin/env bash
set -euo pipefail

AGENT_ID="${1:-agy-shorts}"
KEY_FILE="${AEGIS_AGENT_KEY_FILE:-/home/silas/.aegis/${AGENT_ID}.key}"
AEGIS_BIN="${AEGIS_BIN:-/home/silas/.local/bin/aegis}"
AEGIS_CONFIG="${AEGIS_CONFIG:-/home/silas/.aegis/aegis.yaml}"
AEGIS_TARGET="${AEGIS_TARGET:-https://silas-workstation.taild7c550.ts.net:8444}"

mkdir -p "$(dirname "$KEY_FILE")"

PUB_HEX="$(node -e '
const crypto = require("crypto");
const fs = require("fs");
const keyPath = process.argv[1];
let pub;
if (fs.existsSync(keyPath)) {
  const priv = crypto.createPrivateKey(fs.readFileSync(keyPath));
  pub = crypto.createPublicKey(priv);
} else {
  const pair = crypto.generateKeyPairSync("ed25519");
  fs.writeFileSync(keyPath, pair.privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  pub = pair.publicKey;
}
fs.chmodSync(keyPath, 0o600);
process.stdout.write(pub.export({ type: "spki", format: "der" }).subarray(-32).toString("hex"));
' "$KEY_FILE")"

# Always mint a fresh principal session (avoids 403 from stale >15m shell tokens).
unset AEGIS_PRINCIPAL_SESSION AEGIS_AGENT_ID AEGIS_AGENT_KEY_FILE
eval "$("$AEGIS_BIN" --config "$AEGIS_CONFIG" auth login)"

"$AEGIS_BIN" \
  --config "$AEGIS_CONFIG" \
  --target "$AEGIS_TARGET" \
  agents enroll \
  --agent-id "$AGENT_ID" \
  --name "Antigravity Shorts Runner" \
  --public-key "$PUB_HEX" \
  --scope fleet.definitions.read \
  --scope fleet.queue.submit:shorts-factory-v2 \
  --scope fleet.queue.submit:shorts-iterate-v2 \
  --scope fleet.queue.read

echo ""
echo "Enrolled external agent '${AGENT_ID}' (key: ${KEY_FILE})"
