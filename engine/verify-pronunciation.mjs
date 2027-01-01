#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadPronunciationLexicon } from './audio.mjs';
import { parseArgs } from './lib.mjs';

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from',
  'in', 'into', 'is', 'it', 'its', 'of', 'on', 'or', 'that', 'the',
  'this', 'to', 'we', 'with',
]);

const ONES = [
  'zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen',
  'seventeen', 'eighteen', 'nineteen',
];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function numberToWords(n) {
  if (!Number.isInteger(n) || n < 0 || n > 9999) return [String(n)];
  if (n < 20) return [ONES[n]];
  if (n < 100) {
    const t = TENS[Math.floor(n / 10)];
    const r = n % 10;
    return r ? [t, ONES[r]] : [t];
  }
  if (n >= 1900 && n <= 2099) {
    const hi = Math.floor(n / 100);
    const lo = n % 100;
    const parts = [...numberToWords(hi)];
    if (lo === 0) parts.push('hundred');
    else if (lo < 10) parts.push('oh', ONES[lo]);
    else parts.push(...numberToWords(lo));
    return parts;
  }
  if (n < 1000) {
    const h = Math.floor(n / 100);
    const r = n % 100;
    return r ? [ONES[h], 'hundred', ...numberToWords(r)] : [ONES[h], 'hundred'];
  }
  const th = Math.floor(n / 1000);
  const r = n % 1000;
  return r ? [...numberToWords(th), 'thousand', ...numberToWords(r)] : [...numberToWords(th), 'thousand'];
}

