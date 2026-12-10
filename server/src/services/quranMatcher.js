import { AppError } from '../utils/errors.js';

const indexes = new WeakMap();
const MIN_ANCHOR_WORDS = 4;
const failure = (message, details = undefined) => new AppError(message, { status: 422, code: 'quran_match_uncertain', details });

/** Normalized forms are used only for searching. Caption text is never normalized. */
export function arabicSearchForms(text) {
  const source = String(text).normalize('NFKC');
  const normalize = (value) => value
    .replace(/[ۥ]/gu, 'و').replace(/[ۦ]/gu, 'ي')
    .replace(/\p{Mark}|ـ/gu, '')
    .replace(/[أإآٱ]/gu, 'ا').replace(/ى/gu, 'ي')
    // Uthmani separates hamza + alef (ءَا), where ordinary spelling uses
    // alef madda (آ). Match both after folding alef variants, e.g. بِءَايَاتِ.
    .replace(/ءا/gu, 'ا')
    .replace(/[^\p{Letter}]/gu, '');
  return [...new Set([
    normalize(source),
    normalize(source.replace(/ىٰ/gu, 'ى').replace(/وٰ/gu, 'ا').replace(/ٰ/gu, 'ا')),
    // Small waw/yeh are recitation marks (e.g. فَإِنَّهُۥ), not mandatory
    // extra letters in ordinary Arabic ASR spelling (فإنه).
    normalize(source.replace(/[ۥۦ]/gu, '')),
    normalize(source.replace(/[ۥۦ]/gu, '').replace(/ىٰ/gu, 'ى').replace(/وٰ/gu, 'ا').replace(/ٰ/gu, 'ا')),
  ])].filter(Boolean);
}

function buildIndex(corpus) {
  if (indexes.has(corpus)) return indexes.get(corpus);
  const tokens = [];
  const postings = new Map();
  for (const [reference, text] of corpus.verses) {
    text.split(' ').forEach((word, wordIndex) => {
      const forms = arabicSearchForms(word);
      if (!forms.length) return;
      const position = tokens.length;
      tokens.push({ text: word, reference, wordIndex: wordIndex + 1, forms });
      for (const form of forms) {
        if (!postings.has(form)) postings.set(form, []);
        postings.get(form).push(position);
      }
    });
  }
  const index = { tokens, postings };
  indexes.set(corpus, index);
  return index;
}

const compatible = (forms, token) => token && forms.some((form) => token.forms.includes(form));

// These introductory/concluding phrases are not Quran captions. Only exact recognition
// of these fixed phrases may be skipped; arbitrary speech is never discarded.
const INVOCATIONS = [
  'أعوذ بالله من الشيطان الرجيم',
  'صدق الله العظيم',
].map((phrase) => phrase.split(' ').map(arabicSearchForms));

/**
 * Find exact normalized runs in the fixed corpus. Every recognized word must either
 * match the corpus or a known invocation. No fuzzy substitution, missing-word fill,
 * guessed continuation or evenly distributed timing is allowed.
 */
export function matchQuranRecitation(corpus, heardWords) {
  if (!Array.isArray(heardWords) || !heardWords.length) throw failure('No recitation was detected in the audio.');
  const heard = [];
  let previousEnd = 0;
  for (const word of heardWords) {
    if (typeof word?.text !== 'string' || typeof word.start !== 'number' || typeof word.end !== 'number' ||
      !Number.isFinite(word.start) || !Number.isFinite(word.end) || word.start < previousEnd || word.end <= word.start ||
      word.text.trim().split(/\s+/u).length !== 1) {
      throw failure('The audio word timings were unclear. Please retry with a clearer recitation recording.');
    }
    const forms = arabicSearchForms(word.text);
    if (!forms.length || /[A-Za-z]/u.test(word.text)) throw failure('The audio contains words that could not be matched to Quran text.');
    heard.push({ ...word, forms });
    previousEnd = word.end;
  }
  const { tokens, postings } = buildIndex(corpus);
  const words = [];
  const passages = [];
  let cursor = 0;
  while (cursor < heard.length) {
    const invocation = INVOCATIONS.find((phrase) => phrase.every((forms, offset) =>
      heard[cursor + offset] && forms.some((form) => heard[cursor + offset].forms.includes(form))));
    if (invocation) { cursor += invocation.length; continue; }
    const starts = new Set(heard[cursor].forms.flatMap((form) => postings.get(form) || []));
    let bestLength = 0;
    let candidates = [];
    for (const start of starts) {
      let length = 0;
      while (cursor + length < heard.length && compatible(heard[cursor + length].forms, tokens[start + length])) length += 1;
      if (length > bestLength) { bestLength = length; candidates = [start]; }
      else if (length === bestLength && length) candidates.push(start);
    }
    if (bestLength < MIN_ANCHOR_WORDS) {
      const last = passages.at(-1);
      throw failure(`Could not confidently match the recitation near ${heard[cursor].start.toFixed(1)}s. No Quran captions were generated.`, {
        cursor, location: last?.locations.length === 1 ? last.locations[0] : null,
      });
    }
    // A shared passage is safe only when every candidate has byte-identical wording.
    // Preserve all possible locations instead of falsely assigning a surah/ayah.
    const first = candidates[0];
    const canonical = tokens.slice(first, first + bestLength).map((token) => token.text).join(' ');
    if (candidates.some((start) => tokens.slice(start, start + bestLength).map((token) => token.text).join(' ') !== canonical)) {
      throw failure('The recording matches multiple passages with different Quran spellings. No captions were generated. Try a longer recording.');
    }
    const locations = candidates.map((start) => ({
      from: tokens[start].reference, firstWord: tokens[start].wordIndex,
      to: tokens[start + bestLength - 1].reference, lastWord: tokens[start + bestLength - 1].wordIndex,
    }));
    passages.push({ start: heard[cursor].start, end: heard[cursor + bestLength - 1].end, locations });
    for (let offset = 0; offset < bestLength; offset += 1) {
      const token = tokens[first + offset];
      words.push({ start: heard[cursor + offset].start, end: heard[cursor + offset].end,
        text: token.text, reference: candidates.length === 1 ? token.reference : '', wordIndex: token.wordIndex,
        captionBoundary: offset === 0 || token.reference !== tokens[first + offset - 1].reference });
    }
    cursor += bestLength;
  }
  if (!words.length) throw failure('No Quran passage was confidently identified in the recording.');
  return { words, passages, language: 'ar', sourceHash: corpus.sourceHash, method: 'canonical-exact' };
}
