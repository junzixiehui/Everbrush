import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { storagePaths } from '../persistence/paths.js';

const keys = join(homedir(), '.config', 'everbrush', 'keys');
function readKey(id) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid credential key reference');
  return readFileSync(join(keys, id));
}
export function storeCredential(database, name, value) {
  let id = database.prepare("SELECT key_id FROM sys_credential LIMIT 1").get()?.key_id;
  if (!id) {
    mkdirSync(keys, { recursive: true, mode: 0o700 });
    id = randomUUID();
    writeFileSync(join(keys, id), randomBytes(32), { mode: 0o600, flag: 'wx' });
  }
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', readKey(id), nonce);
  cipher.setAAD(Buffer.from(name));
  const data = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  database.prepare("INSERT INTO sys_credential(name,key_id,nonce,encrypted_value,auth_tag,updated_at) VALUES(?,?,?,?,?,?)")
    .run(name, id, nonce, data, cipher.getAuthTag(), Date.now());
}

export function readCredential(database, name) {
  const row = database.prepare("SELECT * FROM sys_credential WHERE name=?").get(name);
  if (!row) return undefined;
  const cipher = createDecipheriv('aes-256-gcm', readKey(row.key_id), row.nonce);
  cipher.setAAD(Buffer.from(name));
  cipher.setAuthTag(row.auth_tag);
  return Buffer.concat([cipher.update(row.encrypted_value), cipher.final()]).toString('utf8');
}

export function getCredential(root, name) {
  const db = new DatabaseSync(storagePaths(root).database, { readOnly: true });
  try {
    const value = readCredential(db, name);
    if (!value) throw Error('Credential not configured: ' + name);
    return value;
  } finally { db.close(); }
}

export function loadToken(root, database) {
  if (!database) return getCredential(root, 'access-token');
  if (!readCredential(database, 'access-token')) {
    const initial = process.env.AI_WORK_OS_TOKEN || randomBytes(32).toString('hex');
    if (initial.length < 32) throw Error('AI_WORK_OS_TOKEN must contain at least 32 characters');
    storeCredential(database, 'access-token', initial);
  }
  return readCredential(database, 'access-token');
}
