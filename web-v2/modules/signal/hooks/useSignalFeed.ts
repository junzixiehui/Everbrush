import { useEffect, useRef, useState } from 'react';
import type { SignalFact } from '../../../../shared/signals';
import type { SignalSource } from '../../../../shared/signal-configuration';
import { readSignal, readSignals, readSources, SignalRequestError } from '../api/api';

export function useSignalFeed(selectedId: string | null, workspaceRevision: number) {
  const paginationInitialized = useRef(false);
  const [signals, setSignals] = useState<SignalFact[]>([]), [sources, setSources] = useState<SignalSource[]>([]);
  const [error, setError] = useState(''), [sourceError, setSourceError] = useState('');
  const [busy, setBusy] = useState(true), [revision, setRevision] = useState(0), [cursor, setCursor] = useState<number | null>(null);
  useEffect(() => {
    const controller = new AbortController(); setBusy(true); setError(''); setSourceError('');
    void readSources(controller.signal).then(value => { if (!controller.signal.aborted) setSources(value.sources); })
      .catch(error => { if (!controller.signal.aborted) setSourceError(error.message); });
    void (async () => {
      try {
        const page = await readSignals(0, controller.signal);
        if (selectedId && !page.signals.some(signal => signal.id === selectedId)) {
          try { page.signals.push((await readSignal(selectedId, controller.signal)).signal); }
          catch (error) { if (!(error instanceof SignalRequestError && error.status === 404)) throw error; }
        }
        if (!controller.signal.aborted) {
          setSignals(current => {
            const older = page.signals.length >= 50 ? current.filter(item => item.sequence < page.nextCursor) : [];
            return [...new Map([...older, ...page.signals].map(signal => [signal.id, signal])).values()];
          });
          if (!paginationInitialized.current) {
            setCursor(page.nextCursor && page.signals.length >= 50 ? page.nextCursor : null); paginationInitialized.current = true;
          }
        }
      } catch (error) { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '接收记录暂时不可用。'); }
      finally { if (!controller.signal.aborted) setBusy(false); }
    })();
    return () => controller.abort();
  }, [revision, selectedId, workspaceRevision]);
  useEffect(() => { const timer = setInterval(() => setRevision(value => value + 1), 5000); return () => clearInterval(timer); }, []);
  async function more() {
    if (busy || cursor === null) return;
    setBusy(true); setError('');
    try {
      const page = await readSignals(cursor);
      setSignals(current => [...current, ...page.signals.filter(signal => !current.some(entry => entry.id === signal.id))]);
      setCursor(page.signals.length === 50 ? page.nextCursor : null);
    } catch (error) { setError(error instanceof Error ? error.message : '暂时无法读取更多信号。'); }
    finally { setBusy(false); }
  }
  return { signals, sources, busy, error, sourceError, more, cursor, refresh: () => setRevision(value => value + 1) };
}
