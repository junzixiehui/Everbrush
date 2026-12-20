import type { DatabaseSync } from 'node:sqlite';
import { knowledgeLocation } from '../../../brush-domain/employee/valueobject/KnowledgeLocation';
import { localDirectory, updateLocation } from '../../../brush-infrastructure/outadaptor/repository/knowledge';
export { knowledgeVersion, personalKnowledgeSettings, readKnowledgeLibrary } from '../../../brush-infrastructure/outadaptor/repository/knowledge';

export function savePersonalKnowledgeSettings(database: DatabaseSync, input: unknown) {
  const {provider,location}=knowledgeLocation(input);
  return updateLocation(database,provider,provider==='local'?localDirectory(location):location);
}
