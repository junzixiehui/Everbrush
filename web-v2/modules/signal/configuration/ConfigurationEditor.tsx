import * as Dialog from '@radix-ui/react-dialog';
import type { ConfigurationKind, ConfigurationRecord, SignalConfiguration, StandingSubscription } from '../../../../shared/signal-configuration';
import type { ConfigurationController } from './useConfiguration';
import { isSource } from './presentation';
import { readSourceForm, SourceForm } from './SourceForm';
import { readSubscriptionForm, SubscriptionForm } from './SubscriptionForm';

export interface EditorSelection { kind: ConfigurationKind; record?: ConfigurationRecord }
export function ConfigurationEditor({ selection, configuration, controller, close, restoreFocus }: {
  selection: EditorSelection; configuration: SignalConfiguration; controller: ConfigurationController; close: () => void; restoreFocus: () => void;
}) {
  const { record, kind } = selection, locked = controller.busy || !!controller.uncertain;
  const source = record && isSource(record) ? record : undefined;
  const subscription = record && !isSource(record) ? record as StandingSubscription : undefined;
  const blocked = kind === 'subscriptions' && (!configuration.catalog.targets.length || !configuration.catalog.authorities.length);
  return <Dialog.Root open onOpenChange={open => { if (!open && !locked) close(); }}>
    <Dialog.Portal><Dialog.Overlay className="evidence-overlay" /><Dialog.Content className="command-dialog ingestion-dialog" aria-describedby="ingestion-form-description"
      onCloseAutoFocus={event => { event.preventDefault(); restoreFocus(); }}
      onEscapeKeyDown={event => { if (locked) event.preventDefault(); }} onPointerDownOutside={event => { if (locked) event.preventDefault(); }}>
      <div className="ingestion-dialog-header"><div><Dialog.Title>{record ? '编辑' : '新建'}{kind === 'sources' ? '信号源' : '订阅规则'}</Dialog.Title>
        <Dialog.Description id="ingestion-form-description">{record ? `基于修订 ${record.revision} 编辑，保存后保留历史。` : '填写配置后保存为草稿。'}</Dialog.Description></div>
        <button type="button" className="quiet" disabled={locked} onClick={close}>取消</button></div>
      <form onSubmit={async event => {
        event.preventDefault();
        if (locked || blocked) return;
        const input = kind === 'sources' ? readSourceForm(event.currentTarget, configuration.catalog, source) : readSubscriptionForm(event.currentTarget);
        const saved = await controller.submit({ operationKey: crypto.randomUUID(), kind, action: record ? 'update' : 'create', id: record?.id, expectedRevision: record?.revision, input });
        if (saved) close();
      }}>
        <div className="ingestion-form-body"><fieldset disabled={locked} className="ingestion-form-fields">{kind === 'sources' ? <SourceForm catalog={configuration.catalog} source={source} /> : <SubscriptionForm configuration={configuration} subscription={subscription} />}</fieldset></div>
        <div className="ingestion-dialog-footer"><div role="status" className="ingestion-message">{controller.message}</div>
          {controller.uncertain && <div className="ingestion-recovery"><p>保存结果待核对，先不要创建新操作。</p><code>{controller.uncertain.operationKey}</code>
            <button type="button" className="quiet" disabled={controller.busy} onClick={() => void controller.recover(false)}>核对本次结果</button>
            <button type="button" className="quiet" disabled={controller.busy} onClick={() => void controller.recover(true)}>用原操作重试</button></div>}
          <button className="button primary" type="submit" disabled={locked || blocked}>{controller.busy ? '正在保存…' : '保存草稿'}</button></div>
      </form>
    </Dialog.Content></Dialog.Portal>
  </Dialog.Root>;
}
