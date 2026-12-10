import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { env } from '../config/env.js';
import { AppError, badRequest } from '../utils/errors.js';

export const QURAN_SOURCE = 'https://tanzil.net/pub/download/index.php?quranType=uthmani&outType=txt-2&marks=true&sajdah=true&rub=true&tatweel=true&agree=true';
const cachePath = path.join(env.sourcesDir, 'tanzil-uthmani.txt');
let corpusPromise;

/** Keep the publisher text and notice intact. Reject incomplete or HTML downloads. */
export function parseQuranCorpus(content) {
  if (!content.includes('Tanzil Quran Text') || !/License:\s*Creative Commons Attribution 3\.0/u.test(content)) {
    throw new Error('Quran source is missing its publisher notice.');
  }
  const verses = new Map();
  let previousSurah = 1;
  let previousAyah = 0;
  for (const line of content.replace(/^\uFEFF/u, '').split(/\r?\n/u)) {
    const match = /^(\d+)\|(\d+)\|(.+)$/u.exec(line);
    if (!match) continue;
    const surah = Number(match[1]);
    const ayah = Number(match[2]);
    if (!((surah === previousSurah && ayah === previousAyah + 1) ||
      (surah === previousSurah + 1 && ayah === 1))) throw new Error('Quran source verse sequence is invalid.');
    if (!/\p{Script=Arabic}/u.test(match[3]) || /[<>{}\\]/u.test(match[3])) throw new Error('Quran source contains invalid verse text.');
    verses.set(`${surah}:${ayah}`, match[3]);
    previousSurah = surah;
    previousAyah = ayah;
  }
  if (verses.size !== 6236 || previousSurah !== 114 || previousAyah !== 6) {
    throw new Error('Quran source is incomplete. Expected all 6,236 ayahs.');
  }
  return { verses, sourceHash: createHash('sha256').update(content, 'utf8').digest('hex') };
}

async function loadCorpus() {
  let content;
  try { content = await fs.readFile(cachePath, 'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (content !== undefined) return parseQuranCorpus(content);
  const response = await fetch(QURAN_SOURCE, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error('Could not download the Quran text from Tanzil. Please retry.');
  content = await response.text();
  const corpus = parseQuranCorpus(content);
  const temporary = `${cachePath}.tmp`;
  await fs.writeFile(temporary, content, 'utf8');
  await fs.rename(temporary, cachePath);
  return corpus;
}

export async function getQuranCorpus() {
  if (!corpusPromise) corpusPromise = loadCorpus().catch((error) => {
    corpusPromise = undefined;
    throw new AppError('Verified Quran text is unavailable. Please retry; no AI text will be substituted.', {
      status: 503, code: 'quran_source_unavailable', details: { reason: error.message },
    });
  });
  return corpusPromise;
}

export function lookupAyah(corpus, surah, ayah) {
  if (!Number.isInteger(surah) || !Number.isInteger(ayah)) throw badRequest('Choose a valid surah and ayah number.');
  const text = corpus.verses.get(`${surah}:${ayah}`);
  if (!text) throw badRequest('This surah and ayah do not exist.');
  return { surah, ayah, text, words: text.split(' '), sourceHash: corpus.sourceHash, source: 'Tanzil Project · Uthmani', sourceUrl: 'https://tanzil.net/' };
}

