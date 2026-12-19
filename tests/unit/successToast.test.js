import test from 'node:test';
import assert from 'node:assert/strict';
import { sendSuccessToast } from '../../src/utils/successToast.js';

test('sendSuccessToast envoie un texte court sans embed pour une commande préfixée', async () => {
  let sentPayload = null;
  const message = { delete: async () => {} };
  const interaction = {
    isPrefixCommand: () => true,
    channel: { send: async (payload) => { sentPayload = payload; return message; } },
    user: { send: async () => null },
  };

  const ok = await sendSuccessToast(interaction, 'Membre banni', '🔨');

  assert.equal(ok, true);
  assert.equal(sentPayload.content, '🔨 Membre banni');
  assert.equal(sentPayload.embeds, undefined);
  assert.deepEqual(sentPayload.allowedMentions, { parse: [] });
});

test('sendSuccessToast renvoie false si aucun canal ni MP n’est disponible', async () => {
  const interaction = {
    isPrefixCommand: () => true,
    channel: { send: async () => null },
    user: { send: async () => null },
  };
  assert.equal(await sendSuccessToast(interaction, 'test'), false);
});
