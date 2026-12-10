import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { matchQuranRecitation, arabicSearchForms } from '../src/services/quranMatcher.js';
import { matchWithRecovery, recoveryVocabulary, validateRecovery } from '../src/services/quranRecovery.js';
import { audioFingerprint, quranCacheKey, validateCachedMatch, readQuranMatchCache, writeQuranMatchCache } from '../src/services/quranMatchCache.js';
import { env } from '../src/config/env.js';
import { createQuranCaptions } from '../src/services/quranCaptions.js';

const initial = JSON.parse(fs.readFileSync(new URL('./fixtures/recitation-uqs_7hIbQyM.json', import.meta.url), 'utf8'));
const retry = JSON.parse(fs.readFileSync(new URL('./fixtures/recitation-uqs_7hIbQyM-retry.json', import.meta.url), 'utf8'));
const corpus = { verses: new Map(initial.verses), sourceHash: 'recovery-fixture' };

test('the actual 36.7s error triggers another audio listening pass with fixed Quran word IDs', async () => {
  assert.throws(() => matchQuranRecitation(corpus, retry.words), /36\.7s/);
  let calls = 0;
  const result = await matchWithRecovery({ corpus, words: retry.words, duration: 42.1, audioPath: 'fixture-audio', jobDir: 'fixture-dir',
    align: async ({ vocabulary, start, end, audioPath }) => {
      calls += 1;
      assert.equal(audioPath, 'fixture-audio');
      assert.ok(start < 36.729 && end >= 41.979);
      const section = retry.words.filter((word) => word.start >= start && word.end <= end);
      // Fixture represents the independently audited words heard on the second pass.
      // Production only accepts these IDs from a new audio model call.
      return { verified: true, words: section.map((word) => {
        const text = word.text === 'صموا' ? 'صما' : word.text;
        const source = vocabulary.find((item) => item.reference === '25:73' &&
          arabicSearchForms(text).some((form) => arabicSearchForms(item.text).includes(form)));
        assert.ok(source);
        return { wordId: source.id, text: 'untrusted model text is ignored', start: word.start - start, end: word.end - start };
      }) };
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.words.length, 40);
  assert.equal(result.words.at(-2).text, 'صُمًّا');
  assert.equal(result.words.at(-2).start, 39.429);
  assert.equal(result.words.at(-1).end, 41.979);
  assert.ok(result.words.every((word) => corpus.verses.get(word.reference).split(' ').includes(word.text)));
});

test('recovery never guesses on its own or accepts unverified IDs, unrelated words or bad timing', async () => {
  const vocab = recoveryVocabulary(corpus, { to: '25:73', lastWord: 9 });
  const original = initial.words.slice(35);
  assert.throws(() => validateRecovery({ verified: false, words: [] }, vocab, original, 10));
  assert.throws(() => validateRecovery({ verified: true, words: [{ wordId: 99999, start: 0, end: 1 }] }, vocab, original, 10));
  assert.throws(() => validateRecovery({ verified: true, words: [{ wordId: 0, start: -1, end: 1 }] }, vocab, original, 10));
  assert.throws(() => validateRecovery({ verified: true, words: [{ wordId: 0, start: 0, end: 11 }] }, vocab, original, 10));
  assert.throws(() => validateRecovery({ verified: true, words: [{ wordId: 0, start: 0, end: 1 }] }, vocab, original, 10), /disagree/);
  await assert.rejects(() => matchWithRecovery({ corpus, words: retry.words, duration: 42.1,
    audioPath: 'fixture', jobDir: 'fixture', align: async () => ({ verified: false, words: [] }),
  }), /second listening pass/);
});

test('cached Quran matches require exact audio bytes, audible duration, corpus and unchanged source text', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quran-cache-'));
  const previousSources = env.sourcesDir;
  env.sourcesDir = dir;
  try {
    const audioPath = path.join(dir, 'audio.wav');
    fs.writeFileSync(audioPath, 'audio-fixture-1');
    const audioHash = await audioFingerprint(audioPath);
    const context = { audioHash, duration: 42.1, corpus };
    const match = matchQuranRecitation(corpus, initial.words);
    assert.equal(await writeQuranMatchCache(context, match), true);
    const cached = await readQuranMatchCache(context);
    assert.equal(cached.words.length, 41);
    assert.equal(await readQuranMatchCache({ ...context, duration: 22 }), null);
    assert.equal(await readQuranMatchCache({ ...context, audioHash: 'different-audio' }), null);
    assert.equal(await readQuranMatchCache({ ...context, corpus: { ...corpus, sourceHash: 'new-source' } }), null);
    const entry = { version: 1, audioHash, duration: 42.1, sourceHash: corpus.sourceHash, words: match.words };
    assert.equal(validateCachedMatch({ ...entry, words: [{ ...entry.words[0], text: 'FORGED' }] }, context), null);
    assert.equal(validateCachedMatch({ ...entry, words: [{ ...entry.words[0], end: 43 }] }, context), null);
    fs.writeFileSync(audioPath, 'different-audio');
    assert.notEqual(await audioFingerprint(audioPath), audioHash);
    const cacheFile = path.join(dir, 'quran-matches', `${quranCacheKey(audioHash, 42.1, corpus.sourceHash)}.json`);
    fs.writeFileSync(cacheFile, 'corrupt JSON');
    assert.equal(await readQuranMatchCache(context), null);
  } finally { env.sourcesDir = previousSources; fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the worker caption path reuses a successful match instead of calling a fluctuating recognizer again', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quran-worker-cache-'));
  const previousSources = env.sourcesDir;
  env.sourcesDir = dir;
  try {
    const audioPath = path.join(dir, 'voice.wav');
    fs.writeFileSync(audioPath, 'identical-audio-bytes');
    let recognitions = 0;
    const args = { corpus, audioPath, duration: 42.1, jobDir: dir,
      recognize: async () => { recognitions += 1; return { words: initial.words, language: 'ar' }; },
    };
    const first = await createQuranCaptions(args);
    const second = await createQuranCaptions({ ...args, recognize: async () => { throw new Error('Should not recognize the same audio again'); } });
    assert.equal(recognitions, 1);
    assert.deepEqual(second.words, first.words);
    assert.equal(second.words.length, 41);
    assert.equal(second.words.at(-1).text, 'وَعُمْيَانًا');
  } finally { env.sourcesDir = previousSources; fs.rmSync(dir, { recursive: true, force: true }); }
});
