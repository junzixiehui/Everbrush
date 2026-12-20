import { testRoot } from '../tests/paths.js';
import { existsSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';

export function retainTestDatabase(database, filename) {
  database.close();
  // A closed SQLite database must be self-contained before replacing the retained copy.
  if (existsSync(filename + '-wal') || existsSync(filename + '-journal')) {
    throw new Error('临时测试库仍存在 SQLite 日志，无法替换保留副本。');
  }
  renameSync(filename, resolve(testRoot + '/latest-test.sqlite'));
}
