import { api } from '../lib/api';
import { formatBytes, formatTime } from '../lib/format';
import type { Job } from '../lib/types';

const seconds = (value: number) => `${Number(value.toFixed(1))}s`;

export function ResultPanel({ job }: { job: Job }) {
  const { match, audio } = job;
  const matchedReferences = [...new Set((job.transcript.passages || []).flatMap((passage) => {
    if (passage.locations.length !== 1) return [];
    const { from, to } = passage.locations[0];
    return [from === to ? from : `${from}–${to}`];
  }))];

  return (
    <section className="panel">
      <h2 className="panel-title">Your matched video is ready</h2>
      <p className="panel-sub">
        {job.output.width}×{job.output.height} · {seconds(job.output.duration)} · {formatBytes(job.output.sizeBytes)}
      </p>

      <video
        className="video-frame"
        src={api.videoUrl(job.jobId)}
        poster={job.output.hasThumbnail ? api.thumbnailUrl(job.jobId) : undefined}
        controls
        playsInline
        preload="metadata"
      />

      <div className="result-heading">
        <strong>{job.source.title || job.analysis.title}</strong>
        {audio.originalName && <span>Audio: {audio.originalName}</span>}
        {job.jobType === 'audio-match' && job.options.captionsEnabled && (
          <span>Audio captions: {({ hormozi: 'Bold pop', tiktok: 'Karaoke', minimal: 'Minimal', quran: 'Quran' })[job.options.captionStyle]} · {job.transcript.wordCount} words · {job.transcript.language || 'Auto-detected language'}</span>
        )}
        {job.options.captionsEnabled && job.options.captionStyle === 'quran' && (
          <span>Quran text: <a href="https://tanzil.net/" target="_blank" rel="noreferrer">Tanzil Project (Uthmani)</a>
            {job.transcript.matchMethod === 'canonical-exact' ? ' · Automatically matched to the recitation' : ''}</span>
        )}
        {matchedReferences.length > 0 && <span>Matched ayahs: {matchedReferences.join(', ')}</span>}
      </div>

      {job.jobType === 'audio-match' && (
        <div className="match-summary result-summary">
          <strong>How it was matched</strong>
          <ul>
            <li>Finished duration: {seconds(match.targetDuration)}</li>
            <li>
              {match.videoLooped
                ? 'Video looped to reach the selected duration'
                : match.videoSegmentStart > 0
                  ? `Video cut starts at ${formatTime(match.videoSegmentStart)}`
                  : 'Video trimmed or kept at its original length'}
            </li>
            <li>{match.audioLooped ? 'Audio looped to reach the selected duration' : 'Audio trimmed or kept as needed'}</li>
            <li>
              {match.sourceHadAudio
                ? 'Original YouTube audio muted and replaced by your upload'
                : 'Your audio added to the video'}
            </li>
          </ul>
          {match.reason && <p>{match.reason}</p>}
          <small>
            Planner: {match.recommendationSource === 'gemini' ? `Gemini · ${match.plannerModel}` : 'Duration rules'}
          </small>
        </div>
      )}

      <div style={{ display: 'flex', gap: 10, marginTop: 18 }}>
        <a className="btn" href={api.videoUrl(job.jobId)} download={job.output.fileName || `matched-${job.jobId}.mp4`}>
          Download MP4
        </a>
        <a className="btn ghost" href={api.videoUrl(job.jobId)} target="_blank" rel="noreferrer">
          Open
        </a>
      </div>
    </section>
  );
}
