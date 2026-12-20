import type { DatabaseSync } from 'node:sqlite';
import {artifactRecords,deliveryPath,isGeneratedEvidence} from '../../../brush-infrastructure/outadaptor/repository/artifact';
import {deliveryManifest} from '../../../brush-domain/execution/valueobject/DeliveryManifest';
export {projectReferences,saveDeliveryFile,invocationSkillEvidence,invocationContextEvidence,isGeneratedEvidence} from '../../../brush-infrastructure/outadaptor/repository/artifact';

export function runArtifacts(database: DatabaseSync, runId: string, snapshotId?: string | null) {
  const {snapshot,rows}=artifactRecords(database,runId,snapshotId);
  const manifest=deliveryManifest(snapshotId,snapshot?.manifest_json);
  return rows.filter(row=>manifest.includes(row.id)).map(row => {
    const legacyFile = manifest.files.find(isGeneratedEvidence);
    return { id: String(row.id), label: row.path ? String(row.path).split('/').at(-1) : legacyFile ? String(legacyFile.path).split('/').at(-1) : '历史交付结果.json',
      path: String(row.path).startsWith('artifacts/deliveries/') ? deliveryPath(String(row.path)) : String(row.path || legacyFile?.path || row.storage_key), content: String(row.content || legacyFile?.content || row.result_content || ''),
      sha256: String(row.sha256 || legacyFile?.sha256 || row.content_hash), storage: row.path || legacyFile ? 'file' : 'database',
      createdAt: Number(row.created_at), invocationId: String(row.invocation_id) };
  });
}
