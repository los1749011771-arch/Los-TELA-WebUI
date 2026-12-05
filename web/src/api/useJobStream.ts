import { useEffect, useState } from 'react';
import { api, type JobRecord, type SseEvent } from './client';

type Log = Extract<SseEvent, { type: 'log' }>['data'];
type Progress = Extract<SseEvent, { type: 'progress' }>['data'];
type Preview = Extract<SseEvent, { type: 'preview' }>['data'];

interface Stream {
  id?: string;
  connected?: boolean;
  logs: Log[];
  progress?: Progress;
  preview?: Preview;
}

const empty: Stream = { logs: [] };

export function useJobStream(id: string | undefined, updateJob: (job: JobRecord) => void) {
  const [stream, setStream] = useState<Stream>(empty);

  useEffect(() => {
    if (!id) return;
    const current = (previous: Stream) => previous.id === id ? previous : empty;
    return api.stream(id, event => {
      if (event.type === 'log') {
        setStream(previous => ({
          ...current(previous), id, logs: [...current(previous).logs.slice(-399), event.data],
        }));
      } else if (event.type === 'progress') {
        setStream(previous => ({ ...current(previous), id, progress: event.data }));
      } else if (event.type === 'preview') {
        setStream(previous => ({ ...current(previous), id, preview: event.data }));
      } else {
        if (event.type === 'done' || event.type === 'error') {
          setStream(previous => ({ ...current(previous), id, preview: undefined }));
        }
        updateJob(event.data.job);
      }
    }, connected => {
      setStream(previous => ({
        ...current(previous), id, connected, logs: connected ? [] : current(previous).logs,
      }));
    });
  }, [id, updateJob]);

  return stream.id === id ? stream : empty;
}
