import { useEffect, useState } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import './field-select.css';

type Catalog = { model: string; models: string[] };

export function useChatModel(scope?: string) {
  const [selections, setSelections] = useState<Record<string, string | undefined>>({});
  const storageKey = scope ? 'everbrush.chat.model:' + scope : undefined;
  const selected = scope && !Object.hasOwn(selections, scope) ? sessionStorage.getItem(storageKey!) || undefined : selections[scope ?? ''];
  function select(model?: string) {
    if (storageKey && model) sessionStorage.setItem(storageKey, model);
    else if (storageKey) sessionStorage.removeItem(storageKey);
    setSelections(previous => ({ ...previous, [scope ?? '']: model }));
  }
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/settings/chat-models', { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error('模型列表暂时不可用');
      setCatalog(await response.json());
      setError('');
    }).catch(() => { if (!controller.signal.aborted) setError('模型列表暂时不可用'); });
    return () => controller.abort();
  }, [revision]);
  const current = selected ?? catalog?.model;
  return { current, selected, select, catalog, error,
    unavailable: Boolean(current && catalog && !catalog.models.includes(current)),
    reload: () => setRevision(value => value + 1) };
}

export function ChatModel({ model, disabled }: { model: ReturnType<typeof useChatModel>; disabled?: boolean }) {
  const label = model.current ? model.current + (model.selected ? '' : ' · 默认') : model.error || '正在读取模型…';
  return <Menu.Root>
    <Menu.Trigger type="button" className="orca-model-trigger" disabled={disabled || !model.catalog && !model.error}
      aria-label={'选择模型，当前 ' + label}>{label}{model.unavailable ? ' · 不可用，请重选' : ''} ▾</Menu.Trigger>
    <Menu.Content className="field-select-menu" align="end" sideOffset={6} collisionPadding={12}>
      {model.catalog && <>
        <Menu.RadioGroup value={model.selected ?? ''} onValueChange={value => model.select(value || undefined)}>
          <Menu.RadioItem value="" className="field-select-option" disabled={!model.catalog.models.includes(model.catalog.model)}>
            跟随默认 · {model.catalog.model}<Menu.ItemIndicator>✓</Menu.ItemIndicator>
          </Menu.RadioItem>
          {model.catalog.models.map(id => <Menu.RadioItem className="field-select-option" value={id} key={id}>
            {id}<Menu.ItemIndicator>✓</Menu.ItemIndicator>
          </Menu.RadioItem>)}
        </Menu.RadioGroup>
      </>}
      <Menu.Item className="field-select-option" onSelect={model.reload}>刷新模型列表</Menu.Item>
    </Menu.Content>
  </Menu.Root>;
}
