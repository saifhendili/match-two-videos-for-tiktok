import mongoose from 'mongoose';

const clipSchema = new mongoose.Schema(
  {
    index: { type: Number, required: true },
    start: { type: Number, required: true },
    end: { type: Number, required: true },
    duration: { type: Number, required: true },
    role: { type: String, enum: ['hook', 'body', 'payoff', 'cta'], default: 'body' },
    reason: { type: String, default: '' },
    score: { type: Number, default: 0 },
    zoom: { type: String, enum: ['none', 'in', 'out', 'left', 'right'], default: 'none' },
    focus: { type: String, enum: ['center', 'left', 'right', 'top'], default: 'center' },
  },
  { _id: false },
);

const optionsSchema = new mongoose.Schema(
  {
    aspect: { type: String, enum: ['9:16', '1:1', '16:9'], default: '9:16' },
    maxDuration: { type: Number, default: 45 },
    minClipLength: { type: Number, default: 5 },
    maxClips: { type: Number, default: 6 },
    layout: { type: String, enum: ['blur', 'crop', 'pad'], default: 'blur' },
    captionStyle: { type: String, enum: ['hormozi', 'tiktok', 'minimal', 'quran'], default: 'hormozi' },
    captionsEnabled: { type: Boolean, default: false },
    quranSourceHash: { type: String, default: '' },
    captionPosition: { type: String, enum: ['center', 'lower'], default: 'lower' },
    highlightColor: { type: String, default: '#00E5FF' },
    language: { type: String, default: 'en' },
    useVideoAnalysis: { type: Boolean, default: true },
    backgroundMusic: { type: String, default: '' },
    musicVolume: { type: Number, default: 0.18 },
  },
  { _id: false },
);

const audioSchema = new mongoose.Schema(
  {
    assetId: { type: String, default: '' },
    originalName: { type: String, default: '' },
    filePath: { type: String, default: '' },
    mimeType: { type: String, default: '' },
    sizeBytes: { type: Number, default: 0 },
    duration: { type: Number, default: 0 },
  },
  { _id: false },
);

const matchSchema = new mongoose.Schema(
  {
    targetDuration: { type: Number, default: 0 },
    durationMode: { type: String, enum: ['video', 'audio', 'custom'], default: 'custom' },
    recommendationSource: { type: String, default: 'heuristic' },
    plannerModel: { type: String, default: 'duration-rules' },
    reason: { type: String, default: '' },
    videoSegmentStart: { type: Number, default: 0 },
    videoSegmentEnd: { type: Number, default: 0 },
    videoLooped: { type: Boolean, default: false },
    audioLooped: { type: Boolean, default: false },
    originalAudioMuted: { type: Boolean, default: false },
    sourceHadAudio: { type: Boolean, default: false },
  },
  { _id: false },
);

const progressSchema = new mongoose.Schema(
  {
    stage: {
      type: String,
      enum: ['queued', 'downloading', 'transcribing', 'analyzing', 'rendering', 'finalizing', 'completed', 'failed'],
      default: 'queued',
    },
    percent: { type: Number, default: 0 },
    message: { type: String, default: '' },
  },
  { _id: false },
);

const jobSchema = new mongoose.Schema(
  {
    jobId: { type: String, required: true, unique: true, index: true },
    jobType: { type: String, enum: ['montage', 'audio-match'], default: 'montage', index: true },
    sourceUrl: { type: String, required: true },
    status: {
      type: String,
      enum: ['queued', 'running', 'completed', 'failed'],
      default: 'queued',
      index: true,
    },
    options: { type: optionsSchema, default: () => ({}) },
    audio: { type: audioSchema, default: () => ({}) },
    match: { type: matchSchema, default: () => ({}) },
    progress: { type: progressSchema, default: () => ({}) },
    source: {
      title: { type: String, default: '' },
      author: { type: String, default: '' },
      duration: { type: Number, default: 0 },
      thumbnail: { type: String, default: '' },
      sourceVideoPath: { type: String, default: '' },
      sourceAudioPath: { type: String, default: '' },
    },
    analysis: {
      hookText: { type: String, default: '' },
      title: { type: String, default: '' },
      description: { type: String, default: '' },
      hashtags: { type: [String], default: [] },
      captionText: { type: String, default: '' },
      model: { type: String, default: '' },
      mode: { type: String, default: '' },
      raw: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    clips: { type: [clipSchema], default: [] },
    transcript: {
      matchMethod: { type: String, default: '' },
      passages: { type: [mongoose.Schema.Types.Mixed], default: [] },
      language: { type: String, default: '' },
      wordCount: { type: Number, default: 0 },
      segments: { type: [mongoose.Schema.Types.Mixed], default: [] },
    },
    output: {
      fileName: { type: String, default: '' },
      filePath: { type: String, default: '' },
      sizeBytes: { type: Number, default: 0 },
      width: { type: Number, default: 0 },
      height: { type: Number, default: 0 },
      duration: { type: Number, default: 0 },
      url: { type: String, default: '' },
      thumbnailPath: { type: String, default: '' },
    },
    error: {
      message: { type: String, default: '' },
      code: { type: String, default: '' },
    },
    timings: {
      queuedAt: { type: Date, default: Date.now },
      startedAt: { type: Date, default: null },
      downloadedAt: { type: Date, default: null },
      analyzedAt: { type: Date, default: null },
      completedAt: { type: Date, default: null },
    },
  },
  { timestamps: true, minimize: false },
);

jobSchema.index({ createdAt: -1 });

export const Job = mongoose.model('Job', jobSchema);
