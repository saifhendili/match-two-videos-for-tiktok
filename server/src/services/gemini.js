import fs from 'node:fs';
import { GoogleGenAI } from '@google/genai';
import { env, hasGemini } from '../config/env.js';
import { logger } from '../utils/logger.js';

let client = null;

const getClient = () => {
  if (!hasGemini()) throw new Error('GEMINI_API_KEY is not configured');
  if (!client) client = new GoogleGenAI({ apiKey: env.geminiApiKey });
  return client;
};

const ANALYSIS_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string', description: 'One sentence describing the video and why these moments were chosen.' },
    hook: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'A punchy on-screen hook, max 8 words, no emoji.' },
        start: { type: 'number', description: 'Start timestamp in seconds of the hook clip.' },
        end: { type: 'number', description: 'End timestamp in seconds of the hook clip.' },
        reason: { type: 'string', description: 'Why this is the strongest hook.' },
      },
      required: ['text', 'start', 'end', 'reason'],
    },
    clips: {
      type: 'array',
      description: 'Ordered list of the best self-contained moments, hook first, final clip is the payoff.',
      items: {
        type: 'object',
        properties: {
          start: { type: 'number', description: 'Start timestamp in seconds.' },
          end: { type: 'number', description: 'End timestamp in seconds.' },
          reason: { type: 'string', description: 'Why this moment is engaging.' },
          role: { type: 'string', enum: ['hook', 'body', 'payoff', 'cta'] },
          score: { type: 'number', description: 'Engagement score from 1 to 10.' },
          zoom: { type: 'string', enum: ['none', 'in', 'out', 'left', 'right'] },
          focus: { type: 'string', enum: ['center', 'left', 'right', 'top'] },
          caption: { type: 'string', description: 'Short caption overlay text for this clip, max 6 words.' },
        },
        required: ['start', 'end', 'reason', 'role', 'score', 'zoom', 'focus', 'caption'],
      },
    },
    title: { type: 'string', description: 'Scroll-stopping title, max 90 characters.' },
    description: { type: 'string', description: 'Short description, max 300 characters.' },
    hashtags: {
      type: 'array',
      description: 'Between 3 and 8 relevant hashtags, each starting with #.',
      items: { type: 'string' },
    },
    captionText: { type: 'string', description: 'Full caption/post text combining a hook line and a call to action.' },
    musicMood: { type: 'string', description: 'Suggested background music mood, e.g. "energetic trap", "lofi chill".' },
    cta: { type: 'string', description: 'Call to action, max 10 words.' },
  },
  required: ['summary', 'hook', 'clips', 'title', 'description', 'hashtags', 'captionText', 'musicMood', 'cta'],
};

const SYSTEM_INSTRUCTION = `You are an elite short-form video editor (TikTok / Reels / Shorts) who has edited thousands of viral clips.
You receive a transcript with timestamps and sometimes a low-resolution proxy video of a source video.

Your job: choose the strongest moments and shape them into a tight, retention-optimised short.

Rules:
- Every clip must be a COMPLETE thought: it starts at a sentence boundary and ends at a sentence boundary. Never cut mid-word or mid-sentence.
- Hook first. The hook must create curiosity, tension, or promise a payoff within the first 2 seconds.
- Remove filler, greetings, housekeeping, sponsor reads, and dead air.
- Keep clip durations between 4 and 20 seconds. Prefer 6-12 seconds.
- Never overlap clips. Maintain chronological order.
- Total selected duration must fit the requested target duration.
- Keep clips in ascending timestamp order so the montage flows chronologically.
- The final clip should deliver the payoff or a memorable conclusion.
- If the content does not support a strong hook, still pick the most intriguing moment and write an honest hook.
- Zoom: use "in" for emotional/emphasis moments, "none" for static talking heads, "left"/"right" for movement.
- Focus: where the subject sits in frame, used for cropping.
- Caption overlay: max 6 words, punchy, complements the spoken words rather than duplicating them.
- Only reference timestamps that actually appear in the transcript.
- Respond with the JSON structure only.`;

