import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  ComponentType,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
  TextInputBuilder,
  TextInputStyle,
} from 'discord.js';
import {
  getV2Config,
  saveV2Config,
  resetV2Config,
  createDefaultType,
  parseFieldsInput,
  serializeFields,
} from '../../../services/ticketConfigV2.js';
import { buildPanelPayload } from '../../../services/ticketV2.js';
import { InteractionHelper } from '../../../utils/interactionHelper.js';
import { logger } from '../../../utils/logger.js';
import { getColor } from '../../../config/bot.js';
import { brandFooter } from '../../../ui/kit.js';
import { safeComponentEmoji } from '../../../utils/safeEmoji.js';

const SESSION_MS = 300_000;
const STYLES = ['Primary', 'Secondary', 'Success', 'Danger'];

function parseStyle(value, fallback = 'Primary') {
  const text = String(value ?? '').trim().toLowerCase();
  return STYLES.find((style) => style.toLowerCase() === text) || fallback;
}

function cut(value, max = 1024) {
  const text = String(value ?? '').trim();
  if (!text) return '`Vide`';
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function yes(value) {
  return value ? '✅' : '❌';
}

function makeButton(customId, label, style = ButtonStyle.Secondary, emoji = null, guild = null) {
  const b = new ButtonBuilder().setCustomId(customId).setLabel(cut(label, 80)).setStyle(style);
  const e = safeComponentEmoji(emoji, guild, null);
  if (e) b.setEmoji(e);
  return b;
}

function row(...components) {
  return new ActionRowBuilder().addComponents(...components);
}

function embed(title, description, fields, extra = {}) {
  const builder = new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .setColor(getColor(extra.color || 'info'))
    .addFields(fields)
    .setFooter(brandFooter('Tickets v2 • fermeture après 5 minutes d’inactivité'))
    .setTimestamp();
  return builder;
}

function makeNavRows(current, guild = null) {
  if (current === 'home') return [];
  const back = current === 'type'
    ? makeButton('tk2_cfg_v:types', 'Retour aux types', ButtonStyle.Danger, '⬅️', guild)
    : makeButton('tk2_cfg_home', 'Accueil', ButtonStyle.Danger, '⬅️', guild);
  const home = current === 'type'
    ? makeButton('tk2_cfg_home', 'Accueil', ButtonStyle.Secondary, '🏠', guild)
    : null;
  return [row(...(home ? [back, home] : [back]))];
}

function channelSelect(id, placeholder) {
  return new ChannelSelectMenuBuilder()
    .setCustomId(id)
    .setPlaceholder(placeholder)
    .addChannelTypes([ChannelType.GuildText]);
}

function categorySelect(id, placeholder) {
  return new ChannelSelectMenuBuilder()
    .setCustomId(id)
    .setPlaceholder(placeholder)
    .addChannelTypes([ChannelType.GuildCategory]);
}

function roleSelect(id, placeholder) {
  return new RoleSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder);
}

function typeSelect(cfg, id, placeholder, guild = null) {
  return new StringSelectMenuBuilder()
    .setCustomId(id)
    .setPlaceholder(placeholder)
    .addOptions(
      cfg.types.slice(0, 25).map((type) =>
        new StringSelectMenuOptionBuilder()
          .setLabel(cut(type.label, 80))
          .setDescription(cut(type.description || type.id, 100))
          .setValue(type.id)
          .setEmoji(safeComponentEmoji(type.emoji, guild, '🎫')),
      ),
    );
}

// ─── Vues ─────────────────────────────────────────────────────────────────────

