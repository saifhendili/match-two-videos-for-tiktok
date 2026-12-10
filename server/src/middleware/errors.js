import { AppError } from '../utils/errors.js';
import { logger } from '../utils/logger.js';

export function notFoundHandler(req, res) {
  res.status(404).json({ error: { message: `Route ${req.method} ${req.originalUrl} not found`, code: 'not_found' } });
}

export function errorHandler(error, req, res, next) {
  if (res.headersSent) {
    next(error);
    return;
  }

  const status = error instanceof AppError ? error.status : 500;
  const code = error instanceof AppError ? error.code : 'internal_error';

  if (status >= 500) {
    logger.error(error.message, { path: req.originalUrl, stack: error.stack });
  } else {
    logger.warn(error.message, { path: req.originalUrl });
  }

  res.status(status).json({
    error: {
      message: status >= 500 && code !== 'quran_source_unavailable' ? 'Something went wrong while processing your request.' : error.message,
      code,
      ...(error.details ? { details: error.details } : {}),
    },
  });
}
