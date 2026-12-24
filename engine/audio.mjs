import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const SR = 48000;

function writeWavStereo(filePath, left, right, sampleRate = SR) {
  const n = left.length;
  const numChannels = 2;
  const bytesPerSample = 2;
  const dataSize = n * numChannels * bytesPerSample;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * numChannels * bytesPerSample, 28);
  buf.writeUInt16LE(numChannels * bytesPerSample, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  let off = 44;
  for (let i = 0; i < n; i++) {
    const l = Math.max(-1, Math.min(1, left[i]));
    const r = Math.max(-1, Math.min(1, right[i]));
    buf.writeInt16LE(Math.round(l * 32767), off);
    buf.writeInt16LE(Math.round(r * 32767), off + 2);
    off += 4;
  }
  fs.writeFileSync(filePath, buf);
}

function deterministicNoise(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 - 1;
  };
}

export function synthesizeSfxWav(cue, filePath) {
  const rand = deterministicNoise(
    [...String(cue)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 17),
  );
  if (cue === 'key_click') {
    const dur = 0.045;
    const n = Math.floor(SR * dur);
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    const baseHz = 950 + (rand() * 0.5 + 0.5) * 420;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const env = Math.exp(-t * 150);
      const thock =
        (Math.sin(2 * Math.PI * baseHz * t) * 0.45 +
          Math.sin(2 * Math.PI * 260 * t) * 0.35 * Math.exp(-t * 90) +
          rand() * 0.25 * Math.exp(-t * 280)) *
        env *
        0.48;
      L[i] = thock;
      R[i] = thock * 0.96;
    }
    writeWavStereo(filePath, L, R);
    return dur;
  }
  if (cue === 'mech_tick') {
    const dur = 0.08;
    const n = Math.floor(SR * dur);
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const env = Math.exp(-t * 95);
      const click =
        (Math.sin(2 * Math.PI * 1950 * t) * 0.5 +
          Math.sin(2 * Math.PI * 3600 * t) * 0.35 +
          rand() * 0.25 * Math.exp(-t * 240)) *
        env *
        0.55;
      L[i] = click;
      R[i] = click * 0.95;
    }
    writeWavStereo(filePath, L, R);
    return dur;
  }
  if (cue === 'air_whoosh') {
    const dur = 0.38;
    const n = Math.floor(SR * dur);
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    let lpL = 0;
    let lpR = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const u = t / dur;
      const env = Math.sin(Math.PI * u) ** 1.6;
      const cutoff = 320 + 1800 * Math.sin(Math.PI * u);
      const alpha = Math.min(0.6, (2 * Math.PI * cutoff) / SR);
      lpL += alpha * (rand() - lpL);
      lpR += alpha * (rand() - lpR);
      L[i] = lpL * env * 0.55;
      R[i] = lpR * env * 0.55;
    }
    writeWavStereo(filePath, L, R);
    return dur;
  }
  if (cue === 'air_slice') {
    const dur = 0.3;
    const n = Math.floor(SR * dur);
    const L = new Float32Array(n);
    const R = new Float32Array(n);
    let lp = 0;
    for (let i = 0; i < n; i++) {
      const t = i / SR;
      const u = t / dur;
      const env = Math.sin(Math.PI * u) * Math.exp(-u * 2.2);
      const sweepHz = 1100 + 2600 * (1 - u);
      const noise = rand();
      lp += 0.22 * (noise - lp);
      const hp = noise - lp;
      const sig = (Math.sin(2 * Math.PI * sweepHz * t) * 0.22 + hp * 0.38) * env * 0.55;
      L[i] = sig;
      R[i] = sig * 0.94;
    }
    writeWavStereo(filePath, L, R);
    return dur;
  }
  // confirm_chime (warm major-9th soft chime)
  const dur = 0.65;
  const n = Math.floor(SR * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const freqs = [523.25, 659.25, 783.99, 1174.66]; // C5, E5, G5, D6
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const attack = Math.min(1, t / 0.015);
    const decay = Math.exp(-t * 5.2);
    let sum = 0;
    for (let k = 0; k < freqs.length; k++) {
      const delay = k * 0.025;
      if (t >= delay) {
        const dt = t - delay;
        sum += Math.sin(2 * Math.PI * freqs[k] * dt) * Math.exp(-dt * 4.5) * (0.3 / (k * 0.35 + 1));
      }
    }
    L[i] = sum * attack * decay * 0.85;
    R[i] = sum * attack * decay * 0.82;
  }
  writeWavStereo(filePath, L, R);
  return dur;
}

