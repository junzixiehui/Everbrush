import { storagePaths } from '../../../brush-infrastructure/persistence/paths.js';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { knowledgeDocuments, type KnowledgeCard, type KnowledgeCatalog, type KnowledgeDirectory, type KnowledgeDraft, type KnowledgeKind } from '../../../../shared/knowledge-cards';

export class KnowledgeCardError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409) { super(message); }
}

export function parseKnowledgeKind(value: unknown): KnowledgeKind {
  if (typeof value !== 'string' || !Object.hasOwn(knowledgeDocuments, value)) throw new KnowledgeCardError('请选择知识类型。', 400);
  return value as KnowledgeKind;
}

export function parseKnowledgeDraft(input: unknown, mode: 'manual' | 'direct' | 'review' = 'review'): KnowledgeDraft {
  const fields = input as Partial<KnowledgeDraft> | null;
  let title = typeof fields?.title === 'string' ? fields.title.trim() : '';
  const body = typeof fields?.body === 'string' ? fields.body.trim() : '';
  const source = typeof fields?.source === 'string' ? fields.source.trim() : '';
  const applicability = typeof fields?.applicability === 'string' ? fields.applicability.trim() : '';
  const reference = typeof fields?.reference === 'string' ? fields.reference.trim() : '';
  if (title.length > 120 || /[\r\n]/u.test(title) || body.length > 24_000 || reference.length > 4096
    || source.length > 4096 || applicability.length > 2000) throw new KnowledgeCardError('请检查字段长度。', 400);
  if (mode === 'manual' && (!title || !source || !reference)) throw new KnowledgeCardError('请填写标题、来源和参考。', 400);
  if (![title, body, applicability, source, reference].some(Boolean)) throw new KnowledgeCardError('请至少填写一项内容。', 400);
  if (!title) title = (body || reference || source || applicability).split(/\r?\n/u)[0].replace(/^#+\s*/u, '').slice(0, 80).trim() || '知识记录';
  return { kind: parseKnowledgeKind(fields?.kind), title, body, applicability, source, reference };
}

export function readKnowledgeCards(database: DatabaseSync): KnowledgeCatalog {
  const directories = database.prepare("SELECT id,name FROM cfg_knowledge_directory ORDER BY rowid").all() as KnowledgeDirectory[];
  const cards = database.prepare(`SELECT id,directory_id AS directoryId,kind,title,body,applicability,source,reference,status
    FROM (SELECT id,directory_id,kind,title,body,applicability,source,status,created_at,reviewed_at,reference,closed_at FROM cfg_knowledge_asset WHERE channel='card') WHERE status<>'accepted' AND closed_at IS NULL ORDER BY created_at DESC, id`).all() as KnowledgeCard[];
  return { directories, cards };
}

export function createKnowledgeDirectory(database: DatabaseSync, input: unknown) {
  const name = typeof input === 'string' ? input.trim().normalize('NFC') : '';
  if (!/^[\p{L}\p{N}][\p{L}\p{N} _-]{0,39}$/u.test(name)) {
    throw new KnowledgeCardError('目录名限 40 字，支持文字、数字、空格、短横线和下划线。', 400);
  }
  if (database.prepare("SELECT 1 FROM cfg_knowledge_directory WHERE name=?").get(name)) throw new KnowledgeCardError('已有同名目录。', 409);
  const id = randomUUID();
  database.prepare("INSERT INTO cfg_knowledge_directory(id,name) VALUES (?,?)").run(id, name);
  return { id, name };
}

function findDirectory(database: DatabaseSync, id: unknown) {
  const directory = typeof id === 'string'
    ? database.prepare("SELECT id,name FROM cfg_knowledge_directory WHERE id=?").get(id) as KnowledgeDirectory | undefined
    : undefined;
  if (!directory) throw new KnowledgeCardError('目标目录不存在。', 404);
  return directory;
}

function matchesDraft(row: Record<string, unknown>, draft: KnowledgeDraft) {
  return row.kind === draft.kind && row.title === draft.title && row.body === draft.body
    && row.applicability === draft.applicability && row.source === draft.source && row.reference === draft.reference;
}

function renderKnowledgeDocument(directory: KnowledgeDirectory, kind: KnowledgeKind, cards: KnowledgeCard[]) {
  const content = cards.map(card => {
    const title = card.title.replace(/[\\`*_\[\]<>]/gu, '\\$&');
    const details = [card.applicability && '适用对象：' + card.applicability, card.source && '来源：' + card.source,
      card.reference && '参考：' + card.reference].filter(Boolean);
    return '## ' + title + '\n\n<!-- knowledge-card:' + card.id + ' -->\n\n' + card.body
      + (details.length ? '\n\n' + details.join('\n\n') : '');
  });
  return ['# ' + directory.name + knowledgeDocuments[kind].label, ...content].join('\n\n') + '\n';
}

export function readKnowledgeDocument(database: DatabaseSync, root: string, id: unknown, kind: KnowledgeKind) {
  const directory = findDirectory(database, id);
  const cards = database.prepare(`SELECT id,title,body,applicability,source,reference FROM (SELECT id,directory_id,kind,title,body,applicability,source,status,created_at,reviewed_at,reference,closed_at FROM cfg_knowledge_asset WHERE channel='card')
    WHERE directory_id=? AND kind=? AND status IN ('publishing','accepted') ORDER BY created_at,id`).all(directory.id, kind) as KnowledgeCard[];
  const path = join(storagePaths(root).knowledge, directory.id, knowledgeDocuments[kind].file);
  const expected = renderKnowledgeDocument(directory, kind, cards);
  let stored: string | undefined;
  try { stored = readFileSync(path, 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (stored !== expected) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = path + '.' + randomUUID();
    try { writeFileSync(temporary, expected, { mode: 0o600, flag: 'wx' }); renameSync(temporary, path); }
    finally { rmSync(temporary, { force: true }); }
  }
  const content = readFileSync(path, 'utf8');
  if (content !== expected) throw new Error('Markdown 回读不一致。');
  database.prepare("UPDATE cfg_knowledge_asset SET status='accepted' WHERE directory_id=? AND kind=? AND status='publishing'").run(directory.id, kind);
  return { content, path, count: cards.length };
}

export function createKnowledgeCard(database: DatabaseSync, root: string, requestId: unknown, draft: KnowledgeDraft, directoryId?: unknown) {
  if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/iu.test(requestId)) throw new KnowledgeCardError('提交标识无效。', 400);
  const directory = directoryId === undefined ? undefined : findDirectory(database, directoryId);
  const now = Date.now();
  database.prepare(`INSERT INTO cfg_knowledge_asset (id,directory_id,kind,title,body,applicability,source,reference,status,created_at,reviewed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
    .run(requestId, directory?.id ?? null, draft.kind, draft.title, draft.body, draft.applicability, draft.source, draft.reference,
      directory ? 'publishing' : 'pending', now, directory ? now : null);
  const card = database.prepare(`SELECT directory_id,kind,title,body,applicability,source,reference FROM (SELECT id,directory_id,kind,title,body,applicability,source,status,created_at,reviewed_at,reference,closed_at FROM cfg_knowledge_asset WHERE channel='card') WHERE id=?`).get(requestId)!;
  if ((directory?.id ?? null) !== card.directory_id || !matchesDraft(card, draft)) throw new KnowledgeCardError('提交内容或目标已变化。', 409);
  if (directory) return readKnowledgeDocument(database, root, directory.id, draft.kind);
  return { id: requestId };
}

export function reviewKnowledgeCard(database: DatabaseSync, root: string, id: string, draft: KnowledgeDraft, decision: unknown, directoryId: unknown) {
  if (decision !== 'accepted' && decision !== 'returned' && decision !== 'rejected') throw new KnowledgeCardError('请选择审核结果。', 400);
  const card = database.prepare(`SELECT directory_id,kind,title,body,applicability,source,reference,status FROM (SELECT id,directory_id,kind,title,body,applicability,source,status,created_at,reviewed_at,reference,closed_at FROM cfg_knowledge_asset WHERE channel='card') WHERE id=?`).get(id);
  if (!card) throw new KnowledgeCardError('找不到该卡片。', 404);
  const directory = decision === 'accepted' ? findDirectory(database, directoryId) : undefined;
  if (card.status === 'accepted' || card.status === 'publishing') {
    if (!directory || card.directory_id !== directory.id || !matchesDraft(card, draft)) throw new KnowledgeCardError('该卡片的归档决定已记录。', 409);
    return readKnowledgeDocument(database, root, directory.id, draft.kind);
  }
  database.prepare(`UPDATE cfg_knowledge_asset SET directory_id=?,kind=?,title=?,body=?,applicability=?,source=?,reference=?,status=?,reviewed_at=?
    WHERE id=?`).run(directory?.id ?? null, draft.kind, draft.title, draft.body, draft.applicability, draft.source, draft.reference,
      directory ? 'publishing' : decision, Date.now(), id);
  if (directory) return readKnowledgeDocument(database, root, directory.id, draft.kind);
  return { id };
}
