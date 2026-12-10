import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg, probeMedia, pickVideoStream, pickAudioStream } from './ffmpeg.js';
import { logger } from '../utils/logger.js';

const RESOLUTIONS = {
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '16:9': { width: 1920, height: 1080 },
};

const FOCUS_X = {
  center: '(iw-ow)/2',
  left: '0',
  right: 'iw-ow',
  top: '(iw-ow)/2',
};

const FOCUS_Y = {
  center: '(ih-oh)/2',
  left: '(ih-oh)/2',
  right: '(ih-oh)/2',
  top: '0',
};

const escapeFilterPath = (value) => value.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");

/**
 * Computes the output timeline for each clip given the xfade transition duration.
 */
export function computeTimeline(clips, transition) {
  let accumulated = 0;
  const timeline = [];

  clips.forEach((clip, index) => {
    const duration = clip.end - clip.start;
    const outputStart = index === 0 ? 0 : accumulated - transition;
    timeline.push({
      sourceStart: clip.start,
      sourceEnd: clip.end,
      outputStart,
      duration,
      index,
    });
    accumulated += duration;
  });

  const total = Math.max(0, accumulated - transition * Math.max(0, clips.length - 1));
  return { timeline, totalDuration: total };
}

/**
 * Builds the per-clip video filter chain (layout + focus + zoom).
 * Returns an array of filter graph fragments.
 * @param {{ start: number, end: number, focus?: string, zoom?: string }} clip
 * @param {number} index
 * @param {{ width: number, height: number, layout: string, fps: number }} config
 * @returns {string[]}
 */
function buildVideoChain(clip, index, { width, height, layout, fps }) {
  const focus = FOCUS_X[clip.focus] || FOCUS_X.center;
  const focusY = FOCUS_Y[clip.focus] || FOCUS_Y.center;
  const base = `[0:v]trim=start=${clip.start}:end=${clip.end},setpts=PTS-STARTPTS,fps=${fps},setsar=1`;

  if (layout === 'blur') {
    return [
      `${base},split=2[bg${index}][fg${index}]`,
      `[bg${index}]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},gblur=sigma=28,eq=brightness=-0.06:saturation=0.85[bgv${index}]`,
      `[fg${index}]scale=${width}:${height}:force_original_aspect_ratio=decrease[fgv${index}]`,
      `[bgv${index}][fgv${index}]overlay=(W-w)/2:(H-h)/2[laid${index}]`,
    ];
  }

  if (layout === 'pad') {
    return [
      `${base},scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black[laid${index}]`,
    ];
  }

  // crop (fill) layout
  return [
    `${base},scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}:${focus}:${focusY}[laid${index}]`,
  ];
}

/**
 * Builds the zoompan filter for a clip, or returns null when no zoom is needed.
 */
function buildZoomFilter(clip, index, { width, height, fps, totalFrames }) {
  const zoom = clip.zoom || 'none';
  if (zoom === 'none') return null;

  const frames = Math.max(2, Math.round(totalFrames));
  const progress = `(on/${frames})`;
  const zoomOut = `max(1.12-0.12*${progress},1.0)`;
  const zoomIn = `min(1.0+0.12*${progress},1.12)`;
  const zoomHold = '1.06';

  let z = zoomHold;
  let x = '(iw-iw/zoom)/2';
  const y = '(ih-ih/zoom)/2';

  if (zoom === 'in') {
    z = zoomIn;
  } else if (zoom === 'out') {
    z = zoomOut;
  } else if (zoom === 'left') {
    z = zoomHold;
    x = `(iw-iw/zoom)*${progress}`;
  } else if (zoom === 'right') {
    z = zoomHold;
    x = `(iw-iw/zoom)*(1-${progress})`;
  }

  return `[laid${index}]zoompan=z='${z}':x='${x}':y='${y}':d=1:s=${width}x${height}:fps=${fps}[v${index}]`;
}

/**
 * Renders the montage: trims clips, applies layout/zoom, crossfades them,
 * normalises audio, optionally ducks background music and burns in captions.
 * @param {{
 *   sourcePath: string,
 *   clips: { start: number, end: number, zoom?: string, focus?: string, role?: string, reason?: string, caption?: string }[],
 *   options: any,
 *   outputPath: string,
 *   captionsPath?: string,
 *   bgmPath?: string | null,
 *   onProgress?: (progress: { percent: number, seconds?: number }) => void,
 *   sourceDuration?: number,
 * }} params
 */
