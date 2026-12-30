/**
 * Système de tickets v2 — entièrement piloté par `ticketConfigV2`.
 *
 * Les customIds sont préfixés `tk2_` pour ne pas entrer en collision avec
 * l'ancien système (`create_ticket`, `ticket_close`, …).
 */
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  PermissionFlagsBits,
  AttachmentBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { getV2Config, buildEmbedFromConfig, formatTemplate } from './ticketConfigV2.js';
import {
  db,
  getTicketData,
  saveTicketData,
  deleteTicketData,
  getOpenTicketCountForUser,
  incrementTicketCounter,
} from '../utils/database.js';
import { createEmbed } from '../utils/embeds.js';

import { safeEmoji, safeComponentEmoji } from '../utils/safeEmoji.js';

import { logger } from '../utils/logger.js';
import { getColor } from '../config/bot.js';

const STAFF_ALLOW = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.AttachFiles,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.AddReactions,
  PermissionFlagsBits.EmbedLinks,
];

// Options attendues par PermissionOverwriteManager#edit / #create (clés de PermissionFlagsBits).
const STAFF_ALLOW_OPTIONS = {
  ViewChannel: true,
  SendMessages: true,
  AttachFiles: true,
  ReadMessageHistory: true,
  AddReactions: true,
  EmbedLinks: true,
};
const CREATOR_DENY_OPTIONS = { ViewChannel: false, SendMessages: false };

function slugify(value, fallback = 'ticket') {
  const slug = String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return slug || fallback;
}

export function buildTypeButtons(types = [], guild = null) {
  const rows = [];
  const list = Array.isArray(types) ? types.slice(0, 25) : [];

  for (let i = 0; i < list.length; i += 5) {
    const chunk = list.slice(i, i + 5);
    rows.push(
      new ActionRowBuilder().addComponents(
        ...chunk.map((type) =>
          new ButtonBuilder()
            .setCustomId(`tk2_open:${type.id}`)
            .setLabel(String(type.label).slice(0, 80))
            .setStyle(ButtonStyle[type.style] || ButtonStyle.Primary)
            .setEmoji(safeComponentEmoji(type.emoji, guild, '🎫')),
        ),
      ),
    );
  }

  if (!rows.length) {
    rows.push(
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId('tk2_disabled')
          .setLabel('Aucun type configuré')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(true),
      ),
    );
  }
  return rows;
}

/** Construit le payload du panneau (texte ou embed, selon la config). */
export function buildPanelPayload(config, guild = null) {
  const vars = {
    guild: config.__guildName || '',
    count: String(config.types?.length || 0),
  };
  const payload = {
    content: config.panelMode === 'text' ? formatTemplate(config.panelText, vars) : undefined,
    embeds: config.panelMode === 'embed' ? [buildEmbedFromConfig(config.panelEmbed, vars)] : [],
    components: buildTypeButtons(config.types, guild),
    allowedMentions: { parse: [] },
  };
  if (!payload.content) delete payload.content;
  return payload;
}

function buildVars({ ticketData, guild, member, type, channel, reason, extra = {} }) {
  const userId = ticketData?.userId || member?.id || '';
  const roles = ticketData?.staffRoleIds || [];
  return {
    number: ticketData?.ticketNumber ?? '',
    user: userId ? `<@${userId}>` : '',
    username: member?.user?.username || ticketData?.username || 'Membre',
    type: type?.label || ticketData?.ticketTypeLabel || 'Ticket',
    emoji: safeEmoji(type?.emoji || ticketData?.ticketTypeEmoji, '🎫'),
    reason: reason || ticketData?.reason || 'Aucun motif précisé.',
    guild: guild?.name || '',
    channel: channel ? `<#${channel.id}>` : '',
    staff: roles.map((id) => `<@&${id}>`).join(', '),
    closer: extra.closerId ? `<@${extra.closerId}>` : '',
    claimer: extra.claimerId ? `<@${extra.claimerId}>` : '',
    status: extra.status || (ticketData?.status === 'closed' ? 'Fermé' : 'Ouvert'),
    date: new Date().toLocaleString('fr-FR'),
  };
}

