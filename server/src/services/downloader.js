import fs from 'node:fs';
import path from 'node:path';
import { runProcess, ProcessError } from '../utils/process.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

const BASE_ARGS = ['--no-playlist', '--no-warnings', '--ignore-config'];

function commonArgs() {
  const args = [...BASE_ARGS];
  if (env.cookiesFile && fs.existsSync(env.cookiesFile)) {
    args.push('--cookies', env.cookiesFile);
  }
  // YouTube increasingly requires a JS runtime for full extraction support.
  args.push('--js-runtimes', 'node');
  return args;
}

/**
 * Parses yt-dlp progress output into a 0..100 percentage.
 */
function parseProgress(text) {
  let percent = null;
  const percentMatch = /\[download\]\s+([\d.]+)%/.exec(text);
  if (percentMatch) percent = Number.parseFloat(percentMatch[1]);
  const speedMatch = /at\s+([\d.]+)(\w+)\/s/.exec(text);
  const etaMatch = /ETA\s+([\d:]+)/.exec(text);
  return {
    percent,
    speed: speedMatch ? `${speedMatch[1]}${speedMatch[2]}/s` : null,
    eta: etaMatch ? etaMatch[1] : null,
  };
}

/**
 * Fetches metadata for a YouTube URL without downloading media.
 */
export async function fetchMetadata(url) {
  const args = [...commonArgs(), '--dump-single-json', '--no-download', '--skip-download', url];
  logger.debug('yt-dlp metadata', url);
  const { stdout } = await runProcess(env.ytdlpPath, args, { timeout: 180000 });
  const lines = stdout.trim().split('\n').filter(Boolean);
  const lastLine = lines[lines.length - 1];
  if (!lastLine) throw new Error('yt-dlp returned no metadata');
  return JSON.parse(lastLine);
}

/**
 * Downloads the best available video + audio streams into targetDir.
 * Returns the resolved file paths and metadata.
 * @param {string} url
 * @param {string} targetDir
 * @param {(progress: { stage: string, percent: number, speed?: string | null, eta?: string | null }) => void} [onProgress]
 */
export async function downloadMedia(url, targetDir, onProgress = () => {}) {
  fs.mkdirSync(targetDir, { recursive: true });

  const args = [
    ...commonArgs(),
    '--newline',
    '--no-part',
    '--continue',
    '--retries',
    '5',
    '--fragment-retries',
    '10',
    '--concurrent-fragments',
    '4',
    '-f',
    'bv*+ba/b',
    '--merge-output-format',
    'mp4',
    '--print',
    'after_move:filepath',
    '-o',
    path.join(targetDir, 'source.%(ext)s'),
    url,
  ];

  let stderrBuffer = '';
  let finalPath = null;

  const { stdout } = await runProcess(env.ytdlpPath, args, {
    timeout: 45 * 60 * 1000,
    onStderr: (text) => {
      stderrBuffer += text;
      const lines = stderrBuffer.split('\n');
      stderrBuffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.includes('[download]')) continue;
        const parsed = parseProgress(line);
        if (parsed.percent !== null) onProgress({ stage: 'downloading', percent: parsed.percent, ...parsed });
      }
    },
  });

  for (const line of stdout.split('\n').reverse()) {
    const candidate = line.trim();
    if (candidate && fs.existsSync(candidate)) {
      finalPath = candidate;
      break;
    }
  }

  if (!finalPath) {
    throw new ProcessError('yt-dlp did not produce an output file', { stderr: stdout });
  }

  return finalPath;
}

/**
 * Downloads subtitles (manual + auto) in json3/vtt format when available.
 * Returns the list of subtitle files that were written to disk.
 */
export async function downloadSubtitles(url, targetDir) {
  fs.mkdirSync(targetDir, { recursive: true });
  const args = [
    ...commonArgs(),
    '--skip-download',
    '--write-subs',
    '--write-auto-subs',
    '--sub-langs',
    'en.*,en',
    '--sub-format',
    'json3/vtt/best',
    // A single missing translation must not abort the whole run.
    '--ignore-errors',
    '-o',
    path.join(targetDir, 'source.%(ext)s'),
    url,
  ];

  try {
    await runProcess(env.ytdlpPath, args, { timeout: 120000 });
  } catch (error) {
    logger.warn('subtitle download failed', { message: error.message });
  }

  const files = fs
    .readdirSync(targetDir)
    .filter((name) => name.endsWith('.json3') || name.endsWith('.vtt') || name.endsWith('.srt'))
    .map((name) => path.join(targetDir, name));

  if (files.length === 0) {
    logger.warn('no subtitle files produced', { targetDir });
  }

  return files;
}

/**
 * Extracts a low-resolution proxy video used for Gemini visual analysis.
 * Keeps the file small enough to stay within API limits.
 */
export async function createAnalysisProxy(sourcePath, outputPath, { height = 360, fps = 8 } = {}) {
  const { runFfmpeg } = await import('./ffmpeg.js');
  await runFfmpeg([
    '-i',
    sourcePath,
    '-vf',
    `scale=-2:${height},fps=${fps}`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '32',
    '-an',
    '-movflags',
    '+faststart',
    outputPath,
  ]);
  return outputPath;
}
