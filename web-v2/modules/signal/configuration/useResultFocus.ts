import { useLayoutEffect, type RefObject } from 'react';
import type { ConfigurationRecord } from '../../../../shared/signal-configuration';
import type { ConfigurationController } from './useConfiguration';

export function restoreEditorFocus(trigger: HTMLElement | null) {
  if (trigger?.isConnected && trigger.getClientRects().length) trigger.focus();
  else (document.querySelector<HTMLElement>('.ingestion-locate-result') ?? document.querySelector<HTMLElement>('.ingestion-search input'))?.focus();
}
export function useResultFocus(controller: ConfigurationController, selected: ConfigurationRecord | undefined, detail: RefObject<HTMLElement | null>, outsideFilter: boolean | undefined) {
  useLayoutEffect(() => {
    if (controller.busy || !controller.result?.record || document.activeElement !== document.body) return;
    if (outsideFilter) document.querySelector<HTMLElement>('.ingestion-locate-result')?.focus();
    else if (selected?.id === controller.result.record.id) detail.current?.querySelector<HTMLElement>('h2[tabindex="-1"]')?.focus();
  }, [controller.busy, controller.result, selected, detail, outsideFilter]);
}
