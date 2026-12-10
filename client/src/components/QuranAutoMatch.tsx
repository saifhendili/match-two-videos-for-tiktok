import { api } from '../lib/api';

export function QuranAutoMatch({ audioAssetId }: { audioAssetId?: string }) {
  return <div className="quran-editor">
    <strong>Automatic Quran voice matching</strong>
    <p className="panel-sub">Create your video and we’ll identify the recited passage and sync the captions to the voice.
      Caption words come from <a href="https://tanzil.net/" target="_blank" rel="noreferrer">Tanzil’s Quran text</a>,
      preserving its Arabic spelling and diacritics.</p>
    <p className="panel-sub">Use a clear recitation. If the recording is too short or the words cannot be matched reliably,
      the job stops with an explanation. Automatic recognition can make mistakes; it cannot guarantee 100% accuracy.</p>
    {audioAssetId && <audio src={api.audioPreviewUrl(audioAssetId)} controls preload="metadata" aria-label="Recitation audio" />}
  </div>;
}
