import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { env } from '../config/env.js';
import { matchQuranRecitation } from './quranMatcher.js';

export async function audioFingerprint(audioPath) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(audioPath)) hash.update(chunk);
  return hash.digest('hex');
}

export function quranCacheKey(audioHash, duration, sourceHash) {
  return createHash('sha256').update(JSON.stringify({ version: 1, audioHash, duration, sourceHash })).digest('hex');
}

export function validateCachedMatch(entry, { audioHash, duration, corpus }) {
  if (entry?.version !== 1 || entry.audioHash !== audioHash || entry.duration !== duration || entry.sourceHash !== corpus.sourceHash ||
    !Array.isArray(entry.words) || !entry.words.length) return null;
  let previousEnd = 0;
  for (const word of entry.words) {
    const source = corpus.verses.get(word.reference)?.split(' ');
    if (!Number.isInteger(word.wordIndex) || source?.[word.wordIndex - 1] !== word.text ||
      !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < previousEnd || word.end <= word.start || word.end > duration) return null;
    previousEnd = word.end;
  }
  try { return matchQuranRecitation(corpus, entry.words); }
  catch { return null; }
}

const cacheFile = (audioHash, duration, sourceHash) => path.join(env.sourcesDir, 'quran-matches', `${quranCacheKey(audioHash, duration, sourceHash)}.json`);

export async function readQuranMatchCache(context) {
  try {
    const entry = JSON.parse(await fsp.readFile(cacheFile(context.audioHash, context.duration, context.corpus.sourceHash), 'utf8'));
    return validateCachedMatch(entry, context);
  } catch { return null; }
}

export async function writeQuranMatchCache(context, match) {
  const entry = { version: 1, audioHash: context.audioHash, duration: context.duration, sourceHash: context.corpus.sourceHash, words: match.words };
  if (!validateCachedMatch(entry, context)) return false;
  const filePath = cacheFile(context.audioHash, context.duration, context.corpus.sourceHash);
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${randomUUID()}.tmp`;
  try {
    await fsp.writeFile(temporary, JSON.stringify(entry), 'utf8');
    await fsp.rename(temporary, filePath);
  } finally { await fsp.rm(temporary, { force: true }); }
  return true;
}
