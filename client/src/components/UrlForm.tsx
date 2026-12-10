import { useState } from 'react';
import { OptionsPanel } from './OptionsPanel';
import { api } from '../lib/api';
import { formatBytes } from '../lib/format';
import { parseDurationInput } from '../lib/duration';
import {
  DEFAULT_RENDER_OPTIONS,
  type AudioAsset,
  type CreateMatchedJobInput,
  type DurationMode,
  type MatchPlan,
  type RenderOptions,
} from '../lib/types';

const seconds = (value: number) => `${Number(value.toFixed(1))}s`;

function sourceAction(sourceDuration: number, targetDuration: number, label: string) {
  if (targetDuration > sourceDuration + 0.05) return `Loop ${label} to ${seconds(targetDuration)}`;
  if (targetDuration < sourceDuration - 0.05) return `Trim ${label} to ${seconds(targetDuration)}`;
  return `Keep the full ${label}`;
}

export function UrlForm({ onSubmit, busy }: Props) {
  const [url, setUrl] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [ytUrl, setYtUrl] = useState('');
  const [asset, setAsset] = useState<AudioAsset | null>(null);
  const [plan, setPlan] = useState<MatchPlan | null>(null);
  const [targetDuration, setTargetDuration] = useState(20);
  const [durationInput, setDurationInput] = useState('20');
  const [durationMode, setDurationMode] = useState<DurationMode>('custom');
  const [options, setOptions] = useState<RenderOptions>(DEFAULT_RENDER_OPTIONS);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [sourceType, setSourceType] = useState<'file' | 'youtube'>('file');

  const disabled = busy || working;

  const handleAnalyze = async () => {
    setError('');
    if (!/^https?:\/\//i.test(url.trim())) {
      setError('Paste a valid YouTube link first.');
      return;
    }
    if (sourceType === 'file' && !file && !asset) {
      setError('Choose an audio/video file or provide a YouTube link for the audio.');
      return;
    }
    if (sourceType === 'youtube' && !ytUrl.trim()) {
      setError('Paste a YouTube link for the audio source.');
      return;
    }

    setWorking(true);
    try {
      let uploaded = asset;
      if (sourceType === 'file' && file) {
        const response = await api.uploadSource(file);
        uploaded = response.audio;
        setAsset(uploaded);
      } else if (sourceType === 'youtube' && ytUrl.trim()) {
        const response = await api.uploadFromYouTube(ytUrl.trim());
        uploaded = response.audio;
        setAsset(uploaded);
      }
      if (!uploaded) throw new Error('Audio source upload failed. Please try again.');

      const result = await api.planMatch(url.trim(), uploaded.assetId);
      setPlan(result);
      setTargetDuration(result.recommendation.duration);
      setDurationInput(String(result.recommendation.duration));
      setDurationMode(result.recommendation.mode);
    } catch (err) {
      setPlan(null);
      setError(err instanceof Error ? err.message : 'Could not analyze the video and audio.');
    } finally {
      setWorking(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    if (!plan || !asset) {
      setError('Add your audio source and analyze the durations first.');
      return;
    }
    const selectedDuration = parseDurationInput(durationInput, plan.limits.min, plan.limits.max);
    if (selectedDuration === null) {
      setError(`Enter a duration between ${plan.limits.min} and ${plan.limits.max} seconds.`);
      return;
    }

    await onSubmit({
      url: url.trim(),
      audioAssetId: asset.assetId,
      targetDuration: selectedDuration,
      durationMode,
      options,
    });
  };

  const chooseDuration = (duration: number, mode: DurationMode) => {
    setTargetDuration(duration);
    setDurationInput(String(duration));
    setDurationMode(mode);
  };

  return (
    <section className="panel">
      <h2 className="panel-title">YouTube video + your audio</h2>
      <p className="panel-sub">
        Add a YouTube video link, then provide an audio source (file or another YouTube link).
        We'll mute the video's original audio and fit your track perfectly.
      </p>

      <form onSubmit={handleSubmit}>
        <label className="field">
          <span className="field-label">1 · Main YouTube video</span>
          <input
            className="input"
            type="url"
            inputMode="url"
            placeholder="https://www.youtube.com/watch?v=..."
            value={url}
            disabled={disabled}
            onChange={(event) => {
              setUrl(event.target.value);
              setPlan(null);
            }}
          />
        </label>

        <div className="field">
          <span className="field-label">2 · Your audio source</span>
          <div className="source-type-tabs" style={{ marginBottom: 10 }}>
            <button
              type="button"
              className={`tab ${sourceType === 'file' ? 'active' : ''}`}
              onClick={() => { setSourceType('file'); setAsset(null); setPlan(null); setFile(null); }}
              disabled={disabled}
            >
              Upload file
            </button>
            <button
              type="button"
              className={`tab ${sourceType === 'youtube' ? 'active' : ''}`}
              onClick={() => { setSourceType('youtube'); setAsset(null); setPlan(null); setYtUrl(''); }}
              disabled={disabled}
            >
              YouTube link
            </button>
          </div>

          {sourceType === 'file' && (
            <label className={`upload-box ${file ? 'has-file' : ''}`}>
              <input
                type="file"
                accept="audio/*,video/*,.mp3,.wav,.m4a,.aac,.ogg,.opus,.flac,.webm,.mp4,.mov,.mkv,.avi,.m4v"
                disabled={disabled}
                onChange={(event) => {
                  setFile(event.target.files?.[0] ?? null);
                  setAsset(null);
                  setPlan(null);
                }}
              />
              <span className="upload-icon">♪</span>
              <span className="upload-copy">
                <strong>{file ? file.name : 'Choose audio or video file'}</strong>
                <span>
                  {file
                    ? `${formatBytes(file.size)} · click to replace`
                    : 'Video files will have their audio extracted'}
                </span>
              </span>
            </label>
          )}

          {sourceType === 'youtube' && (
            <label className="field">
              <span className="field-label">YouTube link for audio</span>
              <input
                className="input"
                type="url"
                inputMode="url"
                placeholder="https://www.youtube.com/watch?v=... (audio will be extracted)"
                value={ytUrl}
                disabled={disabled}
                onChange={(event) => {
                  setYtUrl(event.target.value);
                  setAsset(null);
                  setPlan(null);
                }}
              />
            </label>
          )}

        </div>

        <button className="btn ghost" type="button" disabled={disabled} onClick={handleAnalyze}>
          {working ? <span className="spinner" /> : null}
          {working ? 'Uploading and measuring…' : plan ? 'Analyze again' : 'Analyze durations'}
        </button>

        {error && <div className="alert">{error}</div>}

        {plan && (
          <div className="plan-area">
            <div className="source-stats">
              <div className="source-stat">
                <span>Main video</span>
                <strong>{seconds(plan.video.duration)}</strong>
                <small>{plan.video.title}</small>
              </div>
              <div className="source-stat">
                <span>Audio source</span>
                <strong>{seconds(plan.audio.duration)}</strong>
                <small>{plan.audio.originalName} {plan.audio.sourceType && `(${plan.audio.sourceType})`}</small>
              </div>
            </div>

            <div className="recommendation">
              <span className="recommend-label">
                {plan.recommendation.source === 'gemini' ? 'Gemini suggestion' : 'Smart suggestion'}
              </span>
              <strong>{seconds(plan.recommendation.duration)}</strong>
              <p>{plan.recommendation.reason}</p>
            </div>

            <div className="field">
              <span className="field-label">3 · Choose the finished duration</span>
              <div className="duration-grid">
                {plan.choices.map((choice) => (
                  <button
                    className="duration-card"
                    type="button"
                    key={choice.mode}
                    aria-pressed={durationMode === choice.mode}
                    disabled={disabled}
                    onClick={() => chooseDuration(choice.duration, choice.mode)}
                  >
                    <span>{choice.title}</span>
                    <strong>{seconds(choice.duration)}</strong>
                    <small>{choice.description}</small>
                    {Math.abs(choice.duration - plan.recommendation.duration) < 0.05 && (
                      <em>Suggested</em>
                    )}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <span className="field-label">
                Or set a custom duration <span className="field-hint">1–{plan.limits.max}s</span>
              </span>
              <div className="range-row">
                <input
                  type="range"
                  min={plan.limits.min}
                  max={plan.limits.max}
                  step={0.1}
                  value={targetDuration}
                  disabled={disabled}
                  onChange={(event) => chooseDuration(Number(event.target.value), 'custom')}
                />
                <input
                  className="input duration-input"
                  type="text"
                  inputMode="decimal"
                  aria-label="Custom duration in seconds"
                  placeholder="e.g. 22.5"
                  value={durationInput}
                  disabled={disabled}
                  onChange={(event) => {
                    const raw = event.target.value;
                    setDurationInput(raw);
                    setDurationMode('custom');
                    const parsed = parseDurationInput(raw, plan.limits.min, plan.limits.max);
                    if (parsed !== null) {
                      setTargetDuration(parsed);
                    }
                  }}
                  onBlur={() => {
                    const parsed = parseDurationInput(durationInput, plan.limits.min, plan.limits.max);
                    if (parsed !== null) {
                      setDurationInput(String(parsed));
                    }
                  }}
                />
              </div>
            </div>

            <div className="match-summary">
              <strong>What will happen</strong>
              <ul>
                <li>{sourceAction(plan.video.duration, targetDuration, 'video')}</li>
                <li>{sourceAction(plan.audio.duration, targetDuration, 'audio')}</li>
                <li>Mute the original YouTube audio and use only your provided track</li>
              </ul>
            </div>

            <OptionsPanel options={options} onChange={setOptions} disabled={disabled}
              audioAssetId={asset?.assetId} />

            <button className="btn" type="submit" disabled={disabled}>
              {busy ? <span className="spinner" /> : null}
              {busy ? 'Creating matched video…' : `Create ${seconds(targetDuration)} video`}
            </button>
          </div>
        )}
      </form>
    </section>
  );
}

interface Props {
  onSubmit: (input: CreateMatchedJobInput) => Promise<void>;
  busy: boolean;
}
