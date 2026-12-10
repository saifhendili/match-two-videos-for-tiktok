import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { lookupAyah, parseQuranCorpus } from '../src/services/quran.js';
import { buildAssFile } from '../src/services/captions.js';
import { buildAudioCaptionTimeline, validateRecitationTimings } from '../src/services/audioTranscription.js';
import { arabicSearchForms, matchQuranRecitation } from '../src/services/quranMatcher.js';
import { createJob, jobQueue } from '../src/controllers/jobController.js';
import { AudioAsset } from '../src/models/AudioAsset.js';
import { Job } from '../src/models/Job.js';
import { env } from '../src/config/env.js';
import ts from 'typescript';

// Exercise the actual client parser while keeping the tests compatible with Node 20.
const durationSource = fs.readFileSync(new URL('../../client/src/lib/duration.ts', import.meta.url), 'utf8');
const durationModule = ts.transpileModule(durationSource, { compilerOptions: { module: ts.ModuleKind.ESNext } }).outputText;
const { parseDurationInput } = await import(`data:text/javascript;base64,${Buffer.from(durationModule).toString('base64')}`);

// Small fixture for validation tests only; never loaded as the application's Quran source.
const text = 'بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ';
const corpus = { verses: new Map([
  ['1:1', text],
  ['1:2', 'ٱلْحَمْدُ لِلَّهِ رَبِّ ٱلْعَٰلَمِينَ'],
  ['1:3', 'الرَّحْمَٰنِ الرَّحِيمِ'],
]), sourceHash: 'test-corpus-hash' };
const heard = (text, offset = 0) => text.split(' ').map((word, index) => ({
  text: word, start: offset + index, end: offset + index + 0.7,
}));

test('custom duration accepts 22, 22., decimals and decimal commas without coercing invalid edits', () => {
  for (const [raw, expected] of [['22', 22], ['22.', 22], ['22.5', 22.5], ['22,5', 22.5], [' 22 ', 22],
    ['', null], ['.', null], ['0', null], ['601', null], ['Infinity', null], ['abc', null]]) {
    assert.equal(parseDurationInput(raw, 1, 600), expected, raw);
  }
});

test('voice recognition automatically selects canonical words and retains their exact timestamps', () => {
  const input = heard('بسم الله الرحمن الرحيم الحمد لله رب العالمين');
  const result = matchQuranRecitation(corpus, input);
  assert.equal(result.words.map((word) => word.text).join(' '), `${text} ${corpus.verses.get('1:2')}`);
  assert.equal(result.sourceHash, corpus.sourceHash);
  assert.deepEqual(result.words.map(({ start, end }) => ({ start, end })), input.map(({ start, end }) => ({ start, end })));
  assert.equal(result.passages[0].locations[0].from, '1:1');
  assert.equal(result.passages[0].locations[0].to, '1:2');
  assert.equal(lookupAyah(corpus, 1, 1).text, text);
});

