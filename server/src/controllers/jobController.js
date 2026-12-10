import fs from 'node:fs';
import path from 'node:path';
import { Job } from '../models/Job.js';
import { AudioAsset } from '../models/AudioAsset.js';
import { env, hasGemini } from '../config/env.js';
import { AppError, badRequest, notFound, isYoutubeUrl } from '../utils/errors.js';
import { createId } from '../utils/ids.js';
import { runJob, JobQueue } from '../services/pipeline.js';
import { runAudioMatchJob } from '../services/audioMatchPipeline.js';
import { logger } from '../utils/logger.js';

export const jobQueue = new JobQueue(env.jobConcurrency);

const DEFAULTS = {
  aspect: '9:16',
  maxDuration: 45,
  minClipLength: 5,
  maxClips: 6,
  layout: 'blur',
  captionStyle: 'hormozi',
  captionsEnabled: false,
  quranSourceHash: '',
  captionPosition: 'lower',
  highlightColor: '#00E5FF',
  language: 'en',
  useVideoAnalysis: true,
  backgroundMusic: '',
  musicVolume: 0.18,
};

const NUMERIC_LIMITS = {
  maxDuration: { min: 10, max: 180 },
  minClipLength: { min: 3, max: 30 },
  maxClips: { min: 1, max: 12 },
  musicVolume: { min: 0, max: 1 },
};

function sanitizeOptions(input = {}) {
  const options = { ...DEFAULTS };

  if (['9:16', '1:1', '16:9'].includes(input.aspect)) options.aspect = input.aspect;
  if (['blur', 'crop', 'pad'].includes(input.layout)) options.layout = input.layout;
  if (typeof input.captionsEnabled === 'boolean') options.captionsEnabled = input.captionsEnabled;
  if (['hormozi', 'tiktok', 'minimal', 'quran'].includes(input.captionStyle)) options.captionStyle = input.captionStyle;
  if (['center', 'lower'].includes(input.captionPosition)) options.captionPosition = input.captionPosition;
  if (typeof input.language === 'string' && input.language.length <= 8) options.language = input.language;
  if (typeof input.useVideoAnalysis === 'boolean') options.useVideoAnalysis = input.useVideoAnalysis;
  if (typeof input.backgroundMusic === 'string') options.backgroundMusic = input.backgroundMusic.slice(0, 120);

  for (const [key, limits] of Object.entries(NUMERIC_LIMITS)) {
    if (input[key] !== undefined && Number.isFinite(Number(input[key]))) {
      options[key] = Math.min(limits.max, Math.max(limits.min, Number(input[key])));
    }
  }

  if (typeof input.highlightColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(input.highlightColor)) {
    options.highlightColor = input.highlightColor;
  }

  if (options.minClipLength > options.maxDuration) options.minClipLength = Math.min(30, options.maxDuration);

  return options;
}

/**
 * POST /api/jobs — create either a YouTube + uploaded-audio match or a
 * legacy AI montage when no audioAssetId is supplied.
 */
