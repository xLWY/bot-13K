import test from 'node:test';
import assert from 'node:assert/strict';
import { ChannelType } from 'discord.js';
import dashboard, {
  buildView,
  handleComponent,
  getDashboardDiagnostics,
} from '../../src/commands/Ticket/modules/ticketconfig_dashboard.js';
import { createDefaultV2Config } from '../../src/services/ticketConfigV2.js';

function makeFixture() {
  const guild = {
    id: '222222222222222222',
    name: '13K',
    emojis: { cache: new Map() },
    channels: {
      fetch: async (id) => ({
        id,
        messages: { fetch: async () => null },
        send: async (payload) => ({ id: 'panel-message-1', payload }),
      }),
    },
  };
  const user = { id: '942481733918523392' };
  const client = { user: { id: '1507923425577009247' } };
  const state = { lastPayload: null, notices: [], modals: [], deleted: false };

  const common = {
    guildId: guild.id,
    guild,
    user,
    client,
    channelId: '333333333333333333',
    followUp: async (payload) => { state.notices.push(payload); return {}; },
  };

  const slash = {
    ...common,
    id: 'slash-1',
    createdTimestamp: Date.now(),
    deferred: true,
    replied: false,
    isCommand: () => true,
    fetchReply: async () => ({ id: 'dashboard-1' }),
    editReply: async (payload) => { state.lastPayload = payload; return {}; },
  };

  function component(customId, opts = {}) {
    return {
      ...common,
      id: `comp-${customId}-${Math.random().toString(36).slice(2, 6)}`,
      createdTimestamp: Date.now(),
      customId,
      values: opts.values,
      fields: opts.fields ? { getTextInputValue: (key) => opts.fields[key] ?? '' } : null,
      message: { id: 'dashboard-1' },
      deferred: false,
      replied: false,
      isModalSubmit: () => Boolean(opts.fields),
      deferUpdate: async function () { this.deferred = true; },
      editReply: async (payload) => { state.lastPayload = payload; return {}; },
      deleteReply: async () => { state.deleted = true; },
      showModal: async (modal) => { state.modals.push(modal); },
    };
  }

  return { guild, client, state, slash, component };
}

test('le routeur global /ticketconfig accusé et rend chaque bouton, menu et modale', async () => {
  const { client, state, slash, component } = makeFixture();
  const before = getDashboardDiagnostics();
  const errorsBefore = before.errors;

  await dashboard.execute(slash, client);
  assert.match(state.lastPayload.embeds[0].data.title, /Configuration des tickets v2/);

  await handleComponent(component('tk2_cfg_v:types'), client);
  assert.match(state.lastPayload.embeds[0].data.title, /Types & boutons/);
  assert.ok(state.lastPayload.components.every((r) => r.toJSON().components.length > 0));

  // Ajout d'un type via modale
  await handleComponent(component('tk2_cfg_type_add'), client);
  assert.equal(state.modals.pop().toJSON().custom_id, 'tk2_cfg_modal_type_add');
  await handleComponent(component('tk2_cfg_modal_type_add', {
    fields: { id: 'bug', emoji: '🐛', label: 'Bug', description: 'Un bug', style: 'Danger' },
  }), client);
  assert.match(state.lastPayload.embeds[0].data.title, /Type : Bug/);

  // Modification d'un type (emoji serveur absent -> refus explicite, pas de crash)
  await handleComponent(component('tk2_cfg_sel_type', ['bug']), client);
  await handleComponent(component('tk2_cfg_modal:type_main'), client);
  assert.equal(state.modals.pop().toJSON().custom_id, 'tk2_cfg_modal:type_main');
  await handleComponent(component('tk2_cfg_modal:type_main', {
    fields: { label: 'Rapport', emoji: '<:absent:111111111111111111>', description: 'x', style: 'danger' },
  }), client);
  assert.ok(state.notices.some((n) => /introuvable sur ce serveur/.test(n.content)));

  // Envoi / rafraîchir le panneau
  await handleComponent(component('tk2_cfg_send'), client);
  assert.ok(state.lastPayload.components.flatMap((r) => r.toJSON().components)
    .some((c) => c.custom_id === 'tk2_cfg_sel_panel'));
  await handleComponent(component('tk2_cfg_sel_panel', ['444444444444444444']), client);
  assert.equal(getDashboardDiagnostics().errors, errorsBefore);
  assert.ok(getDashboardDiagnostics().handled > before.handled);
});

test('les sélecteurs de catégorie n’autorisent que GuildCategory', () => {
  const cfg = createDefaultV2Config();
  const guild = { name: '13K', emojis: { cache: new Map() } };
  const categoryIds = new Set(['tk2_cfg_sel_cat', 'tk2_cfg_sel_closedcat', 'tk2_cfg_sel_type_cat']);

  for (const view of ['place', 'type']) {
    const rows = buildView(view, cfg, guild, cfg.types[0].id, false)
      .components.map((r) => r.toJSON());
    const selects = rows.flatMap((r) => r.components).filter((c) => c.type === 8);
    assert.ok(selects.length > 0);
    for (const select of selects) {
      assert.ok(
        Array.isArray(select.channel_types) && select.channel_types.every((t) => t === ChannelType.GuildCategory),
        `le sélecteur ${select.custom_id} doit limiter aux catégories`,
      );
      if (categoryIds.has(select.custom_id)) {
        assert.deepEqual(select.channel_types, [ChannelType.GuildCategory]);
      }
    }
  }
});
