import type { ExecutionView } from '../../../../shared/execution';

const descriptions: Record<string, string> = {
  recovery_interrupted: '发现原执行中断',
  recovery_checking: '正在核对原轮次与工作树',
  recovery_turn_confirmed: '已确认原 Codex 轮次结束',
  recovery_test_resumed: '改动核对通过，续跑原测试',
  recovery_completed: '恢复成功，原测试通过',
  recovery_blocked: '需要人工处理',
};

export function RecoveryHistory({ events }: { events: ExecutionView['events'] }) {
  const recovery = events.filter(event => event.kind in descriptions);
  if (!recovery.length) return null;
  return <section aria-label="恢复过程"><h2>恢复过程</h2><ol>
    {recovery.map(event => {
      const { reason, workspace, test } = JSON.parse(event.detail_json) as { reason?: string; workspace?: string; test?: string };
      return <li key={event.sequence}>
        <time dateTime={new Date(event.created_at).toISOString()}>{new Date(event.created_at).toLocaleString('zh-CN')}</time>
        {' · '}{descriptions[event.kind]}
        {reason && <p>{reason}</p>}
        {test && <p>续跑测试 <code>{test}</code></p>}
        {workspace && event.kind === 'recovery_checking' && <p>原工作树 <code>{workspace}</code></p>}
      </li>;
    })}
  </ol></section>;
}
