import type { WorkItem, WorkStatus } from '../../../brush-domain/workitem/entity/WorkItem';

export interface WorkItemRepository {
  insert(item: WorkItem): void;
  advance(id: string, status: Exclude<WorkStatus, 'planning'>, acceptedAt?: number): void;
  recordAcceptance(id: string, acceptedAt: number): void;
}
