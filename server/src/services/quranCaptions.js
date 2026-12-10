import fs from 'node:fs';
import path from 'node:path';
import { transcribeAudio } from './audioTranscription.js';
import { matchWithRecovery, alignRecoveryAudio } from './quranRecovery.js';
import { audioFingerprint, readQuranMatchCache, writeQuranMatchCache } from './quranMatchCache.js';
import { logger } from '../utils/logger.js';

/** Shared by the job worker and regression tests; identical audio uses the same captions. */
export async function createQuranCaptions({ corpus, audioPath, duration, jobDir,
  onProgress = (_percent, _message) => {}, recognize = transcribeAudio, align = alignRecoveryAudio }) {
  const cacheContext = { audioHash: await audioFingerprint(audioPath), duration, corpus };
  const cached = await readQuranMatchCache(cacheContext);
  if (cached) {
    onProgress(90, 'Reusing the matched captions for this exact audio');
    return cached;
  }
  const recognition = await recognize({ audioPath, duration, jobDir, quran: true,
    onProgress: (percent) => onProgress(percent * 0.8, `Recognizing recitation · ${percent.toFixed(0)}%`),
  });
  fs.writeFileSync(path.join(jobDir, 'recitation-recognition.json'),
    JSON.stringify({ ...recognition, audioHash: cacheContext.audioHash, duration }, null, 2), 'utf8');
  const matched = await matchWithRecovery({ corpus, words: recognition.words, audioPath, duration, jobDir, align,
    onRecovery: (seconds) => onProgress(85, `Listening again near ${seconds.toFixed(1)}s to verify the Quran words`),
  });
  try { await writeQuranMatchCache(cacheContext, matched); }
  catch (error) { logger.warn('Could not cache Quran match', { message: error.message }); }
  return matched;
}
