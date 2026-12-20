import { useEffect, useState } from 'react';
import type { ExecutionInput, ExecutionView } from '../../../shared/execution';
import { readExecutionInputs, readExecutionView } from '../../modules/execution';

function usePanoramaRead<T>(key: string | undefined, read: (key: string, signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<{ key: string; value?: T; error?: string }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (key === undefined) return;
    const requestKey = key;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const value = await read(requestKey, controller.signal);
        if (!controller.signal.aborted) setResult({ key: requestKey, value });
      } catch (error) {
        if (!controller.signal.aborted) setResult(previous => ({
          key: requestKey, value: previous?.key === requestKey ? previous?.value : undefined,
          error: error instanceof Error ? error.message : '暂时无法读取全景。',
        }));
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(load, 3000);
      }
    }
    void load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [key, read, revision]);
  const current = result?.key === key ? result : undefined;
  return { value: current?.value, error: current?.error, refresh: () => setRevision(value => value + 1) };
}

function readInputs(signalId: string, signal: AbortSignal): Promise<ExecutionInput[]> {
  return readExecutionInputs(signal, false, signalId).then(({ inputs }) => inputs);
}

export const useExecutionInputs = (signalId: string | undefined) => usePanoramaRead(signalId, readInputs);
export const useExecutionView = (id: string | undefined) => usePanoramaRead<ExecutionView>(id, readExecutionView);
