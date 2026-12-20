import { randomUUID } from 'node:crypto';
import type { WorkItem } from '../../../brush-domain/workitem/entity/WorkItem';
import type { WorkItemRepository } from './WorkItemRepository';

type Admission = Pick<WorkItem, 'inputId' | 'title' | 'criteria'> & {
  status: 'planning' | 'waiting';
};

export function admitWork(repository: WorkItemRepository, input: Admission, createdAt = Date.now()) {
  const id = randomUUID();
  repository.insert({ ...input, id, createdAt });
  return id;
}
