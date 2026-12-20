import {DatabaseSync} from 'node:sqlite';
import {currentModel} from './upgrade.js';

// 两个进程同时将新库切换到 WAL 时，SQLite 可能跳过 busy_timeout。
function enableWal(database) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      database.exec('PRAGMA journal_mode=WAL');
      return;
    } catch (error) {
      if (error.errcode !== 5 || Date.now() >= deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

export function openDatabase(filename) {
  const database=new DatabaseSync(filename);
  try {
    database.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;');
    enableWal(database);
    database.exec('PRAGMA synchronous=FULL;');
    currentModel(database);
    return database;
  } catch(error) {
    database.close();
    throw error;
  }
}