/**
 * Synthesize a warm, clean, subtle modern maker/tech backing bed (no harsh sonar pings).
 * Soft Rhodes-like chord progression (Cmaj9 -> Am9 -> Fmaj9 -> G6) with gentle brushed rhythm.
 */
export function synthesizeMusicBedWav(durationSec, filePath, bpm = 108) {
  const dur = Math.max(4, durationSec + 1.0);
  const n = Math.floor(SR * dur);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const beatSec = 60 / bpm;
  const barSec = beatSec * 4;
  const chords = [
    [130.81, 196.0, 246.94, 293.66, 329.63], // Cmaj9
    [110.0, 164.81, 220.0, 246.94, 261.63], // Am9
    [87.31, 174.61, 220.0, 261.63, 329.63], // Fmaj9
    [98.0, 196.0, 246.94, 293.66, 329.63], // G6
  ];
  const rand = deterministicNoise(424242);
  let hatLp = 0;

  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const barIdx = Math.floor(t / barSec) % chords.length;
    const barT = t % barSec;
    const chord = chords[barIdx];

    // Smooth crossfade envelope per bar so chord changes never click
    const barEnv = Math.min(1, barT / 0.18) * Math.min(1, (barSec - barT) / 0.18);
    // Gentle sidechain breathing on each quarter-note beat
    const beatT = t % beatSec;
    const pump = 0.78 + 0.22 * Math.min(1, beatT / 0.14);

    let padL = 0;
    let padR = 0;
    for (let k = 0; k < chord.length; k++) {
      const f = chord[k];
      // Warm fundamental + tiny 2nd harmonic (Rhodes character)
      const s1 = Math.sin(2 * Math.PI * f * t);
      const s2 = Math.sin(2 * Math.PI * (f * 2) * t) * 0.12 * Math.exp(-barT * 1.4);
      const voice = (s1 + s2) * (k === 0 ? 0.16 : 0.085);
      const pan = k % 2 === 0 ? 0.56 : 0.44;
      padL += voice * pan;
      padR += voice * (1 - pan);
    }

    // Soft muted sub kick on beats 1 and 3
    const twoBeatT = t % (beatSec * 2);
    const kickEnv = Math.exp(-twoBeatT * 26);
    const kickFreq = 52 + 65 * Math.exp(-twoBeatT * 45);
    const kick = Math.sin(2 * Math.PI * kickFreq * twoBeatT) * kickEnv * 0.16;

    // Very soft brushed off-beat tick
    const eighthT = (t + beatSec * 0.5) % beatSec;
    const noise = rand();
    hatLp += 0.35 * (noise - hatLp);
    const hat = (noise - hatLp) * Math.exp(-eighthT * 85) * 0.025;

    // Master fade-in (0.4s) & fade-out (1.0s)
    const masterFade = Math.min(1, t / 0.4) * Math.min(1, Math.max(0, (dur - t) / 1.0));
    L[i] = (padL * barEnv * pump + kick + hat) * masterFade;
    R[i] = (padR * barEnv * pump + kick + hat * 0.9) * masterFade;
  }
  writeWavStereo(filePath, L, R);
}

const PRONUNCIATIONS_PATH = new URL('./pronunciations.json', import.meta.url);
let cachedPronunciations = null;

