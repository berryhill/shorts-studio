# Shorts Studio (`berryhill/shorts-studio`)

Product-agnostic, multi-product vertical **9:16 Shorts factory** orchestrated by Aegis `v2` Graphs (`shorts-factory-v2`) and powered by MIT-licensed open-source tools (`@argo-video/cli` + `ffmpeg`).

## Design Principles
- **Zero edits to target product repositories:** `berryhill/piton`, `berryhill/aegis`, `berryhill/cynder`, etc. are never modified for marketing scripts, audio beds, or video demos.
- **One Graph, many products:** All 4 Charters in `aegis/` allowlist `repo.allow:berryhill/shorts-studio` only. Product-specific URLs, framing modes, and factual guardrails live strictly under `campaigns/<product>/`.
- **Fail-closed provenance:** `engine/render.mjs` stamps `demo_sha256`, `scenes_sha256`, `spec_sha256`, and `final_mp4_sha256` into `$SHORTS_OUT_DIR/<product>/<video_id>/qc-receipt.json`; `engine/verify-qc.mjs` independently hashes candidate source files and runs `ffprobe` + `blackdetect`.

## Quick Local Run

```bash
# Piton short (live :8445)
node engine/preflight.mjs --product piton --spec campaigns/piton/specs/video-08.spec.json
node engine/validate-demo.mjs --product piton --spec campaigns/piton/specs/video-08.spec.json --dir campaigns/piton/video-08/
node engine/render.mjs --product piton --spec campaigns/piton/specs/video-08.spec.json --dir campaigns/piton/video-08/
node engine/verify-qc.mjs --product piton --spec campaigns/piton/specs/video-08.spec.json --dir campaigns/piton/video-08/

# Aegis short (live :8444/console)
node engine/preflight.mjs --product aegis --spec campaigns/aegis/specs/video-01.spec.json
node engine/validate-demo.mjs --product aegis --spec campaigns/aegis/specs/video-01.spec.json --dir campaigns/aegis/video-01/
node engine/render.mjs --product aegis --spec campaigns/aegis/specs/video-01.spec.json --dir campaigns/aegis/video-01/
node engine/verify-qc.mjs --product aegis --spec campaigns/aegis/specs/video-01.spec.json --dir campaigns/aegis/video-01/

# Generate an Aegis SubmitGraphInput payload (max_attempts: 1)
node aegis/make-submit.mjs --product piton --video video-08 --out /tmp/submit-piton-v08.json
```
