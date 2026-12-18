import test from 'node:test';
import assert from 'node:assert/strict';
import { getPrefixDiagnostics, recordPrefixDiagnostic } from '../../src/utils/commandDiagnostics.js';

test('recordPrefixDiagnostic garde les événements dans l’ordre', () => {
  recordPrefixDiagnostic('test_order_start', { command: 'clear' });
  recordPrefixDiagnostic('test_order_end', { command: 'clear' });
  const events = getPrefixDiagnostics();
  assert.ok(events.length >= 2);
  assert.equal(events.at(-2).stage, 'test_order_start');
  assert.equal(events.at(-1).stage, 'test_order_end');
});

test('le journal reste borné', () => {
  for (let i = 0; i < 20; i += 1) recordPrefixDiagnostic('test_bound', { i });
  assert.ok(getPrefixDiagnostics().length <= 8);
});