const buildTranscriptPrompt = (segments, metadata, options) => {
  const lines = segments
    .filter((segment) => segment.text)
    .map((segment) => `[${segment.start.toFixed(1)}s -> ${segment.end.toFixed(1)}s] ${segment.text}`)
    .join('\n');

  const totalWords = segments.reduce((sum, segment) => sum + segment.text.split(/\s+/).filter(Boolean).length, 0);

  return `SOURCE VIDEO
Title: ${metadata.title || 'Unknown'}
Channel: ${metadata.author || 'Unknown'}
Full duration: ${Math.round(metadata.duration || 0)} seconds
Transcript words: ${totalWords}

TARGET OUTPUT
Aspect ratio: ${options.aspect}
Target duration: ${options.maxDuration} seconds (hard ceiling)
Minimum clip length: ${options.minClipLength} seconds
Maximum number of clips: ${options.maxClips}
Style: ${options.captionStyle}

TRANSCRIPT WITH TIMESTAMPS
${lines || '(no transcript available — choose visually interesting moments from the video)'}

Pick the clips and write the metadata now.`;
};

const extractJson = (text) => {
  if (!text) return null;
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end === -1) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return null;
  }
};

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Normalises and validates the raw model output into a safe clip plan.
 * @param {any} raw
 * @param {{ duration?: number, options?: { maxDuration?: number, minClipLength?: number, maxClips?: number } }} [context]
 */
