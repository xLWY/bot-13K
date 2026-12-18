import test from 'node:test';
import assert from 'node:assert/strict';
import { parseClearAmount } from '../../src/commands/Moderation/clear.js';

test('parseClearAmount accepte all / tout / everything', () => {
  for (const value of ['all', 'ALL', ' tout ', 'Tous', 'everything']) {
    assert.deepEqual(parseClearAmount(value), { all: true }, value);
  }
});

test('parseClearAmount accepte un nombre entre 1 et 100', () => {
  assert.deepEqual(parseClearAmount('50'), { amount: 50 });
  assert.deepEqual(parseClearAmount(7), { amount: 7 });
  assert.deepEqual(parseClearAmount('100'), { amount: 100 });
});

test('parseClearAmount refuse les valeurs invalides', () => {
  for (const value of ['0', '101', 'abc', '', null, 0, 101, 1.5]) {
    assert.deepEqual(parseClearAmount(value), { invalid: true }, String(value));
  }
});
