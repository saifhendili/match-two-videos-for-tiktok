import mongoose from 'mongoose';

const audioAssetSchema = new mongoose.Schema(
  {
    assetId: { type: String, required: true, unique: true, index: true },
    originalName: { type: String, required: true },
    storedName: { type: String, required: true },
    filePath: { type: String, required: true },
    mimeType: { type: String, default: 'application/octet-stream' },
    sizeBytes: { type: Number, required: true },
    duration: { type: Number, required: true },
    sampleRate: { type: Number, default: 0 },
    channels: { type: Number, default: 0 },
    sourceType: { type: String, enum: ['audio', 'video', 'youtube'], default: 'audio' },
  },
  { timestamps: true },
);

audioAssetSchema.index({ createdAt: -1 });

export const AudioAsset = mongoose.model('AudioAsset', audioAssetSchema);
