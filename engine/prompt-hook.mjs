import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Render a crisp 2.4-second 1080x1920 animated Prompt / Idea Hook intro over a
 * blurred preview of frame 0 of the live product capture.
 *
 * Product-agnostic: works identically for Piton, Aegis, Cynder, or any campaign.
 */
export async function renderPromptHookIntro({
  promptText,
  badgeText,
  firstFrameJpgPath,
  toolsNodeModules,
  stageDir,
  outMp4Path,
  width = 1080,
  height = 1920,
  fps = 30,
  durationSec = 2.4,
}) {
  const cleanPrompt = String(promptText || '').trim();
  if (!cleanPrompt) return null;

  const pwPath = path.join(toolsNodeModules, 'playwright', 'index.mjs');
  const { chromium } = await import(pathToFileURL(pwPath).href);

  const bgB64 =
    firstFrameJpgPath && fs.existsSync(firstFrameJpgPath)
      ? fs.readFileSync(firstFrameJpgPath).toString('base64')
      : '';

  const framesDir = path.join(stageDir, 'prompt-hook-frames');
  fs.mkdirSync(framesDir, { recursive: true });

  // Render at 15fps (36 frames for 2.4s) then smoothly frame-duplicate to target fps (30fps)
  const renderFps = 15;
  const totalFrames = Math.round(durationSec * renderFps);
  const typeStartFrame = 3; // 0.20s
  const typeEndFrame = Math.max(typeStartFrame + 6, Math.round(totalFrames * 0.76)); // ~1.80s
  const sendFrame = Math.round(totalFrames * 0.82); // ~1.95s
  const keyClickTimesSec = [];

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
    const page = await context.newPage();

    const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${width}px;
    height: ${height}px;
    overflow: hidden;
    background: #0b1120;
    font-family: "Noto Sans", "Liberation Sans", sans-serif;
    color: #f8fafc;
  }
  .bg {
    position: absolute;
    inset: -24px;
    background-image: ${bgB64 ? `url("data:image/jpeg;base64,${bgB64}")` : 'none'};
    background-size: cover;
    background-position: center;
    filter: blur(16px) brightness(0.76) saturate(1.25);
    transform: scale(1.06);
  }
  .vignette {
    position: absolute;
    inset: 0;
    background:
      radial-gradient(circle at 50% 34%, rgba(245, 179, 27, 0.14) 0%, rgba(15, 23, 42, 0.44) 48%, rgba(15, 23, 42, 0.78) 100%);
  }
  .stage {
    position: relative;
    z-index: 2;
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 0 74px 220px 74px;
  }
  .eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 12px;
    padding: 12px 26px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.78);
    border: 1.5px solid rgba(245, 179, 27, 0.45);
    color: #f5b31b;
    font-size: 24px;
    font-weight: 800;
    letter-spacing: 0.14em;
    text-transform: uppercase;
    margin-bottom: 34px;
    box-shadow: 0 12px 36px rgba(0,0,0,0.45);
  }
  .dot {
    width: 12px;
    height: 12px;
    border-radius: 50%;
    background: #f5b31b;
    box-shadow: 0 0 14px #f5b31b;
  }
  .card {
    width: 100%;
    border-radius: 32px;
    background: rgba(15, 23, 42, 0.88);
    border: 2px solid rgba(148, 163, 184, 0.28);
    box-shadow: 0 32px 90px rgba(0, 0, 0, 0.65), 0 0 0 1px rgba(255,255,255,0.06) inset;
    padding: 40px 42px 34px 42px;
    transition: transform 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
  }
  .card.sending {
    border-color: rgba(245, 179, 27, 0.85);
    box-shadow: 0 28px 90px rgba(245, 179, 27, 0.28), 0 0 0 2px rgba(245, 179, 27, 0.4) inset;
    transform: scale(0.985);
  }
  .card-label {
    font-size: 22px;
    font-weight: 700;
    color: #94a3b8;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    margin-bottom: 22px;
  }
  .prompt-text {
    font-size: 44px;
    line-height: 1.32;
    font-weight: 700;
    color: #ffffff;
    min-height: 190px;
    word-wrap: break-word;
  }
  .cursor {
    display: inline-block;
    width: 5px;
    height: 46px;
    background: #f5b31b;
    margin-left: 6px;
    vertical-align: -6px;
    border-radius: 2px;
    box-shadow: 0 0 12px rgba(245, 179, 27, 0.8);
  }
  .footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-top: 30px;
    padding-top: 24px;
    border-top: 1px solid rgba(148, 163, 184, 0.18);
  }
  .hint {
    font-size: 23px;
    color: #94a3b8;
    font-weight: 600;
  }
  .run-btn {
    display: inline-flex;
    align-items: center;
    gap: 10px;
    padding: 15px 32px;
    border-radius: 16px;
    background: #1e293b;
    border: 1.5px solid rgba(148, 163, 184, 0.35);
    color: #cbd5e1;
    font-size: 26px;
    font-weight: 800;
    letter-spacing: 0.04em;
  }
  .run-btn.ready {
    background: #f5b31b;
    border-color: #fde68a;
    color: #0b1120;
    box-shadow: 0 10px 28px rgba(245, 179, 27, 0.42);
  }
  .run-btn.pressed {
    background: #fde68a;
    color: #0b1120;
    transform: scale(0.93);
    box-shadow: 0 0 36px rgba(245, 179, 27, 0.85);
  }
