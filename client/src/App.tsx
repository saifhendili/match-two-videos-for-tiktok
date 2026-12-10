import { useCallback, useEffect, useState } from 'react';
import { UrlForm } from './components/UrlForm';
import { ProgressPanel } from './components/ProgressPanel';
import { ResultPanel } from './components/ResultPanel';
import { HistoryPanel } from './components/HistoryPanel';
import { api } from './lib/api';
import { subscribeToJob } from './lib/socket';
import type { CreateMatchedJobInput, Job, JobListItem } from './lib/types';

export default function App() {
  const [job, setJob] = useState<Job | null>(null);
  const [jobs, setJobs] = useState<JobListItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [gemini, setGemini] = useState<string>('');

  const refreshHistory = useCallback(async () => {
    try {
      const { jobs: list } = await api.listJobs();
      setJobs(list);
    } catch {
      setJobs([]);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;

    void api
      .listJobs()
      .then(({ jobs: list }) => {
        if (!cancelled) setJobs(list);
      })
      .catch(() => {
        if (!cancelled) setJobs([]);
      });

    void api
      .health()
      .then((health) => {
        if (!cancelled) setGemini(health.gemini);
      })
      .catch(() => {
        if (!cancelled) setGemini('offline');
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const loadJob = useCallback(async (jobId: string) => {
    try {
      const detail = await api.getJob(jobId);
      setJob(detail);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load job');
    }
  }, []);

  const handleSubmit = useCallback(
    async (input: CreateMatchedJobInput) => {
      setBusy(true);
      setError('');
      setJob(null);

      try {
        const created = await api.createJob(input);
        const detail = await api.getJob(created.jobId);
        setJob(detail);

        const unsubscribe = subscribeToJob(created.jobId, (payload) => {
          const update = payload as { jobId: string; status: Job['status']; progress: Job['progress'] };
          if (!update?.jobId) return;

          setJob((current) =>
            current && current.jobId === update.jobId
              ? { ...current, status: update.status, progress: update.progress }
              : current,
          );

          if (update.status === 'completed' || update.status === 'failed') {
            unsubscribe();
            void loadJob(created.jobId);
            void refreshHistory();
          }
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to start the job');
      } finally {
        setBusy(false);
      }
    },
    [loadJob, refreshHistory],
  );

  const handleSelect = useCallback(
    async (jobId: string) => {
      await loadJob(jobId);
    },
    [loadJob],
  );

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">▶</span>
          <div>
            TikTokVid
            <small>YouTube + audio match</small>
          </div>
        </div>
        <div className="health-pill">
          <span className={`dot ${gemini && gemini !== 'disabled' ? 'on' : 'off'}`} />
          Gemini {gemini && gemini !== 'disabled' ? gemini : 'not configured'}
        </div>
      </header>

      <section className="hero">
        <h1>
          Match any YouTube video to <em>your own audio</em>.
        </h1>
        <p>
          Add a YouTube link and upload a song or voice track. We show both durations, suggest the best
          output length, mute the original audio, then trim or loop everything so it ends together.
        </p>
      </section>

      {error && <div className="alert" style={{ marginBottom: 18 }}>{error}</div>}

      <div className="layout">
        <div className="stack">
          <UrlForm onSubmit={handleSubmit} busy={busy || job?.status === 'running' || job?.status === 'queued'} />

          {job && job.status !== 'completed' && (
            <ProgressPanel progress={job.progress} status={job.status} />
          )}

          {job && job.status === 'completed' && <ResultPanel job={job} />}

          {job && job.status === 'failed' && (
            <section className="panel">
              <h2 className="panel-title">Video match failed</h2>
              <p className="panel-sub">{job.error?.message ?? 'Unknown error'}</p>
            </section>
          )}
        </div>

        <div className="stack">
          <HistoryPanel jobs={jobs} activeJobId={job?.jobId ?? null} onSelect={handleSelect} />
        </div>
      </div>
    </div>
  );
}
