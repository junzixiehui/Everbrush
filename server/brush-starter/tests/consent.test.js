import test from 'node:test';
import assert from 'node:assert/strict';
import { CodexClient, requireAgentConsent } from '../../brush-infrastructure/outadaptor/runtime/codex-client.js';

test('Agent execution requires explicit full access opt-in', () => {
  const key = 'EVERBRUSH_ALLOW_FULL_ACCESS';
  const saved = process.env[key];
  try {
    delete process.env[key];
    for (const method of ['thread/start','thread/resume','thread/fork','turn/start','turn/steer','review/start']) {
      assert.throws(() => CodexClient.prototype.request.call({}, method, {}), /EVERBRUSH_ALLOW_FULL_ACCESS/);
    }
    process.env[key] = 'true';
    assert.throws(() => requireAgentConsent('turn/start'));
    process.env[key] = '1';
    assert.doesNotThrow(() => requireAgentConsent('turn/start'));
  } finally {
    if (saved === undefined) delete process.env[key];
    else process.env[key] = saved;
  }
});
