import { useEffect, useState } from 'react';
import { api, type JobRecord, type SseEvent } from './client';

type Log = Extract<SseEvent, { type: 'log' }>['data'];
type Progress = Extract<SseEvent, { type: 'progress' }>['data'];

interface Stream {
  id?: string;
  connected?: boolean;
  logs: Log[];
  progress?: Progress;
}

const empty: Stream = { logs: [] };

export function useJobStream(id: string | undefined, updateJob: (job: JobRecord) => void) {
  const [stream, setStream] = useState<Stream>(empty);

  useEffect(() => {
    if (!id) return;
    return api.stream(id, event => {
      if (event.type === 'log') {
        setStream(previous => ({
          ...previous, id, logs: [...(previous.id === id ? previous.logs.slice(-399) : []), event.data],
        }));
      } else if (event.type === 'progress') {
        setStream(previous => ({ ...previous, id, progress: event.data }));
      } else {
        updateJob(event.data.job);
      }
    }, connected => {
      setStream(previous => connected
        ? { id, connected, logs: [] }
        : { ...(previous.id === id ? previous : empty), id, connected });
    });
  }, [id, updateJob]);

  return stream.id === id ? stream : empty;
}
