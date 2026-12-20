import { useEffect, useState } from 'react';
import type { SignalRetry } from '../../../../shared/overview';

function secondsUntil(retryAt: number) {
  return Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
}

function RetryCountdown({ retryAt }: { retryAt: number }) {
  const [seconds, setSeconds] = useState(() => secondsUntil(retryAt));
  useEffect(() => {
    const timer = setInterval(() => {
      const remaining = secondsUntil(retryAt);
      setSeconds(remaining);
      if (!remaining) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [retryAt]);
  return seconds > 0 ? <span role="timer">{seconds} 秒后自动重试</span> : <span>等待重试入队</span>;
}

export function RetryStatus({ retry }: { retry: SignalRetry }) {
  return <span className="execution-retry-status" data-retry-state={retry.state}>
    {retry.state === 'waiting' ? <RetryCountdown key={retry.retryAt} retryAt={retry.retryAt} />
      : <span role="status">{retry.state === 'queued' ? '重试已入队' : '已恢复，继续执行'}</span>}
  </span>;
}
