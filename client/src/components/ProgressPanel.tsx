import type { JobProgress } from '../lib/types';

const STAGES: { key: JobProgress['stage']; label: string }[] = [
  { key: 'queued', label: 'Queued' },
  { key: 'downloading', label: 'Downloading YouTube video' },
  { key: 'transcribing', label: 'Preparing audio captions and transcript' },
  { key: 'analyzing', label: 'Planning the duration match' },
  { key: 'rendering', label: 'Muting, trimming and looping' },
  { key: 'finalizing', label: 'Finalising MP4' },
  { key: 'completed', label: 'Complete' },
];

interface Props {
  progress: JobProgress;
  status: 'queued' | 'running' | 'completed' | 'failed';
}

export function ProgressPanel({ progress, status }: Props) {
  const currentIndex = STAGES.findIndex((stage) => stage.key === progress.stage);

  return (
    <section className="panel">
      <h2 className="panel-title">Pipeline</h2>
      <p className="panel-sub">{progress.message || 'Waiting for the pipeline to start'}</p>

      <div className="progress-wrap">
        <div className="progress-head">
          <span>{status === 'completed' ? 'Finished' : status === 'failed' ? 'Failed' : 'Working'}</span>
          <span>{Math.round(progress.percent)}%</span>
        </div>
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${Math.min(100, progress.percent)}%` }} />
        </div>
      </div>

      <ul className="stage-list">
        {STAGES.map((stage, index) => {
          const state =
            stage.key === progress.stage
              ? 'active'
              : index < currentIndex || progress.stage === 'completed'
                ? 'done'
                : '';

          return (
            <li key={stage.key} className={state}>
              <span className="stage-marker">{state === 'done' ? '✓' : ''}</span>
              {stage.label}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
