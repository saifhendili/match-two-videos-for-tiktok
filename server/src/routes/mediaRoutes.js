import { Router } from 'express';
import { uploadSource, getSourceAsset, previewSourceAudio } from '../controllers/mediaController.js';
import { sourceUpload } from '../middleware/audioUpload.js';

export const mediaRouter = Router();

mediaRouter.post('/source', sourceUpload.single('source'), uploadSource);
mediaRouter.get('/source/:assetId', getSourceAsset);
mediaRouter.get('/source/:assetId/preview', previewSourceAudio);

// Backward compatibility
mediaRouter.post('/audio', sourceUpload.single('audio'), uploadSource);
mediaRouter.get('/audio/:assetId', getSourceAsset);