export async function renderMontage({
  sourcePath,
  clips,
  options,
  outputPath,
  captionsPath,
  bgmPath,
  onProgress = () => {},
  sourceDuration = 0,
}) {
  if (!clips || clips.length === 0) throw new Error('No clips to render');

  const resolution = RESOLUTIONS[options.aspect] || RESOLUTIONS['9:16'];
  const { width, height } = resolution;
  const fps = 30;
  const transition = clips.length > 1 ? 0.35 : 0;
  const layout = options.layout || 'blur';

  const { totalDuration } = computeTimeline(clips, transition);
  logger.info('Rendering montage', {
    clips: clips.length,
    duration: totalDuration.toFixed(2),
    aspect: options.aspect,
    layout,
  });

  const probe = await probeMedia(sourcePath);
  const hasAudio = Boolean(pickAudioStream(probe));
  const hasVideo = Boolean(pickVideoStream(probe));

  if (!hasVideo) throw new Error('Source file has no video stream');

  const filters = [];
  const inputs = [];
  const videoLabels = [];
  const audioLabels = [];

  let inputIndex = 0;
  const sourceInput = inputIndex;
  inputs.push('-i', sourcePath);
  inputIndex += 1;

  let bgmInput = -1;
  if (bgmPath && fs.existsSync(bgmPath)) {
    bgmInput = inputIndex;
    inputs.push('-i', bgmPath);
    inputIndex += 1;
  }

  // Per-clip video
  clips.forEach((clip, index) => {
    filters.push(...buildVideoChain(clip, index, { width, height, layout, fps }));

    const totalFrames = Math.max(2, Math.round((clip.end - clip.start) * fps));
    const zoomFilter = buildZoomFilter(clip, index, { width, height, fps, totalFrames });
    if (zoomFilter) {
      filters.push(zoomFilter);
    } else {
      filters.push(`[laid${index}]scale=${width}:${height},format=yuv420p[v${index}]`);
    }
    videoLabels.push(`[v${index}]`);
  });

  // Crossfade video clips together
  if (clips.length === 1) {
    filters.push(`[v0]copy[vout]`);
  } else {
    let accumulator = videoLabels[0];
    let accumulatedDuration = clips[0].end - clips[0].start;
    for (let i = 1; i < clips.length; i += 1) {
      const offset = Math.max(0, accumulatedDuration - transition);
      const nextLabel = `x${i}`;
      filters.push(
        `${accumulator}${videoLabels[i]}xfade=transition=fade:duration=${transition}:offset=${offset.toFixed(3)}[${nextLabel}]`,
      );
      accumulator = `[${nextLabel}]`;
      accumulatedDuration += clips[i].end - clips[i].start - transition;
    }
    filters.push(`${accumulator}format=yuv420p,setsar=1[vout]`);
  }

  // Per-clip audio
  let audioOut = null;
  if (hasAudio) {
    clips.forEach((clip, index) => {
      filters.push(
        `[${sourceInput}:a]atrim=start=${clip.start}:end=${clip.end},asetpts=PTS-STARTPTS,` +
          `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a${index}]`,
      );
      audioLabels.push(`[a${index}]`);
    });

    if (clips.length === 1) {
      filters.push(`[a0]anull[aout]`);
      audioOut = '[aout]';
    } else {
      let accumulator = audioLabels[0];
      for (let i = 1; i < clips.length; i += 1) {
        const nextLabel = `ax${i}`;
        filters.push(
          `${accumulator}${audioLabels[i]}acrossfade=d=${transition}:c1=tri:c2=tri[${nextLabel}]`,
        );
        accumulator = `[${nextLabel}]`;
      }
      filters.push(`${accumulator}anull[aout]`);
      audioOut = '[aout]';
    }
  }

  // Background music with voice ducking
  if (audioOut && bgmInput >= 0) {
    const musicVolume = Math.min(1, Math.max(0, options.musicVolume ?? 0.18));
    filters.push(
      `[${bgmInput}:a]atrim=0:${Math.max(1, totalDuration).toFixed(2)},asetpts=PTS-STARTPTS,` +
        `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${musicVolume}[bgmraw]`,
    );
    filters.push(
      `[bgmraw][aout]sidechaincompress=threshold=0.035:ratio=8:attack=20:release=400:makeup=1[bgmducked]`,
    );
    filters.push(`[aout][bgmducked]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[amixed]`);
    filters.push(
      `[amixed]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aoutfinal]`,
    );
    audioOut = '[aoutfinal]';
  } else if (audioOut) {
    filters.push(`[aout]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aoutfinal]`);
    audioOut = '[aoutfinal]';
  }

  // Burn captions into the final video
  if (captionsPath && fs.existsSync(captionsPath) && options.burnCaptions !== false) {
    filters.push(`[vout]ass=filename='${escapeFilterPath(path.basename(captionsPath))}'[vfinal]`);
  } else {
    filters.push(`[vout]copy[vfinal]`);
  }

  // Global fade in/out
  const fadeOutStart = Math.max(0, totalDuration - 0.35);
  filters.push(`[vfinal]fade=t=in:st=0:d=0.25,fade=t=out:st=${fadeOutStart.toFixed(3)}:d=0.35[vfinalout]`);

  const args = [
    ...inputs,
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[vfinalout]',
  ];

  if (audioOut) args.push('-map', audioOut);

  args.push(
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-profile:v',
    'high',
    '-level',
    '4.1',
    '-r',
    String(fps),
    '-g',
    String(fps * 2),
    '-movflags',
    '+faststart',
  );

  if (audioOut) {
    args.push('-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-ac', '2');
  }

  args.push('-shortest', outputPath);

  logger.debug('ffmpeg filter graph length', filters.join(';').length);
  if (process.env.DEBUG_FILTERS === '1') {
    console.log('=== FILTER GRAPH ===');
    console.log(filters.join(';\n'));
    console.log('=== END ===');
  }

  await runFfmpeg(args, {
    cwd: path.dirname(outputPath),
    onProgress: (info) => {
      if (info.type === 'time' && totalDuration > 0) {
        onProgress({
          percent: Math.min(99, (info.seconds / totalDuration) * 100),
          seconds: info.seconds,
        });
      }
    },
  });

  if (!fs.existsSync(outputPath)) throw new Error('Render produced no output file');

  const outputProbe = await probeMedia(outputPath);
  const outputDuration =
    Number.parseFloat(outputProbe?.format?.duration) || sourceDuration || totalDuration;

  return {
    width,
    height,
    duration: Number.isFinite(outputDuration) ? outputDuration : totalDuration,
    sizeBytes: fs.statSync(outputPath).size,
  };
}

export { RESOLUTIONS };
