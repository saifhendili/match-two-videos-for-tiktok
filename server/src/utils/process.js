import { spawn } from 'node:child_process';

/**
 * @typedef {object} ProcessErrorDetails
 * @property {string} [command]
 * @property {string[]} [args]
 * @property {number} [code]
 * @property {string} [stdout]
 * @property {string} [stderr]
 */

export class ProcessError extends Error {
  /**
   * @param {string} message
   * @param {ProcessErrorDetails} [details]
   */
  constructor(message, { command = '', args = [], code = 0, stdout = '', stderr = '' } = {}) {
    super(message);
    this.name = 'ProcessError';
    this.command = command;
    this.args = args;
    this.code = code;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

/**
 * @typedef {object} RunProcessOptions
 * @property {string} [cwd]
 * @property {Record<string, string>} [env]
 * @property {number} [timeout]
 * @property {(text: string) => void} [onStdout]
 * @property {(text: string) => void} [onStderr]
 * @property {string} [input]
 * @property {number} [maxBuffer]
 */

/**
 * Runs a child process and resolves with the collected output.
 * @param {string} command
 * @param {string[]} args
 * @param {RunProcessOptions} [options]
 * @returns {Promise<{ stdout: string, stderr: string, code: number }>}
 */
export function runProcess(command, args, options = {}) {
  const {
    cwd,
    env,
    timeout = 0,
    onStdout,
    onStderr,
    input,
    maxBuffer = 64 * 1024 * 1024,
  } = options;

  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };

    if (timeout > 0) {
      timer = setTimeout(() => {
        child.kill('SIGKILL');
        finish(reject, new ProcessError(`${command} timed out after ${timeout}ms`, { command, args, stderr }));
      }, timeout);
    }

    child.stdout.on('data', (chunk) => {
      const text = chunk.toString();
      stdout += text;
      if (stdout.length > maxBuffer) stdout = stdout.slice(-maxBuffer / 2);
      onStdout?.(text);
    });

    child.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      if (stderr.length > maxBuffer) stderr = stderr.slice(-maxBuffer / 2);
      onStderr?.(text);
    });

    child.on('error', (error) => {
      finish(reject, new ProcessError(error.message, { command, args, stderr }));
    });

    child.on('close', (code) => {
      if (code === 0) {
        finish(resolve, { stdout, stderr, code });
        return;
      }
      finish(
        reject,
        new ProcessError(`${command} exited with code ${code}`, { command, args, code, stdout, stderr }),
      );
    });

    if (input !== undefined) {
      child.stdin.write(input);
    }
    child.stdin.end();
  });
}
