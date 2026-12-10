import { api } from '../lib/api';
import { formatDate, formatTime } from '../lib/format';
import type { JobListItem } from '../lib/types';

interface Props {
  jobs: JobListItem[];
  activeJobId: string | null;
  onSelect: (jobId: string) => void;
}

export function HistoryPanel({ jobs, activeJobId, onSelect }: Props) {
  return (
    <section className="panel">
      <h2 className="panel-title">Recent videos</h2>
      <p className="panel-sub">{jobs.length ? 'Click any job to load it back.' : 'Your finished videos will appear here.'}</p>

      {jobs.length === 0 ? (
        <div className="empty">No videos yet — add a YouTube link and an audio file to start.</div>
      ) : (
        <div className="clip-list">
          {jobs.map((job) => (
            <button
              type="button"
              className="history-item"
              key={job.jobId}
              onClick={() => onSelect(job.jobId)}
              style={
                activeJobId === job.jobId
                  ? { borderColor: 'rgba(0,229,255,0.5)', background: 'rgba(0,229,255,0.07)' }
                  : undefined
              }
            >
              {job.status === 'completed' ? (
                <img
                  className="history-thumb"
                  src={api.thumbnailUrl(job.jobId)}
                  alt=""
                  loading="lazy"
                />
              ) : (
                <span className="history-thumb" aria-hidden="true" />
              )}
              <div className="history-body">
                <div className="history-title">{job.analysis?.title || job.source?.title || job.sourceUrl}</div>
                <div className="history-meta">
                  {job.status === 'completed'
                    ? `${formatTime(job.output?.duration || 0)} · ${formatDate(job.createdAt)}`
                    : `${job.status} · ${Math.round(job.progress?.percent || 0)}%`}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