export async function createJob(req, res, next) {
  try {
    const { url, options: rawOptions, audioAssetId, targetDuration, durationMode } = req.body || {};

    if (!url || !isYoutubeUrl(url)) {
      throw badRequest('Provide a valid YouTube video URL.');
    }

    const options = sanitizeOptions(rawOptions);
    const jobId = createId('job');
    const isAudioMatch = Boolean(audioAssetId);
    if (options.captionsEnabled && options.captionStyle === 'quran' && !isAudioMatch) {
      throw badRequest('Automatic Quran matching requires an audio source.');
    }
    if (isAudioMatch && options.captionsEnabled && !hasGemini()) {
      throw badRequest('Audio captions require GEMINI_API_KEY on the server. Configure it or turn off audio captions.');
    }
    let audioAsset = null;

    if (isAudioMatch) {
      audioAsset = await AudioAsset.findOne({ assetId: audioAssetId });
      if (!audioAsset) throw notFound('Audio upload not found. Please upload it again.');
      if (!fs.existsSync(audioAsset.filePath)) {
        throw notFound('The uploaded audio file is missing. Please upload it again.');
      }
    }

    const selectedDuration = Number(targetDuration);
    if (isAudioMatch && (!Number.isFinite(selectedDuration) || selectedDuration < 1 || selectedDuration > env.maxOutputDuration)) {
      throw badRequest(`Choose a finished duration between 1 and ${env.maxOutputDuration} seconds.`);
    }

    const job = await Job.create({
      jobId,
      jobType: isAudioMatch ? 'audio-match' : 'montage',
      sourceUrl: url.trim(),
      status: 'queued',
      options,
      ...(audioAsset
        ? {
            audio: {
              assetId: audioAsset.assetId,
              originalName: audioAsset.originalName,
              filePath: audioAsset.filePath,
              mimeType: audioAsset.mimeType,
              sizeBytes: audioAsset.sizeBytes,
              duration: audioAsset.duration,
            },
            match: {
              targetDuration: Math.min(env.maxOutputDuration, selectedDuration),
              durationMode: ['video', 'audio', 'custom'].includes(durationMode) ? durationMode : 'custom',
              recommendationSource: 'pending',
              plannerModel: 'pending',
            },
          }
        : {}),
      progress: { stage: 'queued', percent: 0, message: 'Waiting for a worker' },
    });

    const runner = isAudioMatch ? runAudioMatchJob : runJob;
    jobQueue
      .push(() =>
        runner(jobId, {
          onUpdate: (payload) => {
            req.app.get('io')?.to(`job:${jobId}`).emit('job:update', payload);
          },
        }),
      )
      .catch((error) => {
        logger.error('Queued job crashed', { jobId, message: error.message });
      });

    res.status(201).json({
      jobId: job.jobId,
      jobType: job.jobType,
      status: job.status,
      progress: job.progress,
      sourceUrl: job.sourceUrl,
      options: job.options,
      audio: job.audio,
      match: job.match,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/jobs — list recent jobs.
 */
export async function listJobs(req, res, next) {
  try {
    const limit = Math.min(50, Math.max(1, Number.parseInt(req.query.limit, 10) || 20));
    const jobs = await Job.find().sort({ createdAt: -1 }).limit(limit).select(
      'jobId jobType sourceUrl status progress source.title source.author source.duration analysis.title analysis.hashtags audio.originalName audio.duration match.targetDuration match.durationMode output clips createdAt updatedAt error',
    );

    res.json({ jobs });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/jobs/:jobId — job detail.
 */
export async function getJob(req, res, next) {
  try {
    const job = await Job.findOne({ jobId: req.params.jobId });
    if (!job) throw notFound('Job not found');

    res.json({
      jobId: job.jobId,
      jobType: job.jobType,
      status: job.status,
      progress: job.progress,
      sourceUrl: job.sourceUrl,
      options: job.options,
      audio: {
        assetId: job.audio?.assetId || '',
        originalName: job.audio?.originalName || '',
        duration: job.audio?.duration || 0,
        sizeBytes: job.audio?.sizeBytes || 0,
        mimeType: job.audio?.mimeType || '',
      },
      match: {
        targetDuration: job.match?.targetDuration || 0,
        durationMode: job.match?.durationMode || 'custom',
        recommendationSource: job.match?.recommendationSource || '',
        plannerModel: job.match?.plannerModel || '',
        reason: job.match?.reason || '',
        videoSegmentStart: job.match?.videoSegmentStart || 0,
        videoSegmentEnd: job.match?.videoSegmentEnd || 0,
        videoLooped: Boolean(job.match?.videoLooped),
        audioLooped: Boolean(job.match?.audioLooped),
        originalAudioMuted: Boolean(job.match?.originalAudioMuted),
        sourceHadAudio: Boolean(job.match?.sourceHadAudio),
      },
      source: {
        title: job.source.title,
        author: job.source.author,
        duration: job.source.duration,
        thumbnail: job.source.thumbnail,
      },
      analysis: {
        hookText: job.analysis.hookText,
        title: job.analysis.title,
        description: job.analysis.description,
        hashtags: job.analysis.hashtags,
        captionText: job.analysis.captionText,
        mode: job.analysis.mode,
        model: job.analysis.model,
      },
      clips: job.clips,
      transcript: {
        language: job.transcript.language,
        wordCount: job.transcript.wordCount,
        matchMethod: job.transcript.matchMethod,
        passages: job.transcript.passages,
      },
      output: {
        fileName: job.output.fileName,
        sizeBytes: job.output.sizeBytes,
        width: job.output.width,
        height: job.output.height,
        duration: job.output.duration,
        url: job.output.url,
        hasThumbnail: Boolean(job.output.thumbnailPath),
      },
      error: job.error?.message ? job.error : null,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/jobs/:jobId/download — stream the finished video.
 */
export async function downloadJob(req, res, next) {
  try {
    const job = await Job.findOne({ jobId: req.params.jobId });
    if (!job) throw notFound('Job not found');
    if (job.status !== 'completed' || !job.output.filePath) {
      throw new AppError('Video is not ready yet', { status: 409, code: 'not_ready' });
    }
    if (!fs.existsSync(job.output.filePath)) {
      throw notFound('Video file is no longer available on disk');
    }

    const stat = fs.statSync(job.output.filePath);
    const fileName = job.output.fileName || `${job.jobId}.mp4`;

    res.setHeader('Content-Type', 'video/mp4');
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Content-Disposition', `inline; filename="${fileName}"`);
    res.setHeader('Cache-Control', 'private, max-age=3600');

    const range = req.headers.range;
    if (range) {
      const match = /bytes=(\d*)-(\d*)/.exec(range);
      const start = match && match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match && match[2] ? Number.parseInt(match[2], 10) : stat.size - 1;
      if (start >= stat.size) {
        res.status(416).setHeader('Content-Range', `bytes */${stat.size}`).end();
        return;
      }
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Length', end - start + 1);
      fs.createReadStream(job.output.filePath, { start, end }).pipe(res);
      return;
    }

    res.setHeader('Accept-Ranges', 'bytes');
    fs.createReadStream(job.output.filePath).pipe(res);
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/jobs/:jobId/thumbnail — poster frame.
 */
export async function getThumbnail(req, res, next) {
  try {
    const job = await Job.findOne({ jobId: req.params.jobId });
    if (!job) throw notFound('Job not found');
    if (!job.output.thumbnailPath || !fs.existsSync(job.output.thumbnailPath)) {
      throw notFound('Thumbnail not available');
    }

    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    fs.createReadStream(job.output.thumbnailPath).pipe(res);
  } catch (error) {
    next(error);
  }
}

/**
 * GET /api/jobs/:jobId/transcript — full timed transcript.
 */
export async function getTranscript(req, res, next) {
  try {
    const job = await Job.findOne({ jobId: req.params.jobId });
    if (!job) throw notFound('Job not found');
    res.json({
      language: job.transcript.language,
      wordCount: job.transcript.wordCount,
      segments: job.transcript.segments,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * DELETE /api/jobs/:jobId — cancel or remove a job.
 */
export async function deleteJob(req, res, next) {
  try {
    const job = await Job.findOne({ jobId: req.params.jobId });
    if (!job) throw notFound('Job not found');

    if (job.status === 'running') {
      throw new AppError('Cannot delete a job that is currently running', { status: 409, code: 'job_running' });
    }

    const jobDir = path.join(env.jobsDir, job.jobId);
    fs.rm(jobDir, { recursive: true, force: true }, () => {});
    await Job.deleteOne({ jobId: job.jobId });

    res.json({ deleted: true });
  } catch (error) {
    next(error);
  }
}
