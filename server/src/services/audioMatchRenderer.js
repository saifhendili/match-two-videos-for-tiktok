import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg, probeMedia, mediaDuration, pickVideoStream, pickAudioStream } from './ffmpeg.js';
import { logger } from '../utils/logger.js';

const RESOLUTIONS = {
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
  '16:9': { width: 1920, height: 1080 },
};

const FOCUS = {
  center: { x: '(iw-ow)/2', y: '(ih-oh)/2' },
  left: { x: '0', y: '(ih-oh)/2' },
  right: { x: 'iw-ow', y: '(ih-oh)/2' },
  top: { x: '(iw-ow)/2', y: '0' },
};

function buildLayout(label, { width, height, layout }) {
  if (layout === 'pad') {
    return [
      `${label}scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black[laid]`,
    ];
  }

  if (layout === 'crop') {
    return [
      `${label}scale=${width}:${height}:force_original_aspect_ratio=increase,` +
        `crop=${width}:${height}:${FOCUS.center.x}:${FOCUS.center.y}[laid]`,
    ];
  }

  return [
    `${label}split=2[bg][fg]`,
    `[bg]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},` +
      `gblur=sigma=24,eq=brightness=-0.06:saturation=0.85[bgv]`,
    `[fg]scale=${width}:${height}:force_original_aspect_ratio=decrease[fgv]`,
    `[bgv][fgv]overlay=(W-w)/2:(H-h)/2[laid]`,
  ];
}

/**
 * Replaces a source video's audio with an uploaded track and makes both
 * exactly targetDuration seconds by trimming or looping either source.
 * @param {{
 *   sourcePath: string,
 *   audioPath: string,
 *   outputPath: string,
 *   targetDuration: number,
 *   videoStart?: number,
 *   options?: { aspect?: string, layout?: string, captionStyle?: string, quranSourceHash?: string },
 *   prepareCaptions?: (resolution: { width: number, height: number }) => string,
 *   onProgress?: (progress: { percent: number, seconds?: number }) => void,
 * }} params
 */
