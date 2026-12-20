import { useEffect, useRef, useState } from 'react';
import type { ConfigurationCommand, ConfigurationResult, SignalConfiguration } from '../../../../shared/signal-configuration';
import { ConfigurationApiError, readConfiguration, readOperation, sendConfigurationCommand } from './api';

const pendingKey = 'ai-work-os:signal-configuration:pending';
function pendingCommand(): ConfigurationCommand | undefined {
  try { return JSON.parse(sessionStorage.getItem(pendingKey) ?? 'null') ?? undefined; } catch { return undefined; }
}
function remember(command?: ConfigurationCommand) {
  try { if (command) sessionStorage.setItem(pendingKey, JSON.stringify(command)); else sessionStorage.removeItem(pendingKey); } catch { /* In-memory recovery still uses the original command. */ }
}
function useConfigurationData() {
  const [configuration, setConfiguration] = useState<SignalConfiguration>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const requestSequence = useRef(0);
  useEffect(() => {
    const controller = new AbortController();
    const sequence = ++requestSequence.current;
    setError('');
    readConfiguration(controller.signal).then(value => { if (!controller.signal.aborted && sequence === requestSequence.current) setConfiguration(value); })
      .catch(failure => { if (!controller.signal.aborted && sequence === requestSequence.current) setError(failure.message); });
    return () => controller.abort();
  }, [revision]);
  async function refresh() {
    const sequence = ++requestSequence.current;
    try {
      const value = await readConfiguration(AbortSignal.timeout(15000));
      if (sequence === requestSequence.current) { setConfiguration(value); setError(''); }
    } catch (failure) { setError(failure instanceof Error ? failure.message : '列表回读失败，请重新读取。'); throw failure; }
  }
  return { configuration, error, refresh, reload: () => setRevision(current => current + 1) };
}
export function useConfiguration() {
  const data = useConfigurationData();
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [uncertain, setUncertain] = useState(pendingCommand);
  const inFlight = useRef(false);
  const [result, setResult] = useState<ConfigurationResult>();
  const finish = async (value: ConfigurationResult) => {
    remember(); setUncertain(undefined); setResult(value);
    try {
      await data.refresh();
      setMessage(value.validation ? `配置校验通过。${value.validation.activationIssues.join('')}` : `已保存${value.record ? ` · 修订 ${value.record.revision}` : ''}。`);
    } catch { setMessage('已取得操作回执，但列表回读失败。请重新读取，不要重复新建。'); }
  };
  async function submit(command: ConfigurationCommand) {
    if (inFlight.current || uncertain) return false;
    inFlight.current = true; setBusy(true); setMessage('正在提交…'); remember(command);
    try { await finish(await sendConfigurationCommand(command)); return true; }
    catch (failure) {
      const unknown = failure instanceof ConfigurationApiError && failure.unknownEffect;
      if (unknown) setUncertain(command); else remember();
      setMessage(failure instanceof Error ? failure.message : '提交失败，请重试。'); return false;
    } finally { inFlight.current = false; setBusy(false); }
  }
  async function recover(retry: boolean) {
    if (!uncertain || inFlight.current) return;
    inFlight.current = true; setBusy(true);
    try { await finish(await (retry ? sendConfigurationCommand(uncertain) : readOperation(uncertain.operationKey))); }
    catch (failure) {
      if (retry && failure instanceof ConfigurationApiError && failure.status >= 400 && failure.status < 500) { remember(); setUncertain(undefined); }
      setMessage(failure instanceof Error ? failure.message : '暂未取得回执，请继续核对。');
    }
    finally { inFlight.current = false; setBusy(false); }
  }
  return { ...data, busy, message, uncertain, result, submit, recover, clearMessage: () => setMessage('') };
}
export type ConfigurationController = ReturnType<typeof useConfiguration>;
