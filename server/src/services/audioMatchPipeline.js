import fs from 'node:fs';
import path from 'node:path';
import { env, hasGemini } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { Job } from '../models/Job.js';
import { fetchMetadata, downloadMedia, downloadSubtitles } from './downloader.js';
import { parseSubtitles } from './subtitles.js';
import { recommendAudioMatch } from './matchPlanner.js';
import { renderAudioMatch } from './audioMatchRenderer.js';
import { ensureDir, extractFrame } from './ffmpeg.js';
import { transcribeAudio, buildAudioCaptionTimeline } from './audioTranscription.js';
import { buildAssFile } from './captions.js';
import { getQuranCorpus } from './quran.js';
import { createQuranCaptions } from './quranCaptions.js';

const STAGES = {
  queued: { base: 0, span: 5 },
  downloading: { base: 5, span: 35 },
  transcribing: { base: 40, span: 5 },
  analyzing: { base: 45, span: 10 },
  rendering: { base: 55, span: 40 },
  finalizing: { base: 95, span: 4 },
  completed: { base: 100, span: 0 },
  failed: { base: 100, span: 0 },
};

/**
 * Pipeline for YouTube + uploaded audio. The user's selected duration is
 * authoritative; Gemini only recommends where to start the video cut.
 * @param {string} jobId
 * @param {{ onUpdate?: (payload: any) => void }} [hooks]
 */
