import type { DatabaseSync } from 'node:sqlite';
import {validateModel} from '../upgrade.js';
import type { V2Bootstrap } from '../../../../shared/v2';

export class V2StorageError extends Error {
  constructor(public code: string, message: string, public retryable = false, options?: ErrorOptions) {
    super(message, options);
  }
}

export function createUnifiedStorage(database:DatabaseSync) {
  validateModel(database);
  const instanceId=database.prepare("SELECT value FROM sys_metadata WHERE key='instance_id'").get()?.value;
  if(typeof instanceId!=='string') throw Error('Missing storage identity');
  return {
    readBootstrap():V2Bootstrap {return {version:'v2',state:'unconfigured',schemaVersion:19,instanceId};},
    withDatabase<T>(callback:(db:DatabaseSync)=>T):T {return callback(database);},
    close() { /* The starter owns the shared connection. */ }
  };
}

export type V2Storage=ReturnType<typeof createUnifiedStorage>;
