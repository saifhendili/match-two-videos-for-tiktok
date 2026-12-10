import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const here = path.dirname(fileURLToPath(import.meta.url));
export const SERVER_ROOT = path.resolve(here, '..', '..');
export const PROJECT_ROOT = path.resolve(SERVER_ROOT, '..');

dotenv.config({ path: path.join(SERVER_ROOT, '.env') });

const resolveBin = (explicit, candidates, fallback) => {
  if (explicit && fs.existsSync(explicit)) return explicit;
  for (const candidate of candidates) {
    const full = path.isAbsolute(candidate) ? candidate : path.join(SERVER_ROOT, candidate);
    if (fs.existsSync(full)) return full;
  }
  return fallback;
};

const toInt = (value, fallback) => {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) ? parsed : fallback;
};

const toBool = (value, fallback) => {
  if (value === undefined || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
};

const storageDir = path.join(SERVER_ROOT, 'storage');
fs.mkdirSync(path.join(storageDir, 'jobs'), { recursive: true });
fs.mkdirSync(path.join(storageDir, 'sources'), { recursive: true });
fs.mkdirSync(path.join(storageDir, 'uploads', 'audio'), { recursive: true });

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: toInt(process.env.PORT, 5000),
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  mongoUri: process.env.MONGODB_URI || '',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  geminiVideoAnalysis: toBool(process.env.GEMINI_VIDEO_ANALYSIS, true),
  ytdlpPath: resolveBin(process.env.YTDLP_PATH, ['.venv/bin/yt-dlp', '.venv/Scripts/yt-dlp.exe'], 'yt-dlp'),
  ffmpegPath: process.env.FFMPEG_PATH || 'ffmpeg',
  ffprobePath: process.env.FFPROBE_PATH || 'ffprobe',
  cookiesFile: process.env.YOUTUBE_COOKIES_FILE || '',
  jobConcurrency: Math.max(1, toInt(process.env.JOB_CONCURRENCY, 2)),
  maxSourceDuration: Math.max(0, toInt(process.env.MAX_SOURCE_DURATION, 7200)),
  maxOutputDuration: Math.max(1, toInt(process.env.MAX_OUTPUT_DURATION, 600)),
  maxAudioUploadBytes: Math.max(1, toInt(process.env.MAX_AUDIO_UPLOAD_MB, 150)) * 1024 * 1024,
  storageDir,
  jobsDir: path.join(storageDir, 'jobs'),
  sourcesDir: path.join(storageDir, 'sources'),
  audioUploadsDir: path.join(storageDir, 'uploads', 'audio'),
};

export const hasGemini = () => Boolean(env.geminiApiKey);
