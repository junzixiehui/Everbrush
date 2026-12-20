import { FieldSelect } from '../../../components/ui/FieldSelect';
import { useState, type FormEvent } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { skillDomains, skillStages, type SkillClassification, type SkillMapEntry, type SkillStage } from '../../../../shared/skill-map';
import { api } from '../../../infrastructure/http';

export function SkillClassificationDialog({ item, onClose, onSaved, onRestoreFocus }: {
  item: SkillMapEntry; onClose: () => void; onSaved: (value: SkillClassification) => void; onRestoreFocus: () => void;
}) {
  const [domain, setDomain] = useState(item.domain);
  const [primary, setPrimary] = useState(item.stages[0]);
  const [secondary, setSecondary] = useState(item.stages.slice(1));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  function toggleStage(stage: SkillStage) {
    setSecondary(current => current.includes(stage) ? current.filter(value => value !== stage) : [...current, stage]);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError('');
    const stages = primary === '阶段待确认' ? [primary] : [primary, ...secondary.filter(stage => stage !== primary)];
    try {
      const value = await api<SkillClassification>('/api/commands/skill-map/' + item.id + '/classification', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ domain, stages }),
      });
      onSaved(value);
    } catch (failure) {
      setError((failure as Error).message);
      setSaving(false);
    }
  }

  return <Dialog.Root open onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <Dialog.Portal><Dialog.Overlay className="evidence-overlay" />
      <Dialog.Content className="command-dialog skill-classification-dialog" onCloseAutoFocus={event => {
        event.preventDefault(); onRestoreFocus();
      }}>
        <Dialog.Title>调整分类</Dialog.Title>
        <Dialog.Description>{item.displayName}</Dialog.Description>
        <form onSubmit={save}>
          <FieldSelect label="专业领域" value={domain} onChange={setDomain} options={skillDomains.map(value => ({ value, label: value }))} />
          <FieldSelect label="主要环节" value={primary} onChange={setPrimary} options={skillStages.map(value => ({ value, label: value }))} />
          {primary !== '阶段待确认' && <fieldset><legend>其他环节（可选）</legend>
            {skillStages.filter(stage => stage !== primary && stage !== '阶段待确认').map(stage =>
              <label key={stage}><input type="checkbox" checked={secondary.includes(stage)} onChange={() => toggleStage(stage)} />{stage}</label>)}
          </fieldset>}
          {error && <p role="alert">{error}</p>}
          <div className="actions"><Dialog.Close type="button" className="quiet" disabled={saving}>取消</Dialog.Close>
            <button type="submit" className="button primary" disabled={saving}>{saving ? '正在保存…' : '保存'}</button></div>
        </form>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
