import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { createId } from '../utils/ids.js';
import { Job } from '../models/Job.js';
import { fetchMetadata, downloadMedia, downloadSubtitles, createAnalysisProxy } from './downloader.js';
import { parseSubtitles } from './subtitles.js';
import { analyzeVideo } from './gemini.js';
import { buildAssFile, transcriptToText } from './captions.js';
import { renderMontage, computeTimeline } from './montage.js';
import { extractFrame, ensureDir } from './ffmpeg.js';

/**
 * Heuristic clip selection used when Gemini is unavailable or fails.
 * Picks evenly spaced segments from the densest speech regions.
 * @param {{ start: number, end: number, text: string }[]} segments
 * @param {number} duration
 * @param {{ maxDuration?: number, minClipLength?: number, maxClips?: number }} options
 */
export function heuristicClips(segments, duration, options) {
  const maxDuration = options.maxDuration || 45;
  const clipLength = Math.min(12, Math.max(options.minClipLength || 5, 8));
  const maxClips = Math.min(options.maxClips || 5, Math.max(1, Math.floor(maxDuration / clipLength)));

  const usable = segments.filter((segment) => segment.end - segment.start >= 1);
  const totalDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;

  if (usable.length === 0) {
    // No transcript: sample evenly across the whole video so we still deliver a cut.
    if (totalDuration <= 0) return [];

    const count = Math.max(1, Math.min(maxClips, Math.floor(totalDuration / clipLength) || 1));
    const span = totalDuration / count;
    const clips = [];
    for (let i = 0; i < count; i += 1) {
      const start = Math.max(0, i * span + span * 0.15);
      const end = Math.min(totalDuration, start + Math.min(clipLength, span * 0.7));
      if (end - start < 2) continue;
      clips.push({
        start: Number(start.toFixed(2)),
        end: Number(end.toFixed(2)),
        reason: 'Sampled from the source because no transcript was available.',
        role: i === 0 ? 'hook' : 'body',
        score: 5,
        zoom: 'none',
        focus: 'center',
        caption: '',
      });
    }
    if (clips.length > 1) clips[clips.length - 1].role = 'payoff';
    return clips;
  }

  const step = Math.max(1, Math.floor(usable.length / maxClips));
  const clips = [];
  let cursor = 0;

  for (let i = 0; i < maxClips; i += 1) {
    const anchor = usable[Math.min(usable.length - 1, i * step)];
    const start = Math.max(cursor, anchor.start);
    const end = Math.min(duration || anchor.end, start + clipLength);
    if (end - start < 3) continue;
    cursor = end;
    clips.push({
      start: Number(start.toFixed(2)),
      end: Number(end.toFixed(2)),
      reason: 'Evenly sampled from the strongest transcript region.',
      role: i === 0 ? 'hook' : 'body',
      score: 5,
      zoom: 'none',
      focus: 'center',
      caption: '',
    });
  }

  if (clips.length > 1) clips[clips.length - 1].role = 'payoff';
  return clips;
}

const STAGE_WEIGHTS = {
  queued: 0,
  downloading: 25,
  transcribing: 35,
  analyzing: 45,
  rendering: 60,
  finalizing: 95,
  completed: 100,
  failed: 100,
};

function mapProgress(stage, percent, message) {
  const base = STAGE_WEIGHTS[stage] ?? 0;
  const nextWeight = STAGE_WEIGHTS[Object.keys(STAGE_WEIGHTS).find((k) => STAGE_WEIGHTS[k] > base)] ?? 100;
  const span = Math.max(1, nextWeight - base);
  const scaled = base + (Math.min(100, Math.max(0, percent)) / 100) * span;
  return {
    stage,
    percent: Math.min(99, Math.max(0, Number(scaled.toFixed(2)))),
    message,
  };
}

/**
 * Runs the full job: download -> transcribe -> analyze -> montage -> deliver.
 * @param {string} jobId
 * @param {{ onUpdate?: (payload: any) => void }} [hooks]
 */
