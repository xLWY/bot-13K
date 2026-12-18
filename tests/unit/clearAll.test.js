import test from 'node:test';
import assert from 'node:assert/strict';
import { Collection, PermissionFlagsBits } from 'discord.js';
import { isRiskyCommand } from '../../src/utils/abuseProtection.js';
import clearCommand, { parseClearAmount, purgeAll } from '../../src/commands/Moderation/clear.js';

function fakeChannel({ manageMessages = true, messages = [], bulkDelete } = {}) {
  let bulkCalls = 0;
  const deletedIndividually = [];
  const prepared = messages.map((message) => ({
    delete: async () => { deletedIndividually.push(message.id); },
    ...message,
  }));
  const channel = {
    id: '888888888888888888',
    guild: { id: '666666666666666666', members: { me: { id: '555555555555555555' } } },
    permissionsFor: () => ({
      has: (permission) =>
        permission === PermissionFlagsBits.ManageMessages ? manageMessages : true,
    }),
    messages: { fetch: async () => new Collection(prepared.map((m) => [m.id, m])) },
    bulkDelete: async (collection) => {
      bulkCalls += 1;
      if (bulkDelete) return bulkDelete(collection, bulkCalls);
      return collection;
    },
    get bulkCalls() { return bulkCalls; },
    get deletedIndividually() { return deletedIndividually; },
  };
  return channel;
}

const recent = (id, extra = {}) => ({ id, pinned: false, createdTimestamp: Date.now(), ...extra });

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

test('clear est exempté du cooldown anti-abus', () => {
  assert.equal(isRiskyCommand(clearCommand, 'clear'), false);
});

test('purgeAll signale une permission manquante avant tout appel bulkDelete', async () => {
  const channel = fakeChannel({ manageMessages: false, messages: [recent('1')] });
  const result = await purgeAll({ user: { id: '555555555555555555' } }, channel);
  assert.deepEqual(result, { deleted: 0, error: 'missing_permission' });
  assert.equal(channel.bulkCalls, 0);
});

test('purgeAll supprime épinglés et messages de plus de 14 jours', async () => {
  const messages = [
    recent('cmd'),
    recent('normal'),
    recent('epingle', { pinned: true }),
    recent('vieux', { createdTimestamp: Date.now() - 15 * 24 * 60 * 60 * 1000 }),
  ];
  const channel = fakeChannel({ messages });
  const result = await purgeAll({ user: { id: '555555555555555555' } }, channel, 'cmd');
  assert.deepEqual(result, { deleted: 3 });
  assert.equal(channel.bulkCalls, 1);
  assert.deepEqual(channel.deletedIndividually, ['vieux']);
});

test('purgeAll repasse en individuel si le bulk est refusé (50034)', async () => {
  const error = Object.assign(new Error('Too old'), { code: 50034 });
  const channel = fakeChannel({
    messages: [recent('1'), recent('2')],
    bulkDelete: () => { throw error; },
  });
  const result = await purgeAll({ user: { id: '555555555555555555' } }, channel);
  assert.deepEqual(result, { deleted: 2 });
  assert.deepEqual(channel.deletedIndividually, ['1', '2']);
});

test('purgeAll transforme un 50013 en erreur propre', async () => {
  const error = Object.assign(new Error('Missing Permissions'), { code: 50013 });
  const channel = fakeChannel({
    messages: [recent('1')],
    bulkDelete: () => { throw error; },
  });
  const result = await purgeAll({ user: { id: '555555555555555555' } }, channel);
  assert.deepEqual(result, { deleted: 0, error: 'missing_permission' });
});
