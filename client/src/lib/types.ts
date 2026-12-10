export type Aspect = '9:16' | '1:1' | '16:9';
export type Layout = 'blur' | 'crop' | 'pad';
export type DurationMode = 'video' | 'audio' | 'custom';
export type CaptionStyle = 'hormozi' | 'tiktok' | 'minimal' | 'quran';

export interface RenderOptions {
  aspect: Aspect;
  layout: Layout;
  captionsEnabled: boolean;
  captionStyle: CaptionStyle;
  captionPosition: 'center' | 'lower';
  highlightColor: string;
  quranSourceHash?: string;
}

export interface JobOptions extends RenderOptions {
  maxDuration: number;
  minClipLength: number;
  maxClips: number;
  captionStyle: 'hormozi' | 'tiktok' | 'minimal' | 'quran';
  captionPosition: 'center' | 'lower';
  highlightColor: string;
  language: string;
  useVideoAnalysis: boolean;
  musicVolume: number;
}

export interface AudioAsset {
  assetId: string;
  originalName: string;
  duration: number;
  sizeBytes: number;
  mimeType: string;
  sampleRate: number;
  channels: number;
  sourceType?: 'audio' | 'video' | 'youtube';
}

export interface DurationChoice {
  mode: DurationMode;
  duration: number;
  sourceDuration: number;
  title: string;
  description: string;
}

export interface MatchRecommendation {
  duration: number;
  mode: DurationMode;
  start: number;
  reason: string;
  source: 'heuristic' | 'gemini' | string;
  model: string;
}

export interface MatchPlan {
  video: {
    title: string;
    author: string;
    duration: number;
    thumbnail: string;
  };
  audio: AudioAsset;
  choices: DurationChoice[];
  recommendation: MatchRecommendation;
  limits: { min: number; max: number };
}

export interface CreateMatchedJobInput {
  url: string;
  audioAssetId: string;
  targetDuration: number;
  durationMode: DurationMode;
  options: RenderOptions;
}

export interface MatchInfo {
  targetDuration: number;
  durationMode: DurationMode;
  recommendationSource: string;
  plannerModel: string;
  reason: string;
  videoSegmentStart: number;
  videoSegmentEnd: number;
  videoLooped: boolean;
  audioLooped: boolean;
  originalAudioMuted: boolean;
  sourceHadAudio: boolean;
}

export interface JobProgress {
  stage: 'queued' | 'downloading' | 'transcribing' | 'analyzing' | 'rendering' | 'finalizing' | 'completed' | 'failed';
  percent: number;
  message: string;
}

export interface Clip {
  index: number;
  start: number;
  end: number;
  duration: number;
  role: 'hook' | 'body' | 'payoff' | 'cta';
  reason: string;
  score: number;
  zoom: 'none' | 'in' | 'out' | 'left' | 'right';
  focus: 'center' | 'left' | 'right' | 'top';
}

export interface Job {
  jobId: string;
  jobType: 'montage' | 'audio-match';
  status: 'queued' | 'running' | 'completed' | 'failed';
  progress: JobProgress;
  sourceUrl: string;
  options: JobOptions;
  audio: AudioAsset;
  match: MatchInfo;
  source: {
    title: string;
    author: string;
    duration: number;
    thumbnail: string;
  };
  analysis: {
    hookText: string;
    title: string;
    description: string;
    hashtags: string[];
    captionText: string;
    mode: string;
    model: string;
  };
  clips: Clip[];
  transcript: {
    language: string;
    wordCount: number;
    matchMethod?: string;
    passages?: { start: number; end: number; locations: { from: string; to: string; firstWord: number; lastWord: number }[] }[];
  };
  output: {
    fileName: string;
    sizeBytes: number;
    width: number;
    height: number;
    duration: number;
    url: string;
    hasThumbnail: boolean;
  };
  error: { message: string; code: string } | null;
  createdAt: string;
  updatedAt: string;
}

export interface JobListItem {
  jobId: string;
  jobType: Job['jobType'];
  sourceUrl: string;
  status: Job['status'];
  progress: JobProgress;
  source: { title: string; author: string; duration: number };
  analysis: { title: string; hashtags: string[] };
  audio?: { originalName: string; duration: number };
  match?: { targetDuration: number; durationMode: DurationMode };
  output: { fileName: string; sizeBytes: number; width: number; height: number; duration: number; url: string };
  clips: Clip[];
  createdAt: string;
  error?: { message: string; code: string };
}

export const DEFAULT_RENDER_OPTIONS: RenderOptions = {
  aspect: '9:16',
  layout: 'blur',
  captionsEnabled: true,
  captionStyle: 'hormozi',
  captionPosition: 'lower',
  highlightColor: '#00E5FF',
};