export function normalizeAnalysis(raw, { duration = 0, options = {} } = {}) {
  if (!raw || typeof raw !== 'object') return null;

  const maxDuration = options.maxDuration || 45;
  const minClipLength = options.minClipLength || 4;
  const maxClips = options.maxClips || 6;
  const hardEnd = duration > 0 ? duration : Infinity;

  const candidates = Array.isArray(raw.clips) ? raw.clips : [];
  const seen = new Set();
  const clips = [];

  for (const item of candidates) {
    const start = Number(item?.start);
    const end = Number(item?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

    const clipStart = clamp(start, 0, Math.max(0, hardEnd));
    const clipEnd = clamp(end, 0, Math.max(0, hardEnd));
    if (clipEnd - clipStart < 1.2) continue;

    const key = `${Math.round(clipStart)}:${Math.round(clipEnd)}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const role = ['hook', 'body', 'payoff', 'cta'].includes(item.role) ? item.role : 'body';
    const zoom = ['none', 'in', 'out', 'left', 'right'].includes(item.zoom) ? item.zoom : 'none';
    const focus = ['center', 'left', 'right', 'top'].includes(item.focus) ? item.focus : 'center';

    clips.push({
      start: Number(clipStart.toFixed(2)),
      end: Number(clipEnd.toFixed(2)),
      reason: String(item.reason || '').slice(0, 400),
      role,
      score: clamp(Number(item.score) || 5, 1, 10),
      zoom,
      focus,
      caption: String(item.caption || '').slice(0, 80),
    });
  }

  clips.sort((a, b) => a.start - b.start);
  if (clips.length === 0) return null;

  // Remove overlaps so the montage never repeats the same moment.
  for (let i = 1; i < clips.length; i += 1) {
    const previous = clips[i - 1];
    const current = clips[i];
    if (current.start < previous.end) {
      const trimmedStart = Math.max(current.start, previous.end);
      if (trimmedStart >= current.end - 0.5) {
        current.start = trimmedStart;
        current.end = trimmedStart + 1.2;
      } else {
        current.start = trimmedStart;
      }
    }
  }

  // Enforce minimum length by trimming the tail of very short clips.
  for (const clip of clips) {
    if (clip.end - clip.start < minClipLength) {
      clip.end = Number(Math.min(clip.start + minClipLength, hardEnd).toFixed(2));
      if (clip.end - clip.start < 1.2) clip.end = clip.start + 1.2;
    }
  }

  // Respect the clip count ceiling, keeping the highest scoring clips.
  if (clips.length > maxClips) {
    const ranked = [...clips].sort((a, b) => b.score - a.score).slice(0, maxClips);
    ranked.sort((a, b) => a.start - b.start);
    clips.length = 0;
    clips.push(...ranked);
  }

  // Trim total duration to the ceiling by dropping the lowest-value tail clips.
  let total = clips.reduce((sum, clip) => sum + (clip.end - clip.start), 0);
  while (total > maxDuration && clips.length > 1) {
    const dropIndex = clips.findIndex((clip) => clip.role !== 'hook' && clip.role !== 'payoff');
    const index = dropIndex === -1 ? clips.length - 1 : dropIndex;
    total -= clips[clips.length - 1].end - clips[clips.length - 1].start;
    clips.splice(index, 1);
  }

  if (clips.length > 0) {
    clips[0].role = 'hook';
    clips[clips.length - 1].role = clips[clips.length - 1].role === 'hook' ? 'payoff' : clips[clips.length - 1].role;
  }

  const hashtags = (Array.isArray(raw.hashtags) ? raw.hashtags : [])
    .map((tag) => String(tag).trim().replace(/^#/, '#'))
    .filter((tag) => tag.length > 1)
    .slice(0, 8);

  return {
    summary: String(raw.summary || '').slice(0, 600),
    hook: {
      text: String(raw.hook?.text || '').slice(0, 120),
      reason: String(raw.hook?.reason || '').slice(0, 400),
    },
    clips,
    title: String(raw.title || '').slice(0, 120),
    description: String(raw.description || '').slice(0, 500),
    hashtags,
    captionText: String(raw.captionText || '').slice(0, 500),
    musicMood: String(raw.musicMood || '').slice(0, 120),
    cta: String(raw.cta || '').slice(0, 120),
  };
}

/**
 * Runs Gemini analysis using the transcript and (optionally) a proxy video.
 */
export async function analyzeVideo({ segments, metadata, options, proxyVideoPath }) {
  if (!hasGemini()) {
    logger.warn('Gemini API key missing — falling back to heuristic selection');
    return null;
  }

  const ai = getClient();
  const contents = [];

  const prompt = buildTranscriptPrompt(segments, metadata, options);
  contents.push({ text: prompt });

  let uploadedFile = null;
  if (proxyVideoPath && env.geminiVideoAnalysis && fs.existsSync(proxyVideoPath)) {
    try {
      logger.info('Uploading proxy video to Gemini', { file: proxyVideoPath });
      uploadedFile = await ai.files.upload({
        file: proxyVideoPath,
        config: { mimeType: 'video/mp4' },
      });

      if (uploadedFile.state === 'PROCESSING') {
        await waitForFileReady(ai, uploadedFile.name);
      }

      contents.push({
        fileData: { fileUri: uploadedFile.uri, mimeType: 'video/mp4' },
      });
      contents.push({
        text: 'The attached video is a low-resolution proxy of the source. Use it to verify what is actually happening visually, to confirm the transcript, and to spot visually strong moments that the transcript alone may miss. Timestamps in the proxy correspond to the source timeline.',
      });
    } catch (error) {
      logger.warn('Gemini video upload failed, continuing with transcript only', { message: error.message });
    }
  }

  let response;
  try {
    response = await ai.models.generateContent({
      model: env.geminiModel,
      contents,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        responseMimeType: 'application/json',
        responseSchema: ANALYSIS_SCHEMA,
        temperature: 0.7,
        topP: 0.95,
        maxOutputTokens: 8192,
      },
    });
  } finally {
    if (uploadedFile?.name) {
      try {
        await ai.files.delete({ name: uploadedFile.name });
      } catch {
        logger.warn('Failed to clean up Gemini uploaded file');
      }
    }
  }

  const text = response?.text || response?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
  const raw = extractJson(text);

  if (!raw) {
    logger.warn('Gemini returned unparsable JSON', { sample: text.slice(0, 400) });
    return null;
  }

  const normalized = normalizeAnalysis(raw, { duration: metadata.duration, options });
  if (normalized) normalized.raw = raw;
  return normalized;
}

async function waitForFileReady(ai, name, { attempts = 30, delayMs = 5000 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const file = await ai.files.get({ name });
    if (file.state === 'ACTIVE') return file;
    if (file.state === 'FAILED') throw new Error(`Gemini file processing failed for ${name}`);
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  throw new Error(`Timed out waiting for Gemini file ${name}`);
}

/**
 * Generates caption text for a specific set of clips (used for re-captioning).
 */
export async function generateCaptionText({ transcriptText, options, style }) {
  if (!hasGemini()) return null;
  const ai = getClient();
  const response = await ai.models.generateContent({
    model: env.geminiModel,
    contents: [
      {
        text: `Write a punchy caption for this ${style || options.captionStyle} style short-form video based on the transcript.\nReturn JSON: {"caption": string, "hook": string}\n\nTranscript:\n${transcriptText.slice(0, 12000)}`,
      },
    ],
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'object',
        properties: {
          caption: { type: 'string' },
          hook: { type: 'string' },
        },
        required: ['caption', 'hook'],
      },
      temperature: 0.9,
    },
  });
  const text = response?.text || '';
  return extractJson(text);
}
