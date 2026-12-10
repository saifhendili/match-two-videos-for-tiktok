import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildAssFile, groupWords } from '../src/services/captions.js';
import { normalizeAudioWords, buildAudioCaptionTimeline } from '../src/services/audioTranscription.js';
import { renderAudioMatch } from '../src/services/audioMatchRenderer.js';
import { runFfmpeg, probeMedia, pickAudioStream } from '../src/services/ffmpeg.js';

test('transcription rejects invalid timestamps and preserves silence and original script', () => {
  assert.deepEqual(normalizeAudioWords([
    { start: -1, end: 1, text: 'Hello world' },
    { start: 0.5, end: 0.8, text: 'overlap' },
    { start: 2, end: 4, text: 'مرحبا' },
    { start: 4, end: 5, text: 'outside' },
    { start: NaN, end: 2, text: 'invalid' },
  ], 3, 10), [
    { start: 10, end: 10.5, text: 'Hello' },
    { start: 10.5, end: 11, text: 'world' },
    { start: 12, end: 13, text: 'مرحبا' },
  ]);
  assert.equal(groupWords([{ start: 0, end: 1, text: 'Hi' }, { start: 3, end: 4, text: 'again' }]).length, 2);
});

test('captions follow repeated audio and include a word cut at the final trim', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caption-timing-'));
  try {
    const timeline = buildAudioCaptionTimeline(2, 5);
    assert.deepEqual(timeline.map((segment) => segment.outputStart), [0, 2, 4]);
    assert.equal(timeline[2].sourceEnd, 1);
    const outputPath = path.join(dir, 'captions.ass');
    buildAssFile({ words: [{ start: 0.5, end: 1.5, text: 'spoken' }], timeline, style: 'minimal', outputPath });
    const ass = fs.readFileSync(outputPath, 'utf8');
    assert.match(ass, /0:00:00.50,0:00:01.50/);
    assert.match(ass, /0:00:02.50,0:00:03.50/);
    assert.match(ass, /0:00:04.50,0:00:05.00/);
    assert.doesNotMatch(ass, /\\fscx88/);
    assert.deepEqual(buildAudioCaptionTimeline(0, 5), []);
    assert.equal(buildAudioCaptionTimeline(2, 2.03).length, 1);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Quran style preserves Arabic and diacritics in one unanimated phrase', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quran-captions-'));
  try {
    const outputPath = path.join(dir, 'quran.ass');
    buildAssFile({
      words: [{ start: 0, end: 1, text: 'بِسْمِ' }, { start: 1, end: 2, text: 'اللَّهِ' }],
      timeline: buildAudioCaptionTimeline(2, 2), style: 'quran', outputPath,
    });
    const ass = fs.readFileSync(outputPath, 'utf8');
    assert.match(ass, /Style: Caption,Noto Naskh Arabic/);
    assert.match(ass, /بِسْمِ اللَّهِ/u);
    assert.equal(ass.split('\n').filter((line) => line.startsWith('Dialogue: 1,')).length, 1);
    assert.match(ass, /\\p1/);
    assert.doesNotMatch(ass, /\\fscx88/);
    assert.match(ass, /﴿/u);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('FFmpeg burns every style into the matched video and keeps audio', { timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'caption-render-'));
  try {
    const videoPath = path.join(dir, 'source.mp4');
    const audioPath = path.join(dir, 'audio.wav');
    await runFfmpeg(['-f', 'lavfi', '-i', 'color=c=black:s=320x240:r=30:d=0.8', '-c:v', 'libx264', videoPath]);
    await runFfmpeg(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.8', audioPath]);
    for (const style of ['hormozi', 'tiktok', 'minimal', 'quran', 'off']) {
      const outputPath = path.join(dir, `${style}.mp4`);
      const rendered = await renderAudioMatch({
        sourcePath: videoPath, audioPath, outputPath, targetDuration: 1.4,
        options: { aspect: '16:9', layout: 'crop', captionStyle: style, quranSourceHash: 'test-source-hash' },
        prepareCaptions: style === 'off' ? undefined : (resolution) => buildAssFile({
          outputPath: path.join(dir, `${style}.ass`), style, resolution,
          words: [{ start: 0, end: 0.8, text: style === 'quran' ? 'بِسْمِ اللَّهِ' : 'Caption test' }],
          timeline: buildAudioCaptionTimeline(0.8, 1.4),
        }),
      });
      assert.equal(rendered.loopAudio, true);
      assert.equal(rendered.loopVideo, true);
      assert.ok(Math.abs(rendered.duration - 1.4) < 0.1);
      const probe = await probeMedia(outputPath);
      assert.ok(pickAudioStream(probe));
      if (style === 'quran') assert.match(probe.format.tags.comment, /Tanzil Project.*test-source-hash/);
      // Inspect the second audio loop: white pixels prove captions survive video looping.
      const framePath = path.join(dir, `${style}.gray`);
      await runFfmpeg(['-ss', '1.0', '-i', outputPath, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', framePath]);
      const hasText = fs.readFileSync(framePath).some((value) => value > 180);
      assert.equal(hasText, style !== 'off', `${style}: caption visibility`);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
