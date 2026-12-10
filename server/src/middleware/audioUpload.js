import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import { env } from '../config/env.js';
import { createId } from '../utils/ids.js';
import { badRequest } from '../utils/errors.js';

export const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.oga', '.flac', '.webm', '.opus']);
export const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v']);
export const SUPPORTED_EXTENSIONS = new Set([...AUDIO_EXTENSIONS, ...VIDEO_EXTENSIONS]);

const storage = multer.diskStorage({
  destination: (req, file, callback) => {
    fs.mkdirSync(env.audioUploadsDir, { recursive: true });
    callback(null, env.audioUploadsDir);
  },
  filename: (req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    callback(null, `${createId('source')}${extension}`);
  },
});

export const sourceUpload = multer({
  storage,
  limits: {
    fileSize: env.maxAudioUploadBytes,
    files: 1,
  },
  fileFilter: (req, file, callback) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      callback(badRequest('Unsupported format. Use audio (MP3, WAV, M4A, AAC, OGG, OPUS, FLAC, WebM) or video (MP4, MOV, MKV, WebM, AVI, M4V), or provide a YouTube link.'));
      return;
    }
    callback(null, true);
  },
});

export const removeUploadedFile = (filePath) => {
  if (filePath) fs.rm(filePath, { force: true }, () => {});
};
