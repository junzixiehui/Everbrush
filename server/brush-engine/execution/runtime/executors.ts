import {evidenceExecutor} from './evidence';
import { executeModel } from './model';
import { assertSignal, SignalError } from '../../signal/ingress/validation';

export interface AnalysisExecutor {
  manifest: { id: string; implementationVersion: string; hostContractVersion: 1; effect: 'analysis' };
  execute: (...args:Parameters<typeof executeModel>)=>Promise<{output:unknown}>;
}
export const codexAnalysisExecutor: AnalysisExecutor = {
  manifest: { id: 'builtin:reasoning@1', implementationVersion: '1.0.0', hostContractVersion: 1, effect: 'analysis' }, execute: executeModel,
};
/** Trusted, statically installed implementations; this is not an arbitrary script sandbox. */
export class ExecutionExecutors {
  private entries = new Map<string, AnalysisExecutor>();
  constructor() { this.register(codexAnalysisExecutor); this.register(evidenceExecutor); }
  register(executor: AnalysisExecutor) {
    const manifest = executor.manifest;
    assertSignal(manifest.hostContractVersion === 1 && manifest.effect === 'analysis' && /^[a-z][a-z0-9:./_-]*@\d+$/.test(manifest.id)
      && /^\d+\.\d+\.\d+$/.test(manifest.implementationVersion), 'EXECUTOR_INCOMPATIBLE', '执行插件契约或效果类型不兼容。');
    if (this.entries.has(manifest.id)) throw new SignalError(409, 'EXECUTOR_DUPLICATE', '执行插件标识已存在。');
    this.entries.set(manifest.id, Object.freeze({ ...executor, manifest: Object.freeze({ ...manifest }) }));
  }
  resolve(reference: string) {
    const executor = this.entries.get(reference);
    if (!executor) throw new SignalError(409, 'EXECUTOR_UNAVAILABLE', '任务需要的执行插件尚未安装。');
    return executor;
  }
}
