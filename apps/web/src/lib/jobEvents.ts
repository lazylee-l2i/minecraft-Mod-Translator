import type { JobEvent, JobState } from '@mct/shared';

/** Pure reducer: folds one SSE event into the job state. */
export function applyJobEvent(state: JobState | null, event: JobEvent): JobState | null {
  switch (event.type) {
    case 'state':
    case 'done':
      return event.state;
    case 'progress': {
      if (!state) return state;
      return {
        ...state,
        mods: state.mods.map((m) =>
          m.uploadId === event.uploadId
            ? {
                ...m,
                done: event.done,
                total: event.total,
                failed: event.failed,
                status: m.status === 'pending' ? 'running' : m.status,
              }
            : m,
        ),
      };
    }
    default:
      return state;
  }
}

export function overallProgress(state: JobState): { done: number; total: number; failed: number } {
  let done = 0;
  let total = 0;
  let failed = 0;
  for (const m of state.mods) {
    done += m.done;
    total += m.total;
    failed += m.failed;
  }
  return { done, total, failed };
}

export function isFinished(status: JobState['status']): boolean {
  return status === 'completed' || status === 'cancelled' || status === 'failed';
}