export async function runJob(jobId, { onUpdate = () => {} } = {}) {
  const job = await Job.findOne({ jobId });
  if (!job) throw new Error(`Job ${jobId} not found`);

  const jobDir = path.join(env.jobsDir, jobId);
  ensureDir(jobDir);

  // Mongoose refuses concurrent save() calls on the same document, so every
  // write is funnelled through a single promise chain.
  /** @type {Promise<any>} */
  let saveChain = Promise.resolve();
  const save = () => {
    saveChain = saveChain
      .then(() => job.save())
      .then(() => undefined)
      .catch((error) => {
        logger.error('Job save failed', { jobId, message: error.message });
      });
    return saveChain;
  };

  // Progress can fire dozens of times per second during rendering.
  let lastBroadcastPercent = -1;
  const broadcast = (payload) => {
    const percent = payload?.progress?.percent ?? 0;
    if (payload?.progress?.stage !== 'rendering') {
      lastBroadcastPercent = percent;
      onUpdate(payload);
      return;
    }
    if (percent - lastBroadcastPercent < 2 && percent < 99) return;
    lastBroadcastPercent = percent;
    onUpdate(payload);
  };

  /**
   * @param {string} stage
   * @param {number} percent
   * @param {string} message
   */
  const update = async (stage, percent, message) => {
    const progress = mapProgress(stage, percent, message);
    job.progress = progress;
    await save();
    broadcast({ jobId, status: job.status, progress });
  };

  try {
    job.status = 'running';
    job.timings.startedAt = new Date();
    await save();

    /* ---------- 1. Metadata ---------- */
    await update('downloading', 2, 'Fetching video metadata');
    const metadata = await fetchMetadata(job.sourceUrl);

    job.source.title = metadata.title || '';
    job.source.author = metadata.uploader || metadata.channel || '';
    job.source.duration = Number(metadata.duration) || 0;
    job.source.thumbnail = metadata.thumbnail || '';
    await save();

    if (env.maxSourceDuration > 0 && job.source.duration > env.maxSourceDuration) {
      throw new Error(`Video is ${Math.round(job.source.duration / 60)} minutes long, which exceeds the configured limit.`);
    }

    /* ---------- 2. Download ---------- */
    await update('downloading', 5, 'Downloading video and audio');
    const sourcePath = await downloadMedia(job.sourceUrl, jobDir, (progress) => {
      const message = progress.eta ? `Downloading ${progress.percent.toFixed(0)}% (ETA ${progress.eta})` : `Downloading ${progress.percent.toFixed(0)}%`;
      update('downloading', progress.percent * 0.9, message);
    });
    job.source.sourceVideoPath = sourcePath;
    job.timings.downloadedAt = new Date();
    await save();

    /* ---------- 3. Subtitles ---------- */
    await update('transcribing', 5, 'Extracting transcript');
    const subtitleFiles = await downloadSubtitles(job.sourceUrl, jobDir);
    const transcript = parseSubtitles(subtitleFiles);

    job.transcript.language = transcript.language || '';
    job.transcript.wordCount = transcript.words.length;
    job.transcript.segments = transcript.segments.map((segment) => ({
      start: segment.start,
      end: segment.end,
      text: segment.text,
    }));
    await save();

    if (transcript.segments.length === 0) {
      logger.warn('No transcript available for job', { jobId });
    }

    /* ---------- 4. Gemini analysis ---------- */
    await update('analyzing', 5, 'Asking Gemini to find the best moments');

    let proxyPath = null;
    if (job.options.useVideoAnalysis && env.geminiVideoAnalysis && env.geminiApiKey) {
      try {
        proxyPath = path.join(jobDir, 'analysis-proxy.mp4');
        await createAnalysisProxy(sourcePath, proxyPath, { height: 360, fps: 8 });
      } catch (error) {
        logger.warn('Proxy creation failed', { message: error.message });
        proxyPath = null;
      }
    }

    let analysis = null;
    const jobOptions = /** @type {any} */ (job.options).toObject
      ? /** @type {any} */ (job.options).toObject()
      : job.options;
    try {
      analysis = await analyzeVideo({
        segments: transcript.segments,
        metadata: {
          title: job.source.title,
          author: job.source.author,
          duration: job.source.duration,
        },
        options: jobOptions,
        proxyVideoPath: proxyPath,
      });
    } catch (error) {
      logger.error('Gemini analysis failed', { jobId, message: error.message });
    }

    let clips = [];
    if (analysis && analysis.clips.length > 0) {
      clips = analysis.clips;
      job.analysis.mode = 'gemini-video';
    } else {
      clips = heuristicClips(transcript.segments, job.source.duration, jobOptions);
      job.analysis.mode = analysis ? 'gemini-text' : 'heuristic';
    }

    if (clips.length === 0) {
      throw new Error('Could not determine any usable clips from this video.');
    }

    /** @type {any} */ (job).clips = clips.map((clip, index) => ({
      index,
      start: clip.start,
      end: clip.end,
      duration: Number((clip.end - clip.start).toFixed(2)),
      role: clip.role,
      reason: clip.reason,
      score: clip.score,
      zoom: clip.zoom,
      focus: clip.focus,
    }));

    if (analysis) {
      job.analysis.hookText = analysis.hook?.text || '';
      job.analysis.title = analysis.title || job.source.title;
      job.analysis.description = analysis.description || '';
      job.analysis.hashtags = analysis.hashtags || [];
      job.analysis.captionText = analysis.captionText || '';
      job.analysis.model = env.geminiModel;
      job.analysis.raw = analysis.raw || null;
    } else {
      job.analysis.title = job.source.title;
      job.analysis.description = transcriptToText(transcript.segments, 400);
      job.analysis.model = 'heuristic';
    }

    job.timings.analyzedAt = new Date();
    await save();

    /* ---------- 5. Captions ---------- */
    await update('rendering', 5, 'Building animated captions');
    const captionsPath = path.join(jobDir, 'captions.ass');
    const transition = clips.length > 1 ? 0.35 : 0;
    const { timeline } = computeTimeline(clips, transition);

    if (transcript.words.length > 0) {
      buildAssFile({
        words: transcript.words,
        timeline,
        outputPath: captionsPath,
        style: job.options.captionStyle,
        position: job.options.captionPosition,
        highlightColor: job.options.highlightColor,
        hookText: job.analysis.hookText,
        resolution:
          job.options.aspect === '1:1'
            ? { width: 1080, height: 1080 }
            : job.options.aspect === '16:9'
              ? { width: 1920, height: 1080 }
              : { width: 1080, height: 1920 },
      });
    }

    /* ---------- 6. Render ---------- */
    await update('rendering', 3, 'Rendering montage');
    const outputName = `tiktokvid-${jobId}.mp4`;
    const outputPath = path.join(jobDir, outputName);

    let bgmPath = null;
    if (job.options.backgroundMusic) {
      const candidate = path.join(env.sourcesDir, job.options.backgroundMusic);
      if (fs.existsSync(candidate)) bgmPath = candidate;
    }

    const renderResult = await renderMontage({
      sourcePath,
      clips,
      options: jobOptions,
      outputPath,
      captionsPath,
      bgmPath,
      sourceDuration: job.source.duration,
      onProgress: (progress) => {
        update('rendering', progress.percent, `Rendering ${progress.percent.toFixed(0)}%`);
      },
    });

    /* ---------- 7. Thumbnail + finalize ---------- */
    await update('finalizing', 20, 'Generating thumbnail');
    const thumbPath = path.join(jobDir, 'thumbnail.jpg');
    try {
      await extractFrame(outputPath, Math.min(1.5, renderResult.duration / 3), thumbPath, {
        width: renderResult.width,
        height: renderResult.height,
      });
    } catch (error) {
      logger.warn('Thumbnail extraction failed', { message: error.message });
    }

    job.output = {
      fileName: outputName,
      filePath: outputPath,
      sizeBytes: renderResult.sizeBytes,
      width: renderResult.width,
      height: renderResult.height,
      duration: renderResult.duration,
      url: `/api/jobs/${jobId}/download`,
      thumbnailPath: fs.existsSync(thumbPath) ? thumbPath : '',
    };
    job.status = 'completed';
    job.progress = { stage: 'completed', percent: 100, message: 'Ready to watch' };
    job.timings.completedAt = new Date();
    await save();

    broadcast({ jobId, status: 'completed', progress: job.progress });
    return job;
  } catch (error) {
    logger.error('Job failed', { jobId, message: error.message });
    job.status = 'failed';
    job.error = {
      message: error.message || 'Unknown error',
      code: error.code || 'pipeline_error',
    };
    job.progress = { stage: 'failed', percent: 100, message: job.error.message };
    await save();
    broadcast({ jobId, status: 'failed', progress: job.progress, error: job.error });
    throw error;
  }
}

/**
 * Simple concurrency-limited queue for render jobs.
 */
export class JobQueue {
  /**
   * @param {number} concurrency
   */
  constructor(concurrency = 2) {
    this.concurrency = Math.max(1, concurrency);
    this.active = 0;
    /** @type {{ task: () => Promise<any>, resolve: (value: any) => void, reject: (reason: any) => void }[]} */
    this.queue = [];
  }

  /**
   * @param {() => Promise<any>} task
   * @returns {Promise<any>}
   */
  push(task) {
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve, reject });
      this.processNext();
    });
  }

  async processNext() {
    if (this.active >= this.concurrency) return;
    const item = this.queue.shift();
    if (!item) return;

    this.active += 1;
    Promise.resolve()
      .then(item.task)
      .then(item.resolve, item.reject)
      .finally(() => {
        this.active -= 1;
        this.processNext();
      });
  }

  get size() {
    return this.queue.length;
  }
}

export { createId };
