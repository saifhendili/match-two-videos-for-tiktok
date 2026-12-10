import fs from 'node:fs';
import path from 'node:path';

const cleanText = (value) =>
  String(value || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&/g, '&')
    .replace(/</g, '<')
    .replace(/>/g, '>')
    .replace(/"/g, '"')
    .replace(/'/g, "'")
    .replace(/\s+/g, ' ')
    .trim();

const parseVttTimestamp = (value) => {
  const match = /(\d{2}):(\d{2}):(\d{2})[.,](\d{1,3})/.exec(value);
  if (!match) return null;
  const [, h, m, s, ms] = match;
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;
};

const parseSrtTimestamp = (value) => {
  const match = /(\d{2}):(\d{2}):(\d{2})[.,](\d{1,3})/.exec(value);
  if (!match) return null;
  const [, h, m, s, ms] = match;
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;
};

/**
 * Parses a YouTube json3 subtitle file into word-level timed words.
 */
function parseJson3(content) {
  const words = [];
  const segments = [];

  let data;
  try {
    data = JSON.parse(content);
  } catch {
    return { words, segments };
  }

  for (const event of data.events || []) {
    if (!event.segs) continue;
    const start = (event.tStartMs || 0) / 1000;
    const duration = (event.dDurationMs || 0) / 1000;
    const segs = event.segs.filter((seg) => seg.utf8 !== '\n');
    const text = cleanText(segs.map((seg) => seg.utf8).join(''));
    if (!text) continue;

    const hasWordOffsets = segs.some((seg) => typeof seg.tOffsetMs === 'number');
    const eventWords = [];

    if (hasWordOffsets) {
      // Precise word-level timing is available.
      for (const seg of segs) {
        const word = cleanText(seg.utf8);
        if (!word) continue;
        const offset = typeof seg.tOffsetMs === 'number' ? seg.tOffsetMs / 1000 : 0;
        const wordStart = Math.min(start + duration, start + offset);
        const approxDuration = Math.max(0.08, Math.min(0.6, word.length * 0.055));
        const wordEnd = Math.min(start + duration, wordStart + approxDuration);
        if (wordEnd <= wordStart) continue;
        eventWords.push({ start: Number(wordStart.toFixed(3)), end: Number(wordEnd.toFixed(3)), text: word });
      }
    } else {
      // No offsets: split the cue into words and distribute time by length.
      const pieces = text.split(' ').filter(Boolean);
      if (pieces.length === 0) continue;
      const totalChars = pieces.reduce((sum, piece) => sum + piece.length + 1, 0);
      let cursor = start;

      for (const piece of pieces) {
        const share = duration * ((piece.length + 1) / totalChars);
        const wordStart = cursor;
        const wordEnd = Math.min(start + duration, cursor + share);
        cursor = wordEnd;
        if (wordEnd <= wordStart) continue;
        eventWords.push({ start: Number(wordStart.toFixed(3)), end: Number(wordEnd.toFixed(3)), text: piece });
      }
    }

    words.push(...eventWords);
    segments.push({
      start: Number(start.toFixed(3)),
      end: Number((start + (duration || 0.5)).toFixed(3)),
      text,
    });
  }

  return { words, segments };
}

/**
 * Parses WebVTT with YouTube's inline word timing tags.
 */
function parseVtt(content) {
  const words = [];
  const segments = [];
  const blocks = content.split(/\r?\n\r?\n/);

  for (const block of blocks) {
    const lines = block.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length === 0) continue;
    const timeLineIndex = lines.findIndex((line) => line.includes('-->'));
    if (timeLineIndex === -1) continue;

    const [rawStart, rawEnd] = lines[timeLineIndex].split('-->');
    const start = parseVttTimestamp(rawStart);
    const end = parseVttTimestamp(rawEnd);
    if (start === null || end === null) continue;

    const body = lines.slice(timeLineIndex + 1).join(' ');
    const text = cleanText(body);
    if (!text) continue;

    segments.push({ start, end, text });

    const wordPattern = /<(\d{2}:\d{2}:\d{2}\.\d{3})>/g;
    const timestamps = [];
    let match;
    while ((match = wordPattern.exec(body)) !== null) {
      const stamp = parseVttTimestamp(match[1]);
      if (stamp !== null) timestamps.push({ stamp, index: match.index });
    }

    if (timestamps.length > 0) {
      for (let i = 0; i < timestamps.length; i += 1) {
        const current = timestamps[i];
        const next = timestamps[i + 1];
        const from = current.stamp;
        const to = next ? next.stamp : end;
        const slice = body.slice(current.index, next ? next.index : body.length);
        const word = cleanText(slice.replace(/<\d{2}:\d{2}:\d{2}\.\d{3}>/g, ''));
        if (!word) continue;
        words.push({ start: Number(from.toFixed(3)), end: Number(to.toFixed(3)), text: word });
      }
    } else {
      const fallbackWords = text.split(' ');
      const span = Math.max(0.3, end - start) / fallbackWords.length;
      fallbackWords.forEach((word, index) => {
        if (!word) return;
        words.push({
          start: Number((start + index * span).toFixed(3)),
          end: Number((start + (index + 1) * span).toFixed(3)),
          text: word,
        });
      });
    }
  }

  return { words, segments };
}

function parseSrt(content) {
  const words = [];
  const segments = [];
  const blocks = content.split(/\r?\n\r?\n/);

  for (const block of blocks) {
    const lines = block.split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length < 2) continue;
    const timeLineIndex = lines.findIndex((line) => line.includes('-->'));
    if (timeLineIndex === -1) continue;
    const [rawStart, rawEnd] = lines[timeLineIndex].split('-->');
    const start = parseSrtTimestamp(rawStart);
    const end = parseSrtTimestamp(rawEnd);
    if (start === null || end === null) continue;
    const text = cleanText(lines.slice(timeLineIndex + 1).join(' '));
    if (!text) continue;
    segments.push({ start, end, text });
    const parts = text.split(' ');
    const span = Math.max(0.3, end - start) / parts.length;
    parts.forEach((word, index) => {
      if (!word) return;
      words.push({
        start: Number((start + index * span).toFixed(3)),
        end: Number((start + (index + 1) * span).toFixed(3)),
        text: word,
      });
    });
  }

  return { words, segments };
}

/**
 * Parses every subtitle file in a directory and returns the richest transcript.
 */
export function parseSubtitles(files) {
  const candidates = [];

  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    const content = fs.readFileSync(file, 'utf8');
    let parsed;
    if (file.endsWith('.json3')) parsed = parseJson3(content);
    else if (file.endsWith('.vtt')) parsed = parseVtt(content);
    else if (file.endsWith('.srt')) parsed = parseSrt(content);
    else continue;

    candidates.push({
      file: path.basename(file),
      words: parsed.words,
      segments: parsed.segments,
      language: /\.([a-z]{2,3})\./i.exec(path.basename(file))?.[1] || 'en',
    });
  }

  if (candidates.length === 0) return { words: [], segments: [], language: '', source: '' };

  candidates.sort((a, b) => b.words.length - a.words.length);
  return candidates[0];
}

export { cleanText };