test('Quran job creation needs no manual selections and ignores client-supplied caption wording', async () => {
  const original = { find: AudioAsset.findOne, create: Job.create, push: jobQueue.push, key: env.geminiApiKey };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quran-job-'));
  const filePath = path.join(dir, 'audio.wav');
  fs.writeFileSync(filePath, 'fixture');
  let created;
  let result;
  try {
    env.geminiApiKey = 'test-key';
    AudioAsset.findOne = async () => ({ assetId: 'voice', filePath, duration: 30, originalName: 'voice.wav' });
    Job.create = async (input) => { created = input; return input; };
    jobQueue.push = () => Promise.resolve();
    const response = { status(code) { assert.equal(code, 201); return this; }, json(body) { result = body; } };
    await createJob({ body: { url: 'https://youtube.com/watch?v=example', audioAssetId: 'voice', targetDuration: 22.5,
      options: { captionsEnabled: true, captionStyle: 'quran', quranReviewed: false,
        quranCues: [{ text: 'FORGED CAPTION' }], quranSourceHash: 'untrusted' } }, app: { get() {} } }, response, (error) => { throw error; });
    assert.equal(result.jobType, 'audio-match');
    assert.equal(created.match.targetDuration, 22.5);
    assert.equal(created.options.quranSourceHash, '');
    assert.equal('quranCues' in created.options, false);
    assert.equal('quranReviewed' in created.options, false);
  } finally {
    AudioAsset.findOne = original.find; Job.create = original.create; jobQueue.push = original.push; env.geminiApiKey = original.key;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('automatic matching supports partial ayahs, repetitions and silence gaps', () => {
  const partial = matchQuranRecitation(corpus, heard('لله رب العالمين الرحمن الرحيم'));
  assert.equal(partial.words[0].text, 'لِلَّهِ');
  assert.equal(partial.words[0].wordIndex, 2);
  const repetition = [...heard('بسم الله الرحمن الرحيم'), ...heard('بسم الله الرحمن الرحيم الحمد لله رب العالمين', 5)];
  const result = matchQuranRecitation(corpus, repetition);
  assert.equal(result.words.length, 12);
  assert.equal(result.words[4].start, 5);
  assert.equal(result.words[4].text, result.words[0].text);
});

test('unclear, mismatched or short recitations fail without guessing or filling words', () => {
  for (const input of [[], heard('مرحبا كيف حالك اليوم'), heard('بسم الله'),
    heard('بسم الله الرحيم'), heard('بسم الله الرحمن الرحيم كلام غير مطابق'),
    [{ text: 'بسم الله', start: 0, end: 2 }],
    [...heard('بسم الله الرحمن الرحيم'), { text: 'الحمد', start: 1, end: 2 }],
  ]) assert.throws(() => matchQuranRecitation(corpus, input), (error) => error.code === 'quran_match_uncertain');
});

test('known invocations are omitted, while Quran captions still come only from the source', () => {
  const result = matchQuranRecitation(corpus, heard('أعوذ بالله من الشيطان الرجيم بسم الله الرحمن الرحيم صدق الله العظيم'));
  assert.equal(result.words.length, 4);
  assert.equal(result.words[0].start, 5);
  assert.equal(result.words.map((word) => word.text).join(' '), text);
});

test('ambiguity is accepted only for byte-identical source wording, without claiming a unique ayah', () => {
  const shared = { verses: new Map([['1:1', text], ['2:1', text]]), sourceHash: 'shared' };
  const result = matchQuranRecitation(shared, heard('بسم الله الرحمن الرحيم'));
  assert.equal(result.passages[0].locations.length, 2);
  assert.equal(result.words[0].reference, '');
  const differing = { verses: new Map([['1:1', text], ['2:1', text.replace('اللَّهِ', 'اللَّهُ')]]), sourceHash: 'differing' };
  assert.throws(() => matchQuranRecitation(differing, heard('بسم الله الرحمن الرحيم')), /multiple passages/);
});

test('Arabic spelling variants are search aliases; original caption diacritics remain unchanged', () => {
  assert.ok(arabicSearchForms('ٱلْعَٰلَمِينَ').includes('العالمين'));
  assert.ok(arabicSearchForms('الرَّحْمَٰنِ').includes('الرحمن'));
  assert.ok(arabicSearchForms('مُوسَىٰ').includes('موسي'));
  assert.ok(arabicSearchForms('ٱلصَّلَوٰةَ').includes('الصلاة'));
  assert.ok(arabicSearchForms('فَإِنَّهُۥ').includes('فانه'));
  assert.ok(arabicSearchForms('بِهِۦ').includes('به'));
  assert.ok(arabicSearchForms('بِـَٔايَـٰتِهِۦ').includes('باياته'));
  assert.notDeepEqual(arabicSearchForms('قُلْ'), arabicSearchForms('قَالَ'));
});

test('the exact saved recognition from uqs_7hIbQyM matches all 41 words, including repeats', () => {
  const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/recitation-uqs_7hIbQyM.json', import.meta.url), 'utf8'));
  const reference = { sourceHash: 'saved-recording-regression', verses: new Map(fixture.verses) };
  const result = matchQuranRecitation(reference, fixture.words);
  assert.equal(result.words.length, 41);
  assert.equal(result.words[30].start, 31.09);
  assert.equal(result.words[30].text, 'بِـَٔايَـٰتِ');
  assert.equal(result.words.at(-1).end, 41.5);
  assert.equal(result.words.at(-1).text, 'وَعُمْيَانًا');
  assert.deepEqual(result.words.map(({ start, end }) => ({ start, end })), fixture.words.map(({ start, end }) => ({ start, end })));
  assert.equal(result.words.filter((word) => word.text === 'فَإِنَّهُۥ').length, 2);
  assert.equal(result.words.filter((word) => word.text === 'صُمًّا').length, 2);
  assert.ok(result.words.every((word) => reference.verses.get(word.reference)?.split(' ').includes(word.text)));
  assert.ok(arabicSearchForms('بِءَايَاتِ').some((form) => arabicSearchForms('بِـَٔايَـٰتِ').includes(form)));
  assert.ok(arabicSearchForms('وَءَامَنَ').some((form) => arabicSearchForms('وآمن').includes(form)));
});

test('Al-Furqan recitation continues past فإنّه at 9.5s and retains source recitation marks', () => {
  // Verbatim Tanzil excerpts corresponding to the failing recording; the recognizer
  // uses ordinary Arabic spelling, while the captions must retain Uthmani marks.
  const passage = { sourceHash: 'furqan-regression', verses: new Map([
    ['25:70', 'وَكَانَ ٱللَّهُ غَفُورًا رَّحِيمًا'],
    ['25:71', 'وَمَن تَابَ وَعَمِلَ صَـٰلِحًا فَإِنَّهُۥ يَتُوبُ إِلَى ٱللَّهِ مَتَابًا'],
    ['25:72', 'وَٱلَّذِينَ لَا يَشْهَدُونَ ٱلزُّورَ وَإِذَا مَرُّوا۟ بِٱللَّغْوِ مَرُّوا۟ كِرَامًا'],
    ['25:73', 'وَٱلَّذِينَ إِذَا ذُكِّرُوا۟ بِـَٔايَـٰتِ رَبِّهِمْ لَمْ يَخِرُّوا۟ عَلَيْهَا صُمًّا وَعُمْيَانًا'],
  ]) };
  const input = heard('وكان الله غفورا رحيما ومن تاب وعمل صالحا فإنه يتوب إلى الله متابا والذين لا يشهدون الزور وإذا مروا باللغو مروا كراما والذين إذا ذكروا بآيات ربهم لم يخروا عليها صما وعميانا', 1.5);
  assert.equal(input[8].start, 9.5);
  const result = matchQuranRecitation(passage, input);
  assert.equal(result.words.length, 32);
  assert.equal(result.words[8].text, 'فَإِنَّهُۥ');
  assert.equal(result.words[8].start, 9.5);
  assert.equal(result.words.at(-1).text, 'وَعُمْيَانًا');
  assert.equal(result.passages[0].locations[0].to, '25:73');
  assert.equal(result.words.map((word) => word.text).join(' '), [...passage.verses.values()].join(' '));
});

test('recitation timing is rejected instead of silently clamping, splitting or reordering words', () => {
  assert.doesNotThrow(() => validateRecitationTimings(heard('بسم الله الرحمن الرحيم'), 4));
  for (const input of [[{ text: 'بسم الله', start: 0, end: 1 }], [{ text: 'الله', start: -1, end: 1 }],
    [{ text: 'الله', start: 0, end: 10 }], [{ text: 'الله', start: 0, end: NaN }],
    [{ text: 'بسم', start: 0, end: 1 }, { text: 'الله', start: 0.5, end: 2 }]]) {
    assert.throws(() => validateRecitationTimings(input, 4));
  }
});

test('incomplete or untrusted Quran downloads are rejected', () => {
  assert.throws(() => parseQuranCorpus('<html>Unavailable</html>'), /publisher notice/);
  assert.throws(() => parseQuranCorpus(`1|1|${text}\n# Tanzil Quran Text\n# License: Creative Commons Attribution 3.0`), /incomplete/);
  assert.throws(() => parseQuranCorpus(`1|2|${text}\n# Tanzil Quran Text\n# License: Creative Commons Attribution 3.0`), /sequence/);
});

test('automatically matched words retain Quran text and sync across audio loops', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quran-auto-'));
  try {
    const { words } = matchQuranRecitation(corpus, heard('بسم الله الرحمن الرحيم'));
    const outputPath = path.join(dir, 'quran.ass');
    buildAssFile({ words, timeline: buildAudioCaptionTimeline(4, 10), style: 'quran', outputPath });
    const ass = fs.readFileSync(outputPath, 'utf8');
    const lines = ass.split('\n').filter((line) => line.startsWith('Dialogue: 1,'));
    assert.match(lines[0], /0:00:00.00,0:00:03.70/);
    assert.match(lines[1], /0:00:04.00,0:00:07.70/);
    assert.match(lines[2], /0:00:08.00,0:00:09.70/);
    assert.ok(lines[0].includes(text));
    assert.ok(!lines[2].includes(words[3].text));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
