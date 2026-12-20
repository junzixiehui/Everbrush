import type { DatabaseSync } from 'node:sqlite';
import { referenceSources, contextSources } from '../../../brush-infrastructure/outadaptor/context/sources';

export type Candidate = { id:string; title:string; url:string; updated:number };
interface SourceInfo {
  skill:string;
  label:string;
  scope:string;
}
export interface ResearchSource extends SourceInfo {
  research(db:DatabaseSync,query:string,model:string):Promise<{
    documents:(Candidate & {content:string;hash:string})[]; threadId:string;turnId:string;
  }>;
}
export type ContextSource = ResearchSource | SearchSource;
interface SearchSource extends SourceInfo {
  search(term:string, account:string):Promise<{hits:Candidate[]; truncated:boolean}>;
  fetch(item:Candidate):Promise<string>;
}

export function findSource(skill:unknown): ContextSource | undefined {
  if (typeof skill !== 'string' || !skill.trim()) return;
  const matches = contextSources.filter(source => source.skill === skill);
  if (matches.length > 1) throw Error('来源绑定不唯一，请检查连接配置。');
  return matches[0];
}

export const sourceOptions = contextSources.map(({skill,label,scope})=>({skill,label,scope}));

export interface ReferenceSource extends SourceInfo {
  beforeAssessment?:boolean;
  supports(reference:string):boolean;
  canResume?(reason:string,reference:string):Promise<boolean>;
  retrieve(reference:string):Promise<{title:string;content:string;hash:string;count:number}>;
}

export function referenceSource(reference:string) {
  const matches=referenceSources.filter(source=>source.supports(reference));
  if (matches.length!==1) throw Error('没有唯一可用的只读连接器，请核对材料链接与范围。');
  return matches[0];
}