async function resolveCategory(guild, categoryId) {
  if (categoryId) {
    const channel =
      guild.channels.cache.get(categoryId) ||
      (await guild.channels.fetch(categoryId).catch(() => null));
    // Discord refuse `parent_id` si le salon n'est pas une catégorie (50035).
    // Une config enregistrée avant la correction peut contenir un salon texte :
    // on l'ignore plutôt que de faire échouer la création du ticket.
    if (channel?.type === ChannelType.GuildCategory) return channel;
    if (channel) {
      logger.warn(`[ticket-v2] categoryId ${categoryId} n'est pas une catégorie (type ${channel.type}), fallback auto`);
    }
  }
  const existing = guild.channels.cache.find(
    (channel) => channel.type === ChannelType.GuildCategory && /ticket/i.test(channel.name),
  );
  if (existing) return existing;
  return guild.channels.create({ name: 'Tickets', type: ChannelType.GuildCategory })
    .catch(() => null);
}

function ticketRows(ticketData, { withClaim = true } = {}) {
  const components = [];
  if (withClaim && ticketData.status !== 'closed') {
    components.push(
      new ButtonBuilder()
        .setCustomId('tk2_claim')
        .setLabel('Prendre en charge')
        .setStyle(ButtonStyle.Success)
        .setEmoji('🙋'),
    );
  }
  components.push(
    new ButtonBuilder()
      .setCustomId('tk2_close')
      .setLabel('Fermer')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🔒')
      .setDisabled(ticketData.status === 'closed'),
  );
  return [new ActionRowBuilder().addComponents(...components)];
}

async function sendTicketLog(client, config, guildId, event, embed) {
  if (!config.logs?.enabled || config.logs.events?.[event] === false) return;
  const channelId = config.logs.channelId;
  if (!channelId) return;

  try {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.isTextBased()) return;
    const options = { embeds: [embed], allowedMentions: { parse: [] } };
    if (config.logs.mentionStaff && config.staffRoleIds?.length) {
      options.content = config.staffRoleIds.map((id) => `<@&${id}>`).join(' ');
      options.allowedMentions = { parse: ['roles'] };
    }
    await channel.send(options);
  } catch (error) {
    logger.warn(`[ticket-v2] log '${event}' non envoyé: ${error.message}`);
  }
}

function eventEmbed(event, title, description, color, fields = []) {
  return createEmbed({
    title,
    description,
    color,
    fields,
    footer: { text: `Ticket v2 • ${event}` },
    timestamp: true,
  });
}

export async function isV2Ticket(guildId, channelId) {
  const data = await getTicketData(guildId, channelId);
  return data && data.v2 === true ? data : null;
}

// ─── Création ──────────────────────────────────────────────────────────────────

