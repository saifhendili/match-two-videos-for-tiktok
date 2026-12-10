import fs from 'node:fs';
import path from 'node:path';
import { runProcess, ProcessError } from '../utils/process.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

export async function probeMedia(filePath) {
  const { stdout } = await runProcess(env.ffprobePath, [
    '-v',
    'error',
    '-print_format',
    'json',
    '-show_format',
    '-show_streams',
    filePath,
  ]);
  return JSON.parse(stdout);
}

export function pickVideoStream(probe) {
  return (probe.streams || []).find((s) => s.codec_type === 'video' && s.disposition?.attached_pic !== 1) || null;
}

export function pickAudioStream(probe) {
  return (probe.streams || []).find((s) => s.codec_type === 'audio') || null;
}

export function mediaDuration(probe) {
  const fromFormat = Number.parseFloat(probe?.format?.duration);
  if (Number.isFinite(fromFormat)) return fromFormat;
  for (const stream of probe?.streams || []) {
    const value = Number.parseFloat(stream.duration);
    if (Number.isFinite(value)) return value;
  }
  return 0;
}

/**
 * Runs ffmpeg and resolves when it finishes. stderr is forwarded for logging.
 * @param {string[]} args
 * @param {{ onProgress?: (info: { type: string, seconds?: number, speed?: number }) => void, cwd?: string, timeout?: number }} [options]
 */
export function runFfmpeg(args, { onProgress, cwd, timeout = 0 } = {}) {
  const fullArgs = ['-hide_banner', '-nostdin', '-y', ...args];
  logger.debug('ffmpeg', fullArgs.join(' '));

  const onStderr = (text) => {
    if (!onProgress) return;
    const timeMatch = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text);
    if (timeMatch) {
      const seconds = Number(timeMatch[1]) * 3600 + Number(timeMatch[2]) * 60 + Number(timeMatch[3]);
      onProgress({ type: 'time', seconds });
      return;
    }
    const speedMatch = /speed=\s*([\d.]+)x/.exec(text);
    if (speedMatch) onProgress({ type: 'speed', speed: Number(speedMatch[1]) });
  };

  return runProcess(env.ffmpegPath, fullArgs, { onStderr, cwd, timeout }).catch((error) => {
    if (error instanceof ProcessError) {
      const tail = (error.stderr || '').split('\n').slice(-15).join('\n');
      throw new ProcessError(`ffmpeg failed: ${tail || error.message}`, {
        command: error.command,
        args: error.args,
        code: error.code,
        stderr: error.stderr,
      });
    }
    throw error;
  });
}

export async function extractFrame(source, timeSeconds, outputPath, { width = 720, height = 1280 } = {}) {
  await runFfmpeg([
    '-ss',
    String(Math.max(0, timeSeconds)),
    '-i',
    source,
    '-frames:v',
    '1',
    '-vf',
    `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`,
    '-q:v',
    '3',
    outputPath,
  ]);
  return outputPath;
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function fileExists(filePath) {
  return Boolean(filePath) && fs.existsSync(filePath) && fs.statSync(filePath).size > 0;
}

export function dirSize(dir) {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirSize(full);
    else total += fs.statSync(full).size;
  }
  return total;
}
