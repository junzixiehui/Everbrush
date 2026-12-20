import type { ContextSource, ReferenceSource } from '../../../brush-engine/common/connector/index';
import { publicResearch } from './public-research';

// This registry is the only mapping from public source keys to executable adapters.
export const contextSources: ContextSource[] = [publicResearch];
export const referenceSources: ReferenceSource[] = [];
