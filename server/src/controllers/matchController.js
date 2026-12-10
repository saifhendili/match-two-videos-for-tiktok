import { AudioAsset } from '../models/AudioAsset.js';
import { fetchMetadata } from '../services/downloader.js';
import { buildDurationChoices, recommendAudioMatch } from '../services/matchPlanner.js';
import { badRequest, isYoutubeUrl, notFound } from '../utils/errors.js';
import { env } from '../config/env.js';
import { presentAsset } from './mediaController.js';

/**
 * POST /api/match/plan — probes YouTube metadata and pairs it with the
 * already-uploaded audio to return concrete duration choices.
 */
export async function planMatch(req, res, next) {
  try {
    const { url, audioAssetId } = req.body || {};
    if (!url || !isYoutubeUrl(url)) throw badRequest('Provide a valid YouTube video URL.');
    if (!audioAssetId) throw badRequest('Upload an audio file first.');

    const asset = await AudioAsset.findOne({ assetId: audioAssetId });
    if (!asset) throw notFound('Audio upload not found. Please upload it again.');

    const metadata = await fetchMetadata(url.trim());
    const duration = Number(metadata.duration);
    if (!Number.isFinite(duration) || duration <= 0) {
      throw badRequest('Could not read the YouTube video duration.');
    }

    const video = {
      title: metadata.title || 'YouTube video',
      author: metadata.uploader || metadata.channel || '',
      duration,
      thumbnail: metadata.thumbnail || '',
    };

    const recommendation = await recommendAudioMatch({
      video,
      audio: asset,
      transcript: [],
    });

    res.json({
      video,
      audio: presentAsset(asset),
      choices: buildDurationChoices(video.duration, asset.duration),
      recommendation,
      limits: { min: 1, max: env.maxOutputDuration },
    });
  } catch (error) {
    next(error);
  }
}
