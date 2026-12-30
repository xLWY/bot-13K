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
          channelSelect('tk2_cfg_sel_type_cat', 'Catégorie pour ce type (optionnel)'),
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
        row(channelSelect('tk2_cfg_sel_cat', 'Catégorie des tickets ouverts')),
        row(channelSelect('tk2_cfg_sel_closedcat', 'Catégorie des tickets fermés')),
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

// ─── Modales ──────────────────────────────────────────────────────────────────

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

async function askModal(i, customId, title, inputs) {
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
  await i.showModal(modal);

  const submitted = await i.awaitModalSubmit({
    filter: (m) => m.customId === customId && m.user.id === i.user.id,
    time: 180_000,
  }).catch(() => null);
  if (!submitted) return null;

  await submitted.deferUpdate().catch(() => {});
  const values = {};
  for (const cfg of inputs) {
    values[cfg.id] = submitted.fields.getTextInputValue(cfg.id) ?? '';
  }
  values.__interaction = submitted;
  return values;
}

// ─── Dashboard ────────────────────────────────────────────────────────────────

export default {
  async execute(interaction, client) {
    const guildId = interaction.guildId;
    const guild = interaction.guild;

    await InteractionHelper.safeDeferOrUpdate(interaction, { flags: MessageFlags.Ephemeral });

    let cfg = await getV2Config(client, guildId);
    let view = 'home';
    let selectedTypeId = cfg.types[0]?.id || null;
    let awaitingPanelChannel = false;
    let lastInteraction = interaction;

    const replyMessage = await interaction.fetchReply().catch(() => null);
    const replyMessageId = replyMessage?.id;

    function formatPanelError(error) {
      if (error?.code === 50035) {
        return 'Discord refuse un composant du panneau (emoji du serveur introuvable ou libellé invalide). Utilise un emoji présent sur ce serveur ou un emoji Unicode.';
      }
      return 'Impossible d’envoyer le panneau dans ce salon (vérifie mes permissions d’écriture).';
    }

    async function notice(i, message) {
      const target = i || lastInteraction;
      const options = {
        content: message,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      };
      try {
        if (target?.followUp) {
          await target.followUp(options);
          return;
        }
      } catch (error) {
        logger.debug('[ticketconfig] followUp impossible:', error.message);
      }
      await InteractionHelper.safeReply(target, options).catch(() => {});
    }

    async function render() {
      const payload = buildView(view, cfg, guild, selectedTypeId, awaitingPanelChannel);
      if (payload.components.length > 5) {
        logger.error(`[ticketconfig] vue "${view}" dépasse la limite Discord de 5 rangées (${payload.components.length})`);
      }
      const ok = await InteractionHelper.safeEditReply(interaction, {
        ...payload,
        allowedMentions: { parse: [] },
      });
      if (!ok) {
        logger.error(`[ticketconfig] rendu de la vue "${view}" refusé par Discord`);
        await notice(
          lastInteraction,
          '⚠️ Discord a refusé l’affichage de cette vue. Vérifie que les emojis du serveur existent bien sur ce serveur, puis réessaie.',
        );
      }
    }

    async function persist() {
      cfg = await saveV2Config(client, guildId, cfg);
      await render();
    }

    async function sendPanel(channel) {
      const payload = buildPanelPayload({ ...cfg, __guildName: guild.name }, guild);
      let message = null;
      if (cfg.panelMessageId) {
        message = await channel.messages.fetch(cfg.panelMessageId).catch(() => null);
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
          return { ok: false, error: formatPanelError(sendResult) };
        }
        message = sendResult;
      }
      cfg.panelChannelId = channel.id;
      cfg.panelMessageId = message.id;
      return { ok: true };
    }

    InteractionHelper.armDashboardSession(interaction);
    await render();

    const collector = interaction.channel.createMessageComponentCollector({
      filter: (i) =>
        i.user.id === interaction.user.id &&
        (!replyMessageId || i.message.id === replyMessageId),
      time: SESSION_MS,
    });

    collector.on('collect', async (i) => {
      InteractionHelper.armDashboardSession(interaction);
      lastInteraction = i;
      try {
        const id = i.customId;

        // Discord exige une réponse en moins de 3 s. Les boutons qui ouvrent
        // une modale sont déjà accusés par showModal() : ne pas les defer.
        const opensModal =
          id.startsWith('tk2_cfg_modal:') ||
          id === 'tk2_cfg_reset' ||
          id === 'tk2_cfg_type_add';
        if (!opensModal) await i.deferUpdate().catch(() => {});

        // Navigation
        if (id.startsWith('tk2_cfg_v:')) {
          view = id.split(':')[1];
          awaitingPanelChannel = false;
          return render();
        }
        if (id === 'tk2_cfg_home') {
          view = 'home';
          awaitingPanelChannel = false;
          return render();
        }
        if (id === 'tk2_cfg_close') {
          return interaction.deleteReply().catch(() => {});
        }

        // Envoi du panneau
        if (id === 'tk2_cfg_send') {
          awaitingPanelChannel = true;
          view = 'home';
          return render();
        }

        // Aperçu
        if (id === 'tk2_cfg_preview') {
          const payload = buildPanelPayload({ ...cfg, __guildName: guild.name }, guild);
          await i.followUp({
            ...payload,
            content: `👁️ **Aperçu du panneau** (${cfg.panelMode})\n${payload.content || ''}`.slice(0, 2000),
            flags: MessageFlags.Ephemeral,
            allowedMentions: { parse: [] },
          }).catch(() => {});
          return;
        }

        // Reset
        if (id === 'tk2_cfg_reset') {
          const values = await askModal(i, 'tk2_cfg_modal_reset', 'Réinitialiser', [
            input('confirm', 'Écris RESET pour confirmer', '', { placeholder: 'RESET' }),
          ]);
          if (!values) return;
          if (values.confirm.trim().toUpperCase() !== 'RESET') {
            return notice(values.__interaction, 'Réinitialisation annulée.');
          }
          cfg = await resetV2Config(client, guildId);
          view = 'home';
          selectedTypeId = cfg.types[0]?.id || null;
          return render();
        }

        // Toggles généraux
        if (id === 'tk2_cfg_toggle') {
          cfg.enabled = !cfg.enabled;
          return persist();
        }
        if (id === 'tk2_cfg_toggle_dm') {
          cfg.messages.closeDmEnabled = !cfg.messages.closeDmEnabled;
          return persist();
        }
        if (id === 'tk2_cfg_toggle_feedback') {
          cfg.messages.feedbackEnabled = !cfg.messages.feedbackEnabled;
          return persist();
        }
        if (id === 'tk2_cfg_toggle_logs') {
          cfg.logs.enabled = !cfg.logs.enabled;
          return persist();
        }
        if (id === 'tk2_cfg_toggle_mention') {
          cfg.logs.mentionStaff = !cfg.logs.mentionStaff;
          return persist();
        }
        if (id === 'tk2_cfg_toggle_transcript') {
          cfg.logs.transcriptEnabled = !cfg.logs.transcriptEnabled;
          return persist();
        }
        if (id === 'tk2_cfg_toggle_onclose') {
          cfg.logs.transcriptOnClose = !cfg.logs.transcriptOnClose;
          return persist();
        }
        if (id === 'tk2_cfg_toggle_reasonmodal') {
          cfg.closeReasonModal = !cfg.closeReasonModal;
          return persist();
        }
        if (id === 'tk2_cfg_mode_embed') {
          cfg.panelMode = 'embed';
          return persist();
        }
        if (id === 'tk2_cfg_mode_text') {
          cfg.panelMode = 'text';
          return persist();
        }

        // Type : toggles
        if (id === 'tk2_cfg_type_add') {
          const values = await askModal(i, 'tk2_cfg_modal_type_add', 'Ajouter un type', [
            input('id', 'Identifiant (lettres/chiffres)', 'nouveau', { max: 32 }),
            input('emoji', 'Emoji', '🎫', { max: 64, placeholder: '🎫 ou <:nom:id>' }),
            input('label', 'Nom affiché', 'Nouveau ticket', { max: 80 }),
            input('description', 'Description courte', '', { max: 120 }),
            input('style', 'Style (Primary/Secondary/Success/Danger)', 'Primary', { max: 20 }),
          ]);
          if (!values) return;
          const emoji = values.emoji.trim() ? safeComponentEmoji(values.emoji, guild, null) : '🎫';
          if (!emoji) {
            return notice(
              values.__interaction,
              'Emoji invalide ou introuvable sur ce serveur : utilise un emoji Unicode ou un emoji du serveur `<:nom:id>` présent ici.',
            );
          }
          const type = createDefaultType(values.id, {
            emoji,
            label: values.label || 'Nouveau ticket',
            description: values.description || '',
            style: parseStyle(values.style),
          });
          if (cfg.types.some((t) => t.id === type.id)) {
            return notice(values.__interaction, 'Cet identifiant existe déjà.');
          }
          cfg.types.push(type);
          selectedTypeId = type.id;
          view = 'type';
          return persist();
        }

        if (id === 'tk2_cfg_type_ping' || id === 'tk2_cfg_type_ask' || id === 'tk2_cfg_type_openmode') {
          const type = cfg.types.find((t) => t.id === selectedTypeId);
          if (!type) return;
          if (id === 'tk2_cfg_type_ping') type.ping = !type.ping;
          if (id === 'tk2_cfg_type_ask') type.askReason = !type.askReason;
          if (id === 'tk2_cfg_type_openmode') type.openMode = type.openMode === 'embed' ? 'text' : 'embed';
          return persist();
        }

        // Modales
        if (id.startsWith('tk2_cfg_modal:')) {
          const key = id.split(':')[1];

          if (key === 'panel_text') {
            const v = await askModal(i, id, 'Texte du panneau', [
              input('text', 'Texte affiché', cfg.panelText, { style: TextInputStyle.Paragraph, max: 1800 }),
            ]);
            if (!v) return;
            cfg.panelText = v.text;
            return persist();
          }

          if (key === 'panel_main' || key === 'type_embed') {
            const target = key === 'panel_main' ? cfg.panelEmbed : cfg.types.find((t) => t.id === selectedTypeId)?.openEmbed;
            if (!target) return;
            const v = await askModal(i, id, 'Embed — principal', [
              input('title', 'Titre', target.title, { max: 256 }),
              input('description', 'Description', target.description, { style: TextInputStyle.Paragraph, max: 4000 }),
              input('color', 'Couleur (#HEX ou nom)', target.color, { max: 40 }),
              input('footer', 'Pied de page', target.footer, { max: 200 }),
              input('image', 'URL de l’image', target.image, { required: false, max: 400 }),
            ]);
            if (!v) return;
            target.title = v.title;
            target.description = v.description;
            target.color = v.color || 'info';
            target.footer = v.footer;
            target.image = v.image;
            return persist();
          }

          if (key === 'panel_extra' || key === 'type_extra') {
            const target = key === 'panel_extra' ? cfg.panelEmbed : cfg.types.find((t) => t.id === selectedTypeId)?.openEmbed;
            if (!target) return;
            const v = await askModal(i, id, 'Embed — avancé', [
              input('thumbnail', 'URL miniature', target.thumbnail, { required: false, max: 400 }),
              input('authorName', 'Nom auteur', target.authorName, { required: false, max: 200 }),
              input('authorIcon', 'URL icône auteur', target.authorIcon, { required: false, max: 400 }),
              input('fields', 'Champs : Nom::Valeur::true (1/ligne)', serializeFields(target.fields), {
                style: TextInputStyle.Paragraph, required: false, max: 4000,
              }),
            ]);
            if (!v) return;
            target.thumbnail = v.thumbnail;
            target.authorName = v.authorName;
            target.authorIcon = v.authorIcon;
            target.fields = parseFieldsInput(v.fields);
            return persist();
          }

          if (key === 'type_main') {
            const type = cfg.types.find((t) => t.id === selectedTypeId);
            if (!type) return;
            const v = await askModal(i, id, 'Modifier le type', [
              input('label', 'Nom affiché', type.label, { max: 80 }),
              input('emoji', 'Emoji', type.emoji, { max: 64, placeholder: '🎫 ou <:nom:id>' }),
              input('description', 'Description', type.description, { max: 120 }),
              input('style', 'Style (Primary/Secondary/Success/Danger)', type.style, { max: 20 }),
            ]);
            if (!v) return;
            const emoji = v.emoji.trim() ? safeComponentEmoji(v.emoji, guild, null) : type.emoji;
            if (!emoji) {
              return notice(
                v.__interaction,
                'Emoji invalide ou introuvable sur ce serveur : utilise un emoji Unicode ou un emoji du serveur `<:nom:id>` présent ici.',
              );
            }
            type.label = v.label || type.label;
            type.emoji = emoji;
            type.description = v.description;
            type.style = parseStyle(v.style, type.style);
            return persist();
          }

          if (key === 'type_text') {
            const type = cfg.types.find((t) => t.id === selectedTypeId);
            if (!type) return;
            const v = await askModal(i, id, 'Texte d’ouverture', [
              input('text', 'Texte ({user} {type} {number} …)', type.openText, {
                style: TextInputStyle.Paragraph, max: 1800,
              }),
            ]);
            if (!v) return;
            type.openText = v.text;
            return persist();
          }

          if (key === 'msg_ping') {
            const v = await askModal(i, id, 'Ping d’ouverture', [
              input('text', 'Texte supplémentaire', cfg.messages.openingPing, { max: 300 }),
            ]);
            if (!v) return;
            cfg.messages.openingPing = v.text;
            return persist();
          }

          if (key === 'msg_dm') {
            const v = await askModal(i, id, 'DM de fermeture', [
              input('text', 'Message', cfg.messages.closeDm, { style: TextInputStyle.Paragraph, max: 1800 }),
            ]);
            if (!v) return;
            cfg.messages.closeDm = v.text;
            return persist();
          }

          if (key === 'msg_feedback') {
            const v = await askModal(i, id, 'Feedback', [
              input('prompt', 'Question', cfg.messages.feedbackPrompt, { max: 120 }),
              input('thanks', 'Remerciement', cfg.messages.feedbackThanks, { max: 300 }),
            ]);
            if (!v) return;
            cfg.messages.feedbackPrompt = v.prompt;
            cfg.messages.feedbackThanks = v.thanks;
            return persist();
          }

          if (key === 'msg_reason') {
            const v = await askModal(i, id, 'Motif par défaut', [
              input('text', 'Motif', cfg.closeReasonDefault, { max: 200 }),
            ]);
            if (!v) return;
            cfg.closeReasonDefault = v.text;
            return persist();
          }

          if (key === 'beh_max') {
            const v = await askModal(i, id, 'Limite de tickets', [
              input('value', 'Nombre (1-25)', String(cfg.maxTicketsPerUser), { max: 5 }),
            ]);
            if (!v) return;
            const n = Number(v.value);
            if (!Number.isInteger(n) || n < 1 || n > 25) return notice(v.__interaction, 'Nombre invalide (1-25).');
            cfg.maxTicketsPerUser = n;
            return persist();
          }

          if (key === 'beh_delay') {
            const v = await askModal(i, id, 'Délai de suppression', [
              input('value', 'Secondes (0-60)', String(cfg.deleteDelaySeconds), { max: 5 }),
            ]);
            if (!v) return;
            const n = Number(v.value);
            if (!Number.isInteger(n) || n < 0 || n > 60) return notice(v.__interaction, 'Délai invalide (0-60).');
            cfg.deleteDelaySeconds = n;
            return persist();
          }

          if (key === 'beh_auto') {
            const v = await askModal(i, id, 'Auto-fermeture', [
              input('value', 'Heures (0 = désactivé)', String(cfg.autoCloseHours), { max: 6 }),
            ]);
            if (!v) return;
            const n = Number(v.value);
            if (!Number.isInteger(n) || n < 0 || n > 720) return notice(v.__interaction, 'Valeur invalide (0-720).');
            cfg.autoCloseHours = n;
            return persist();
          }
        }

        // Selects
        if (id === 'tk2_cfg_sel_type') {
          selectedTypeId = i.values[0];
          view = 'type';
          return render();
        }

        if (id === 'tk2_cfg_sel_del_type') {
          const value = i.values[0];
          cfg.types = cfg.types.filter((t) => t.id !== value);
          selectedTypeId = cfg.types[0]?.id || null;
          return persist();
        }

        const channelTargets = {
          tk2_cfg_sel_panel: (channelId, channel) => {
            cfg.panelChannelId = channelId;
            awaitingPanelChannel = false;
            return sendPanel(channel);
          },
          tk2_cfg_sel_cat: (channelId) => { cfg.categoryId = channelId; },
          tk2_cfg_sel_closedcat: (channelId) => { cfg.closedCategoryId = channelId; },
          tk2_cfg_sel_logs: (channelId) => { cfg.logs.channelId = channelId; },
          tk2_cfg_sel_transcript: (channelId) => { cfg.logs.transcriptChannelId = channelId; },
          tk2_cfg_sel_type_cat: (channelId) => {
            const type = cfg.types.find((t) => t.id === selectedTypeId);
            if (type) type.categoryId = channelId;
          },
        };
        if (channelTargets[id]) {
          const channelId = i.values[0];
          const channel = await guild.channels.fetch(channelId).catch(() => null);
          if (!channel) return notice(i, 'Salon introuvable.');
          const result = await channelTargets[id](channelId, channel);
          if (result?.ok === false) return notice(i, `⚠️ ${result.error}`);
          return persist();
        }

        if (id === 'tk2_cfg_sel_staff' || id === 'tk2_cfg_sel_type_staff') {
          const roleIds = i.values.filter((value) => /^\d{15,20}$/.test(value));
          if (id === 'tk2_cfg_sel_staff') cfg.staffRoleIds = roleIds;
          else {
            const type = cfg.types.find((t) => t.id === selectedTypeId);
            if (type) type.staffRoleIds = roleIds;
          }
          return persist();
        }
      } catch (error) {
        if (error.code === 40060 || error.code === 10062) return;
        logger.error('[ticketconfig] erreur:', error);
        await notice(i, 'Une erreur est survenue. Réessaie.');
      }
    });

    collector.on('end', () => {
      InteractionHelper.deleteDashboardMessage?.(interaction);
    });
  },
};
