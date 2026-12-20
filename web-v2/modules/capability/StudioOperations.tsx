import { useState, type FormEvent, type ReactNode } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { Icon } from '../../components/icons/Icon';
import { FieldSelect } from '../../components/ui/FieldSelect';
import { api } from '../../infrastructure/http';
import { agentName, type ConfiguredWorkflow, type Studio } from './types';

export function StudioMenu({ label, glyph = '⋯', items }: {
  label: string; glyph?: string; items: { label: string; icon: string; action: () => void; danger?: boolean }[];
}) {
  return <Menu.Root><Menu.Trigger className="studio-action-icon" aria-label={label} title={label}>{glyph}</Menu.Trigger>
    <Menu.Portal><Menu.Content className="studio-operation-menu" align="end" sideOffset={5}>
      {items.map(item => <Menu.Item key={item.label} data-danger={item.danger || undefined} onSelect={item.action}>
        <Icon name={item.icon} />{item.label}
      </Menu.Item>)}
    </Menu.Content></Menu.Portal>
  </Menu.Root>;
}

function StudioForm({ title, children, onClose, onSave }: {
  title: string; children: ReactNode; onClose: () => void; onSave: (fields: FormData) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try { await onSave(new FormData(event.currentTarget)); onClose(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  return <Dialog.Root open onOpenChange={open => { if (!open && !busy) onClose(); }}>
    <Dialog.Portal><Dialog.Overlay className="evidence-overlay" />
      <Dialog.Content className="command-dialog studio-register-dialog" aria-describedby={undefined}>
        <Dialog.Title>{title}</Dialog.Title>
        <form onSubmit={submit}><div className="studio-register-fields">{children}</div>
          {error && <p role="alert">{error}</p>}
          <div className="actions"><button className="button" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
            <Dialog.Close className="quiet" disabled={busy}>取消</Dialog.Close></div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}

async function writeStudio(body: object) {
  return api<{ id: string }>('/api/commands/register-studio', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

export function UnlinkWorkflow({ data, employeeId, workflowId, onClose, onSaved }: {
  data: Studio; employeeId: string; workflowId: string; onClose: () => void; onSaved: () => void;
}) {
  const configured = data.employeeWorkflowConfigs.some(binding => binding.employee_id === employeeId && binding.workflow_id === workflowId);
  return <StudioForm title="从员工移除工作流" onClose={onClose} onSave={async () => {
    await writeStudio({ kind: 'workflow-unlink', id: workflowId, employeeId, configured });
    onSaved();
  }}>
    <p>仅移除该员工的关联。工作流定义、其他员工的关联和历史运行会保留。</p>
  </StudioForm>;
}

export function LinkWorkflow({ data, employeeId, onClose, onSaved }: {
  data: Studio; employeeId: string; onClose: () => void; onSaved: (id: string) => void;
}) {
  const existing = new Set([
    ...data.employeeWorkflows.filter(item => item.employee_id === employeeId).map(item => item.workflow_version_id),
    ...data.employeeWorkflowConfigs.filter(item => item.employee_id === employeeId).map(item => item.workflow_id),
  ]);
  const choices = [
    ...data.configuredWorkflows.map(({ workflow }) => ({ ...workflow, type: 'config' })),
    ...data.workflows.map(workflow => ({ ...workflow, type: 'version' })),
  ].filter(item => !existing.has(item.id));
  return <StudioForm title="关联已有工作流" onClose={onClose} onSave={async form => {
    const choice = choices.find(item => item.type + ':' + item.id === form.get('workflow'));
    if (!choice) throw new Error('请选择可关联的工作流。');
    const { id } = await writeStudio({ kind: 'workflow-link', id: choice.id, employeeId, configured: choice.type === 'config' });
    onSaved(id);
  }}>
    <FieldSelect label="选择工作流" name="workflow" required placeholder="请选择"
      options={choices.map(item => ({ value: item.type + ':' + item.id, label: item.name + ' · v' + item.revision }))} />
  </StudioForm>;
}

export function EditConfiguredWorkflow({ config, data, onClose, onSaved }: {
  config: ConfiguredWorkflow; data: Studio; onClose: () => void; onSaved: (id: string) => void;
}) {
  const { workflow, nodes } = config;
  return <StudioForm title="编辑工作流" onClose={onClose} onSave={async form => {
    const { id } = await writeStudio({ kind: 'workflow-config', id: workflow.id, revision: workflow.revision,
      name: form.get('name'), objective: form.get('objective'), description: form.get('description'),
      nodes: nodes.map((node, index) => ({
        key: node.node_key, name: form.get('node-' + index), instructions: form.get('instructions-' + index),
        agentVersionId: form.get('agent-' + index) || undefined,
      })),
    });
    onSaved(id);
  }}>
    <p className="copy muted">保存生成新修订，已开始的运行沿用原快照。</p>
    <label>工作流名称<input name="name" required maxLength={80} defaultValue={workflow.name} /></label>
    <label>业务目标<textarea name="objective" required maxLength={1000} defaultValue={workflow.objective} /></label>
    <label>说明<textarea name="description" maxLength={4000} defaultValue={workflow.description} /></label>
    {nodes.map((node, index) => <details key={node.node_key}><summary>{node.name}</summary>
      <label>步骤名称<input name={'node-' + index} required maxLength={120} defaultValue={node.name} /></label>
      <label>步骤提示词<textarea name={'instructions-' + index} maxLength={4000} defaultValue={JSON.parse(node.config_json).instructions ?? ''} /></label>
      {node.executor_kind === 'agent' && <FieldSelect label="Agent 版本" name={'agent-' + index}
        defaultValue={data.agents.some(agent => agent.id === node.agent_version_id) ? node.agent_version_id! : ''}
        options={[{ value: '', label: '保留当前配置' },
          ...data.agents.map(agent => ({ value: agent.id, label: agentName(agent) + ' · v' + agent.revision }))]} />}
    </details>)}
  </StudioForm>;
}