function normalizeTextForTokens(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/\b(?:p[\s-]+tawn|p[\s-]+tahn|pee[\s-]+tahn|petaun|piton|peton|peeton|peyton|pitan|pton)[\s-]*studio(?:\s*dot\s*|\.)com\b/g, 'piton studio dot com')
    .replace(/\b(?:p[\s-]+tawn|p[\s-]+tahn|pee[\s-]+tahn|petaun)[\s-]*studio\b/g, 'piton studio')
    .replace(/\bpitonstudio\.com\b/g, 'piton studio dot com')
    .replace(/\bv0\.2\.1\b/g, 'version 2 point 1')
    .replace(/\bv2\.1\b/g, 'version 2 point 1')
    .replace(/\b2\.1\b/g, '2 point 1')
    .replace(/\b(\d+)x(\d+)\b/g, '$1 by $2')
    .replace(/\b(\d+)a\b/g, '$1 amp')
    .replace(/\b(\d+)ft\b/g, '$1 foot')
    .replace(/\b(\d+)ga\b/g, '$1 gauge')
    .replace(/\b(\d+)mm\b/g, '$1 millimeter')
    .replace(/\b3d\b/g, '3 d')
    .replace(/\b2d\b/g, '2 d')
    .replace(/\bx-?ray\b/g, 'x ray')
    .replace(/['’]s\b/g, ' s')
    .replace(/n['’]t\b/g, ' not')
    .replace(/['’]re\b/g, ' are')
    .replace(/['’]ve\b/g, ' have')
    .replace(/['’]ll\b/g, ' will')
    .replace(/['’]m\b/g, ' am')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function tokenize(text) {
  const norm = normalizeTextForTokens(text);
  if (!norm) return [];
  return norm.split(/\s+/).filter(Boolean);
}

function expandNumbers(tokens) {
  const out = [];
  for (const tok of tokens) {
    if (/^\d+$/.test(tok)) {
      const n = Number(tok);
      if (n >= 0 && n <= 9999) {
        out.push(...numberToWords(n));
        continue;
      }
    }
    out.push(tok);
  }
  return out;
}

function buildEquivalenceMap(groups) {
  const map = new Map();
  const addPair = (a, b) => {
    const ka = a.toLowerCase();
    const kb = b.toLowerCase();
    if (!map.has(ka)) map.set(ka, new Set([ka]));
    map.get(ka).add(kb);
  };
  for (const group of groups || []) {
    const clean = group.map((w) => String(w).toLowerCase().replace(/[^a-z0-9]/g, '')).filter(Boolean);
    for (const a of clean) {
      for (const b of clean) {
        addPair(a, b);
      }
    }
  }
  return map;
}

function tokensEquivalent(a, b, equivMap) {
  if (a === b) return true;
  if (equivMap.get(a)?.has(b)) return true;
  if (equivMap.get(b)?.has(a)) return true;
  return false;
}

/**
 * Resolve Whisper CLI binary on PATH or standard user-local install location.
 */
export function resolveWhisperBin(overrideBin) {
  const candidates = [
    overrideBin,
    process.env.WHISPER_BIN,
    '/home/silas/.local/bin/whisper',
    'whisper',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (bin.includes('/')) {
      if (fs.existsSync(bin)) return bin;
    } else {
      const res = spawnSync('which', [bin], { encoding: 'utf8' });
      if (res.status === 0 && res.stdout.trim()) return res.stdout.trim();
    }
  }
  return null;
}

/**
 * Align expected token list against Whisper-heard token list using LCS/DP,
 * supporting 1-to-2 compound splits (e.g. "open sourced" <-> "opensourced",
 * "pee tahn" <-> "piton", "kitchenette" <-> "kitchen net") and exact
 * pronunciation equivalents from engine/pronunciations.json.
 */
export function alignExpectedVsHeard(expectedWords, heardWords, asrEquivalents) {
  const equivMap = buildEquivalenceMap(asrEquivalents);
  const exp = expandNumbers(expectedWords);
  const hrd = expandNumbers(heardWords);

  // Also allow matching a single token against a joined adjacent pair (e.g. "pee"+"tahn" -> "peetahn")
  const n = exp.length;
  const m = hrd.length;
  // dp[i][j] = max matched expected words in exp[0..i-1] vs hrd[0..j-1]
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  const choice = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));
  // choice codes: 1=skip exp, 2=skip hrd, 3=1:1 match, 4=1 exp : 2 hrd match, 5=2 exp : 1 hrd match

  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      let best = dp[i - 1][j];
      let c = 1;
      if (dp[i][j - 1] > best) {
        best = dp[i][j - 1];
        c = 2;
      }
      if (tokensEquivalent(exp[i - 1], hrd[j - 1], equivMap)) {
        const val = dp[i - 1][j - 1] + 1;
        if (val >= best) {
          best = val;
          c = 3;
        }
      }
      if (j >= 2) {
        const joinedHrd = hrd[j - 2] + hrd[j - 1];
        if (tokensEquivalent(exp[i - 1], joinedHrd, equivMap)) {
          const val = dp[i - 1][j - 2] + 1;
          if (val > best) {
            best = val;
            c = 4;
          }
        }
      }
      if (i >= 2) {
        const joinedExp = exp[i - 2] + exp[i - 1];
        if (tokensEquivalent(joinedExp, hrd[j - 1], equivMap)) {
          const val = dp[i - 2][j - 1] + 2;
          if (val > best) {
            best = val;
            c = 5;
          }
        }
      }
      dp[i][j] = best;
      choice[i][j] = c;
    }
  }

  // Backtrack to locate matched indices & heard slots for unmatched expected words
  const matchedExp = new Uint8Array(n);
  const expToHrd = new Int32Array(n).fill(-1);
  let i = n;
  let j = m;
  while (i > 0 && j > 0) {
    const c = choice[i][j];
    if (c === 3) {
      matchedExp[i - 1] = 1;
      expToHrd[i - 1] = j - 1;
      i -= 1;
      j -= 1;
    } else if (c === 4) {
      matchedExp[i - 1] = 1;
      expToHrd[i - 1] = j - 2;
      i -= 1;
      j -= 2;
    } else if (c === 5) {
      matchedExp[i - 1] = 1;
      matchedExp[i - 2] = 1;
      expToHrd[i - 1] = j - 1;
      expToHrd[i - 2] = j - 1;
      i -= 2;
      j -= 1;
    } else if (c === 1) {
      i -= 1;
    } else {
      j -= 1;
    }
  }

  let matchedCount = 0;
  const unmatched = [];
  for (let k = 0; k < n; k++) {
    if (matchedExp[k]) {
      matchedCount++;
    } else {
      // Find nearest matched neighbors in heard stream to show what Whisper actually heard here
      let prevH = 0;
      for (let p = k - 1; p >= 0; p--) {
        if (expToHrd[p] >= 0) {
          prevH = expToHrd[p] + 1;
          break;
        }
      }
      let nextH = m;
      for (let q = k + 1; q < n; q++) {
        if (expToHrd[q] >= 0) {
          nextH = expToHrd[q];
          break;
        }
      }
      const heardWindow = hrd.slice(Math.max(0, prevH), Math.min(m, Math.max(prevH + 2, nextH))).join(' ');
      const word = exp[k];
      unmatched.push({
        index: k,
        expected: word,
        heard_nearby: heardWindow || '(omitted)',
        is_content_word: word.length >= 4 && !STOP_WORDS.has(word),
      });
    }
  }

  const ratio = n > 0 ? matchedCount / n : 1;
  const suspectWords = unmatched.filter((u) => u.is_content_word);
  return {
    total_expected_words: n,
    matched_words: matchedCount,
    word_match_ratio: Number(ratio.toFixed(4)),
    unmatched_words: unmatched,
    suspect_words: suspectWords,
  };
}

/**
 * Run local Whisper ASR on the rendered MP4/WAV and compare against scenes.json expected VO.
 */
export function verifyPronunciation({
  mp4Path,
  scenes,
  model = 'base.en',
  minMatchRatio = 0.90,
  maxSuspectContentWords = 1,
  whisperBin,
}) {
  const voiced = (scenes || []).filter((s) => Boolean((s.vo_text || s.text || '').trim()));
  if (voiced.length === 0) {
    return { verified: true, skipped: true, reason: 'no_vo_text' };
  }

  const bin = resolveWhisperBin(whisperBin);
  if (!bin) {
    return {
      verified: false,
      skipped: false,
      error: 'whisper_binary_not_found (install openai-whisper or set WHISPER_BIN)',
    };
  }

  const expectedText = voiced.map((s) => String(s.vo_text || s.text || '').trim()).join(' ');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'shorts-whisper-'));
  try {
    const res = spawnSync(
      bin,
      [
        mp4Path,
        '--model', model,
        '--language', 'en',
        '--fp16', 'False',
        '--threads', '4',
        '--beam_size', '1',
        '--best_of', '1',
        '--output_format', 'json',
        '--output_dir', tmpDir,
      ],
      {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: (() => {
          let realHome = os.homedir();
          try { realHome = os.userInfo().homedir || realHome; } catch {}
          return {
            ...process.env,
            HOME: realHome,
            PYTHONUSERBASE: path.join(realHome, '.local'),
            XDG_CACHE_HOME: process.env.XDG_CACHE_HOME || path.join(realHome, '.cache'),
          };
        })(),
      },
    );
    if (res.status !== 0) {
      throw new Error(`whisper failed (exit ${res.status}): ${(res.stderr || res.stdout || '').trim()}`);
    }
    const baseName = path.basename(mp4Path, path.extname(mp4Path));
    const jsonPath = path.join(tmpDir, `${baseName}.json`);
    if (!fs.existsSync(jsonPath)) {
      throw new Error(`whisper output json missing: ${jsonPath}`);
    }
    const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    const heardText = String(parsed.text || '').trim();
    const lexicon = loadPronunciationLexicon();
    const expectedTokens = tokenize(expectedText);
    const heardTokens = tokenize(heardText);
    const aligned = alignExpectedVsHeard(expectedTokens, heardTokens, lexicon.asrEquivalents);

    const passedRatio = aligned.word_match_ratio >= minMatchRatio;
    const passedSuspects = aligned.suspect_words.length <= maxSuspectContentWords;
    const verified = passedRatio && passedSuspects;

    return {
      verified,
      whisper_model: model,
      min_match_ratio: minMatchRatio,
      max_suspect_content_words: maxSuspectContentWords,
      word_match_ratio: aligned.word_match_ratio,
      matched_words: aligned.matched_words,
      total_expected_words: aligned.total_expected_words,
      suspect_words: aligned.suspect_words,
      expected_text: expectedText,
      heard_text: heardText,
      ...(!verified
        ? {
            failure_reason: !passedRatio
              ? `word_match_ratio ${aligned.word_match_ratio} < ${minMatchRatio}`
              : `${aligned.suspect_words.length} suspect mispronounced content words > max ${maxSuspectContentWords}: ${aligned.suspect_words.map((w) => `${w.expected}->"${w.heard_nearby}"`).join(', ')}`,
          }
        : {}),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function cliMain() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.mp4 || !args.scenes) {
    throw new Error('Usage: node engine/verify-pronunciation.mjs --mp4 <final.mp4> --scenes <scenes.json> [--model base.en] [--min-match 0.88] [--max-suspect 2]');
  }
  const scenes = JSON.parse(fs.readFileSync(args.scenes, 'utf8'));
  const result = verifyPronunciation({
    mp4Path: args.mp4,
    scenes,
    model: args.model || 'base.en',
    minMatchRatio: args['min-match'] ? Number(args['min-match']) : 0.88,
    maxSuspectContentWords: args['max-suspect'] ? Number(args['max-suspect']) : 2,
    whisperBin: args['whisper-bin'],
  });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (!result.verified) {
    process.exit(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  cliMain();
}
