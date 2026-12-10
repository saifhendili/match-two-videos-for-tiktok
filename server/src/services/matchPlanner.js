import { GoogleGenAI } from '@google/genai';
import { env, hasGemini } from '../config/env.js';
import { logger } from '../utils/logger.js';

let client = null;
const getClient = () => {
  if (!client) client = new GoogleGenAI({ apiKey: env.geminiApiKey });
  return client;
};

const roundDuration = (seconds) => Number(Math.max(1, seconds).toFixed(1));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * Produces the two natural duration choices plus a custom-range description.
 * Example: a 20s video and 40s song produce a 20s and a 40s option.
 */
export function buildDurationChoices(videoDuration, audioDuration) {
  const cap = env.maxOutputDuration;
  const videoChoice = {
    mode: 'video',
    duration: roundDuration(Math.min(videoDuration, cap)),
    sourceDuration: roundDuration(videoDuration),
    title: 'Match the video',
    description:
      videoDuration <= audioDuration
        ? 'Keep the whole video and trim the audio to fit.'
        : 'Use the video length and loop the audio if it runs out.',
  };
  const audioChoice = {
    mode: 'audio',
    duration: roundDuration(Math.min(audioDuration, cap)),
    sourceDuration: roundDuration(audioDuration),
    title: 'Match the audio',
    description:
      audioDuration >= videoDuration
        ? 'Keep the full audio and loop the video if needed.'
        : 'Use the audio length and trim the video to fit.',
  };

  if (Math.abs(videoChoice.duration - audioChoice.duration) < 0.05) {
    return [
      {
        ...videoChoice,
        title: 'Same length for both',
        description: 'The video and audio already have the same duration.',
      },
    ];
  }

  return [videoChoice, audioChoice];
}

/**
 * Sensible no-API-key fallback. Short-form outputs favour the shorter,
 * complete source instead of producing an unnecessarily long loop.
 */
export function heuristicRecommendation(videoDuration, audioDuration, preferredDuration = null) {
  if (preferredDuration) {
    return {
      duration: roundDuration(preferredDuration),
      mode: 'custom',
      start: 0,
      reason: 'Using the duration you selected. Video and audio will be trimmed or looped to match exactly.',
      source: 'heuristic',
      model: 'duration-rules',
    };
  }

  let duration;
  let reason;
  if (Math.abs(videoDuration - audioDuration) <= 1) {
    duration = videoDuration;
    reason = 'The two sources are already nearly identical in length, so neither needs a noticeable loop.';
  } else if (videoDuration <= 60) {
    duration = videoDuration;
    reason = 'The video length is the cleaner short-form cut: the visuals stay intact and only the audio is fitted.';
  } else if (audioDuration <= 60) {
    duration = audioDuration;
    reason = 'The audio makes a better short-form length, so the video can be trimmed or looped around it.';
  } else {
    duration = Math.min(videoDuration, audioDuration);
    reason = 'Both sources are long, so the shorter complete source avoids unnecessary repetition.';
  }

  return {
    duration: roundDuration(Math.min(duration, env.maxOutputDuration)),
    mode: Math.abs(duration - videoDuration) < 0.05 ? 'video' : Math.abs(duration - audioDuration) < 0.05 ? 'audio' : 'custom',
    start: 0,
    reason,
    source: 'heuristic',
    model: 'duration-rules',
  };
}

/**
 * Uses Gemini when configured to recommend a duration and the best video
 * starting point. Without a key it returns the deterministic fallback.
 */
export async function recommendAudioMatch({ video, audio, transcript = [], preferredDuration = null }) {
  const fallback = heuristicRecommendation(video.duration, audio.duration, preferredDuration);
  if (!hasGemini()) return fallback;

  const transcriptText = transcript
    .slice(0, 220)
    .map((segment) => `[${Number(segment.start).toFixed(1)}s] ${segment.text}`)
    .join('\n')
    .slice(0, 14000);

  const prompt = `You are an expert short-form video editor matching a YouTube video to a separately supplied music/audio track.

VIDEO
Title: ${video.title || 'Unknown'}
Duration: ${video.duration.toFixed(2)} seconds

AUDIO
Filename: ${audio.originalName || 'Uploaded audio'}
Duration: ${audio.duration.toFixed(2)} seconds

USER SELECTED OUTPUT DURATION: ${preferredDuration ? `${preferredDuration.toFixed(2)} seconds (this is fixed and must be returned unchanged)` : 'not selected — recommend one'}
MAX OUTPUT DURATION: ${env.maxOutputDuration} seconds

TRANSCRIPT (may be empty)
${transcriptText || 'No transcript available.'}

Rules:
- If no duration is fixed, choose the more engaging output length. Prefer a concise short-form cut over unnecessary looping.
- start is the best timestamp in the source video to begin the output. It must be between 0 and the source duration.
- If the requested output is longer than the remaining video, the renderer loops it, so do not reject that case.
- The original YouTube audio will always be muted and replaced by the uploaded audio.
- Return only JSON.`;

  try {
    const response = await getClient().models.generateContent({
      model: env.geminiModel,
      contents: [{ text: prompt }],
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'object',
          properties: {
            duration: { type: 'number' },
            start: { type: 'number' },
            reason: { type: 'string' },
          },
          required: ['duration', 'start', 'reason'],
        },
        temperature: 0.4,
        maxOutputTokens: 1024,
      },
    });

    const raw = JSON.parse(response.text || '{}');
    const duration = preferredDuration || Number(raw.duration);
    if (!Number.isFinite(duration) || duration <= 0) return fallback;

    const boundedDuration = roundDuration(clamp(duration, 1, env.maxOutputDuration));
    const maxStart = Math.max(0, video.duration - Math.min(1, video.duration));
    const start = Number.isFinite(Number(raw.start)) ? clamp(Number(raw.start), 0, maxStart) : 0;

    return {
      duration: boundedDuration,
      mode:
        Math.abs(boundedDuration - video.duration) < 0.05
          ? 'video'
          : Math.abs(boundedDuration - audio.duration) < 0.05
            ? 'audio'
            : 'custom',
      start: Number(start.toFixed(2)),
      reason: String(raw.reason || fallback.reason).slice(0, 500),
      source: 'gemini',
      model: env.geminiModel,
    };
  } catch (error) {
    logger.warn('Gemini match planning failed; using duration rules', { message: error.message });
    return fallback;
  }
}
