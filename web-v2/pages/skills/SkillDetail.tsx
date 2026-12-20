import { useState, useEffect } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import type { CatalogCapability } from '../../../shared/toolbox';
import { skillScopeLabels, type SkillMapEntry } from '../../../shared/skill-map';
import { readSkillFrontMatter } from '../../../shared/skill-frontmatter';
import { api } from '../../infrastructure/http';
import { UsageCounts } from '../../modules/toolbox/UsageCounts';
import { MarkdownContent } from '../../components/markdown/MarkdownContent';
import { requestSkillTranslation } from '../../modules/skill/map/skillTranslation';

export function SkillDetail({
  local,
  item,
  close,
  onRestore,
}: {
  local?: SkillMapEntry;
  item?: CatalogCapability;
  close: () => void;
  onRestore: () => void;
}) {
  const [doc, setDoc] = useState<{ content: string; translatable: boolean }>();
  const [error, fail] = useState('');
  const [mode, view] = useState('预览');
  const [translation, translate] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, reload] = useState(0);
  const id = local?.id;
  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    fail('');
    api<{ content: string; translatable: boolean }>('/api/studio/skill-map/' + id + '/document', {
      signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted) setDoc(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message);
      });
    return () => controller.abort();
  }, [id, revision]);
  async function chinese() {
    view('中文');
    if (translation || busy || !doc?.translatable) return;
    setBusy(true);
    fail('');
    try {
      translate(await requestSkillTranslation('/api/commands/skill-map/translate', translate, { id }));
    } catch (e) {
      translate('');
      fail((e as Error).message);
      view('预览');
    } finally {
      setBusy(false);
    }
  }
  const title = item?.chineseName || local?.displayName;
  const content = mode === '中文' ? translation : (doc?.content ?? '');
  const metadata = readSkillFrontMatter(content);
  const rows = [
    ['技能 Code', local?.name || item?.name],
    ['用途', item?.category],
    ['标签', item?.roles.join(' · ')],
    ['建设归属', item?.ownership],
    ['来源范围', item?.scope],
    ['优先级', item?.priority],
    ['专业领域', local?.domain],
    ['工作阶段', local?.stages.join(' · ')],
    [
      '安装范围',
      local?.installScopes?.map((k) => skillScopeLabels[k]).join(' · ') ||
        (item?.registration && skillScopeLabels[item.registration.scope]),
    ],
    ['清单状态', item?.review === 'accepted' ? '已验收' : item?.review ? '已收录' : '未收录'],
    ['来源', item?.sourceLabel || local?.authorSource],
    ['数字员工', item?.relations?.employees.join('、')],
    ['Agent', item?.relations?.agents.join('、')],
    ['工作流', item?.relations?.workflows.join('、')],
  ];
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Content
          className="skill-full"
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            onRestore();
          }}
        >
          <div className="row">
            <Dialog.Title className="grow">{title}</Dialog.Title>
            {doc && (
              <>
                {['预览', '原文'].map((m) => (
                  <button key={m} aria-pressed={mode === m} onClick={() => view(m)}>
                    {m}
                  </button>
                ))}
                {doc.translatable && (
                  <button aria-pressed={mode === '中文'} disabled={busy} onClick={() => void chinese()}>
                    {busy ? '翻译中…' : '中文'}
                  </button>
                )}
              </>
            )}
            <Dialog.Close className="tool" title="关闭详情" aria-label="关闭详情">
              <svg viewBox="0 0 24 24">
                <path d="M5 5l14 14M19 5L5 19" />
              </svg>
            </Dialog.Close>
          </div>
          <div className="skill-document">
            <div>
              <h3>基本信息</h3>
              {rows.map(
                ([k, v]) =>
                  v && (
                    <p key={k}>
                      {k}
                      <strong>{v}</strong>
                    </p>
                  ),
              )}
              {!!item?.usage.length && (
                <p>
                  使用次数
                  <strong>
                    <UsageCounts item={item} />
                  </strong>
                </p>
              )}
            </div>
            <article tabIndex={0} key={mode}>
              <small>{local?.path || item?.registration?.path}</small>
              {error && (
                <p role="alert">
                  {error} <button onClick={() => (doc ? void chinese() : reload((n) => n + 1))}>重试</button>
                </p>
              )}
              {!local ? (
                <p>未匹配到已同步的技能文件，当前仅显示简介。</p>
              ) : (
                !doc && !error && <p>正在读取 SKILL.md…</p>
              )}
              {mode === '原文' ? (
                <pre>{content}</pre>
              ) : (
                <>
                  {mode === '中文' && busy && <p>正在翻译已同步的正文…</p>}
                  <p>{metadata?.description?.text || item?.description || local?.description}</p>
                  {content && (
                    <MarkdownContent
                      disallowedElements={['img']}
                      components={{ a: ({ children }) => <span>{children}</span> }}
                    >
                      {content.slice(metadata?.length ?? 0)}
                    </MarkdownContent>
                  )}
                </>
              )}
            </article>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
