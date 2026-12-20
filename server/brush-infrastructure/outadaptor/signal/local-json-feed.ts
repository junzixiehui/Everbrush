import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { JsonValue } from '../../../../shared/signals';
import type { SignalIntegration } from '../../../brush-engine/signal/ingress/contracts';
import { assertSignal, digest, record } from '../../../brush-engine/signal/ingress/validation';
import { builtinIntegrations } from './builtin';

const MAX_FEED_BYTES = 1024 * 1024;
const PAGE_SIZE = 50;
export function localJsonFeedIntegration(directory: string): SignalIntegration {
  const adapter = builtinIntegrations()[1].adapter;
  const filename = (id: string) => {
    assertSignal(/^[a-f0-9-]{36}$/.test(id), 'INVALID_SOURCE_ID', '本机采集来源必须有有效 UUID。');
    const file = resolve(directory, id + '.json');
    assertSignal(realpathSync(file).startsWith(realpathSync(directory) + sep), 'FEED_PATH_ESCAPE', '采集文件不能指向受控目录以外。');
    return file;
  };
  return {
    descriptor: instanceId => ({ id: 'local-json-feed-v1', label: '本机 JSON 事件采集', sourceType: 'local_json_feed',
      connectorRef: 'builtin:local-json-feed@1', adapterRef: adapter.manifest.id, receiveModes: ['poll'],
      systemKey: 'local-json-feed', namespaceKey: instanceId, resourceType: 'entry', resourceIds: ['webhook-entry'], eventTypes: ['webhook.event'],
      ingestionReady: true, activationIssue: '尚未准备受控目录中的来源 JSON 文件，或文件不可读。' }),
    adapter,
    connector: {
      manifest: { id: 'builtin:local-json-feed@1', implementationVersion: '1.0.0', hostContractVersion: 1 }, mode: 'poll',
      ready: source => { try { return existsSync(directory) && statSync(filename(source.id)).size <= MAX_FEED_BYTES; } catch { return false; } },
      authenticate: (_raw, _source, context) => { assertSignal(context.actor, 'LOCAL_IDENTITY_REQUIRED', '本机采集必须由可信宿主运行。'); },
      readPage: (source, cursor: JsonValue) => {
        const path = filename(source.id);
        assertSignal(statSync(path).size <= MAX_FEED_BYTES, 'FEED_TOO_LARGE', '本机事件文件不能超过 1MiB。');
        const items: unknown = JSON.parse(readFileSync(path, 'utf8'));
        assertSignal(Array.isArray(items) && items.length <= 10000, 'INVALID_FEED', '事件文件必须是最多 10000 项的 JSON 数组。');
        const checkpoint = cursor === null ? { offset: 0, prefixHash: digest([]) } : record(cursor);
        assertSignal(Number.isSafeInteger(checkpoint.offset) && Number(checkpoint.offset) >= 0 && Number(checkpoint.offset) <= items.length,
          'CURSOR_CONFLICT', '采集文件已截短或游标无效，停止自动推进。');
        const offset = Number(checkpoint.offset);
        assertSignal(digest(items.slice(0, offset)) === checkpoint.prefixHash, 'FEED_REWRITTEN', '已采集的事件被修改，请保留原件并以新事件追加。');
        const page = items.slice(offset, offset + PAGE_SIZE);
        const nextOffset = offset + page.length;
        return { items: page, nextCursor: { offset: nextOffset, prefixHash: digest(items.slice(0, nextOffset)) }, exhausted: nextOffset === items.length };
      },
    },
  };
}