export function loadPronunciationLexicon() {
  if (cachedPronunciations) return cachedPronunciations;
  const raw = JSON.parse(fs.readFileSync(PRONUNCIATIONS_PATH, 'utf8'));
  const compiled = (raw.spoken_replacements || []).map((rule) => ({
    re: new RegExp(rule.pattern, rule.flags || 'gi'),
    replace: String(rule.replace ?? ''),
  }));
  cachedPronunciations = {
    raw,
    spokenReplacements: compiled,
    asrEquivalents: raw.asr_equivalents || [],
  };
  return cachedPronunciations;
}

export function normalizeSpeechText(text) {
  let out = String(text || '');
  const { spokenReplacements } = loadPronunciationLexicon();
  for (const rule of spokenReplacements) {
    out = out.replace(rule.re, rule.replace);
  }
  return out
    .replace(/—/g, ', ')
    .replace(/\s+/g, ' ')
    .trim();
}

function padWavSilence(wavBuf, padSec = 0.14) {
  // Append trailing silence so Kokoro final syllables never clip at buffer boundary
  if (wavBuf.length < 44) return wavBuf;
  const sampleRate = wavBuf.readUInt32LE(24) || 24000;
  const blockAlign = wavBuf.readUInt16LE(32) || 2;
  const padBytes = Math.round(sampleRate * padSec) * blockAlign;
  const out = Buffer.concat([wavBuf, Buffer.alloc(padBytes)]);
  out.writeUInt32LE(out.length - 8, 4);
  const dataSize = wavBuf.readUInt32LE(40) + padBytes;
  out.writeUInt32LE(dataSize, 40);
  return out;
}

export function probeAudioDuration(audioPath) {
  const raw = execFileSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', audioPath],
    { encoding: 'utf8' },
  ).trim();
  return Number(raw) || 0;
}

/**
 * Generate per-scene Kokoro-82M neural TTS WAVs for every scene containing vo_text or text.
 */
export async function generateSceneVoiceovers({
  scenes,
  toolsNodeModules,
  outDir,
  voice = 'am_michael',
  speed = 1.08,
}) {
  const voicedScenes = scenes.filter((s) => Boolean((s.vo_text || s.text || '').trim()));
  if (voicedScenes.length === 0) return [];

  const kokoroModPath = path.join(toolsNodeModules, '@argo-video', 'cli', 'dist', 'tts', 'engines', 'kokoro.js');
  const { KokoroEngine } = await import(pathToFileURL(kokoroModPath).href);
  const engine = new KokoroEngine({ dtype: 'q8' });

  const results = [];
  for (let i = 0; i < voicedScenes.length; i++) {
    const entry = voicedScenes[i];
    const displayText = (entry.vo_text || entry.text || '').trim();
    const spokenText = normalizeSpeechText(displayText);
    const wavPath = path.join(outDir, `vo-${i}-${entry.scene}.wav`);
    const wavBuf = padWavSilence(await engine.generate(spokenText, { voice, speed }), 0.14);
    fs.writeFileSync(wavPath, wavBuf);
    const durationSec = probeAudioDuration(wavPath);
    results.push({
      scene: entry.scene,
      displayText,
      spokenText,
      wavPath,
      durationSec,
    });
  }
  return results;
}

/**
 * Mix synchronized Kokoro VO clips (or human VO WAV), transition SFX cues, and subtle music bed
 * into a broadcast-clean 48kHz stereo WAV ready to mux with the rendered MP4.
 */
