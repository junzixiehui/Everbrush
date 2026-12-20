import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../../infrastructure/http';
import { FieldSelect } from '../../components/ui/FieldSelect';

type Proposal = {
  id: string;
  title: string;
  content: string;
  verification: string;
  work_item_id?: string;
  evaluation_ref?: string;
  target_id?: string;
};
type Release = {
  id: string;
  proposal_id: string;
  previous_version: string;
  release_version: string;
  scope: string;
  status: string;
  activation_ref?: string;
  rollback_ref?: string;
  observation_json?: string;
};
export type IssueChangesData = { proposals: Proposal[]; releases: Release[] };
export const changes: Record<string, string> = {
  attach: '采纳候选',
  approve: '批准发布',
  activate: '登记启用回执',
  verify: '确认观察达标',
  rollback: '登记回滚回执',
  implement: '授权实施',
};
const status: Record<string, string> = {
  approved: '已批准，等待启用',
  monitoring: '已启用，观察中',
  verified: '观察达标',
  rolled_back: '已回滚',
};

export function IssueChanges({
  issue,
  refresh,
}: {
  issue: IssueChangesData & { id: string; project_id: string; status: string };
  refresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false),
    [items, setItems] = useState<Proposal[]>([]),
    [selected, setSelected] = useState('');
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const writable = issue.project_id === 'ai-work-os';
  const chosen = items.find((item) => item.id === selected);
  const latest = issue.proposals.find((item) => item.work_item_id);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void api<Proposal[]>('/api/evolution/candidates', { signal: controller.signal })
      .then(setItems)
      .catch((e) => {
        if (!controller.signal.aborted) setError(String(e));
      });
    return () => controller.abort();
  }, [open]);
  async function submit(event: FormEvent<HTMLFormElement>, proposalId: string, releaseId?: string) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form, (event.nativeEvent as SubmitEvent).submitter).entries());
    setBusy(true);
    setError('');
    try {
      await api('/api/commands/evolution-change', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...fields,
          confirmed: true,
          issueId: issue.id,
          proposalId,
          releaseId,
          requestId: crypto.randomUUID(),
        }),
      });
      form.reset();
      setSelected('');
      setOpen(false);
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="ew-panel ew-changes">
      <h2>改进方案与发布</h2>
      {writable && !['resolved', 'excluded'].includes(issue.status) && (
        <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
          <summary>从学习候选中选择</summary>
          <form onSubmit={(e) => submit(e, selected)}>
            <FieldSelect
              label="学习候选"
              compact
              value={selected}
              onChange={setSelected}
              options={[
                { value: '', label: '请选择与本项相关的建议' },
                ...items.map((item) => ({ value: item.id, label: item.title })),
              ]}
            />
            {chosen && (
              <>
                <p>{chosen.content}</p>
                <p>验证方法　{chosen.verification}</p>
                <button name="action" value="attach" disabled={busy}>
                  采纳到当前进化项
                </button>
              </>
            )}
          </form>
        </details>
      )}
      {issue.proposals.map((p) => (
        <article key={p.id}>
          <h3>{p.title}</h3>
          <p>{p.content}</p>
          <p>验证方法　{p.verification}</p>
          <small>
            {p.work_item_id ? '实施工作 ' + p.work_item_id : '已采纳，待实施'}
            {p.evaluation_ref ? ' · 复验通过 ' + p.evaluation_ref : ''}
          </small>
          {issue.releases
            .filter((r) => r.proposal_id === p.id)
            .map((r) => (
              <div key={r.id}>
                <p>
                  {r.previous_version} → {r.release_version} · {r.scope} · {status[r.status]}
                </p>
                {r.activation_ref && <p>启用依据　{r.activation_ref}</p>}
                {r.observation_json && <p>观察依据　{JSON.parse(r.observation_json).evidence}</p>}
                {r.rollback_ref && <p>回滚依据　{r.rollback_ref}</p>}
                {writable && r.status !== 'rolled_back' && (
                  <form onSubmit={(e) => submit(e, p.id, r.id)}>
                    <input
                      name="evidence"
                      required
                      aria-label="回执或观察证据"
                      placeholder="填写已发生的操作回执或观察证据引用"
                    />
                    {r.status === 'approved' ? (
                      <button disabled={busy} name="action" value="activate">
                        登记启用回执
                      </button>
                    ) : (
                      <>
                        {r.status === 'monitoring' && (
                          <button disabled={busy} name="action" value="verify">
                            确认观察达标
                          </button>
                        )}
                        <button disabled={busy} name="action" value="rollback">
                          登记回滚回执
                        </button>
                      </>
                    )}
                  </form>
                )}
              </div>
            ))}
          {writable &&
            p === latest &&
            p.evaluation_ref &&
            issue.status === 'monitoring' &&
            !issue.releases.some((r) => r.proposal_id === p.id && r.status === 'rolled_back') && (
              <form onSubmit={(e) => submit(e, p.id)}>
                <p>目标　{p.target_id}。批准只登记发布意图，实际启用和回滚需另行操作并回填证据。</p>
                <input name="previousVersion" required aria-label="原版本" placeholder="原版本" />
                <input name="version" required aria-label="已验证的新版本" placeholder="已验证的新版本" />
                <input name="scope" required aria-label="生效范围" placeholder="生效范围" />
                <button name="action" value="approve" disabled={busy}>
                  批准此范围发布
                </button>
              </form>
            )}
        </article>
      ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

