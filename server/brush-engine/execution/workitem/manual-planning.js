import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { hashText } from '../../../brush-infrastructure/observability/events.js';

const execute = promisify(execFile);
export const planningWorkflow = 'project-plan-v1';
const commandOptions = { timeout: 60000, maxBuffer: 512 * 1024, encoding: 'utf8' };

export async function collectPlanningEvidence(description, projectDirectory) {
  const content = description.trim();
  if (!content) throw new Error('请提供规划材料。');
  const { stdout } = await execute('git', ['-C',projectDirectory,'rev-parse','HEAD'], commandOptions);
  const revision = stdout.trim();
  if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('无法核对项目版本。');
  return [{ id:'planning-prd', path:'规划说明', content, provenance:'manual', revision,
    sha256:hashText(content), capturedAt:Date.now() }];
}
