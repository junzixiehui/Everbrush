import type { DatabaseSync } from 'node:sqlite';
import {employeeFiles} from '../../../brush-infrastructure/outadaptor/repository/employee-files';
export {employeeFiles};

export function employeeMemory(db:DatabaseSync, employeeId:string) {
  return employeeFiles(db,employeeId,'memory');
}