export function buildView(view, cfg, guild, selectedTypeId, awaitingPanelChannel) {
  // Chaque vue utilise au maximum 5 ActionRows (limite stricte de Discord).
  const btn = (customId, label, style = ButtonStyle.Secondary, emoji = null) =>
    makeButton(customId, label, style, emoji, guild);
  const navRows = (current) => makeNavRows(current, guild);

  if (view === 'panel') {
    const e = cfg.panelEmbed;
    return {
      embeds: [
        embed(
          '🎨 Panneau — apparence',
          'Choisis si le panneau est un **embed** ou un simple **texte**, puis personnalise son contenu.',
          [
            { name: 'Mode', value: cfg.panelMode === 'embed' ? '🧱 Embed' : '📝 Texte', inline: true },
            { name: 'Titre', value: cut(e.title, 200), inline: true },
            { name: 'Couleur', value: `\`${e.color}\``, inline: true },
            { name: 'Description', value: cut(e.description, 900), inline: false },
            { name: 'Footer', value: cut(e.footer, 300), inline: true },
            { name: 'Image', value: cut(e.image, 300), inline: true },
            { name: 'Miniature', value: cut(e.thumbnail, 300), inline: true },
            { name: 'Auteur', value: cut(e.authorName, 200), inline: true },
            { name: 'Champs', value: e.fields.length ? e.fields.map((f) => `• ${f.name}`).join('\n') : '`Aucun`', inline: false },
            { name: 'Texte (mode texte)', value: cut(cfg.panelText, 900), inline: false },
          ],
        ),
      ],
      components: [
        row(
          btn('tk2_cfg_mode_embed', 'Mode Embed', cfg.panelMode === 'embed' ? ButtonStyle.Success : ButtonStyle.Secondary, '🧱'),
          btn('tk2_cfg_mode_text', 'Mode Texte', cfg.panelMode === 'text' ? ButtonStyle.Success : ButtonStyle.Secondary, '📝'),
        ),
        row(
          btn('tk2_cfg_modal:panel_text', 'Modifier le texte', ButtonStyle.Primary, '✏️'),
          btn('tk2_cfg_modal:panel_main', 'Titre / desc / couleur', ButtonStyle.Primary, '📝'),
          btn('tk2_cfg_modal:panel_extra', 'Image / auteur / champs', ButtonStyle.Primary, '🖼️'),
        ),
        ...navRows('panel'),
      ],
    };
  }

  if (view === 'types' || view === 'type') {
    if (view === 'types') {
      const fields = cfg.types.slice(0, 12).map((type, index) => ({
        name: `${index + 1}. ${type.emoji} ${cut(type.label, 70)}  \`${type.id}\``,
        value: `Style: \`${type.style}\` • Ouverture: ${type.openMode === 'embed' ? 'embed' : 'texte'} • Motif: ${yes(type.askReason)} • Catégorie: ${type.categoryId ? `<#${type.categoryId}>` : 'global'}`,
        inline: false,
      }));
      return {
        embeds: [
          embed(
            '🔘 Types & boutons',
            `**${cfg.types.length}** type(s) de ticket. Chaque type devient un bouton sur le panneau.`,
            fields.length ? fields : [{ name: 'Aucun type', value: 'Ajoute-en un ci-dessous.', inline: false }],
          ),
        ],
        components: [
          row(
            btn('tk2_cfg_type_add', 'Ajouter un type', ButtonStyle.Success, '➕'),
            btn('tk2_cfg_send', 'Envoyer / rafraîchir le panneau', ButtonStyle.Primary, '📤'),
          ),
          ...(cfg.types.length
            ? [
                row(
                  typeSelect(cfg, 'tk2_cfg_sel_type', 'Modifier un type…', guild),
                ),
                row(
                  new StringSelectMenuBuilder()
                    .setCustomId('tk2_cfg_sel_del_type')
                    .setPlaceholder('Supprimer un type…')
                    .addOptions(
                      cfg.types.slice(0, 25).map((type) =>
                        new StringSelectMenuOptionBuilder()
                          .setLabel(cut(type.label, 80))
                          .setValue(type.id)
                          .setEmoji('🗑️'),
                      ),
                    ),
                ),
              ]
            : []),
          ...navRows('types'),
        ],
      };
    }

    const type = cfg.types.find((t) => t.id === selectedTypeId) || cfg.types[0];
    if (!type) return buildView('types', cfg, guild, null, awaitingPanelChannel);
    const e = type.openEmbed;
    return {
      embeds: [
        embed(
          `⚙️ Type : ${cut(type.label, 60)}`,
          `Identifiant : \`${type.id}\` — modifiable via les boutons ci-dessous.`,
          [
            { name: 'Emoji / Style', value: `${type.emoji} • \`${type.style}\``, inline: true },
            { name: 'Description', value: cut(type.description, 400), inline: true },
            { name: 'Demander un motif', value: yes(type.askReason), inline: true },
            { name: 'Mentionner le créateur', value: yes(type.ping), inline: true },
            { name: 'Message d’ouverture', value: type.openMode === 'embed' ? '🧱 Embed' : '📝 Texte', inline: true },
            { name: 'Titre embed', value: cut(e.title, 300), inline: true },
            { name: 'Description embed', value: cut(e.description, 900), inline: false },
            { name: 'Couleur', value: `\`${e.color}\``, inline: true },
            { name: 'Champs', value: e.fields.length ? e.fields.map((f) => `• ${f.name}`).join('\n') : '`Aucun`', inline: false },
            { name: 'Texte d’ouverture', value: cut(type.openText, 500), inline: false },
          ],
        ),
      ],
      components: [
        row(
          btn('tk2_cfg_modal:type_main', 'Libellé / emoji / style', ButtonStyle.Primary, '🏷️'),
          btn('tk2_cfg_type_ask', 'Demander un motif', type.askReason ? ButtonStyle.Success : ButtonStyle.Secondary, '❓'),
          btn('tk2_cfg_type_openmode', type.openMode === 'embed' ? 'Passer en texte' : 'Passer en embed', ButtonStyle.Primary, '🔁'),
          btn('tk2_cfg_type_ping', 'Mentions', type.ping ? ButtonStyle.Success : ButtonStyle.Secondary, '📣'),
        ),
        row(
          btn('tk2_cfg_modal:type_text', 'Modifier le texte d’ouverture', ButtonStyle.Primary, '✏️'),
          btn('tk2_cfg_modal:type_embed', 'Embed : titre / desc / couleur', ButtonStyle.Primary, '🧱'),
          btn('tk2_cfg_modal:type_extra', 'Embed : image / auteur / champs', ButtonStyle.Primary, '🖼️'),
        ),
        row(
          categorySelect('tk2_cfg_sel_type_cat', 'Catégorie pour ce type (optionnel)'),
        ),
        row(
          roleSelect('tk2_cfg_sel_type_staff', 'Rôles staff pour ce type (optionnel)'),
        ),
        ...navRows('type'),
      ],
    };
  }

  if (view === 'place') {
    return {
      embeds: [
        embed(
          '📁 Catégories & rôles staff',
          'Les salons de tickets sont créés dans la catégorie choisie. Les rôles staff peuvent y accéder.',
          [
            { name: 'Catégorie (ouverts)', value: cfg.categoryId ? `<#${cfg.categoryId}>` : '`Création automatique`', inline: true },
            { name: 'Catégorie (fermés)', value: cfg.closedCategoryId ? `<#${cfg.closedCategoryId}>` : '`Aucun déplacement`', inline: true },
            { name: 'Rôles staff', value: cfg.staffRoleIds.length ? cfg.staffRoleIds.map((id) => `<@&${id}>`).join(', ') : '`Aucun ( Manage Channels )`', inline: false },
            { name: 'Limite par utilisateur', value: `${cfg.maxTicketsPerUser}`, inline: true },
          ],
        ),
      ],
      components: [
        row(categorySelect('tk2_cfg_sel_cat', 'Catégorie des tickets ouverts')),
        row(categorySelect('tk2_cfg_sel_closedcat', 'Catégorie des tickets fermés')),
        row(roleSelect('tk2_cfg_sel_staff', 'Rôles staff (multiple)')),
        ...navRows('place'),
      ],
    };
  }

  if (view === 'messages') {
    const m = cfg.messages;
    return {
      embeds: [
        embed(
          '💬 Messages du bot',
          'Personnalise les messages envoyés aux utilisateurs. Les variables `{number}`, `{user}`, `{type}`, `{reason}`, `{channel}`, `{guild}` sont disponibles.',
          [
            { name: 'Ping à l’ouverture', value: cut(m.openingPing, 400), inline: false },
            { name: 'DM à la fermeture', value: `${yes(m.closeDmEnabled)} — ${cut(m.closeDm, 500)}`, inline: false },
            { name: 'Motif par défaut', value: cut(cfg.closeReasonDefault, 300), inline: false },
            { name: 'Feedback', value: yes(m.feedbackEnabled), inline: true },
            { name: 'Question', value: cut(m.feedbackPrompt, 400), inline: false },
            { name: 'Remerciement', value: cut(m.feedbackThanks, 400), inline: false },
          ],
        ),
      ],
      components: [
        row(
          btn('tk2_cfg_modal:msg_ping', 'Ping d’ouverture', ButtonStyle.Primary, '📣'),
          btn('tk2_cfg_modal:msg_dm', 'Message DM fermeture', ButtonStyle.Primary, '✉️'),
          btn('tk2_cfg_toggle_dm', m.closeDmEnabled ? 'DM activé' : 'DM désactivé', m.closeDmEnabled ? ButtonStyle.Success : ButtonStyle.Secondary, '📨'),
        ),
        row(
          btn('tk2_cfg_modal:msg_feedback', 'Messages de feedback', ButtonStyle.Primary, '⭐'),
          btn('tk2_cfg_toggle_feedback', m.feedbackEnabled ? 'Feedback activé' : 'Feedback désactivé', m.feedbackEnabled ? ButtonStyle.Success : ButtonStyle.Secondary, '📋'),
          btn('tk2_cfg_modal:msg_reason', 'Motif par défaut', ButtonStyle.Primary, '📝'),
        ),
        ...navRows('messages'),
      ],
    };
  }

  if (view === 'logs') {
    const l = cfg.logs;
    const events = Object.entries(l.events)
      .map(([key, value]) => `${yes(value)} ${key}`)
      .join(' • ');
    return {
      embeds: [
        embed(
          '📜 Logs & transcript',
          'Choisis où envoyer les événements et les transcripts HTML des tickets.',
          [
            { name: 'Logs', value: `${yes(l.enabled)} ${l.channelId ? `<#${l.channelId}>` : '`salon non défini`'}`, inline: false },
            { name: 'Événements', value: cut(events, 900), inline: false },
            { name: 'Mentionner les staff', value: yes(l.mentionStaff), inline: true },
            { name: 'Transcript', value: yes(l.transcriptEnabled), inline: true },
            { name: 'Salon transcript', value: l.transcriptChannelId ? `<#${l.transcriptChannelId}>` : '`logs`', inline: true },
            { name: 'À la fermeture', value: yes(l.transcriptOnClose), inline: true },
          ],
        ),
      ],
      components: [
        row(
          btn('tk2_cfg_toggle_logs', l.enabled ? 'Logs activés' : 'Logs désactivés', l.enabled ? ButtonStyle.Success : ButtonStyle.Secondary, '📢'),
          btn('tk2_cfg_toggle_mention', l.mentionStaff ? 'Mentions ON' : 'Mentions OFF', l.mentionStaff ? ButtonStyle.Success : ButtonStyle.Secondary, '🔔'),
        ),
        row(channelSelect('tk2_cfg_sel_logs', 'Salon des logs')),
        row(
          btn('tk2_cfg_toggle_transcript', l.transcriptEnabled ? 'Transcript activé' : 'Transcript désactivé', l.transcriptEnabled ? ButtonStyle.Success : ButtonStyle.Secondary, '📜'),
          btn('tk2_cfg_toggle_onclose', l.transcriptOnClose ? 'À la fermeture ON' : 'À la fermeture OFF', l.transcriptOnClose ? ButtonStyle.Success : ButtonStyle.Secondary, '🔒'),
        ),
        row(channelSelect('tk2_cfg_sel_transcript', 'Salon des transcripts')),
        ...navRows('logs'),
      ],
    };
  }

  if (view === 'behavior') {
    return {
      embeds: [
        embed(
          '⚙️ Comportement',
          'Règles générales du système de tickets.',
          [
            { name: 'Système', value: cfg.enabled ? '✅ Activé' : '❌ Désactivé', inline: true },
            { name: 'Tickets max / utilisateur', value: `${cfg.maxTicketsPerUser}`, inline: true },
            { name: 'Délai avant suppression', value: `${cfg.deleteDelaySeconds} s`, inline: true },
            { name: 'Auto-fermeture', value: cfg.autoCloseHours ? `${cfg.autoCloseHours} h` : 'Désactivée', inline: true },
            { name: 'Motif à la fermeture', value: cfg.closeReasonModal ? '✅ Demandé via formulaire' : '❌ Automatique', inline: false },
          ],
        ),
      ],
      components: [
        row(
          btn('tk2_cfg_modal:beh_max', 'Limite de tickets', ButtonStyle.Primary, '🔢'),
          btn('tk2_cfg_modal:beh_delay', 'Délai de suppression', ButtonStyle.Primary, '⏱️'),
          btn('tk2_cfg_modal:beh_auto', 'Auto-fermeture', ButtonStyle.Primary, '⏰'),
        ),
        row(
          btn('tk2_cfg_toggle_reasonmodal', cfg.closeReasonModal ? 'Formulaire ON' : 'Formulaire OFF', cfg.closeReasonModal ? ButtonStyle.Success : ButtonStyle.Secondary, '📝'),
          btn('tk2_cfg_toggle', cfg.enabled ? 'Désactiver le système' : 'Activer le système', cfg.enabled ? ButtonStyle.Danger : ButtonStyle.Success, '🔌'),
        ),
        ...navRows('behavior'),
      ],
    };
  }

  // Accueil
  return {
    embeds: [
      embed(
        '🎫 Configuration des tickets v2',
        `Serveur **${guild.name}** — tout est configurable ici.\n\n` +
          '💡 Commence par **Envoyer / rafraîchir le panneau** pour créer le message avec les boutons.',
        [
          { name: 'État', value: cfg.enabled ? '✅ Activé' : '❌ Désactivé', inline: true },
          { name: 'Salon du panneau', value: cfg.panelChannelId ? `<#${cfg.panelChannelId}>` : '`Non défini`', inline: true },
          { name: 'Mode', value: cfg.panelMode === 'embed' ? '🧱 Embed' : '📝 Texte', inline: true },
          { name: 'Types de tickets', value: `${cfg.types.length}`, inline: true },
          { name: 'Catégorie', value: cfg.categoryId ? `<#${cfg.categoryId}>` : '`Auto`', inline: true },
          { name: 'Rôles staff', value: cfg.staffRoleIds.length ? `${cfg.staffRoleIds.length} rôle(s)` : '`Aucun`', inline: true },
          { name: 'Logs', value: `${yes(cfg.logs.enabled)} ${cfg.logs.channelId ? `<#${cfg.logs.channelId}>` : 'non défini'}`, inline: false },
          { name: 'Transcript', value: yes(cfg.logs.transcriptEnabled), inline: true },
          { name: 'Feedback', value: yes(cfg.messages.feedbackEnabled), inline: true },
          { name: 'DM fermeture', value: yes(cfg.messages.closeDmEnabled), inline: true },
          { name: 'Limite / user', value: `${cfg.maxTicketsPerUser}`, inline: true },
        ],
      ),
    ],
    components: [
      row(
        btn('tk2_cfg_v:panel', 'Panneau', ButtonStyle.Primary, '🎨'),
        btn('tk2_cfg_v:types', 'Types & boutons', ButtonStyle.Primary, '🔘'),
        btn('tk2_cfg_v:place', 'Catégories & rôles', ButtonStyle.Primary, '📁'),
      ),
      row(
        btn('tk2_cfg_v:messages', 'Messages', ButtonStyle.Secondary, '💬'),
        btn('tk2_cfg_v:logs', 'Logs & transcript', ButtonStyle.Secondary, '📜'),
        btn('tk2_cfg_v:behavior', 'Comportement', ButtonStyle.Secondary, '⚙️'),
      ),
      row(
        btn('tk2_cfg_send', 'Envoyer / rafraîchir le panneau', ButtonStyle.Success, '📤'),
        btn('tk2_cfg_preview', 'Aperçu', ButtonStyle.Secondary, '👁️'),
      ),
      row(
        btn('tk2_cfg_reset', 'Tout réinitialiser', ButtonStyle.Danger, '♻️'),
        btn('tk2_cfg_close', 'Fermer', ButtonStyle.Danger, '❌'),
      ),
      ...(awaitingPanelChannel
        ? [row(channelSelect('tk2_cfg_sel_panel', 'Choisis le salon du panneau…'))]
        : []),
    ],
  };
}

// ─── Sessions & modales ────────────────────────────────────────────────────────

const SESSION_TTL_MS = 30 * 60_000;
const sessions = new Map();
const diagnostics = { received: 0, handled: 0, errors: 0, recent: [] };

function recordDiagnostic(entry) {
  diagnostics.recent.push({ at: new Date().toISOString(), ...entry });
  if (diagnostics.recent.length > 25) diagnostics.recent.shift();
}

export function getDashboardDiagnostics() {
  return {
    activeSessions: sessions.size,
    received: diagnostics.received,
    handled: diagnostics.handled,
    errors: diagnostics.errors,
    recent: diagnostics.recent.slice(-12),
  };
}

function sessionKey(interaction) {
  const guildId = interaction.guildId || interaction.guild?.id || 'dm';
  return `${guildId}:${interaction.user?.id}:${interaction.channelId}`;
}

async function getSession(interaction, client) {
  const key = sessionKey(interaction);
  let session = sessions.get(key);
  if (session && Date.now() - session.updatedAt > SESSION_TTL_MS) {
    sessions.delete(key);
    session = null;
  }
  if (!session) {
    const cfg = await getV2Config(client, interaction.guildId);
    session = {
      cfg,
      view: 'home',
      selectedTypeId: cfg.types[0]?.id || null,
      awaitingPanelChannel: false,
      updatedAt: Date.now(),
    };
    sessions.set(key, session);
  }
  session.updatedAt = Date.now();
  return session;
}

function input(id, label, value = '', options = {}) {
  return {
    id,
    label: label.slice(0, 45),
    value: String(value ?? '').slice(0, options.max || 4000),
    style: options.style || TextInputStyle.Short,
    required: options.required !== false,
    max: options.max || 4000,
    placeholder: options.placeholder || '',
  };
}

async function showModal(interaction, customId, title, inputs) {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(title.slice(0, 45));
  modal.addComponents(
    ...inputs.map((cfg) =>
      row(
        new TextInputBuilder()
          .setCustomId(cfg.id)
          .setLabel(cfg.label)
          .setStyle(cfg.style)
          .setRequired(cfg.required)
          .setMaxLength(cfg.max)
          .setValue(cfg.value || '')
          .setPlaceholder(cfg.placeholder),
      ),
    ),
  );
  await interaction.showModal(modal);
}

function readValues(interaction, keys) {
  const values = {};
  for (const key of keys) {
    try {
      values[key] = interaction.fields?.getTextInputValue(key) ?? '';
    } catch {
      values[key] = '';
    }
  }
  return values;
}

async function notice(interaction, message) {
  const payload = {
    content: message,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  };
  try {
    await interaction.followUp(payload);
  } catch (error) {
    logger.debug('[ticketconfig] followUp impossible:', error.message);
  }
}

function guildOf(interaction) {
  return interaction.guild || { name: 'Serveur', emojis: { cache: new Map() } };
}

async function render(session, interaction) {
  const payload = buildView(
    session.view,
    session.cfg,
    guildOf(interaction),
    session.selectedTypeId,
    session.awaitingPanelChannel,
  );
  const ok = await InteractionHelper.safeEditReply(interaction, {
    ...payload,
    allowedMentions: { parse: [] },
  });
  if (!ok) {
    diagnostics.errors++;
    recordDiagnostic({ customId: interaction.customId, status: 'render_failed', view: session.view, rows: payload.components?.length });
    logger.error(`[ticketconfig] rendu de la vue "${session.view}" refusé par Discord`);
    await notice(
      interaction,
      '⚠️ Discord a refusé l’affichage de cette vue. Vérifie que les emojis du serveur existent bien ici, puis réessaie.',
    );
  }
}

async function persist(session, interaction) {
  session.cfg = await saveV2Config(interaction.client, interaction.guildId, session.cfg);
  await render(session, interaction);
}

async function sendPanel(session, interaction, channel) {
  const guild = guildOf(interaction);
  const payload = buildPanelPayload({ ...session.cfg, __guildName: guild.name }, guild);
  let message = null;
  if (session.cfg.panelMessageId) {
    message = await channel.messages.fetch(session.cfg.panelMessageId).catch(() => null);
  }
  if (message) {
    const editResult = await message.edit(payload).catch((error) => error);
    if (editResult instanceof Error) {
      logger.warn('[ticketconfig] édition du panneau impossible, nouvel envoi:', editResult.message);
      message = null;
    }
  }
  if (!message) {
    const sendResult = await channel.send(payload).catch((error) => error);
    if (sendResult instanceof Error) {
      logger.error('[ticketconfig] envoi du panneau impossible:', sendResult);
      return {
        ok: false,
        error: sendResult.code === 50035
          ? 'Discord refuse un composant du panneau (emoji du serveur introuvable ou libellé invalide). Utilise un emoji présent sur ce serveur ou un emoji Unicode.'
          : 'Impossible d’envoyer le panneau dans ce salon (vérifie mes permissions d’écriture).',
      };
    }
    message = sendResult;
  }
  session.cfg.panelChannelId = channel.id;
  session.cfg.panelMessageId = message.id;
  return { ok: true };
}

function modalFieldsFor(session, key) {
  const cfg = session.cfg;
  const type = cfg.types.find((t) => t.id === session.selectedTypeId) || cfg.types[0];

  switch (key) {
    case 'panel_text':
      return ['Texte du panneau', null, cfg, [
        input('text', 'Texte affiché', cfg.panelText, { style: TextInputStyle.Paragraph, max: 1800 }),
      ]];
    case 'panel_main':
    case 'type_embed': {
      const target = key === 'panel_main' ? cfg.panelEmbed : type?.openEmbed;
      if (!target) return null;
      return ['Embed — principal', null, target, [
        input('title', 'Titre', target.title, { max: 256 }),
        input('description', 'Description', target.description, { style: TextInputStyle.Paragraph, max: 4000 }),
        input('color', 'Couleur (#HEX ou nom)', target.color, { max: 40 }),
        input('footer', 'Pied de page', target.footer, { max: 200 }),
        input('image', 'URL de l’image', target.image, { required: false, max: 400 }),
      ]];
    }
    case 'panel_extra':
    case 'type_extra': {
      const target = key === 'panel_extra' ? cfg.panelEmbed : type?.openEmbed;
      if (!target) return null;
      return ['Embed — avancé', null, target, [
        input('thumbnail', 'URL miniature', target.thumbnail, { required: false, max: 400 }),
        input('authorName', 'Nom auteur', target.authorName, { required: false, max: 200 }),
        input('authorIcon', 'URL icône auteur', target.authorIcon, { required: false, max: 400 }),
        input('fields', 'Champs : Nom::Valeur::true (1/ligne)', serializeFields(target.fields), {
          style: TextInputStyle.Paragraph, required: false, max: 4000,
        }),
      ]];
    }
    case 'type_main':
      if (!type) return null;
      return ['Modifier le type', null, type, [
        input('label', 'Nom affiché', type.label, { max: 80 }),
        input('emoji', 'Emoji', type.emoji, { max: 64, placeholder: '🎫 ou <:nom:id>' }),
        input('description', 'Description', type.description, { max: 120 }),
        input('style', 'Style (Primary/Secondary/Success/Danger)', type.style, { max: 20 }),
      ]];
    case 'type_text':
      if (!type) return null;
      return ['Texte d’ouverture', null, type, [
        input('text', 'Texte ({user} {type} {number} …)', type.openText, {
          style: TextInputStyle.Paragraph, max: 1800,
        }),
      ]];
    case 'msg_ping':
      return ['Ping d’ouverture', null, cfg.messages, [
        input('text', 'Texte supplémentaire', cfg.messages.openingPing, { max: 300 }),
      ]];
    case 'msg_dm':
      return ['DM de fermeture', null, cfg.messages, [
        input('text', 'Message', cfg.messages.closeDm, { style: TextInputStyle.Paragraph, max: 1800 }),
      ]];
    case 'msg_feedback':
      return ['Feedback', null, cfg.messages, [
        input('prompt', 'Question', cfg.messages.feedbackPrompt, { max: 120 }),
        input('thanks', 'Remerciement', cfg.messages.feedbackThanks, { max: 300 }),
      ]];
    case 'msg_reason':
      return ['Motif par défaut', null, cfg, [
        input('text', 'Motif', cfg.closeReasonDefault, { max: 200 }),
      ]];
    case 'beh_max':
      return ['Limite de tickets', null, cfg, [
        input('value', 'Nombre (1-25)', String(cfg.maxTicketsPerUser), { max: 5 }),
      ]];
    case 'beh_delay':
      return ['Délai de suppression', null, cfg, [
        input('value', 'Secondes (0-60)', String(cfg.deleteDelaySeconds), { max: 5 }),
      ]];
    case 'beh_auto':
      return ['Auto-fermeture', null, cfg, [
        input('value', 'Heures (0 = désactivé)', String(cfg.autoCloseHours), { max: 6 }),
      ]];
    default:
      return null;
  }
}

async function applyModalSubmit(interaction, session, customId) {
  const cfg = session.cfg;
  const type = cfg.types.find((t) => t.id === session.selectedTypeId) || cfg.types[0];

  if (customId === 'tk2_cfg_modal_reset') {
    const v = readValues(interaction, ['confirm']);
    if (v.confirm.trim().toUpperCase() !== 'RESET') {
      return notice(interaction, 'Réinitialisation annulée.');
    }
    session.cfg = await resetV2Config(interaction.client, interaction.guildId);
    session.view = 'home';
    session.selectedTypeId = session.cfg.types[0]?.id || null;
    session.awaitingPanelChannel = false;
    return render(session, interaction);
  }

  if (customId === 'tk2_cfg_modal_type_add') {
    const v = readValues(interaction, ['id', 'emoji', 'label', 'description', 'style']);
    const emoji = v.emoji.trim()
      ? safeComponentEmoji(v.emoji, guildOf(interaction), null)
      : '🎫';
    if (!emoji) {
      return notice(
        interaction,
        'Emoji invalide ou introuvable sur ce serveur : utilise un emoji Unicode ou un emoji du serveur `<:nom:id>` présent ici.',
      );
    }
    const newType = createDefaultType(v.id, {
      emoji,
      label: v.label || 'Nouveau ticket',
      description: v.description || '',
      style: parseStyle(v.style),
    });
    if (cfg.types.some((t) => t.id === newType.id)) {
      return notice(interaction, 'Cet identifiant existe déjà.');
    }
    cfg.types.push(newType);
    session.selectedTypeId = newType.id;
    session.view = 'type';
    return persist(session, interaction);
  }

  if (!customId.startsWith('tk2_cfg_modal:')) return;
  const key = customId.split(':')[1];
  const field = modalFieldsFor(session, key);
  if (!field) return;
  const [, , target, inputs] = field;
  const v = readValues(interaction, inputs.map((f) => f.id));

  switch (key) {
    case 'panel_text':
      cfg.panelText = v.text;
      break;
    case 'type_text':
      if (type) type.openText = v.text;
      break;
    case 'msg_ping':
      cfg.messages.openingPing = v.text;
      break;
    case 'msg_dm':
      cfg.messages.closeDm = v.text;
      break;
    case 'msg_reason':
      cfg.closeReasonDefault = v.text;
      break;
    case 'beh_max': {
      const n = Number(v.value);
      if (!Number.isInteger(n) || n < 1 || n > 25) return notice(interaction, 'Nombre invalide (1-25).');
      cfg.maxTicketsPerUser = n;
      break;
    }
    case 'beh_delay': {
      const n = Number(v.value);
      if (!Number.isInteger(n) || n < 0 || n > 60) return notice(interaction, 'Délai invalide (0-60).');
      cfg.deleteDelaySeconds = n;
      break;
    }
    case 'beh_auto': {
      const n = Number(v.value);
      if (!Number.isInteger(n) || n < 0 || n > 720) return notice(interaction, 'Valeur invalide (0-720).');
      cfg.autoCloseHours = n;
      break;
    }
    case 'panel_main':
    case 'type_embed':
      target.title = v.title;
      target.description = v.description;
      target.color = v.color || 'info';
      target.footer = v.footer;
      target.image = v.image;
      break;
    case 'panel_extra':
    case 'type_extra':
      target.thumbnail = v.thumbnail;
      target.authorName = v.authorName;
      target.authorIcon = v.authorIcon;
      target.fields = parseFieldsInput(v.fields);
      break;
    case 'type_main': {
      if (!type) return;
      const emoji = v.emoji.trim() ? safeComponentEmoji(v.emoji, guildOf(interaction), null) : type.emoji;
      if (!emoji) {
        return notice(
          interaction,
          'Emoji invalide ou introuvable sur ce serveur : utilise un emoji Unicode ou un emoji du serveur `<:nom:id>` présent ici.',
        );
      }
      type.label = v.label || type.label;
      type.emoji = emoji;
      type.description = v.description;
      type.style = parseStyle(v.style, type.style);
      break;
    }
    case 'msg_feedback':
      cfg.messages.feedbackPrompt = v.prompt;
      cfg.messages.feedbackThanks = v.thanks;
      break;
    default:
      return;
  }

  return persist(session, interaction);
}

const CHANNEL_TARGETS = {
  tk2_cfg_sel_panel: (session, interaction, channelId, channel) => {
    if (channel.type !== ChannelType.GuildText) return { ok: false, error: 'Choisis un salon textuel pour le panneau.' };
    session.cfg.panelChannelId = channelId;
    session.awaitingPanelChannel = false;
    return sendPanel(session, interaction, channel);
  },
  tk2_cfg_sel_cat: (session, _i, channelId, channel) => {
    if (channel.type !== ChannelType.GuildCategory) return { ok: false, error: 'Choisis une catégorie (pas un salon).' };
    session.cfg.categoryId = channelId;
  },
  tk2_cfg_sel_closedcat: (session, _i, channelId, channel) => {
    if (channel.type !== ChannelType.GuildCategory) return { ok: false, error: 'Choisis une catégorie (pas un salon).' };
    session.cfg.closedCategoryId = channelId;
  },
  tk2_cfg_sel_logs: (session, _i, channelId, channel) => {
    if (channel.type !== ChannelType.GuildText) return { ok: false, error: 'Choisis un salon textuel pour les logs.' };
    session.cfg.logs.channelId = channelId;
  },
  tk2_cfg_sel_transcript: (session, _i, channelId, channel) => {
    if (channel.type !== ChannelType.GuildText) return { ok: false, error: 'Choisis un salon textuel pour les transcripts.' };
    session.cfg.logs.transcriptChannelId = channelId;
  },
  tk2_cfg_sel_type_cat: (session, _i, channelId, channel) => {
    if (channel.type !== ChannelType.GuildCategory) return { ok: false, error: 'Choisis une catégorie (pas un salon).' };
    const type = session.cfg.types.find((t) => t.id === session.selectedTypeId);
    if (type) type.categoryId = channelId;
  },
};

// ─── Routeur global des interactions tk2_cfg_* ────────────────────────────────

export async function handleComponent(interaction, client) {
  const id = interaction.customId;
  diagnostics.received++;
  recordDiagnostic({ customId: id, status: 'received' });

  try {
    // Boutons qui ouvrent une modale : ne pas defer, showModal uniquement.
    if (id === 'tk2_cfg_type_add') {
      return await showModal(interaction, 'tk2_cfg_modal_type_add', 'Ajouter un type', [
        input('id', 'Identifiant (lettres/chiffres)', 'nouveau', { max: 32 }),
        input('emoji', 'Emoji', '🎫', { max: 64, placeholder: '🎫 ou <:nom:id>' }),
        input('label', 'Nom affiché', 'Nouveau ticket', { max: 80 }),
        input('description', 'Description courte', '', { max: 120 }),
        input('style', 'Style (Primary/Secondary/Success/Danger)', 'Primary', { max: 20 }),
      ]);
    }
    if (id === 'tk2_cfg_reset') {
      return await showModal(interaction, 'tk2_cfg_modal_reset', 'Réinitialiser', [
        input('confirm', 'Écris RESET pour confirmer', '', { placeholder: 'RESET' }),
      ]);
    }
    if (
      (id.startsWith('tk2_cfg_modal:') || id === 'tk2_cfg_modal_type_add' || id === 'tk2_cfg_modal_reset') &&
      interaction.isModalSubmit?.()
    ) {
      const session = await getSession(interaction, client);
      await interaction.deferUpdate().catch(() => {});
      await applyModalSubmit(interaction, session, id);
      diagnostics.handled++;
      recordDiagnostic({ customId: id, status: 'handled', view: session.view });
      return;
    }

    const session = await getSession(interaction, client);
    const cfg = session.cfg;

    if (id === 'tk2_cfg_close') {
      await interaction.deferUpdate().catch(() => {});
      sessions.delete(sessionKey(interaction));
      await interaction.deleteReply().catch(() => {});
      diagnostics.handled++;
      return;
    }

    // Les boutons de modale (hors soumission) ouvrent le formulaire.
    if (id.startsWith('tk2_cfg_modal:')) {
      const field = modalFieldsFor(session, id.split(':')[1]);
      if (!field) return;
      const [title, , , inputs] = field;
      return await showModal(interaction, id, title, inputs);
    }

    // Tout le reste est accusé immédiatement puis rendu.
    await interaction.deferUpdate().catch(() => {});
    let mutated = false;

    if (id.startsWith('tk2_cfg_v:')) {
      session.view = id.split(':')[1];
      session.awaitingPanelChannel = false;
    } else if (id === 'tk2_cfg_home') {
      session.view = 'home';
      session.awaitingPanelChannel = false;
    } else if (id === 'tk2_cfg_send') {
      session.awaitingPanelChannel = true;
      session.view = 'home';
    } else if (id === 'tk2_cfg_preview') {
      const payload = buildPanelPayload({ ...cfg, __guildName: guildOf(interaction).name }, guildOf(interaction));
      await interaction.followUp({
        ...payload,
        content: `👁️ **Aperçu du panneau** (${cfg.panelMode})\n${payload.content || ''}`.slice(0, 2000),
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      }).catch(() => {});
      diagnostics.handled++;
      return;
    } else if (id === 'tk2_cfg_toggle') { cfg.enabled = !cfg.enabled; mutated = true; }
    else if (id === 'tk2_cfg_toggle_dm') { cfg.messages.closeDmEnabled = !cfg.messages.closeDmEnabled; mutated = true; }
    else if (id === 'tk2_cfg_toggle_feedback') { cfg.messages.feedbackEnabled = !cfg.messages.feedbackEnabled; mutated = true; }
    else if (id === 'tk2_cfg_toggle_logs') { cfg.logs.enabled = !cfg.logs.enabled; mutated = true; }
    else if (id === 'tk2_cfg_toggle_mention') { cfg.logs.mentionStaff = !cfg.logs.mentionStaff; mutated = true; }
    else if (id === 'tk2_cfg_toggle_transcript') { cfg.logs.transcriptEnabled = !cfg.logs.transcriptEnabled; mutated = true; }
    else if (id === 'tk2_cfg_toggle_onclose') { cfg.logs.transcriptOnClose = !cfg.logs.transcriptOnClose; mutated = true; }
    else if (id === 'tk2_cfg_toggle_reasonmodal') { cfg.closeReasonModal = !cfg.closeReasonModal; mutated = true; }
    else if (id === 'tk2_cfg_mode_embed') { cfg.panelMode = 'embed'; mutated = true; }
    else if (id === 'tk2_cfg_mode_text') { cfg.panelMode = 'text'; mutated = true; }
    else if (id === 'tk2_cfg_type_ping' || id === 'tk2_cfg_type_ask' || id === 'tk2_cfg_type_openmode') {
      const type = cfg.types.find((t) => t.id === session.selectedTypeId);
      if (!type) return;
      if (id === 'tk2_cfg_type_ping') type.ping = !type.ping;
      if (id === 'tk2_cfg_type_ask') type.askReason = !type.askReason;
      if (id === 'tk2_cfg_type_openmode') type.openMode = type.openMode === 'embed' ? 'text' : 'embed';
      mutated = true;
    } else if (id === 'tk2_cfg_sel_type') {
      session.selectedTypeId = interaction.values?.[0] || session.selectedTypeId;
      session.view = 'type';
    } else if (id === 'tk2_cfg_sel_del_type') {
      const value = interaction.values?.[0];
      cfg.types = cfg.types.filter((t) => t.id !== value);
      session.selectedTypeId = cfg.types[0]?.id || null;
      mutated = true;
    } else if (CHANNEL_TARGETS[id]) {
      const channelId = interaction.values?.[0];
      const channel = await guildOf(interaction).channels?.fetch(channelId).catch(() => null);
      if (!channel) return notice(interaction, 'Salon introuvable.');
      const result = await CHANNEL_TARGETS[id](session, interaction, channelId, channel);
      if (result?.ok === false) return notice(interaction, `⚠️ ${result.error}`);
      mutated = true;
    } else if (id === 'tk2_cfg_sel_staff' || id === 'tk2_cfg_sel_type_staff') {
      const roleIds = (interaction.values || []).filter((value) => /^\d{15,20}$/.test(value));
      if (id === 'tk2_cfg_sel_staff') cfg.staffRoleIds = roleIds;
      else {
        const type = cfg.types.find((t) => t.id === session.selectedTypeId);
        if (type) type.staffRoleIds = roleIds;
      }
      mutated = true;
    } else {
      logger.warn(`[ticketconfig] action inconnue: ${id}`);
      return;
    }

    if (mutated) await persist(session, interaction);
    else await render(session, interaction);
    diagnostics.handled++;
    recordDiagnostic({ customId: id, status: 'handled', view: session.view });
  } catch (error) {
    if (error.code === 40060 || error.code === 10062) return;
    diagnostics.errors++;
    recordDiagnostic({ customId: id, status: 'error', error: error.message });
    logger.error('[ticketconfig] erreur:', error);
    await notice(interaction, 'Une erreur est survenue. Réessaie.');
  }
}

// ─── Dashboard ────────────────────────────────────────────────────────────────

export default {
  async execute(interaction, client) {
    await InteractionHelper.safeDeferOrUpdate(interaction, { flags: MessageFlags.Ephemeral });
    const session = await getSession(interaction, client);
    await render(session, interaction);
  },
};