</style>
</head>
<body>
  <div class="bg"></div>
  <div class="vignette"></div>
  <div class="stage">
    <div class="eyebrow"><span class="dot"></span><span id="badge">${escapeHtml(badgeText || 'PROMPT → LIVE BUILD')}</span></div>
    <div class="card" id="card">
      <div class="card-label">Prompt</div>
      <div class="prompt-text"><span id="typed"></span><span class="cursor" id="cursor"></span></div>
      <div class="footer">
        <div class="hint" id="hint">Typing idea…</div>
        <div class="run-btn" id="btn">Run ↵</div>
      </div>
    </div>
  </div>
</body>
</html>`;

    await page.setContent(html, { waitUntil: 'load' });

    let prevLen = 0;
    for (let f = 0; f < totalFrames; f++) {
      let charCount = 0;
      if (f >= typeStartFrame) {
        const u = Math.min(1, (f - typeStartFrame) / Math.max(1, typeEndFrame - typeStartFrame));
        charCount = Math.round(cleanPrompt.length * u);
      }
      if (charCount > prevLen && f % 2 === 0) {
        keyClickTimesSec.push(Number((f / renderFps).toFixed(3)));
      }
      prevLen = charCount;

      const typed = cleanPrompt.slice(0, charCount);
      const isReady = f >= typeEndFrame;
      const isPressed = f >= sendFrame && f <= sendFrame + 2;
      const isSending = f >= sendFrame;
      const showCursor = !isSending && (f < typeEndFrame || f % 4 < 2);

      await page.evaluate(
        ({ typed, showCursor, isReady, isPressed, isSending }) => {
          document.getElementById('typed').textContent = typed;
          document.getElementById('cursor').style.opacity = showCursor ? '1' : '0';
          const btn = document.getElementById('btn');
          const card = document.getElementById('card');
          const hint = document.getElementById('hint');
          btn.className = 'run-btn' + (isPressed ? ' pressed' : isReady ? ' ready' : '');
          card.className = 'card' + (isSending ? ' sending' : '');
          hint.textContent = isSending ? 'Launching live build…' : isReady ? 'Ready' : 'Typing idea…';
        },
        { typed, showCursor, isReady, isPressed, isSending },
      );

      await page.screenshot({
        path: path.join(framesDir, `frame-${String(f).padStart(4, '0')}.png`),
        type: 'png',
      });
    }
  } finally {
    await browser.close();
  }

  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-framerate',
      String(renderFps),
      '-i',
      path.join(framesDir, 'frame-%04d.png'),
      '-vf',
      `fps=${fps},format=yuv420p`,
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-crf',
      '16',
      '-pix_fmt',
      'yuv420p',
      outMp4Path,
    ],
    { stdio: 'inherit' },
  );

  return {
    durationSec,
    keyClickTimesSec,
    sendClickSec: Number((sendFrame / renderFps).toFixed(3)),
  };
}