export async function createTicketV2(client, guild, member, options = {}) {
  let channel = null;
  try {
    const config = await getV2Config(client, guild.id);
    if (!config.enabled) {
      return { success: false, error: 'Le système de tickets est désactivé sur ce serveur.' };
    }

    const type = config.types.find((t) => t.id === options.typeId) || config.types[0];
    if (!type) return { success: false, error: 'Aucun type de ticket n’est configuré.' };

    const count = await getOpenTicketCountForUser(guild.id, member.id);
    if (count >= config.maxTicketsPerUser) {
      return {
        success: false,
        error: `Tu as atteint la limite de ${config.maxTicketsPerUser} ticket(s) ouvert(s). Ferme-en un avant d’en créer un autre.`,
      };
    }

    const category = await resolveCategory(guild, type.categoryId || config.categoryId);
    const staffRoleIds = type.staffRoleIds?.length ? type.staffRoleIds : config.staffRoleIds || [];
    const ticketNumber = await incrementTicketCounter(guild.id);
    const channelName = `ticket-${ticketNumber}-${slugify(type.label, type.id)}`;

    channel = await guild.channels.create({
      name: channelName,
      type: ChannelType.GuildText,
      parent: category?.id || null,
      permissionOverwrites: [
        { id: guild.roles.everyone.id, deny: [PermissionFlagsBits.ViewChannel] },
        { id: client.user.id, allow: STAFF_ALLOW.concat(PermissionFlagsBits.ManageChannels) },
        { id: member.id, allow: STAFF_ALLOW },
        ...staffRoleIds.map((id) => ({ id, allow: STAFF_ALLOW })),
      ],
    });

    const reason = String(options.reason || '').trim() || 'Aucun motif précisé.';
    const ticketData = {
      id: channel.id,
      v2: true,
      ticketNumber,
      userId: member.id,
      username: member.user?.username || '',
      guildId: guild.id,
      createdAt: new Date().toISOString(),
      status: 'open',
      claimedBy: null,
      ticketType: type.id,
      ticketTypeLabel: type.label,
      ticketTypeEmoji: type.emoji,
      staffRoleIds,
      reason,
      openMessageId: null,
    };
    await saveTicketData(guild.id, channel.id, ticketData);

    const vars = buildVars({ ticketData, guild, member, type, channel, reason });
    const ping = type.ping ? `${vars.user} ${vars.staff}`.trim() : vars.user;
    const intro = formatTemplate(config.messages.openingPing, vars);
    const header = [ping, intro].filter(Boolean).join('\n');
    const mentionPayload = { allowedMentions: { parse: ['users', 'roles'] } };

    let sent;
    if (type.openMode === 'text') {
      sent = await channel.send({
        content: [header, formatTemplate(type.openText, vars)].filter(Boolean).join('\n\n'),
        components: ticketRows(ticketData),
        ...mentionPayload,
      });
    } else {
      const embed = buildEmbedFromConfig(type.openEmbed, vars);
      // Discord limite un embed à 25 champs : on réserve les 2 champs injectés.
      const fields = (embed.toJSON().fields || []).slice(0, 23);
      embed.setFields(
        ...fields,
        { name: '📌 Type', value: vars.type, inline: true },
        { name: '🚦 Statut', value: '🟢 Ouvert', inline: true },
      );
      sent = await channel.send({
        content: header || undefined,
        embeds: [embed],
        components: ticketRows(ticketData),
        ...mentionPayload,
      });
    }

    ticketData.openMessageId = sent.id;
    await saveTicketData(guild.id, channel.id, ticketData);
    await sent.pin().catch(() => {});

    await sendTicketLog(
      client,
      config,
      guild.id,
      'open',
      eventEmbed('open', '🎫 Ticket ouvert', `**Ticket #${ticketNumber}** créé par ${vars.user} (${vars.type}).`, 'success', [
        { name: 'Motif', value: reason.slice(0, 1024), inline: false },
        { name: 'Salon', value: `<#${channel.id}>`, inline: true },
      ]),
    );

    return { success: true, channel, message: sent, ticketData, type };
  } catch (error) {
    logger.error('[ticket-v2] createTicketV2:', error);
    if (channel) await channel.delete('Échec de la création du ticket').catch(() => {});
    return { success: false, error: error.message || 'Impossible de créer le ticket.' };
  }
}

// ─── Claim / unclaim ───────────────────────────────────────────────────────────

