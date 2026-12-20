import { prepareHome } from '../brush-infrastructure/persistence/paths.js';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../brush-infrastructure/persistence/database.js';
import { writeToolboxInventory } from '../brush-application/usecase/toolbox/toolbox.ts';
import { createApplication } from '../brush-adaptor/api/http.ts';
import { loadToken } from '../brush-infrastructure/policy/credentials.js';
import { DiagnosisRunner } from '../brush-engine/execution/diagnosis/diagnosis-runner.js';
import { acquireInstance } from './instance-lock.js';
import { advanceEvolution, inspectEvolution } from '../brush-engine/evolution/loop.ts';
import { generateSignalTitles } from '../brush-engine/signal/processing/signal-titles.js';
import { tickScheduledTasks } from '../brush-engine/execution/automation/scheduled-tasks.ts';
import { tickDeadlines } from '../brush-engine/common/waiting/index.ts';
import { tickPlans } from '../brush-engine/business/goal/progression.ts';
import { tickConfiguredWorkflows } from '../brush-engine/execution/scheduling/scheduler.ts';
import { queueRequirementDelivery } from '../brush-engine/business/requirement/requirement-delivery-continuation.ts';
import { expireIntegrationEvidence, removeExpiredIntegrationReports } from '../brush-application/usecase/artifact/integration-evidence-retention.ts';
import { enableSignalRoutingRecovery, recoverSignalRouting } from '../brush-engine/triage/routing/webhook-routing.js';
import { recoverProjectChats, stopProjectChats } from '../brush-adaptor/api/project-chat.ts';
import { createUnifiedStorage } from '../brush-infrastructure/persistence/sqlite/storage.ts';
import { recoverRequirementChats } from '../brush-adaptor/api/requirement/workspace.ts';

const rootUrl = new URL('../../', import.meta.url);
const root = fileURLToPath(rootUrl);
process.umask(0o077);
const paths = prepareHome(root);
const releaseInstance = acquireInstance(paths.runtime);
process.once('exit', releaseInstance);
const database = openDatabase(paths.database);
const v2Storage = createUnifiedStorage(database);
const token = loadToken(root, database);
if (!token || token.length < 32) throw new Error('Set AI_WORK_OS_TOKEN to a secret of at least 32 characters');
recoverProjectChats(database);
writeToolboxInventory(database);
recoverRequirementChats(v2Storage);
const server = createApplication({ database, token, root, v2Storage, startSignalRuntime: true });
const runner = new DiagnosisRunner(database, root, v2Storage);
let schedule;
let evolutionSchedule;
let nextInspection = 0, nextAdvance = 0;
let titleSchedule;
let titleBatch;
let configuredWorkflowTick;
let nextTitleAttempt = 0;
let nextEvidenceRetention = 0;
server.listen(Number(process.env.PORT || 4418), '127.0.0.1', () => {
  runner.recover();
  enableSignalRoutingRecovery(database);
  evolutionSchedule = setInterval(() => {
    try {
      if (Date.now() >= nextInspection) {
        nextInspection = Date.now()+3600000;
        inspectEvolution(database,v2Storage,root);
      }
      if (Date.now() >= nextAdvance) {
        nextAdvance = Date.now()+5000;
        advanceEvolution(database,v2Storage,root);
      }
    } catch(error) {console.error('evolution.inspect',error.name);}
  }, 1000);
  schedule = setInterval(() => {
    if (Date.now() >= nextEvidenceRetention) {
      nextEvidenceRetention = Date.now() + 60 * 60 * 1000;
      try {
        expireIntegrationEvidence(database);
        removeExpiredIntegrationReports(database, paths.runtime);
      }
      catch (error) { process.stderr.write(JSON.stringify({ event: 'integration.evidence.retention.failed', errorType: error.name }) + '\n'); }
    }
    try { recoverSignalRouting(database); }
    catch (error) { process.stderr.write(JSON.stringify({ event: 'signal.routing.recovery.failed', errorType: error.name }) + '\\n'); }
    try { tickScheduledTasks(database); }
    catch (error) { process.stderr.write(JSON.stringify({ event: 'scheduled-task.dispatch.failed', errorType: error.name }) + '\n'); }
    try { tickDeadlines(database,Date.now(),['automation:']); }
    catch(error) { console.error('waiting.deadlines.failed',error.name); }
    try { tickPlans(database); }
    catch(error) { console.error('goal.plan.failed',error.name); }
    if (!configuredWorkflowTick) {
      configuredWorkflowTick = Promise.resolve().then(() => {
        try { queueRequirementDelivery(database); }
        catch (error) { process.stderr.write(JSON.stringify({ event: 'requirement.delivery.queue.failed', reason: error.message }) + '\n'); }
        return tickConfiguredWorkflows(database);
      })
        .catch(error => process.stderr.write(JSON.stringify({ event: 'configured-workflow.tick.failed', errorType: error.name }) + '\n'))
        .finally(() => { configuredWorkflowTick = undefined; });
    }
    runner.tick().catch(error => process.stderr.write(JSON.stringify({ event: 'scheduler.failed', errorType: error.name }) + '\n'));
  }, 1000);
  titleSchedule = setInterval(() => {
    if (titleBatch || Date.now() < nextTitleAttempt) return;
    titleBatch = generateSignalTitles(database, root).catch(error => {
      nextTitleAttempt = Date.now() + 30000;
      process.stderr.write(JSON.stringify({ event: 'signal.title.failed', errorType: error.name }) + '\n');
    }).finally(() => { titleBatch = undefined; });
  }, 3000);
  process.stdout.write(JSON.stringify({ event: 'server.ready', port: server.address().port, stage: 'diagnosis' }) + '\n');
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  clearInterval(schedule);
  clearInterval(evolutionSchedule);
  clearInterval(titleSchedule);
  runner.close();
  const chats = stopProjectChats(database);
  server.close(async () => {
    await chats;
    await titleBatch;
    await configuredWorkflowTick;
    while (runner.busy) await new Promise(resolve => setTimeout(resolve, 50));
    database.close();
  });
});
