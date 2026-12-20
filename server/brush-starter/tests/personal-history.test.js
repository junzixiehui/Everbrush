import test from 'node:test';
import assert from 'node:assert/strict';
import { personalCodexHistoryEnabled, readRecentPersonalCodexTurns } from '../../brush-engine/triage/discovery/work-discovery-sources.ts';

test('个人 Codex 历史仅在明确开启后可用', async t => {
  const original = process.env.EVERBRUSH_PERSONAL_CODEX_HISTORY;
  t.after(() => {
    if (original === undefined) {
      delete process.env.EVERBRUSH_PERSONAL_CODEX_HISTORY;
    } else {
      process.env.EVERBRUSH_PERSONAL_CODEX_HISTORY = original;
    }
  });
  delete process.env.EVERBRUSH_PERSONAL_CODEX_HISTORY;
  assert.equal(personalCodexHistoryEnabled(), false);
  assert.deepEqual(await readRecentPersonalCodexTurns(0, Date.now()), []);
  for (const value of ['0', 'false', 'true', '']) {
    process.env.EVERBRUSH_PERSONAL_CODEX_HISTORY = value;
    assert.equal(personalCodexHistoryEnabled(), false);
  }
  process.env.EVERBRUSH_PERSONAL_CODEX_HISTORY = '1';
  assert.equal(personalCodexHistoryEnabled(), true);
});
