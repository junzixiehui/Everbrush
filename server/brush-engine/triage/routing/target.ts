import type { DatabaseSync } from 'node:sqlite';
import {executionProjects} from '../../../brush-infrastructure/outadaptor/repository/execution-projects';
import { readSource } from '../../../brush-infrastructure/outadaptor/repository/signal/repository';
import { digest } from '../../signal/ingress/validation';

export function executionTargets(database: DatabaseSync, request: { text?: string; sourceId?: string; targetKey?: string }, projectCatalog?: DatabaseSync) {
  const projects=executionProjects(database,projectCatalog);
  const hints = request.sourceId ? readSource(database, request.sourceId).projectHints : [];
  const named = projects.filter(project => {
    const message = request.text ?? '';
    return project.name && message.includes(project.name);
  });
  const hinted = projects.filter(project => hints.includes(project.id));
  const candidates = named.length ? named : hinted.length ? hinted : projects;
  const optionsFor = (entries: typeof projects) => entries.flatMap(project => {
    const repositories = project.resourceBindings.filter(binding => binding.resourceRef.kind === 'repository');
    return (repositories.length ? repositories.map(binding => binding.resourceRef.location) : [null]).map(repository => ({
      key: digest({ projectId: project.id, repository }), projectId: project.id, projectName: project.name, repository,
    }));
  });
  const options = optionsFor(projects);
  const candidatesWithRepository = optionsFor(candidates);
  const explicitRepositories = candidatesWithRepository.filter(option => option.repository && request.text?.includes(option.repository));
  const matches = explicitRepositories.length ? explicitRepositories : candidatesWithRepository;
  const selected = request.targetKey ? options.find(option => option.key === request.targetKey)
    : matches.length === 1 ? matches[0] : undefined;
  return { options, selected };
}
