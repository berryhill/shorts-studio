import fs from 'node:fs';

function formatAssTime(sec) {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const whole = Math.floor(rem);
  const cs = Math.min(99, Math.round((rem - whole) * 100));
  return `${h}:${String(m).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escapeAss(text) {
  return String(text || '')
    .replace(/\\/g, '\\\\')
    .replace(/\{/g, '\\{')
    .replace(/\}/g, '\\}')
    .replace(/\n/g, '\\N');
}

function wrapBalancedTwoLines(text, maxLineChars = 19) {
  const clean = String(text || '').trim().replace(/\s+/g, ' ');
  if (clean.length <= maxLineChars) return [clean];
  const words = clean.split(' ');
  let bestSplit = Math.ceil(words.length / 2);
  let bestScore = Infinity;
  for (let i = 1; i < words.length; i++) {
    const a = words.slice(0, i).join(' ');
    const b = words.slice(i).join(' ');
    const score = Math.abs(a.length - b.length) + Math.max(0, a.length - maxLineChars) * 3 + Math.max(0, b.length - maxLineChars) * 3;
    if (score < bestScore) {
      bestScore = score;
      bestSplit = i;
    }
  }
  return [words.slice(0, bestSplit).join(' '), words.slice(bestSplit).join(' ')];
}

function formatHeadlineAss(text) {
  const lines = wrapBalancedTwoLines(text.toUpperCase(), 19);
  const lastLine = lines[lines.length - 1];
  const lastWords = lastLine.split(' ');
  const accent = lastWords.pop();
  const rebuiltLast = lastWords.length
    ? `${escapeAss(lastWords.join(' '))} {\\c&H001BB3F5&}${escapeAss(accent)}{\\c&H00FFFFFF&}`
    : `{\\c&H001BB3F5&}${escapeAss(accent)}{\\c&H00FFFFFF&}`;
  if (lines.length === 1) return rebuiltLast;
  return `${escapeAss(lines[0])}\\N${rebuiltLast}`;
}

function chunkWords(text, maxPerChunk = 4) {
  const words = String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const chunks = [];
  for (let i = 0; i < words.length; i += maxPerChunk) {
    chunks.push(words.slice(i, i + maxPerChunk).join(' '));
  }
  return chunks;
}

/**
 * Build a bold, high-contrast 1080x1920 ASS subtitle file placed strictly inside
 * the spec's safe zone (above Shorts/Reels bottom UI and clear of right-side icons).
 */
export function writeKineticAssSubtitles({
  outPath,
  durationSec,
  scenes,
  timingMsByScene,
  voPlacements,
  width = 1080,
  height = 1920,
}) {
  const header = `[Script Info]
ScriptType: v4.00+
PlayResX: ${width}
PlayResY: ${height}
ScaledBorderAndShadow: yes
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Headline,Noto Sans,56,&H00FFFFFF,&H001BB3F5,&H000D1117,&H90000000,-1,0,0,0,100,100,0,0,1,5,3,2,90,90,455,1
Style: Spoken,Noto Sans,42,&H00F1F5F9,&H001BB3F5,&H000D1117,&H80000000,-1,0,0,0,100,100,0,0,1,4,2,2,90,90,335,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

  const events = [];

  // 1. Beat Headlines synced cleanly to scene starts
  for (let i = 0; i < scenes.length; i++) {
    const entry = scenes[i];
    const headline = (entry.caption || entry.overlay?.text || '').trim();
    if (!headline) continue;
    const startSec =
      timingMsByScene && Number.isFinite(timingMsByScene[entry.scene])
        ? timingMsByScene[entry.scene] / 1000
        : (i * durationSec) / Math.max(1, scenes.length);
    const nextEntry = scenes[i + 1];
    const nextStartSec =
      nextEntry && timingMsByScene && Number.isFinite(timingMsByScene[nextEntry.scene])
        ? timingMsByScene[nextEntry.scene] / 1000
        : durationSec;
    const endSec = Math.min(durationSec - 0.05, Math.max(startSec + 1.5, nextStartSec - 0.1));
    const pop = `{\\fscx90\\fscy90\\t(0,110,\\fscx100\\fscy100)}`;
    events.push(
      `Dialogue: 2,${formatAssTime(startSec)},${formatAssTime(endSec)},Headline,,0,0,0,,${pop}${formatHeadlineAss(headline)}`,
    );
  }

  // 2. Kinetic Spoken Captions timed cleanly across each Kokoro VO segment
  for (const vo of voPlacements || []) {
    const chunks = chunkWords(vo.displayText, 4);
    if (chunks.length === 0) continue;
    const totalWords = chunks.reduce((a, c) => a + c.split(/\s+/).length, 0);
    const voDur = Math.max(0.5, vo.endSec - vo.startSec);
    let cursor = vo.startSec;
    for (let k = 0; k < chunks.length; k++) {
      const w = chunks[k].split(/\s+/).length;
      const sliceDur = (voDur * w) / Math.max(1, totalWords);
      const t0 = cursor;
      const t1 = Math.min(durationSec - 0.05, cursor + sliceDur);
      cursor = t1;
      const pop = `{\\fscx95\\fscy95\\t(0,75,\\fscx100\\fscy100)}`;
      events.push(
        `Dialogue: 1,${formatAssTime(t0)},${formatAssTime(t1)},Spoken,,0,0,0,,${pop}${escapeAss(chunks[k].toUpperCase())}`,
      );
    }
  }

  fs.writeFileSync(outPath, header + events.join('\n') + '\n');
  return events.length;
}
