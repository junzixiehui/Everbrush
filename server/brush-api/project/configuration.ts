export interface ProjectResource {
  resourceRef: { kind: 'directory' | 'repository'; location: string };
  purpose: string;
  scopeRef: { includes: string };
}
export interface ProjectConfiguration {
  id: string;
  name: string;
  purpose: string;
  scopeRef: { includes: string; excludes: string };
  ownerRef: { kind: 'user'; id: string };
  resourceBindings: ProjectResource[];
  status: 'draft';
  revision: number;
  createdAt: number;
  updatedAt: number;
}
