import { useEffect, useState } from 'react';
import { api } from '../../infrastructure/http';

type Health = { status: string; routingEnabled: boolean };

export function SystemHealth() {
  const [health, setHealth] = useState<Health>();
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<Health>('/api/health', { signal: controller.signal }).then(setHealth).catch(() => {
      if (!controller.signal.aborted) setError(true);
    });
    return () => controller.abort();
  }, [revision]);
  return <section className="panel"><h2>本地服务状态</h2>
    {error ? <p role="alert">无法读取系统状态。</p> : health ? <dl>
      <div><dt>应用与 SQLite 连通性</dt><dd>{health.status === 'ok' ? '正常' : '异常'}</dd></div>
      <div><dt>任务路由配置</dt><dd>{health.routingEnabled ? '已启用' : '未启用'}</dd></div>
    </dl> : <p role="status">正在检查…</p>}
    <button className="quiet" disabled={!health && !error} onClick={() => {
      setHealth(undefined); setError(false); setRevision(value => value + 1);
    }}>重新检查</button>
  </section>;
}
