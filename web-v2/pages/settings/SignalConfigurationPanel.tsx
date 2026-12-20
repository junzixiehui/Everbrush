import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import * as Tabs from '@radix-ui/react-tabs';
import type { ConfigurationKind, ConfigurationRecord, SignalConfiguration } from '../../../shared/signal-configuration';
import { FieldSelect } from '../../components/ui/FieldSelect';
import { useNarrowDetail } from '../../components/hooks/useNarrowDetail';
import { ConfigurationEditor, type EditorSelection, ConfigurationDetails, useConfiguration, type ConfigurationController, restoreEditorFocus, useResultFocus, isSource, localTime, receiveModeLabels, recordTitle, sourceStatusLabels, statusLabel, subscriptionStatusLabels } from '../../modules/signal/configuration';

function Recovery({ controller }: { controller: ConfigurationController }) {
  return <div className="ingestion-feedback" role="status"><span>{controller.message}</span>{controller.uncertain && <div className="ingestion-recovery"><p>操作结果尚未确认，请先核对；其他配置操作已暂停。</p>
    <code>{controller.uncertain.operationKey}</code><button className="quiet" disabled={controller.busy} onClick={() => void controller.recover(false)}>核对本次结果</button>
    <button className="quiet" disabled={controller.busy} onClick={() => void controller.recover(true)}>用原操作重试</button></div>}</div>;
}
function RecordSummary({ record, configuration }: { record: ConfigurationRecord; configuration: SignalConfiguration }) {
  if (isSource(record)) return <div className="ingestion-list-summary"><p>{configuration.catalog.integrations.find(entry => entry.connectorRef === record.connectorRef)?.label ?? record.sourceType} · {receiveModeLabels[record.receiveMode]} · {record.ingestionMode === 'live' ? '正常接入' : '历史回放'}</p>
    <p>{record.listenScope.resourceIds.join('、')} · 维护人 {record.ownerRef.id}</p></div>;
  return <div className="ingestion-list-summary"><p>{record.match.sourceIds.map(id => configuration.sources.find(source => source.id === id)?.name ?? id).join('、')}</p><p>有效至 {record.expiresAt ? localTime(record.expiresAt) : '长期'} · 工作研判</p></div>;
}
function ConfigurationWorkspace({ kind, controller, openEditor }: { kind: ConfigurationKind; controller: ConfigurationController; openEditor: (selection: EditorSelection) => void }) {
  const configuration = controller.configuration!;
  const [params, setParams] = useSearchParams();
  const filterPrefix = kind === 'sources' ? 'source' : 'subscription';
  const search = params.get(filterPrefix + 'Search') ?? '', status = params.get(filterPrefix + 'Status') ?? 'all';
  const records = kind === 'sources' ? configuration.sources : configuration.subscriptions;
  const filtered = records.filter(record => (status === 'all' || record.status === status) && recordTitle(record).toLowerCase().includes(search.toLowerCase()));
  const selected = filtered.find(record => record.id === params.get(filterPrefix + 'Id'));
  const narrow = useNarrowDetail(760, selected?.id);
  const listTrigger = useRef<HTMLElement | null>(null), restoreListFocus = useRef(false), searchField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (!selected && restoreListFocus.current) { (listTrigger.current ?? searchField.current)?.focus({ preventScroll: true }); restoreListFocus.current = false; }
  }, [selected]);
  const update = (key: string, value: string) => setParams(current => { const next = new URLSearchParams(current); value ? next.set(filterPrefix + key, value) : next.delete(filterPrefix + key); return next; }, { replace: true });
  const returnToList = () => { restoreListFocus.current = true; update('Id', ''); };
  const savedRecord = controller.result?.record;
  const savedOutsideFilter = savedRecord && isSource(savedRecord) === (kind === 'sources') && !filtered.some(record => record.id === savedRecord.id);
  useResultFocus(controller, selected, narrow.detail, savedOutsideFilter);
  return <>
    <div className="ingestion-toolbar"><label className="ingestion-search"><span className="sr-only">搜索{kind === 'sources' ? '信号源' : '订阅规则'}</span><input ref={searchField} type="search" list={kind+'-names'} value={search} onChange={event => update('Search', event.target.value)} placeholder={kind === 'sources' ? '搜索来源名称' : '搜索订阅主体'} /></label>
      <datalist id={kind+'-names'}>{[...new Set(records.map(recordTitle))].map(name => <option key={name} value={name} />)}</datalist>
      <FieldSelect label="筛选状态" compact value={status} onChange={value => update('Status', value)} options={[{ value: 'all', label: '全部状态' }, ...Object.entries(kind === 'sources' ? sourceStatusLabels : subscriptionStatusLabels).map(([value, label]) => ({ value, label }))]} />
      <button className="button primary" disabled={controller.busy || !!controller.uncertain} onClick={() => openEditor({ kind })}>新建{kind === 'sources' ? '信号源' : '订阅规则'}</button></div>
    {kind === 'subscriptions' && <p className="ingestion-note">长期关注哪些信号、交给谁研判。{configuration.catalog.targets.length && configuration.catalog.authorities.length ? '研判入口已接通，启用订阅后持续接收所选范围的信号。' : '当前缺少处理入口和订阅授权，订阅暂不能保存或启用。'}</p>}
    {savedOutsideFilter && <p className="ingestion-note">已保存的配置不在当前筛选中。<button className="quiet ingestion-locate-result" onClick={() => setParams(current => { const next = new URLSearchParams(current); next.delete(filterPrefix + 'Search'); next.delete(filterPrefix + 'Status'); next.set(filterPrefix + 'Id', savedRecord.id); return next; }, { replace: true })}>清除筛选并查看</button></p>}
    <div className={`ingestion-workspace${selected ? ' ingestion-show-detail' : ''}`}><section className="ingestion-list" aria-label={kind === 'sources' ? '信号源列表' : '订阅规则列表'}>
      <div className="ingestion-list-caption">{kind === 'sources' ? '信号源' : '订阅规则'}<span>{filtered.length} 项</span></div>
      {filtered.map(record => <button className={`ingestion-list-item${selected?.id === record.id ? ' is-selected' : ''}`} key={record.id} aria-pressed={selected?.id === record.id}
          onClick={event => { listTrigger.current = event.currentTarget; update('Id', record.id); narrow.reveal(event, record.id); }}><strong>{recordTitle(record)}</strong><span>{statusLabel(record)}<small>修订 {record.revision}</small></span><RecordSummary record={record} configuration={configuration} /></button>)}
    </section><section className="ingestion-detail" ref={narrow.detail} tabIndex={-1} aria-label="配置详情">{narrow.back ? <div onClick={returnToList}>{narrow.back}</div> : selected && <button className="quiet narrow-detail-back" onClick={returnToList}>‹ 返回列表</button>}
      {selected ? <ConfigurationDetails key={selected.id} kind={kind} record={selected} configuration={configuration} controller={controller} edit={() => openEditor({ kind, record: selected })} /> : <div className="ingestion-detail-placeholder"><p>选择一项，查看配置与修订记录</p><small>来源负责接收边界，订阅负责内部关注关系。</small></div>}
    </section></div>
  </>;
}
export function SignalConfigurationPanel({ panorama }: { panorama?: string }) {
  const controller = useConfiguration(), [params, setParams] = useSearchParams();
  const kind: ConfigurationKind = params.get('tab') === 'subscriptions' ? 'subscriptions' : 'sources';
  const [editor, setEditor] = useState<EditorSelection>();
  const editorTrigger = useRef<HTMLElement | null>(null);
  const openEditor = (selection: EditorSelection) => { editorTrigger.current = document.activeElement as HTMLElement; controller.clearMessage(); setEditor(selection); };
  useEffect(() => { if (controller.result?.record) setEditor(undefined); }, [controller.result]);
  useEffect(() => { document.body.classList.add('signal-configuration-theme'); return () => document.body.classList.remove('signal-configuration-theme'); }, []);
  const selectRecord = (record: ConfigurationRecord) => setParams(current => { const next = new URLSearchParams(current); const target = isSource(record) ? 'source' : 'subscription'; next.set('tab', target === 'source' ? 'sources' : 'subscriptions'); next.set(target + 'Id', record.id); return next; }, { replace: true });
  useEffect(() => { if (controller.result?.record) selectRecord(controller.result.record); }, [controller.result]);
  return <>
    <p className="ingestion-intro">{panorama ? <a href={panorama}>查看执行全景 ↗</a> : <Link to="/panorama">查看执行全景 ↗</Link>}</p>
    <Tabs.Root value={kind} onValueChange={value => setParams(current => { const next = new URLSearchParams(current); next.set('tab', value); return next; })}>
      <Tabs.List className="ingestion-tabs" aria-label="信号接入配置"><Tabs.Trigger value="sources">信号源</Tabs.Trigger><Tabs.Trigger value="subscriptions">订阅规则</Tabs.Trigger></Tabs.List>
      {controller.error ? <section className="panel ingestion-load-error"><p role="alert">{controller.error}</p><button className="button" onClick={controller.reload}>重新读取</button></section>
        : !controller.configuration ? <p role="status" className="ingestion-loading">正在读取信号接入配置…</p> : <>{(['sources', 'subscriptions'] as const).map(tab => <Tabs.Content key={tab} value={tab}><ConfigurationWorkspace kind={tab} controller={controller} openEditor={openEditor} /></Tabs.Content>)}</>}
    </Tabs.Root>
    {!editor && <Recovery controller={controller} />}
    {editor && controller.configuration && <ConfigurationEditor selection={editor} configuration={controller.configuration} controller={controller} close={() => setEditor(undefined)} restoreFocus={() => restoreEditorFocus(editorTrigger.current)} />}
  </>;
}