export async function claimTicketV2(client, channel, claimer) {
  const ticketData = await isV2Ticket(channel.guildId, channel.id);
  if (!ticketData) return { success: false, error: 'Ce salon n’est pas un ticket v2.' };
  if (ticketData.claimedBy) {
    return { success: false, error: `Ce ticket est déjà pris en charge par <@${ticketData.claimedBy}>.` };
  }

  ticketData.claimedBy = claimer.id;
  ticketData.claimedAt = new Date().toISOString();
  await saveTicketData(channel.guildId, channel.id, ticketData);

  const config = await getV2Config(client, channel.guildId);
  const vars = buildVars({ ticketData, guild: channel.guild, member: claimer, channel, extra: { claimerId: claimer.id } });
  await channel.send({
    content: `🙋 ${claimer} a pris en charge ce ticket.`,
    embeds: [
      createEmbed({
        title: '🙋 Ticket pris en charge',
        description: `${claimer} s’occupe de ta demande.`,
        color: 'success',
        fields: [{ name: 'Ticket', value: `#${ticketData.ticketNumber}`, inline: true }],
      }),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('tk2_unclaim').setLabel('Libérer').setStyle(ButtonStyle.Secondary).setEmoji('↩️'),
      ),
    ],
    allowedMentions: { parse: ['users'] },
  });
  await refreshOpenMessage(client, channel, ticketData);

  await sendTicketLog(
    client,
    config,
    channel.guildId,
    'claim',
    eventEmbed('claim', '🙋 Ticket pris en charge', `**#${ticketData.ticketNumber}** pris en charge par ${claimer}.`, 'info'),
  );
  return { success: true, ticketData, vars };
}

export async function unclaimTicketV2(client, channel, unclaimer, config) {
  const ticketData = await isV2Ticket(channel.guildId, channel.id);
  if (!ticketData) return { success: false, error: 'Ce salon n’est pas un ticket v2.' };
  if (!ticketData.claimedBy) return { success: false, error: 'Ce ticket n’est pas pris en charge.' };

  ticketData.claimedBy = null;
  ticketData.claimedAt = null;
  await saveTicketData(channel.guildId, channel.id, ticketData);

  await channel.send({
    content: `🔓 ${unclaimer} a libéré ce ticket.`,
    allowedMentions: { parse: ['users'] },
  });
  await refreshOpenMessage(client, channel, ticketData);

  const cfg = config || (await getV2Config(client, channel.guildId));
  await sendTicketLog(
    client,
    cfg,
    channel.guildId,
    'claim',
    eventEmbed('claim', '🔓 Ticket libéré', `**#${ticketData.ticketNumber}** libéré par ${unclaimer}.`, 'warning'),
  );
  return { success: true, ticketData };
}

// ─── Fermeture ─────────────────────────────────────────────────────────────────

function feedbackRow(channelId) {
  return [
    new ActionRowBuilder().addComponents(
      new StringSelectMenuBuilder()
        .setCustomId(`tk2_feedback:${channelId}`)
        .setPlaceholder('Évalue la qualité du support…')
        .addOptions(
          new StringSelectMenuOptionBuilder().setLabel('Excellent').setValue('5').setEmoji('⭐'),
          new StringSelectMenuOptionBuilder().setLabel('Bon').setValue('4').setEmoji('👍'),
          new StringSelectMenuOptionBuilder().setLabel('Moyen').setValue('3').setEmoji('😐'),
          new StringSelectMenuOptionBuilder().setLabel('Mauvais').setValue('2').setEmoji('👎'),
          new StringSelectMenuOptionBuilder().setLabel('Très mauvais').setValue('1').setEmoji('😡'),
        ),
    ),
  ];
}

