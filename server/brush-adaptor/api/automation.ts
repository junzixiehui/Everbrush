import type { Hono } from 'hono';
import type { DatabaseSync } from 'node:sqlite';
import { deleteTask, listTaskRuns, listTasks, pauseTask, saveTask, ScheduledTaskError } from '../../brush-engine/execution/automation/scheduled-tasks';
import { ProjectDirectoryError } from '../../brush-infrastructure/outadaptor/context/project-directory.js';

export function registerScheduledTasksApi(app: Hono, database: DatabaseSync) {
  app.get('/api/scheduled-tasks', context => context.json(listTasks(database)));
  app.get('/api/scheduled-tasks/:id/runs', context => {
    const id = context.req.param('id');
    if (!/^[a-f0-9-]{36}$/.test(id)) return context.json({ message: '任务标识无效。' }, 400);
    const runs = listTaskRuns(database, id);
    return runs ? context.json({ runs }) : context.json({ message: '找不到自动化任务。' }, 404);
  });
  for (const action of ['create', 'update'] as const) {
    app.post('/api/commands/scheduled-task-' + action, async context => {
      try {
        const input = await context.req.json().catch(() => null);
        const result = saveTask(database, input ?? {}, action === 'update');
        return context.json(result, action === 'create' ? 201 : 200);
      } catch (error) {
        if (error instanceof ScheduledTaskError || error instanceof ProjectDirectoryError) {
          return context.json({ message: error.message }, 400);
        }
        throw error;
      }
    });
  }
  for (const [action, command] of [['pause', pauseTask], ['delete', deleteTask]] as const) {
    app.post('/api/commands/scheduled-task-' + action, async context => {
    const input = await context.req.json().catch(() => null);
    if (typeof input?.id !== 'string' || !/^[a-f0-9-]{36}$/.test(input.id)) {
      return context.json({ message: '任务标识无效。' }, 400);
    }
      const changed = command(database, input.id);
      if (action === 'delete') return context.json({ deleted: true });
      return changed ? context.json({ paused: true }) : context.json({ message: '找不到定时任务。' }, 404);
    });
  }
}
