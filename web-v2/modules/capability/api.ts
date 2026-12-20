import { api } from '../../infrastructure/http';
import type { Studio } from './types';

export const readStudio = (signal: AbortSignal) => api<Studio>('/api/studio', { signal });
