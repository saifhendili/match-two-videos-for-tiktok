import { Router } from 'express';
import { planMatch } from '../controllers/matchController.js';
import { getQuranCorpus, lookupAyah } from '../services/quran.js';
import { AppError } from '../utils/errors.js';

export const matchRouter = Router();

matchRouter.post('/plan', planMatch);
matchRouter.get('/quran/:surah/:ayah', async (req, res, next) => {
  try {
    res.json(lookupAyah(await getQuranCorpus(), Number(req.params.surah), Number(req.params.ayah)));
  } catch (error) {
    next(error instanceof AppError ? error : new AppError('Verified Quran text is unavailable. Please retry; no AI text will be substituted.', { status: 503, code: 'quran_source_unavailable' }));
  }
});
