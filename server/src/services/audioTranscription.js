import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { env, hasGemini } from '../config/env.js';
import { runFfmpeg } from './ffmpeg.js';

/** Validate model timestamps and split any multiword entries into timed words. */
export function normalizeAudioWords(items, duration, offset = 0) {
  const words = [];
  let previousEnd = 0;
  for (const item of Array.isArray(items) ? items : []) {
    if (typeof item?.text !== 'string' || typeof item.start !== 'number' || typeof item.end !== 'number') continue;
    const start = Math.max(0, previousEnd, item.start);
    const end = Math.min(duration, item.end);
    const pieces = item.text.trim().split(/\s+/u).filter(Boolean);
    if (!pieces.length || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    pieces.forEach((text, index) => words.push({
      text,
      start: offset + start + (end - start) * index / pieces.length,
      end: offset + start + (end - start) * (index + 1) / pieces.length,
    }));
    previousEnd = end;
  }
  return words;
}

/** Transcribe only the audible portion, in small chunks to bound response size. */
export async function transcribeAudio({ audioPath, duration, jobDir, quran = false, onProgress = (_percent) => {} }) {
  if (!hasGemini()) throw new Error('Audio captions require GEMINI_API_KEY.');
  const ai = new GoogleGenAI({ apiKey: env.geminiApiKey });
  const words = [];
  let language = '';
  for (let offset = 0; offset < duration; offset += 45) {
    const span = Math.min(45, duration - offset);
    const chunkPath = path.join(jobDir, `caption-audio-${offset}.mp3`);
    try {
      await runFfmpeg(['-ss', String(offset), '-i', audioPath, '-t', String(span),
        '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '64k', chunkPath]);
      const response = await ai.models.generateContent({
        model: env.geminiModel,
        contents: [
          { inlineData: { mimeType: 'audio/mpeg', data: fs.readFileSync(chunkPath).toString('base64') } },
          { text: `Transcribe the actual speech or sung lyrics in this audio in its original language and script. Return each word with start and end timestamps in seconds relative to this audio chunk (0 to ${span}). Preserve silence gaps. Do not translate, summarize, describe music, or invent words. For silence or instrumental music return an empty words array. Include the detected language code, or an empty string when there are no words.${quran ? ' This is a Quran recitation recognition task. Return Arabic words exactly as audibly recited, one word per entry. Include repetitions and introductions. Do not supply remembered ayahs, complete unfinished words, correct a recitation, or continue beyond the actual audio. Timestamps must follow the audible words; do not distribute them evenly.' : ''}` },
        ],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'object',
            properties: {
              language: { type: 'string' },
              words: { type: 'array', items: { type: 'object', properties: {
                text: { type: 'string' }, start: { type: 'number' }, end: { type: 'number' },
              }, required: ['text', 'start', 'end'] } },
            },
            required: ['language', 'words'],
          },
          temperature: 0,
          maxOutputTokens: 8192,
        },
      });
      const result = JSON.parse(response.text || '{}');
      if (!Array.isArray(result.words)) throw new Error('Audio transcription returned an invalid response. Please retry.');
      if (quran) {
        // Retain the actual recognizer response even when timing or corpus matching
        // rejects it, so a failed job can be diagnosed without another API call.
        fs.writeFileSync(path.join(jobDir, `recitation-recognition-${offset}.json`),
          JSON.stringify({ offset, duration: span, model: env.geminiModel, ...result }, null, 2), 'utf8');
        validateRecitationTimings(result.words, span);
      }
      words.push(...normalizeAudioWords(result.words, span, offset));
      if (!language && typeof result.language === 'string') language = result.language.slice(0, 16);
      onProgress(((offset + span) / duration) * 100);
    } finally {
      fs.rmSync(chunkPath, { force: true });
    }
  }
  if (!words.length) throw new Error('No speech or lyrics were detected in your audio. Turn off audio captions for an instrumental track.');
  return { words, language };
}

export function validateRecitationTimings(words, duration) {
  let previousEnd = 0;
  for (const word of words) {
    if (typeof word?.text !== 'string' || !word.text.trim() || word.text.trim().split(/\s+/u).length !== 1 ||
      typeof word.start !== 'number' || typeof word.end !== 'number' || !Number.isFinite(word.start) || !Number.isFinite(word.end) ||
      word.start < previousEnd || word.end <= word.start || word.end > duration) {
      throw new Error('Recitation word timing was unclear. Please retry with a clearer recording; no Quran wording will be guessed.');
    }
    previousEnd = word.end;
  }
}

/** Repeat audio timestamps with the same period as the renderer, clipping the last loop. */
export function buildAudioCaptionTimeline(audioDuration, targetDuration) {
  if (!(audioDuration > 0) || !(targetDuration > 0)) return [];
  const segmentDuration = Math.min(audioDuration, targetDuration);
  const loopAudio = targetDuration > segmentDuration + 0.05;
  const timeline = [];
  for (let outputStart = 0; outputStart < targetDuration; outputStart += segmentDuration) {
    timeline.push({ sourceStart: 0, sourceEnd: Math.min(segmentDuration, targetDuration - outputStart), outputStart });
    if (!loopAudio) break;
  }
  return timeline;
}