export async function renderAudioMatch({
  sourcePath,
  audioPath,
  outputPath,
  targetDuration,
  videoStart = 0,
  options = {},
  prepareCaptions,
  onProgress = () => {},
}) {
  if (!fs.existsSync(sourcePath)) throw new Error('Downloaded video is missing');
  if (!fs.existsSync(audioPath)) throw new Error('Uploaded audio is missing');

  const [videoProbe, audioProbe] = await Promise.all([probeMedia(sourcePath), probeMedia(audioPath)]);
  if (!pickVideoStream(videoProbe)) throw new Error('The YouTube download has no video stream.');
  if (!pickAudioStream(audioProbe)) throw new Error('The uploaded file has no audio stream.');

  const sourceVideoDuration = mediaDuration(videoProbe);
  const sourceAudioDuration = mediaDuration(audioProbe);
  const target = Math.max(1, Number(targetDuration));
  if (!Number.isFinite(target)) throw new Error('A valid target duration is required.');

  const start = Math.min(Math.max(0, Number(videoStart) || 0), Math.max(0, sourceVideoDuration - 0.25));
  const availableVideo = Math.max(0.25, sourceVideoDuration - start);
  const videoSegmentDuration = Math.min(availableVideo, target);
  const videoSegmentEnd = start + videoSegmentDuration;
  const audioSegmentDuration = Math.min(sourceAudioDuration, target);

  const loopVideo = target > videoSegmentDuration + 0.05;
  const loopAudio = target > audioSegmentDuration + 0.05;
  const fps = 30;
  const { width, height } = RESOLUTIONS[options.aspect] || RESOLUTIONS['9:16'];
  const layout = options.layout || 'blur';
  const captionsPath = prepareCaptions?.({ width, height });
  const fadeOutStart = Math.max(0, target - 0.35);

  const filters = [];
  filters.push(
    `[0:v]trim=start=${start.toFixed(3)}:end=${videoSegmentEnd.toFixed(3)},` +
      `setpts=PTS-STARTPTS,fps=${fps},setsar=1[source]`,
  );
  filters.push(...buildLayout('[source]', { width, height, layout }));

  if (loopVideo) {
    const frames = Math.max(1, Math.round(videoSegmentDuration * fps));
    filters.push(`[laid]loop=loop=-1:size=${frames}:start=0,setpts=N/FRAME_RATE/TB[loopedv]`);
  } else {
    filters.push('[laid]null[loopedv]');
  }

  filters.push(
    `[loopedv]trim=duration=${target.toFixed(3)},setpts=PTS-STARTPTS,format=yuv420p,` +
      `fade=t=in:st=0:d=0.2,fade=t=out:st=${fadeOutStart.toFixed(3)}:d=0.35[finishedv]`,
  );
  // Generated subtitle files live beside the output; a basename avoids path escaping issues.
  if (captionsPath) {
    const filename = path.basename(captionsPath);
    if (!/^[a-zA-Z0-9_.-]+$/.test(filename) || path.resolve(captionsPath) !== path.resolve(path.dirname(outputPath), filename)) {
      throw new Error('Caption file must have a safe filename and be beside the output.');
    }
    filters.push(`[finishedv]ass=filename='${filename}'[vout]`);
  } else {
    filters.push('[finishedv]null[vout]');
  }

  filters.push(
    `[1:a]atrim=start=0:end=${audioSegmentDuration.toFixed(3)},asetpts=PTS-STARTPTS,` +
      `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[abase]`,
  );

  if (loopAudio) {
    const samples = Math.max(1, Math.ceil(audioSegmentDuration * 48000));
    filters.push(`[abase]aloop=loop=-1:size=${samples}:start=0[loopeda]`);
  } else {
    filters.push('[abase]anull[loopeda]');
  }

  filters.push(
    `[loopeda]atrim=duration=${target.toFixed(3)},asetpts=PTS-STARTPTS,` +
      `afade=t=in:st=0:d=0.2,afade=t=out:st=${fadeOutStart.toFixed(3)}:d=0.35,` +
      `loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]`,
  );

  const args = [
    '-i',
    sourcePath,
    '-i',
    audioPath,
    '-filter_complex',
    filters.join(';'),
    '-map',
    '[vout]',
    '-map',
    '[aout]',
    '-t',
    target.toFixed(3),
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    ...(captionsPath && options.captionStyle === 'quran' ? [
      '-metadata', `comment=Quran text: Tanzil Project (Uthmani). https://tanzil.net/ | CC BY 3.0 | Source SHA-256: ${options.quranSourceHash || ''}`,
    ] : []),
    outputPath,
  ];

  logger.info('Rendering audio match', {
    target,
    sourceVideoDuration,
    sourceAudioDuration,
    videoStart: start,
    loopVideo,
    loopAudio,
    originalAudioMuted: Boolean(pickAudioStream(videoProbe)),
  });

  await runFfmpeg(args, {
    cwd: path.dirname(outputPath),
    onProgress: (info) => {
      if (info.type === 'time') {
        onProgress({ percent: Math.min(99, (info.seconds / target) * 100), seconds: info.seconds });
      }
    },
  });

  const outputProbe = await probeMedia(outputPath);
  const videoStream = pickVideoStream(outputProbe);

  return {
    width: Number(videoStream?.width) || width,
    height: Number(videoStream?.height) || height,
    duration: mediaDuration(outputProbe) || target,
    sizeBytes: fs.statSync(outputPath).size,
    videoStart: start,
    videoSegmentEnd,
    loopVideo,
    loopAudio,
    originalAudioMuted: Boolean(pickAudioStream(videoProbe)),
    sourceHadAudio: Boolean(pickAudioStream(videoProbe)),
  };
}
