import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import type { DatabaseSync } from 'node:sqlite';
import { hashText } from '../../../brush-infrastructure/observability/events.js';
import { translateWithHyMt3, translationModelRevision } from '../../../brush-infrastructure/outadaptor/translation/hy-mt3';
import { hasEnglishSkillDescription, readSkillFrontMatter } from '../../../../shared/skill-frontmatter';

const parser = unified().use(remarkParse).use(remarkGfm);
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
const frontMatter = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/u;
const literals = /\\[^\r\n]|&(?:#[\da-fx]+|[a-z]+);|(?:https?:\/\/|mailto:)[^\s<>]+|<[^>\r\n]+>|(?:[\w.@~-]+\/)+(?:[\w.@~+-]+)?|--[\w-]+|[\w-]+\.[a-z\d]+\b|\b(?:[\w]+[-_])+[\w-]+\b|\b[A-Z][A-Z_\d]+\b|\r?\n/gu;
const englishWord = /[A-Za-z]{2,}/u;
const maxBytes = 48 * 1024;
const cacheLimit = 128;
const translationRules = 'paragraphs-and-description-v2';

type Segment = { start: number; end: number; source: string };
type TextNode = { type: string; position?: { start: { offset?: number }; end: { offset?: number } }; children?: TextNode[] };
type Progress = (content: string) => void;
type Pending = { task: Promise<{ content: string }>; listeners: Set<Progress> };
const running = new WeakMap<DatabaseSync, Map<string, Pending>>();

function collectSegments(text: string, offset: number, segments: Segment[], protectedText = literals) {
  let cursor = 0;
  const add = (end: number) => {
    const span = text.slice(cursor, end);
    const emit = (first: number, last: number) => {
      const raw = span.slice(first, last);
      const source = raw.trim();
      if (!englishWord.test(source)) return;
      const start = offset + cursor + first + raw.indexOf(source);
      segments.push({ start, end: start + source.length, source });
    };
    let first = 0;
    for (const { index } of sentences.segment(span)) {
      if (index - first < 360) continue;
      emit(first, index);
      first = index;
    }
    emit(first, span.length);
  };
  for (const match of text.matchAll(protectedText)) {
    add(match.index);
    cursor = match.index + match[0].length;
  }
  add(text.length);
}

function markdownSegments(content: string) {
  const prefix = content.match(frontMatter)?.[0].length ?? 0;
  const markdown = content.slice(prefix);
  const segments: Segment[] = [];
  function visit(node: TextNode) {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (node.type === 'text' && start !== undefined && end !== undefined) {
      collectSegments(markdown.slice(start, end), prefix + start, segments);
    }
    node.children?.forEach(visit);
  }
  visit(parser.parse(markdown));
  return segments;
}


function renderTranslation(content: string, markdown: boolean, segments: Segment[], output: string[]) {
  let cursor = 0;
  const translated = output.map((part, index) => {
    const { start, end } = segments[index];
    const original = content.slice(cursor, start);
    cursor = end;
    const text = part.trim().replace(/[\r\n]+/gu, ' ');
    return original + (markdown ? text.replace(/[\\`*_\[\]<>|~]/gu, '\\$&') : text);
  }).join('');
  return output.length === segments.length ? translated + content.slice(cursor) : translated;
}

async function generateTranslation(root: string, content: string, markdown: boolean, progress: Progress) {
  const startedAt = performance.now();
  const segments = markdown ? markdownSegments(content) : [];
  if (!markdown) collectSegments(content, 0, segments);
  const metadata = markdown && hasEnglishSkillDescription(content) ? readSkillFrontMatter(content) : undefined;
  const description = metadata?.description;
  const descriptionSegments: Segment[] = [];
  if (description) collectSegments(description.text, 0, descriptionSegments,
    new RegExp('"[^"\\r\\n]+"|(?<!\\w)/[a-zA-Z][\\w-]*\\b|' + literals.source, 'gu'));
  const sourceSegments = [...descriptionSegments, ...segments];
  if (!sourceSegments.length) throw new Error('未找到可翻译的英文正文。');
  function render(output: string[]) {
    const bodyOutput = output.slice(descriptionSegments.length);
    const body = renderTranslation(content, markdown, segments, bodyOutput);
    if (!description || !metadata || !descriptionSegments.length) return body;
    const translated = renderTranslation(description.text, false, descriptionSegments, output.slice(0, descriptionSegments.length));
    const front = body.length < metadata.length ? content.slice(0, metadata.length) : body;
    const trailing = content.slice(description.start, description.end).match(/\s*$/u)?.[0] ?? '';
    return front.slice(0, description.start) + JSON.stringify(translated) + trailing + front.slice(description.end);
  }
  const parseMs = Math.round(performance.now() - startedAt);
  const { output, ...metrics } = await translateWithHyMt3(root, sourceSegments.map(segment => segment.source), prefix => {
    if (prefix.length >= descriptionSegments.length) progress(render(prefix));
  });
  if (!output.some(text => /\p{Script=Han}/u.test(text))) throw new Error('未收到中文译文。');
  const translated = render(output);
  console.info(JSON.stringify({ event: 'skill.translation', cache: 'miss', parseMs, segments: sourceSegments.length,
    totalMs: Math.round(performance.now() - startedAt), ...metrics }));
  return { content: translated };
}

export async function translateSkillDocument(database: DatabaseSync, root: string, content: string, markdown: boolean, progress?: Progress) {
  if (Buffer.byteLength(content) > maxBytes) throw new Error('文档超过翻译大小限制。');
  const key = hashText(JSON.stringify([translationModelRevision, translationRules, markdown, content]));
  const cached = database.prepare("SELECT content FROM sys_translation_cache WHERE cache_key=?").get(key);
  if (cached) {
    database.prepare("UPDATE sys_translation_cache SET accessed_at=? WHERE cache_key=?").run(Date.now(), key);
    console.info(JSON.stringify({ event: 'skill.translation', cache: 'hit' }));
    return { content: String(cached.content) };
  }
  const pending = running.get(database) ?? new Map<string, Pending>();
  running.set(database, pending);
  let entry = pending.get(key);
  if (!entry) {
    const listeners = new Set<Progress>();
    const task = generateTranslation(root, content, markdown, partial => listeners.forEach(listener => listener(partial)))
      .then(result => {
        database.prepare("INSERT OR REPLACE INTO sys_translation_cache VALUES (?,?,?)").run(key, result.content, Date.now());
        database.prepare(`DELETE FROM sys_translation_cache WHERE cache_key IN
          (SELECT cache_key FROM sys_translation_cache ORDER BY accessed_at DESC, cache_key LIMIT -1 OFFSET ?)`).run(cacheLimit);
        return result;
      }).finally(() => pending.delete(key));
    entry = { task, listeners };
    pending.set(key, entry);
  }
  if (progress) entry.listeners.add(progress);
  try { return await entry.task; }
  finally { if (progress) entry.listeners.delete(progress); }
}
