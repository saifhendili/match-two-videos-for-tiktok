/**
 * @typedef {object} AppErrorOptions
 * @property {number} [status]
 * @property {string} [code]
 * @property {unknown} [details]
 */

export class AppError extends Error {
  /**
   * @param {string} message
   * @param {AppErrorOptions} [options]
   */
  constructor(message, { status = 500, code = 'internal_error', details } = {}) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * @param {string} message
 * @param {unknown} [details]
 */
export const badRequest = (message, details) =>
  new AppError(message, { status: 400, code: 'bad_request', details });

/**
 * @param {string} [message]
 */
export const notFound = (message = 'Not found') =>
  new AppError(message, { status: 404, code: 'not_found' });

export const isYoutubeUrl = (value) => {
  if (typeof value !== 'string') return false;
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch {
    return false;
  }
  const hosts = [
    'youtube.com',
    'www.youtube.com',
    'm.youtube.com',
    'music.youtube.com',
    'youtu.be',
    'www.youtu.be',
  ];
  if (!hosts.includes(parsed.hostname)) return false;
  if (parsed.hostname.endsWith('youtu.be')) return parsed.pathname.length > 1;
  return parsed.searchParams.has('v') || parsed.pathname.startsWith('/shorts/') || parsed.pathname.startsWith('/live/');
};
