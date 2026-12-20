export const inboxSource = 'inbox-todo';

// Provider IDs isolate identical item IDs across accounts. A retry keeps the first receipt.
export function todoSignal(provider, item, batchId) {
  if (typeof provider !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(provider)
    || typeof item?.id !== 'string' || !item.id.trim() || item.id.length > 180
    || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 1000
    || typeof batchId !== 'string' || !batchId.trim() || batchId.length > 256) {
    throw Error('待办来源、编号、标题或批次无效');
  }
  const content = JSON.stringify({ title: item.title, status: String(item.status ?? '').slice(0,100),
    content: String(item.content ?? '').slice(0,4000), nextStep: String(item.nextStep ?? '').slice(0,1000) });
  if (content.length > 32000) throw Error('待办正文超过信号长度上限');
  return {
    sourceId: inboxSource, externalSourceId: provider, schemaVersion: 1, triggerType: 'custom',
    messageId: provider + ':' + item.id, taskId: batchId, sender: provider, links: [],
    content,
  };
}

export async function collectTodos({provider, readPage, deliver, batchId, selectedId}) {
  const seen = new Set();
  const items = new Map();
  let cursor;
  do {
    const page = await readPage(cursor);
    if (!Array.isArray(page?.items) || typeof page.hasMore !== 'boolean') throw Error('待办列表响应无效');
    for (const item of page.items) items.set(item.id, todoSignal(provider, item, batchId));
    cursor = page.hasMore ? page.nextCursor : undefined;
    if (page.hasMore && (typeof cursor !== 'string' || !cursor.trim() || seen.has(cursor))) {
      throw Error('待办分页游标无效');
    }
    seen.add(cursor);
  } while (cursor);
  if (selectedId && !items.has(selectedId)) throw Error('未找到指定的活跃待办');
  const receipts = [];
  for (const [id, signal] of items) {
    if (selectedId && selectedId !== id) continue;
    const receipt = await deliver(signal, id);
    if (!receipt?.signalId || typeof receipt.signalId !== 'string' || typeof receipt.duplicate !== 'boolean') {
      throw Error('待办回执无效');
    }
    receipts.push({itemKey: id, signalId: receipt.signalId, duplicate: receipt.duplicate});
  }
  return receipts;
}