export async function runAudioMatchJob(jobId, { onUpdate = () => {} } = {}) {
  const job = await Job.findOne({ jobId });
  if (!job) throw new Error(`Job ${jobId} not found`);
  if (!job.audio?.filePath || !fs.existsSync(job.audio.filePath)) {
    throw new Error('The uploaded audio file is no longer available. Please upload it again.');
  }

  const jobDir = path.join(env.jobsDir, jobId);
  ensureDir(jobDir);

  /** @type {Promise<any>} */
  let saveChain = Promise.resolve();
  const save = () => {
    saveChain = saveChain
      .then(() => job.save())
      .then(() => undefined)
      .catch((error) => logger.error('Job save failed', { jobId, message: error.message }));
    return saveChain;
  };

  let lastPercent = -1;
  const broadcast = (payload) => {
    const percent = payload.progress?.percent ?? 0;
    if (payload.progress?.stage === 'rendering' && percent - lastPercent < 2 && percent < 99) return;
    lastPercent = percent;
    onUpdate(payload);
  };

  const update = async (stage, percent, message) => {
    const config = STAGES[stage] || STAGES.queued;
    const progress = {
      stage,
      percent: Math.min(100, config.base + (Math.min(100, Math.max(0, percent)) / 100) * config.span),
      message,
    };
    job.progress = progress;
    await save();
    broadcast({ jobId, status: job.status, progress });
  };

  try {
    job.status = 'running';
    job.timings.startedAt = new Date();
    await save();

    await update('downloading', 2, 'Reading YouTube video details');
    const metadata = await fetchMetadata(job.sourceUrl);
    job.source.title = metadata.title || 'YouTube video';
    job.source.author = metadata.uploader || metadata.channel || '';
    job.source.duration = Number(metadata.duration) || 0;
    job.source.thumbnail = metadata.thumbnail || '';
    await save();

    if (env.maxSourceDuration > 0 && job.source.duration > env.maxSourceDuration) {
      throw new Error('This YouTube video exceeds the configured source duration limit.');
    }

    await update('downloading', 5, 'Downloading the video (its original audio will be removed)');
    const sourcePath = await downloadMedia(job.sourceUrl, jobDir, (progress) => {
      const message = progress.eta
        ? `Downloading video ${progress.percent.toFixed(0)}% · ETA ${progress.eta}`
        : `Downloading video ${progress.percent.toFixed(0)}%`;
      update('downloading', progress.percent, message);
    });
    job.source.sourceVideoPath = sourcePath;
    job.timings.downloadedAt = new Date();
    await save();

    let transcript = { segments: [], words: [], language: '' };
    if (hasGemini()) {
      await update('transcribing', 10, 'Reading the transcript for AI matching');
      const subtitleFiles = await downloadSubtitles(job.sourceUrl, jobDir);
      transcript = parseSubtitles(subtitleFiles);
    }

    let audioTranscript = null;
    if (job.options.captionsEnabled) {
      if (job.options.captionStyle === 'quran') {
        await update('transcribing', 10, 'Listening to the recitation and finding the Quran passage');
        const corpus = await getQuranCorpus();
        const duration = Math.min(job.audio.duration, job.match.targetDuration);
        audioTranscript = await createQuranCaptions({ corpus, audioPath: job.audio.filePath, duration, jobDir,
          onProgress: (percent, message) => { void update('transcribing', percent, message); },
        });
        job.options.quranSourceHash = audioTranscript.sourceHash;
        job.transcript.matchMethod = audioTranscript.method;
        job.transcript.passages = audioTranscript.passages;
        await update('transcribing', 100, 'Recitation matched to Quran text; automatic caption timing ready');
      } else {
        await update('transcribing', 10, 'Transcribing speech and lyrics from your audio');
        audioTranscript = await transcribeAudio({
          audioPath: job.audio.filePath,
          duration: Math.min(job.audio.duration, job.match.targetDuration),
          jobDir,
          onProgress: (percent) => { void update('transcribing', percent, `Transcribing your audio · ${percent.toFixed(0)}%`); },
        });
      }
      job.transcript.language = audioTranscript.language;
      job.transcript.wordCount = audioTranscript.words.reduce((total, word) => total + word.text.split(' ').length, 0);
      job.transcript.segments = audioTranscript.words;
      await save();
    }

    await update(
      'analyzing',
      20,
      hasGemini() ? 'Gemini is choosing the best matching segment' : 'Matching the video and audio durations',
    );

    const targetDuration = job.match.targetDuration;
    const plan = await recommendAudioMatch({
      video: {
        title: job.source.title,
        author: job.source.author,
        duration: job.source.duration,
      },
      audio: {
        originalName: job.audio.originalName,
        duration: job.audio.duration,
      },
      transcript: transcript.segments,
      preferredDuration: targetDuration,
    });

    job.match.recommendationSource = plan.source;
    job.match.plannerModel = plan.model;
    job.match.reason = plan.reason;
    job.match.videoSegmentStart = plan.start;
    job.analysis.title = job.source.title;
    job.analysis.description = plan.reason;
    job.analysis.mode = 'audio-match';
    job.analysis.model = plan.model;
    job.timings.analyzedAt = new Date();
    await save();

    await update('rendering', 2, `Rendering ${targetDuration.toFixed(1)}s with your audio`);
    const outputName = `matched-${jobId}.mp4`;
    const outputPath = path.join(jobDir, outputName);
    const jobOptions = /** @type {any} */ (job.options).toObject
      ? /** @type {any} */ (job.options).toObject()
      : job.options;

    const rendered = await renderAudioMatch({
      sourcePath,
      audioPath: job.audio.filePath,
      outputPath,
      targetDuration,
      videoStart: plan.start,
      options: jobOptions,
      prepareCaptions: audioTranscript ? (resolution) => buildAssFile({
        words: audioTranscript.words,
        timeline: buildAudioCaptionTimeline(job.audio.duration, targetDuration),
        outputPath: path.join(jobDir, 'audio-captions.ass'),
        style: jobOptions.captionStyle,
        position: jobOptions.captionPosition,
        highlightColor: jobOptions.highlightColor,
        quranSourceHash: jobOptions.quranSourceHash,
        resolution,
      }) : undefined,
      onProgress: (progress) => {
        update('rendering', progress.percent, `Matching video and audio · ${progress.percent.toFixed(0)}%`);
      },
    });

    job.match.videoSegmentStart = rendered.videoStart;
    job.match.videoSegmentEnd = rendered.videoSegmentEnd;
    job.match.videoLooped = rendered.loopVideo;
    job.match.audioLooped = rendered.loopAudio;
    job.match.originalAudioMuted = rendered.originalAudioMuted;
    job.match.sourceHadAudio = rendered.sourceHadAudio;

    await update('finalizing', 20, 'Creating a preview thumbnail');
    const thumbnailPath = path.join(jobDir, 'thumbnail.jpg');
    try {
      await extractFrame(outputPath, Math.min(1.5, rendered.duration / 3), thumbnailPath, {
        width: rendered.width,
        height: rendered.height,
      });
    } catch (error) {
      logger.warn('Thumbnail extraction failed', { message: error.message });
    }

    job.output = {
      fileName: outputName,
      filePath: outputPath,
      sizeBytes: rendered.sizeBytes,
      width: rendered.width,
      height: rendered.height,
      duration: rendered.duration,
      url: `/api/jobs/${jobId}/download`,
      thumbnailPath: fs.existsSync(thumbnailPath) ? thumbnailPath : '',
    };
    job.status = 'completed';
    job.progress = { stage: 'completed', percent: 100, message: 'Your matched video is ready' };
    job.timings.completedAt = new Date();
    await save();
    broadcast({ jobId, status: 'completed', progress: job.progress });
    return job;
  } catch (error) {
    logger.error('Audio match job failed', { jobId, message: error.message });
    job.status = 'failed';
    job.error = { message: error.message || 'Unknown error', code: error.code || 'audio_match_failed' };
    job.progress = { stage: 'failed', percent: 100, message: job.error.message };
    await save();
    broadcast({ jobId, status: 'failed', progress: job.progress, error: job.error });
    throw error;
  }
}
