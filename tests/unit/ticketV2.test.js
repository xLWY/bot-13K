import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createDefaultType,
  createDefaultV2Config,
  normalizeV2Config,
  formatTemplate,
  parseFieldsInput,
  serializeFields,
  buildEmbedFromConfig,
} from '../../src/services/ticketConfigV2.js';
import { buildTypeButtons, buildPanelPayload } from '../../src/services/ticketV2.js';
import ticketconfig from '../../src/commands/Ticket/ticketconfig.js';
import { buildView } from '../../src/commands/Ticket/modules/ticketconfig_dashboard.js';

test('/ticketconfig n’est pas soumis à la limite anti-abus (slash et préfixe)', () => {
  assert.equal(ticketconfig.data.name, 'ticketconfig');
  assert.equal(ticketconfig.abuseProtection?.enabled, false);
});

test('createDefaultV2Config fournit une configuration complète et un type par défaut', () => {
  const cfg = createDefaultV2Config();
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.panelMode, 'embed');
  assert.equal(cfg.types.length, 1);
  assert.equal(cfg.types[0].id, 'support');
  assert.equal(cfg.maxTicketsPerUser, 3);
  assert.equal(cfg.logs.events.open, true);
  assert.equal(cfg.messages.feedbackEnabled, false);
});

test('normalizeV2Config complète les valeurs manquantes et borne les nombres', () => {
  const cfg = normalizeV2Config({
    types: [{ id: 'Bug Report !', label: 'Bug', style: 'Nope', categoryId: 'abc' }],
    maxTicketsPerUser: 999,
    deleteDelaySeconds: -5,
    autoCloseHours: '12',
    staffRoleIds: ['123456789012345678', 'bad', '123456789012345678'],
    panelMode: 'invalide',
  });

  assert.equal(cfg.types.length, 1);
  assert.equal(cfg.types[0].id, 'bug-report');
  assert.equal(cfg.types[0].style, 'Primary');
  assert.equal(cfg.types[0].categoryId, null);
  assert.equal(cfg.maxTicketsPerUser, 25);
  assert.equal(cfg.deleteDelaySeconds, 0);
  assert.equal(cfg.autoCloseHours, 12);
  assert.equal(cfg.panelMode, 'embed');
  assert.deepEqual(cfg.staffRoleIds, ['123456789012345678']);
  assert.equal(cfg.messages.closeDmEnabled, false);
});

test('formatTemplate remplace les jetons connus et ignore les autres', () => {
  const result = formatTemplate('Salut {user}, ticket #{number} ({inconnu})', {
    user: '<@1>',
    number: '007',
  });
  assert.equal(result, 'Salut <@1>, ticket #007 ({inconnu})');
});

test('parseFieldsInput et serializeFields font un aller-retour', () => {
  const fields = [
    { name: 'Type', value: 'Support', inline: true },
    { name: 'Motif', value: 'Bug', inline: false },
  ];
  const parsed = parseFieldsInput(serializeFields(fields));
  assert.deepEqual(parsed, fields);
  assert.deepEqual(parseFieldsInput(''), []);
  assert.deepEqual(parseFieldsInput('Sans séparateur'), []);
});

test('buildEmbedFromConfig interpole les variables et applique les champs', () => {
  const embed = buildEmbedFromConfig(
    {
      title: 'Ticket #{number}',
      description: '{user} attend {type}',
      color: '#5865F2',
      footer: 'Serveur {guild}',
      fields: [{ name: 'Motif', value: '{reason}', inline: true }],
    },
    { number: '012', user: '<@42>', type: 'Support', guild: '13K', reason: 'Bug' },
  );
  const json = embed.toJSON();
  assert.equal(json.title, 'Ticket #012');
  assert.equal(json.description, '<@42> attend Support');
  assert.equal(json.footer.text, 'Serveur 13K');
  assert.equal(json.fields[0].value, 'Bug');
  assert.equal(json.fields[0].inline, true);
  assert.equal(typeof json.color, 'number');
});

test('buildTypeButtons crée un bouton par type et respecte les limites Discord', () => {
  const types = Array.from({ length: 27 }, (_, index) => ({
    id: `type-${index}`,
    label: `Type ${index}`,
    emoji: '🎫',
    style: 'Primary',
  }));

  const rows = buildTypeButtons(types).map((r) => r.toJSON());
  const total = rows.reduce((sum, r) => sum + r.components.length, 0);
  assert.equal(rows.length, 5);
  assert.equal(total, 25, 'maximum Discord de 25 composants');
  assert.equal(rows[0].components.length, 5);
  assert.equal(rows[0].components[0].custom_id, 'tk2_open:type-0');

  const empty = buildTypeButtons([]).map((r) => r.toJSON());
  assert.equal(empty[0].components[0].custom_id, 'tk2_disabled');
  assert.equal(empty[0].components[0].disabled, true);
});

test('buildPanelPayload adapte le contenu au mode du panneau', () => {
  const cfg = createDefaultV2Config();
  const embedPayload = buildPanelPayload(cfg);
  assert.equal(embedPayload.content, undefined);
  assert.equal(embedPayload.embeds.length, 1);
  assert.equal(embedPayload.components.length, 1);

  cfg.panelMode = 'text';
  cfg.panelText = 'Clique ici : {count}';
  const textPayload = buildPanelPayload(cfg);
  assert.equal(textPayload.embeds.length, 0);
  assert.equal(textPayload.content, 'Clique ici : 1');
});

test('buildTypeButtons ne garde que les emojis serveur présents sur le serveur', () => {
  const guild = {
    emojis: {
      cache: new Map([['123456789012345678', { id: '123456789012345678', name: 'support', animated: false }]]),
    },
  };
  const types = [
    { id: 'a', label: 'A', style: 'Primary', emoji: '<:support:123456789012345678>' },
    { id: 'b', label: 'B', style: 'Primary', emoji: '<:absent:111111111111111111>' },
  ];
  const components = buildTypeButtons(types, guild)[0].toJSON().components;
  assert.equal(components[0].emoji.id, '123456789012345678');
  assert.equal(components[0].emoji.name, 'support');
  assert.equal(components[1].emoji.name, '🎫');
  assert.equal(components[1].emoji.id, undefined);
});

test('chaque vue du dashboard /ticketconfig respecte la limite Discord de 5 rangées', () => {
  const cfg = createDefaultV2Config();
  cfg.types.push(createDefaultType('bug', { emoji: '<:absent:111111111111111111>', label: 'Bug' }));
  const guild = { name: '13K', emojis: { cache: new Map() } };
  const selectedTypeId = cfg.types[0].id;

  for (const view of ['home', 'panel', 'types', 'type', 'place', 'messages', 'logs', 'behavior']) {
    for (const awaitingPanelChannel of [false, true]) {
      const payload = buildView(view, cfg, guild, selectedTypeId, awaitingPanelChannel);
      assert.ok(payload.components.length <= 5, `vue "${view}" dépasse 5 rangées (${payload.components.length})`);
      assert.ok(payload.embeds.length >= 1);
      for (const actionRow of payload.components.map((r) => r.toJSON())) {
        for (const component of actionRow.components) {
          if (component.emoji?.id) {
            assert.ok(guild.emojis.cache.has(component.emoji.id), `emoji inaccessible dans la vue "${view}"`);
          }
        }
      }
    }
  }
});
