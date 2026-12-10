import { Router } from 'express';
import {
  createJob,
  listJobs,
  getJob,
  downloadJob,
  getThumbnail,
  getTranscript,
  deleteJob,
} from '../controllers/jobController.js';

export const jobRouter = Router();

jobRouter.post('/', createJob);
jobRouter.get('/', listJobs);
jobRouter.get('/:jobId', getJob);
jobRouter.get('/:jobId/download', downloadJob);
jobRouter.get('/:jobId/thumbnail', getThumbnail);
jobRouter.get('/:jobId/transcript', getTranscript);
jobRouter.delete('/:jobId', deleteJob);
