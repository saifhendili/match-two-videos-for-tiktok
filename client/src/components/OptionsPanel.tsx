import type { Aspect, CaptionStyle, Layout, RenderOptions } from '../lib/types';
import { QuranAutoMatch } from './QuranAutoMatch';

interface Props {
  options: RenderOptions;
  onChange: (options: RenderOptions) => void;
  disabled?: boolean;
  audioAssetId?: string;
}

const ASPECTS: { value: Aspect; label: string; hint: string }[] = [
  { value: '9:16', label: '9:16', hint: 'TikTok / Reels' },
  { value: '1:1', label: '1:1', hint: 'Square' },
  { value: '16:9', label: '16:9', hint: 'YouTube' },
];

const LAYOUTS: { value: Layout; label: string }[] = [
  { value: 'blur', label: 'Blur fill' },
  { value: 'crop', label: 'Crop' },
  { value: 'pad', label: 'Pad' },
];

const CAPTION_STYLES: { value: CaptionStyle; label: string; hint: string }[] = [
  { value: 'hormozi', label: 'Bold pop', hint: 'Big uppercase words with animated emphasis' },
  { value: 'tiktok', label: 'Karaoke', hint: 'Follow along with word-by-word highlights' },
  { value: 'minimal', label: 'Minimal', hint: 'Small, clean phrase captions' },
  { value: 'quran', label: 'Quran', hint: 'Arabic Naskh lettering, ivory text & gold ornaments' },
];

export function OptionsPanel({ options, onChange, disabled = false, audioAssetId }: Props) {
  return (
    <fieldset className="render-options" disabled={disabled}>
      <legend className="field-label">4 · Format & captions</legend>
      <div className="field">
        <span className="field-label">Output format</span>
        <div className="segmented">
          {ASPECTS.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={options.aspect === item.value}
              title={item.hint}
              onClick={() => onChange({ ...options, aspect: item.value })}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <span className="field-label">Frame layout</span>
        <div className="segmented">
          {LAYOUTS.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={options.layout === item.value}
              onClick={() => onChange({ ...options, layout: item.value })}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
      <div className="field switch">
        <div className="switch-text" id="caption-label">
          <strong>Caption your audio</strong>
          <span>{options.captionStyle === 'quran' ? 'Automatically match the recitation to Quran text and sync captions to the voice. Requires Gemini.' : 'Transcribe speech or lyrics and burn captions into the video. Requires Gemini.'}</span>
        </div>
        <button type="button" className="toggle" aria-labelledby="caption-label"
          aria-pressed={options.captionsEnabled}
          onClick={() => onChange({ ...options, captionsEnabled: !options.captionsEnabled })} />
      </div>
      {options.captionsEnabled && <>
        <div className="field">
          <span className="field-label">Caption style · sample preview</span>
          <div className="caption-styles">
            {CAPTION_STYLES.map((item) => (
              <button key={item.value} type="button" className="caption-card"
                aria-pressed={options.captionStyle === item.value}
                onClick={() => onChange({ ...options, captionStyle: item.value })}>
                <span className={`caption-sample ${item.value}`}>
                  {item.value === 'quran' ? <span lang="ar" dir="rtl">﴿ بِسْمِ اللَّهِ ﴾</span> : <>
                    Your <span style={{ color: item.value === 'minimal' ? undefined : options.highlightColor }}>words</span> here
                  </>}
                </span>
                <strong>{item.label}</strong><small>{item.hint}</small>
              </button>
            ))}
          </div>
        </div>
        <div className="grid-2">
          <div className="field">
            <span className="field-label">Caption position</span>
            <div className="segmented">
              {(['lower', 'center'] as const).map((position) => (
                <button key={position} type="button" aria-pressed={options.captionPosition === position}
                  onClick={() => onChange({ ...options, captionPosition: position })}>
                  {position === 'lower' ? 'Lower' : 'Center'}
                </button>
              ))}
            </div>
          </div>
          {!['minimal', 'quran'].includes(options.captionStyle) && <label className="field">
            <span className="field-label">Highlight color</span>
            <input className="color-input" type="color" value={options.highlightColor}
              onChange={(event) => onChange({ ...options, highlightColor: event.target.value })} />
          </label>}
        </div>
        {options.captionStyle === 'quran' ? <QuranAutoMatch audioAssetId={audioAssetId} /> :
          <p className="panel-sub">Uses your selected audio source, with automatic language detection. Instrumental tracks have no words to caption.</p>}
      </>}
    </fieldset>
  );
}
