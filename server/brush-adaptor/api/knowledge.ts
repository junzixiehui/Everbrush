import type { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import { discoverSkillMapInstallations } from '../../brush-application/usecase/skill/skill-map-discovery';
import { readLocalSkillDocument } from '../../brush-engine/common/skill/index';
import { collectSkillKnowledge, readKnowledgeReferences } from '../../brush-application/usecase/knowledge/collect';
import { createKnowledgeCard, createKnowledgeDirectory, KnowledgeCardError, parseKnowledgeDraft, parseKnowledgeKind,
  readKnowledgeCards, readKnowledgeDocument, reviewKnowledgeCard } from '../../brush-application/usecase/knowledge/cards';

export function registerKnowledgeCards(app: Hono, database: DatabaseSync, root: string, skillDirectories: () => string[]) {
  app.get('/api/studio/knowledge-cards', context => context.json(readKnowledgeCards(database)));
  app.get('/api/studio/knowledge-cards/document', context => {
    try {
      return context.json(readKnowledgeDocument(database, root, context.req.query('directory'), parseKnowledgeKind(context.req.query('kind'))));
    } catch (error) {
      if (error instanceof KnowledgeCardError) return context.json({ message: error.message }, error.status);
      return context.json({ message: '无法读取知识文档，请重试。' }, 503);
    }
  });
  app.get('/api/studio/knowledge-cards/sources', async context => {
    const path = context.req.query('path');
    try {
      const { skills } = await discoverSkillMapInstallations(skillDirectories());
      if (path === undefined) return context.json(skills.map(({ name, path }) => ({ name, path })));
      const skill = skills.find(item => item.path === path);
      if (!skill) return context.json({ message: '未找到该本地技能。' }, 404);
      const document = await readLocalSkillDocument(skill);
      return context.json({ name: skill.name, description: skill.description, content: document.content, path: skill.path });
    } catch {
      return context.json({ message: '读取技能来源失败，请重试。' }, 503);
    }
  });
  app.post('/api/commands/knowledge-cards/collect-skill', async context => {
    const input = await context.req.json().catch(() => null);
    if (typeof input?.path !== 'string' || input.path.length > 4096) return context.json({ message: '请选择本地技能。' }, 400);
    try {
      const { skills } = await discoverSkillMapInstallations(skillDirectories());
      const skill = skills.find(item => item.path === input.path);
      if (!skill) return context.json({ message: '未找到该本地技能，请重新选择。' }, 404);
      return context.json(await collectSkillKnowledge(database, root, skill));
    } catch {
      return context.json({ message: '自动收集失败，可以重新尝试。' }, 503);
    }
  });
  app.get('/api/studio/knowledge-cards/usage', async context => {
    try {
      const directory = context.req.query('directory');
      if (!directory || !database.prepare("SELECT id FROM cfg_knowledge_directory WHERE id=?").get(directory)) {
        return context.json({ message: '目标目录不存在。' }, 404);
      }
      return context.json(await readKnowledgeReferences(database, root, skillDirectories(), directory, parseKnowledgeKind(context.req.query('kind'))));
    } catch (error) {
      if (error instanceof KnowledgeCardError) return context.json({ message: error.message }, error.status);
      return context.json({ message: '检查引用失败，请重试。' }, 503);
    }
  });
  app.post('/api/commands/knowledge-cards/directory', async context => {
    try {
      const payload = await context.req.json().catch(() => null);
      return context.json(createKnowledgeDirectory(database, payload?.name), 201);
    } catch (error) {
      if (error instanceof KnowledgeCardError) return context.json({ message: error.message }, error.status);
      return context.json({ message: '创建目录失败，请重试。' }, 503);
    }
  });
  app.post('/api/commands/knowledge-cards', async context => {
    try {
      const payload = await context.req.json().catch(() => null);
      return context.json(createKnowledgeCard(database, root, payload?.requestId,
        parseKnowledgeDraft(payload, payload?.directoryId === undefined ? 'manual' : 'direct'), payload?.directoryId));
    } catch (error) {
      if (error instanceof KnowledgeCardError) return context.json({ message: error.message }, error.status);
      return context.json({ message: '卡片写入未完成，请重试。' }, 503);
    }
  });
  app.post('/api/commands/knowledge-cards/:id/close', context => {
    const id = context.req.param('id');
    if (!database.prepare(`SELECT id FROM (SELECT id,directory_id,kind,title,body,applicability,source,status,created_at,reviewed_at,reference,closed_at FROM cfg_knowledge_asset WHERE channel='card') WHERE id=?`).get(id))
      return context.json({ message: '卡片不存在。' }, 404);
    database.prepare("UPDATE cfg_knowledge_asset SET closed_at=datetime('now') WHERE id=? AND closed_at IS NULL").run(id);
    return context.json({ id });
  });
  app.post('/api/commands/knowledge-cards/:id/review', async context => {
    try {
      const payload = await context.req.json().catch(() => null);
      return context.json(reviewKnowledgeCard(database, root, context.req.param('id'), parseKnowledgeDraft(payload),
        payload?.decision, payload?.directoryId));
    } catch (error) {
      if (error instanceof KnowledgeCardError) return context.json({ message: error.message }, error.status);
      return context.json({ message: '归档未完成，请重试。' }, 503);
    }
  });
}