export async function closeTicketV2(client, channel, closer, rawReason = '') {
  const ticketData = await isV2Ticket(channel.guildId, channel.id);
  if (!ticketData) return { success: false, error: 'Ce salon n’est pas un ticket v2.' };
  if (ticketData.status === 'closed') return { success: false, error: 'Ce ticket est déjà fermé.' };

  const config = await getV2Config(client, channel.guildId);
  const reason = String(rawReason || '').trim() || config.closeReasonDefault;
  ticketData.status = 'closed';
  ticketData.closedBy = closer.id;
  ticketData.closedAt = new Date().toISOString();
  ticketData.closeReason = reason;
  await saveTicketData(channel.guildId, channel.id, ticketData);

  if (config.closedCategoryId) {
    const category = await channel.guild.channels.fetch(config.closedCategoryId).catch(() => null);
    if (category?.type === ChannelType.GuildCategory) {
      await channel.setParent(category.id, { lockPermissions: false }).catch(() => {});
    }
  }
  const creatorOverwrite = channel.permissionOverwrites.cache.get(ticketData.userId);
  if (creatorOverwrite) {
    await creatorOverwrite.edit(CREATOR_DENY_OPTIONS, 'Ticket fermé').catch(() => {});
  } else {
    await channel.permissionOverwrites
      .create(ticketData.userId, CREATOR_DENY_OPTIONS, 'Ticket fermé')
      .catch(() => {});
  }

  await refreshOpenMessage(client, channel, ticketData);

  const vars = buildVars({ ticketData, guild: channel.guild, member: closer, channel, reason, extra: { closerId: closer.id } });
  await channel.send({
    embeds: [
      createEmbed({
        title: '🔒 Ticket fermé',
        description: `Ce ticket a été fermé par ${closer}.\n\n**Motif :** ${reason}`,
        color: 'error',
        fields: [{ name: 'Ticket', value: `#${ticketData.ticketNumber}`, inline: true }],
      }),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('tk2_reopen').setLabel('Rouvrir').setStyle(ButtonStyle.Success).setEmoji('🔓'),
        new ButtonBuilder().setCustomId('tk2_delete').setLabel('Supprimer').setStyle(ButtonStyle.Danger).setEmoji('🗑️'),
      ),
    ],
    allowedMentions: { parse: ['users'] },
  });

  if (config.messages.closeDmEnabled) {
    const member = await channel.guild.members.fetch(ticketData.userId).catch(() => null);
    if (member) {
      await member
        .send({
          content: formatTemplate(config.messages.closeDm, {
            ...vars,
            reason: reason ? `\n\n**Motif :** ${reason}` : '',
          }),
          allowedMentions: { parse: [] },
        })
        .catch(() => {});
    }
  }

  if (config.messages.feedbackEnabled) {
    await channel.send({
      content: config.messages.feedbackPrompt,
      components: feedbackRow(channel.id),
      allowedMentions: { parse: [] },
    }).catch(() => {});
  }

  if (config.logs.transcriptEnabled && config.logs.transcriptOnClose) {
    await sendTranscript(client, channel, ticketData, config).catch(() => {});
  }

  await sendTicketLog(
    client,
    config,
    channel.guildId,
    'close',
    eventEmbed('close', '🔒 Ticket fermé', `**#${ticketData.ticketNumber}** fermé par ${closer}.`, 'error', [
      { name: 'Motif', value: reason.slice(0, 1024), inline: false },
    ]),
  );
  return { success: true, ticketData, vars };
}

async function refreshOpenMessage(client, channel, ticketData) {
  if (!ticketData.openMessageId) return;
  try {
    const message = await channel.messages.fetch(ticketData.openMessageId).catch(() => null);
    if (!message) return;
    const components = ticketData.status === 'closed' ? [] : ticketRows(ticketData);
    await message.edit({ components });
  } catch (error) {
    logger.debug(`[ticket-v2] refreshOpenMessage: ${error.message}`);
  }
}

// ─── Réouverture ───────────────────────────────────────────────────────────────

