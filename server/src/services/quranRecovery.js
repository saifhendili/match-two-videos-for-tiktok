import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env.js';
import { runFfmpeg } from './ffmpeg.js';
import { arabicSearchForms, matchQuranRecitation } from './quranMatcher.js';

/** Build a bounded source-only vocabulary near the already identified passage. */
export function recoveryVocabulary(corpus, location) {
  if (!location?.to || !Number.isInteger(location.lastWord)) return [];
  const [surah, ayah] = location.to.split(':').map(Number);
  const vocabulary = [];
  for (let current = ayah - 1; current <= ayah + 1; current += 1) {
    const reference = `${surah}:${current}`;
    const text = corpus.verses.get(reference);
    if (!text) continue;
    const words = text.split(' ');
    const from = current < ayah ? Math.max(0, words.length - 12) : current === ayah ? Math.max(0, location.lastWord - 17) : 0;
    const to = current < ayah ? words.length : current === ayah ? Math.min(words.length, location.lastWord + 16) : Math.min(12, words.length);
    for (let index = from; index < to; index += 1) {
      if (!arabicSearchForms(words[index]).length) continue;
      vocabulary.push({ id: vocabulary.length, text: words[index], reference, wordIndex: index + 1 });
    }
  }
  return vocabulary;
}

const sameWord = (a, b) => arabicSearchForms(a).some((form) => arabicSearchForms(b).includes(form));

/** Validate returned IDs/timings; free-form model wording is never accepted. */
export function validateRecovery(response, vocabulary, original, duration) {
  if (response?.verified !== true || !Array.isArray(response.words) || !response.words.length || !original.length) {
    throw new Error('The second listening pass could not verify the recitation.');
  }
  let previousEnd = 0;
  const words = response.words.map((word) => {
    if (!Number.isInteger(word.wordId) || !vocabulary[word.wordId] || typeof word.start !== 'number' || typeof word.end !== 'number' ||
      !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < previousEnd || word.end <= word.start || word.end > duration) {
      throw new Error('The second listening pass returned invalid word IDs or timing.');
    }
    previousEnd = word.end;
    return { text: vocabulary[word.wordId].text, start: word.start, end: word.end };
  });
  // The second pass must agree with substantial independent recognition evidence.
  // Do not accept an unrelated passage just because it came from the vocabulary.
  const dp = Array.from({ length: original.length + 1 }, () => new Uint16Array(words.length + 1));
  for (let i = 1; i <= original.length; i += 1) {
    for (let j = 1; j <= words.length; j += 1) {
      dp[i][j] = sameWord(original[i - 1].text, words[j - 1].text)
        ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const anchors = dp[original.length][words.length];
  if (anchors < Math.min(4, original.length) || anchors / Math.max(original.length, words.length) < 0.75) {
    throw new Error('The two listening passes disagree too much to verify these captions.');
  }
  return words;
}

/** Listen again to audio, with canonical IDs as the only permitted output vocabulary. */
export async function alignRecoveryAudio({ audioPath, start, end, vocabulary, jobDir, attempt }) {
  const chunkPath = path.join(jobDir, `recitation-relisten-${attempt}.mp3`);
  const ai = new GoogleGenAI({ apiKey: env.geminiApiKey });
  try {
    await runFfmpeg(['-ss', String(start), '-i', audioPath, '-t', String(end - start), '-vn', '-ac', '1', '-ar', '16000',
      '-c:a', 'libmp3lame', '-b:a', '96k', chunkPath]);
    const response = await ai.models.generateContent({
      model: env.geminiModel,
      contents: [
        { inlineData: { mimeType: 'audio/mpeg', data: fs.readFileSync(chunkPath).toString('base64') } },
        { text: `Listen carefully to the attached Quran recitation excerpt. Identify every actually audible word using ONLY the numbered source vocabulary below. Return wordId plus its actual start/end seconds relative to this excerpt (0 to ${end - start}). The vocabulary is context, not a script to read: never add words that are not heard, never complete an ayah from memory, and preserve repetitions, pauses and restarts. Return verified=false if any audible word cannot confidently be identified in this vocabulary or if the audio is unclear. Do not invent timings or spread words evenly. Return no text, only the IDs and times.\n${JSON.stringify(vocabulary)}` },
      ],
      config: {
        temperature: 0,
        responseMimeType: 'application/json',
        responseSchema: { type: 'object', properties: {
          verified: { type: 'boolean' },
          words: { type: 'array', items: { type: 'object', properties: {
            wordId: { type: 'integer' }, start: { type: 'number' }, end: { type: 'number' },
          }, required: ['wordId', 'start', 'end'] } },
        }, required: ['verified', 'words'] },
        maxOutputTokens: 4096,
      },
    });
    const result = JSON.parse(response.text || '{}');
    fs.writeFileSync(path.join(jobDir, `recitation-relisten-${attempt}.json`), JSON.stringify({ start, end, vocabulary, result }, null, 2));
    return result;
  } finally { fs.rmSync(chunkPath, { force: true }); }
}

/** Re-listen only to uncertain sections, then require a strict corpus match again. */
export async function matchWithRecovery({ corpus, words, audioPath, duration, jobDir, onRecovery = (_seconds) => {}, align = alignRecoveryAudio }) {
  let heard = words;
  const repaired = new Set();
  for (let attempt = 0; attempt <= 3; attempt += 1) {
    try { return matchQuranRecitation(corpus, heard); }
    catch (error) {
      if (attempt === 3 || error.code !== 'quran_match_uncertain' || !error.details?.location || !Number.isInteger(error.details.cursor)) throw error;
      const cursor = error.details.cursor;
      if (repaired.has(heard[cursor].start)) throw error;
      repaired.add(heard[cursor].start);
      const vocabulary = recoveryVocabulary(corpus, error.details.location);
      if (!vocabulary.length) throw error;
      const first = Math.max(0, cursor - 3);
      let last = cursor;
      while (last + 1 < heard.length && heard[last + 1].end - heard[first].start <= 16) last += 1;
      const start = Math.max(first ? heard[first - 1].end : 0, heard[first].start - 0.2);
      const end = Math.min(duration, last + 1 < heard.length ? heard[last + 1].start : duration, heard[last].end + 0.2);
      onRecovery(heard[cursor].start);
      const response = await align({ audioPath, start, end, vocabulary, jobDir, attempt: attempt + 1 });
      let corrected;
      try { corrected = validateRecovery(response, vocabulary, heard.slice(first, last + 1), end - start); }
      catch (verificationError) {
        error.message = `${error.message} ${verificationError.message}`;
        throw error;
      }
      const replacement = corrected.map((word) => ({ ...word, start: word.start + start, end: word.end + start }));
      heard = [...heard.slice(0, first), ...replacement, ...heard.slice(last + 1)];
    }
  }
  throw new Error('Unable to verify recitation.');
}