export function buildMasterAudioTrack({
  durationSec,
  timingMsByScene,
  voClips,
  humanVoPath,
  sfxEvents,
  stageDir,
  outWavPath,
  musicBaseDb = -25,
  sfxDb = -16,
}) {
  const bedWav = path.join(stageDir, 'music-bed.wav');
  synthesizeMusicBedWav(durationSec, bedWav, 108);

  const inputs = ['-i', bedWav];
  const filterParts = [];
  const mixLabels = [];

  // 0: music bed (quiet, warm, subtle lift on final 2.2s outro)
  const baseLinear = Math.pow(10, musicBaseDb / 20).toFixed(4);
  const outroStart = Math.max(0, durationSec - 2.2).toFixed(2);
  filterParts.push(
    `[0:a]atrim=0:${durationSec.toFixed(3)},aresample=48000,aformat=channel_layouts=stereo,` +
      `volume='${baseLinear}*(1+0.45*between(t,${outroStart},${durationSec.toFixed(3)}))':eval=frame,` +
      `afade=t=out:st=${Math.max(0, durationSec - 0.8).toFixed(2)}:d=0.8[bed]`,
  );
  mixLabels.push('[bed]');

  // VO track: either staged human WAV or Kokoro per-scene WAVs aligned to Argo scene marks
  const voPlacements = [];
  if (humanVoPath && fs.existsSync(humanVoPath)) {
    const idx = inputs.length / 2;
    inputs.push('-i', humanVoPath);
    filterParts.push(
      `[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,highpass=f=85,loudnorm=I=-14:TP=-1.5:LRA=7[vo]`,
    );
    mixLabels.push('[vo]');
  } else if (voClips.length > 0) {
    let cursorSec = 0.08;
    const voSubLabels = [];
    for (let i = 0; i < voClips.length; i++) {
      const clip = voClips[i];
      const markSec =
        timingMsByScene && Number.isFinite(timingMsByScene[clip.scene])
          ? timingMsByScene[clip.scene] / 1000
          : cursorSec;
      // Never let consecutive VO clips overlap each other
      const startSec = Math.max(markSec + 0.08, cursorSec);
      const delayMs = Math.max(0, Math.round(startSec * 1000));
      const idx = inputs.length / 2;
      inputs.push('-i', clip.wavPath);
      const lbl = `vo${i}`;
      filterParts.push(
        `[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,highpass=f=85,adelay=${delayMs}|${delayMs}[${lbl}]`,
      );
      voSubLabels.push(`[${lbl}]`);
      voPlacements.push({
        scene: clip.scene,
        displayText: clip.displayText,
        startSec,
        endSec: startSec + clip.durationSec,
      });
      cursorSec = startSec + clip.durationSec + 0.22;
    }
    if (voSubLabels.length === 1) {
      filterParts.push(`${voSubLabels[0]}loudnorm=I=-14:TP=-1.5:LRA=7[vo]`);
    } else {
      filterParts.push(
        `${voSubLabels.join('')}amix=inputs=${voSubLabels.length}:duration=longest:normalize=0,` +
          `loudnorm=I=-14:TP=-1.5:LRA=7[vo]`,
      );
    }
    mixLabels.push('[vo]');
  }

  // SFX cues synced to scene starts (and optional per-cue volumeDb override)
  for (let i = 0; i < (sfxEvents || []).length; i++) {
    const ev = sfxEvents[i];
    const sfxPath = path.join(stageDir, `sfx-${i}-${ev.cue}.wav`);
    synthesizeSfxWav(ev.cue, sfxPath);
    const delayMs = Math.max(0, Math.round(ev.atSec * 1000));
    const gainDb = Number.isFinite(ev.gainDb) ? ev.gainDb : sfxDb;
    const gainLin = Math.pow(10, gainDb / 20).toFixed(4);
    const idx = inputs.length / 2;
    inputs.push('-i', sfxPath);
    const lbl = `sfx${i}`;
    filterParts.push(
      `[${idx}:a]aresample=48000,aformat=channel_layouts=stereo,volume=${gainLin},adelay=${delayMs}|${delayMs}[${lbl}]`,
    );
    mixLabels.push(`[${lbl}]`);
  }

  filterParts.push(
    `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:dropout_transition=0:normalize=0,` +
      `alimiter=limit=0.95[outa]`,
  );

  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      ...inputs,
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[outa]',
      '-t',
      durationSec.toFixed(3),
      '-ar',
      '48000',
      '-ac',
      '2',
      outWavPath,
    ],
    { stdio: 'inherit' },
  );

  return { voPlacements };
}