export async function reopenTicketV2(client, channel, reopener) {
  const ticketData = await isV2Ticket(channel.guildId, channel.id);
  if (!ticketData) return { success: false, error: 'Ce salon n’est pas un ticket v2.' };
  if (ticketData.status !== 'closed') return { success: false, error: 'Ce ticket est déjà ouvert.' };

  const config = await getV2Config(client, channel.guildId);
  ticketData.status = 'open';
  delete ticketData.closedBy;
  delete ticketData.closedAt;
  delete ticketData.closeReason;
  delete ticketData.feedback;
  await saveTicketData(channel.guildId, channel.id, ticketData);

  const type = config.types.find((t) => t.id === ticketData.ticketType) || config.types[0];
  const categoryId = type?.categoryId || config.categoryId;
  if (categoryId) {
    const category = await channel.guild.channels.fetch(categoryId).catch(() => null);
    if (category?.type === ChannelType.GuildCategory) {
      await channel.setParent(category.id, { lockPermissions: false }).catch(() => {});
    }
  }
  const staffRoleIds = ticketData.staffRoleIds || config.staffRoleIds || [];
  await channel.permissionOverwrites
    .edit(ticketData.userId, STAFF_ALLOW_OPTIONS, 'Ticket rouvert')
    .catch(async () => {
      await channel.permissionOverwrites
        .create(ticketData.userId, STAFF_ALLOW_OPTIONS, 'Ticket rouvert')
        .catch(() => {});
    });
  for (const roleId of staffRoleIds) {
    if (!channel.permissionOverwrites.cache.has(roleId)) {
      await channel.permissionOverwrites
        .create(roleId, STAFF_ALLOW_OPTIONS, 'Ticket rouvert')
        .catch(() => {});
    }
  }

  await refreshOpenMessage(client, channel, ticketData);
  const messages = await channel.messages.fetch({ limit: 20 }).catch(() => null);
  const closeMsg = messages?.find((m) => m.author.id === client.user.id && m.components?.some((row) =>
    row.components?.some((c) => c.customId === 'tk2_reopen')));
  if (closeMsg) {
    await closeMsg.edit({
      embeds: [
        createEmbed({
          title: '🔓 Ticket rouvert',
          description: `Ce ticket a été rouvert par ${reopener}.`,
          color: 'success',
        }),
      ],
      components: [],
    }).catch(() => {});
  }

  await sendTicketLog(
    client,
    config,
    channel.guildId,
    'reopen',
    eventEmbed('reopen', '🔓 Ticket rouvert', `**#${ticketData.ticketNumber}** rouvert par ${reopener}.`, 'success'),
  );
  return { success: true, ticketData };
}

