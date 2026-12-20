import { FieldSelect } from '../../components/ui/FieldSelect';
import { useEffect, useState } from 'react';
import { api } from '../../infrastructure/http';
import { Icon } from '../../components/icons/Icon';
import SkillDocument from './SkillDocument';
type LocalSkill = { name: string; path: string; description: string; enabled: boolean };
export function LocalSkills({ references, onChange, onOpenDocument }: {
  references: string[]; onChange?: (references: string[]) => void; onOpenDocument?: (path: string, name: string) => void;
}) {
  const [catalog, setCatalog] = useState<{ skills: LocalSkill[]; errors: { path: string; message: string }[] }>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const [opened, setOpened] = useState<{ reference: string; path: string }>();
  const needsCatalog = Boolean(references.length || onChange);
  useEffect(() => {
    if (!needsCatalog) return;
    const controller = new AbortController();
    api<NonNullable<typeof catalog>>('/api/studio/skills', { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) setCatalog(result);
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [revision, needsCatalog]);
  return <div className="local-skills">
    {error && <p role="alert">{error} <button type="button" className="quiet" onClick={() => { setError(''); setRevision(value => value + 1); }}>重试</button></p>}
    {needsCatalog && !catalog && !error && <p role="status">正在发现本地技能…</p>}
    {!references.length && <p className="copy muted">未绑定技能；按角色指令处理任务。</p>}
    {references.map((reference, index) => {
      const matches = catalog?.skills.filter(item => item.path === reference || item.name === reference) || [];
      const relatedErrors = catalog?.errors.filter(issue => issue.path === reference || issue.path.endsWith(`/${reference}/SKILL.md`)) ?? [];
      return <section className="studio-skill-entry" key={index}>
        <div className="studio-skill-heading"><strong>{matches[0]?.name || reference}</strong>
          {catalog && <small>{matches.some(skill => skill.enabled) ? '本地已发现' : matches.length ? '已禁用' : '本地不可用'}</small>}</div>
        {matches.length > 1 && <p className="copy muted">有多个安装位置，可分别查看对应的 SKILL.md。</p>}
        {!matches.length && relatedErrors.map(issue => <p role="alert" key={issue.path}>{issue.message}</p>)}
        {matches.map(skill => {
          const active = opened?.reference === reference && opened.path === skill.path;
          return <div className="studio-skill-location" key={skill.path}><div className="studio-skill-file">
            <code>{skill.path}</code><button type="button" className="ui-icon-action" title={active ? '收起技能正文' : '查看技能正文'} aria-label={active ? '收起技能正文' : '查看技能正文'} aria-expanded={onOpenDocument ? undefined : active}
              onClick={() => onOpenDocument ? onOpenDocument(skill.path, skill.name) : setOpened(active ? undefined : { reference, path: skill.path })}><Icon name={active ? 'collapse' : 'eye'} /></button>
          </div>
            {active && <SkillDocument key={skill.path} path={skill.path} />}
          </div>;
        })}
        {onChange && <button className="quiet" type="button" onClick={() => onChange(references.filter((_, position) => position !== index))}>移除技能</button>}
      </section>;
    })}
    {onChange && <FieldSelect label="关联本地技能" value="" placeholder="选择本地 SKILL.md" disabled={!catalog || references.length >= 30}
      onChange={path => onChange([...references, path])}
      options={(catalog?.skills ?? []).filter(skill => skill.enabled && !references.includes(skill.path) && !references.includes(skill.name))
        .map(skill => ({ value: skill.path, label: skill.name, detail: skill.path }))} />}
  </div>;
}
