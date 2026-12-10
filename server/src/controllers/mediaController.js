import fs from 'node:fs';
import path from 'node:path';
import { AudioAsset } from '../models/AudioAsset.js';
import { probeMedia, mediaDuration, pickAudioStream, runFfmpeg } from '../services/ffmpeg.js';
import { downloadMedia } from '../services/downloader.js';
import { badRequest, isYoutubeUrl, notFound } from '../utils/errors.js';
import { removeUploadedFile } from '../middleware/audioUpload.js';
import { env } from '../config/env.js';

const presentAsset = (asset) => ({
  assetId: asset.assetId,
  originalName: asset.originalName,
  duration: asset.duration,
  sizeBytes: asset.sizeBytes,
  mimeType: asset.mimeType,
  sampleRate: asset.sampleRate,
  channels: asset.channels,
  sourceType: asset.sourceType || 'audio',
});

/**
 * POST /api/media/source — accepts an audio/video file or YouTube URL,
 * extracts/returns an audio asset ready for matching.
 */
export async function uploadSource(req, res, next) {
  try {
  let file = req.file;
  const youtubeUrl = req.body?.youtubeUrl;
  const tempFiles = [];

    if (!file && !youtubeUrl) {
      throw badRequest('Provide an audio/video file or a YouTube link.');
    }

    let assetData = null;

    if (youtubeUrl) {
      if (!isYoutubeUrl(youtubeUrl)) throw badRequest('Invalid YouTube URL.');
      
      // Download and extract audio from YouTube
      const jobDir = path.join(env.audioUploadsDir, 'yt-' + Date.now());
      fs.mkdirSync(jobDir, { recursive: true });
      
      const sourcePath = await downloadMedia(youtubeUrl.trim(), jobDir);
      tempFiles.push(sourcePath);
      
      const probe = await probeMedia(sourcePath);
      const stream = pickAudioStream(probe);
      const duration = mediaDuration(probe);
      
      if (!stream || !Number.isFinite(duration) || duration <= 0) {
        throw badRequest('Could not extract audio from this YouTube video.');
      }

      // Extract audio to a clean file
      const audioFilename = `audio_${Date.now()}.m4a`;
      const audioPath = path.join(jobDir, audioFilename);
      
      await runFfmpeg([
        '-i', sourcePath,
        '-vn',
        '-c:a', 'aac',
        '-b:a', '192k',
        '-ar', '48000',
        '-ac', '2',
        audioPath,
      ]);

      tempFiles.push(audioPath);
      file = { path: audioPath, originalname: path.basename(youtubeUrl) + '.m4a', mimetype: 'audio/mp4', size: fs.statSync(audioPath).size };
    }

    if (file) {
      const probe = await probeMedia(file.path);
      const stream = pickAudioStream(probe);
      const duration = mediaDuration(probe);

      if (!stream || !Number.isFinite(duration) || duration <= 0) {
        throw badRequest('The file does not contain a readable audio track.');
      }

      // If it's a video, extract audio
      const ext = path.extname(file.originalname).toLowerCase();
      let audioPath = file.path;
      const isVideo = !['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.oga', '.flac', '.webm', '.opus'].includes(ext);

      if (isVideo) {
        const audioFilename = `audio_${path.parse(file.filename).name}.m4a`;
        audioPath = path.join(path.dirname(file.path), audioFilename);
        
        await runFfmpeg([
          '-i', file.path,
          '-vn',
          '-c:a', 'aac',
          '-b:a', '192k',
          '-ar', '48000',
          '-ac', '2',
          audioPath,
        ]);
        tempFiles.push(audioPath);
      }

      // Use audioPath for the asset
      const audioProbe = await probeMedia(audioPath);
      const audioStream = pickAudioStream(audioProbe);
      const audioDuration = mediaDuration(audioProbe);

      if (!audioStream || !Number.isFinite(audioDuration) || audioDuration <= 0) {
        throw badRequest('Could not extract a valid audio track from the file.');
      }

      const isYoutubeSource = Boolean(req.body?.youtubeUrl);
      const finalSourceType = isYoutubeSource ? 'youtube' : (isVideo ? 'video' : 'audio');
      
      const asset = await AudioAsset.create({
        assetId: path.parse(isVideo ? audioPath : file.path).name,
        originalName: file.originalname,
        storedName: path.basename(audioPath),
        filePath: audioPath,
        mimeType: 'audio/mp4',
        sizeBytes: fs.statSync(audioPath).size,
        duration: Number(audioDuration.toFixed(3)),
        sampleRate: Number(audioStream.sample_rate) || 0,
        channels: Number(audioStream.channels) || 0,
        sourceType: finalSourceType,
      });

      assetData = asset;
    }

    // Clean up temp files
    for (const f of tempFiles) {
      if (f !== assetData?.filePath) removeUploadedFile(f);
    }

    res.status(201).json({ audio: presentAsset(assetData) });
  } catch (error) {
    if (req.file) removeUploadedFile(req.file.path);
    next(error);
  }
}

/**
 * GET /api/media/source/:assetId
 */
export async function getSourceAsset(req, res, next) {
  try {
    const asset = await AudioAsset.findOne({ assetId: req.params.assetId });
    if (!asset) throw notFound('Audio source not found');
    res.json({ audio: presentAsset(asset) });
  } catch (error) {
    next(error);
  }
}

export { presentAsset };

export async function previewSourceAudio(req, res, next) {
  try {
    const asset = await AudioAsset.findOne({ assetId: req.params.assetId });
    if (!asset || !fs.existsSync(asset.filePath)) throw notFound('Audio source not found');
    res.sendFile(path.resolve(asset.filePath), (error) => { if (error) next(error); });
  } catch (error) { next(error); }
}
