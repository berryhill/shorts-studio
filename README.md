# Shorts Studio (`berryhill/shorts-studio`)

Product-agnostic, multi-product vertical **9:16 Shorts factory** orchestrated by Aegis `v2` Graphs (`shorts-factory-v2`) and powered by MIT-licensed open-source tools (`@argo-video/cli` + `ffmpeg`).

## Design Principles
- **Zero edits to target product repositories:** `berryhill/piton`, `berryhill/aegis`, `berryhill/cynder`, etc. are never modified for marketing scripts, audio beds, or video demos.
- **One Graph, many products:** All 4 Charters in `aegis/` allowlist `repo.allow:berryhill/shorts-studio` only. Product-specific URLs, framing modes, and factual guardrails live strictly under `campaigns/<product>/`.
- **Fail-closed provenance:** `engine/render.mjs` stamps `demo_sha256`, `scenes_sha256`, `spec_sha256`, and `final_mp4_sha256` into `$SHORTS_OUT_DIR/<product>/<video_id>/qc-receipt.json`; `engine/verify-qc.mjs` independently hashes candidate source files and runs `ffprobe` + `blackdetect`.

## Start a New Short from a 1-Line Prompt / Idea

```sh
# 1. Authenticate as principal (15-minute fresh window)
eval "$(/home/silas/.local/bin/aegis --config /home/silas/.aegis/aegis.yaml auth login)"

# 2. Launch a brand-new Short from a 1-line prompt (creates spec on an isolated branch,
#    opens the video with an animated typing Prompt Hook, lets Aegis author demo.ts/VO/captions,
#    captures live UI, renders 1080x1920 MP4, and runs independent QC):
node aegis/new-short.mjs --product piton --prompt "Build a reinforced concrete pier foundation with rebar X-Ray and zero clashes — in Chrome." --video pier-xray --run
```

## Live Aegis `shorts-factory-v2` Bootstrap & Run

```bash
# 1. Authenticate as principal (issues a 15-minute AEGIS_PRINCIPAL_SESSION)
eval "$(/home/silas/.local/bin/aegis --config /home/silas/.aegis/aegis.yaml auth login)"

# 2. Idempotently publish & activate all 4 Charters, 4 Loops, and shorts-factory-v2 Graph,
#    then submit + process Piton and Aegis Shorts through the live Execution Queue:
node aegis/bootstrap.mjs --github-identity gh:silaswester --run piton:video-08,aegis:video-01
```

Options:
- Use `--github-identity cred:github-shorts-studio` to resolve a vault-bound GitHub token instead of `gh:silaswester`.
- Use `--dry-run` to inspect registered runtimes/agents before publishing.
- Use `--allow-fallback` for hybrid specs (such as `piton:video-01`) when raw clips are not yet staged.
- Use `--antigravity-runtime`, `--author-lane`, `--render-lane`, `--laya-runtime`, `--rubric-lane` if your target Aegis uses non-default runtime/lane IDs.

## Quick Local Engine Run (No Aegis Required)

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

# Generate a standalone SubmitGraphInput payload (max_attempts: 1)
node aegis/make-submit.mjs --product piton --video video-08 --out /tmp/submit-piton-v08.json
```
