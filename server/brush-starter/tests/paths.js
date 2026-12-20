import { mkdirSync } from 'node:fs';
import { storagePaths } from '../../brush-infrastructure/persistence/paths.js';

const paths = storagePaths();
export const testRoot = paths.testing;
export const sourceDatabase = process.env.EVERBRUSH_TEST_SOURCE || paths.database;
mkdirSync(testRoot, { recursive: true, mode: 0o700 });