// ─── Suppression + transcript ──────────────────────────────────────────────────

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export async function generateTranscript(channel) {
  const messages = await channel.messages.fetch({ limit: 100 });
  const sorted = [...messages.values()].reverse();
  const rows = sorted
    .map((message) => {
      const author = escapeHtml(message.author?.tag || message.author?.username || 'Inconnu');
      const content = escapeHtml(message.content || '[embed / fichier]');
      const date = escapeHtml(message.createdAt.toLocaleString('fr-FR'));
      return `<div class="msg"><div class="meta"><strong>${author}</strong> <span>${date}</span></div><div class="body">${content}</div></div>`;
    })
    .join('');

  const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Transcript #${escapeHtml(channel.name)}</title>
<style>body{background:#2b2d31;color:#dbdee1;font-family:Arial,sans-serif;margin:20px}.msg{background:#313338;border-radius:8px;padding:10px;margin:8px 0}.meta span{color:#949ba4;font-size:12px}.body{white-space:pre-wrap;margin-top:4px}.wrap{max-width:900px;margin:auto}</style>
</head><body><div class="wrap"><h2>Transcript — #${escapeHtml(channel.name)}</h2>${rows}</div></body></html>`;

  return new AttachmentBuilder(Buffer.from(html, 'utf8'), { name: `ticket-${channel.id}.html` });
}

export async function sendTranscript(client, channel, ticketData, config) {
  const channelId = config.logs.transcriptChannelId || config.logs.channelId;
  if (!channelId) return false;
  try {
    const target = await client.channels.fetch(channelId).catch(() => null);
    if (!target || !target.isTextBased()) return false;
    const file = await generateTranscript(channel);
    await target.send({
      embeds: [
        createEmbed({
          title: '📜 Transcript de ticket',
          description: `Ticket **#${ticketData.ticketNumber}** — ${ticketData.ticketTypeLabel}`,
          color: 'info',
          fields: [
            { name: 'Créé par', value: `<@${ticketData.userId}>`, inline: true },
            { name: 'Salon', value: channel.name, inline: true },
          ],
        }),
      ],
      files: [file],
      allowedMentions: { parse: [] },
    });
    return true;
  } catch (error) {
    logger.warn(`[ticket-v2] transcript non envoyé: ${error.message}`);
    return false;
  }
}

export async function deleteTicketV2(client, channel, deleter) {
  const ticketData = await isV2Ticket(channel.guildId, channel.id);
  if (!ticketData) return { success: false, error: 'Ce salon n’est pas un ticket v2.' };

  const config = await getV2Config(client, channel.guildId);
  await sendTicketLog(
    client,
    config,
    channel.guildId,
    'delete',
    eventEmbed('delete', '🗑️ Ticket supprimé', `**#${ticketData.ticketNumber}** supprimé par ${deleter}.`, 'error'),
  );

  if (config.logs.transcriptEnabled && !ticketData.transcriptSent) {
    await sendTranscript(client, channel, ticketData, config).catch(() => {});
  }

  await channel.send({
    embeds: [createEmbed({ title: '🗑️ Ticket supprimé', description: 'Ce ticket va être supprimé…', color: 'error' })],
    allowedMentions: { parse: [] },
  }).catch(() => {});

  const delay = Math.max(0, Math.min(60, Number(config.deleteDelaySeconds) || 0)) * 1000;
  setTimeout(async () => {
    try {
      await channel.delete('Ticket supprimé').catch(() => {});
      await deleteTicketData(channel.guildId, channel.id);
    } catch (error) {
      logger.warn(`[ticket-v2] deleteTicketV2 cleanup: ${error.message}`);
    }
  }, delay);

  return { success: true, delay };
}

// ─── Feedback ──────────────────────────────────────────────────────────────────

/**
 * Fermeture automatique des tickets v2 dont le délai configuré est dépassé.
 * Appelée par une tâche cron toutes les 5 minutes.
 */
export async function autoCloseTicketV2(client) {
  try {
    if (!db.db || typeof db.db.isAvailable !== 'function' || !db.db.isAvailable()) return 0;
    const { pgConfig } = await import('../config/postgres.js');
    const { rows } = await db.db.pool.query(
      `SELECT data FROM ${pgConfig.tables.tickets}
       WHERE data->>'v2' = 'true' AND data->>'status' = 'open'`,
    );

    let closed = 0;
    for (const row of rows) {
      try {
        const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
        if (!data?.guildId || !data?.id || !data?.createdAt) continue;

        const config = await getV2Config(client, data.guildId);
        if (!config.autoCloseHours) continue;

        const ageHours = (Date.now() - new Date(data.createdAt).getTime()) / 3_600_000;
        if (!Number.isFinite(ageHours) || ageHours < config.autoCloseHours) continue;

        const channel = await client.channels.fetch(data.id).catch(() => null);
        if (!channel?.isTextBased()) continue;

        const result = await closeTicketV2(
          client,
          channel,
          client.user,
          'Fermeture automatique (délai dépassé)',
        );
        if (result.success) closed += 1;
      } catch (error) {
        logger.warn(`[ticket-v2] auto-close d'un ticket a échoué: ${error.message}`);
      }
    }
    return closed;
  } catch (error) {
    logger.warn(`[ticket-v2] auto-close: ${error.message}`);
    return 0;
  }
}

export async function submitFeedbackV2(client, interaction, channelId, rating) {
  const ticketData = await isV2Ticket(interaction.guildId, channelId);
  if (!ticketData) return { success: false, error: 'Ticket introuvable.' };
  if (ticketData.userId !== interaction.user.id) {
    return { success: false, error: 'Seul le créateur du ticket peut donner un avis.' };
  }
  if (ticketData.feedback?.rating) {
    return { success: false, error: 'Tu as déjà donné un avis sur ce ticket.' };
  }

  const value = Number(rating);
  if (!Number.isInteger(value) || value < 1 || value > 5) {
    return { success: false, error: 'Note invalide.' };
  }

  ticketData.feedback = { rating: value, submittedAt: new Date().toISOString() };
  await saveTicketData(interaction.guildId, channelId, ticketData);

  const config = await getV2Config(client, interaction.guildId);
  await sendTicketLog(
    client,
    config,
    interaction.guildId,
    'feedback',
    eventEmbed('feedback', '📋 Avis reçu', `${interaction.user} a noté le ticket **#${ticketData.ticketNumber}** : **${value}/5**.`, 'info'),
  );
  return { success: true, config };
}
