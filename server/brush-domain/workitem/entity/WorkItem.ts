export type WorkStatus = 'planning' | 'waiting' | 'running' | 'awaiting_acceptance' | 'completed';

export interface WorkItem {
  readonly id: string;
  readonly inputId: string;
  readonly title: string;
  readonly criteria: readonly string[];
  readonly status: WorkStatus;
  readonly createdAt: number;
}
