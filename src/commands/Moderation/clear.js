import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from 'discord.js';
import { isBotOwner } from '../../utils/ownerIds.js';
import { createEmbed, errorEmbed, warningEmbed } from '../../utils/embeds.js';
import { brandFooter, formatNumber, progressBar } from '../../ui/kit.js';
import { logEvent } from '../../utils/moderation.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const NO_MENTIONS = { parse: [], repliedUser: false };
const CONTEXT = 'Purge de messages';

function payload(embed) {
    return {
        embeds: [embed.setFooter(brandFooter(CONTEXT))],
        components: [],
        allowedMentions: NO_MENTIONS,
    };
}

const CONFIRM_ID = 'clr2_confirm';
const CANCEL_ID = 'clr2_cancel';
const ALL_WORDS = new Set(['all', 'tout', 'tous', 'everything']);
const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_BATCHES = 50; // 5 000 messages max par purge totale

/** Accepte un nombre (1-100) ou `all` / `tout`. */
export function parseClearAmount(raw) {
  if (typeof raw === 'number') {
    return Number.isInteger(raw) && raw >= 1 && raw <= 100
      ? { amount: raw }
      : { invalid: true };
  }
  const text = String(raw ?? '').trim().toLowerCase();
  if (ALL_WORDS.has(text)) return { all: true };
  const amount = Number.parseInt(text, 10);
  if (!Number.isInteger(amount) || amount < 1 || amount > 100) return { invalid: true };
  return { amount };
}

/** Purge complète par lots, en préservant les épinglés et les > 14 jours. */
async function purgeAll(client, channel) {
  const cutoff = Date.now() - FOURTEEN_DAYS_MS;
  let before = null;
  let total = 0;

  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    const fetched = await channel.messages.fetch({
      limit: 100,
      ...(before ? { before } : {}),
    });
    if (!fetched.size) break;

    before = fetched.last()?.id;
    const deletable = fetched.filter(
      (message) => !message.pinned && message.createdTimestamp >= cutoff,
    );
    if (deletable.size) {
      const deleted = await channel.bulkDelete(deletable, true);
      total += deleted.size;
    }

    if (fetched.size < 100) break;
    if (!deletable.size && fetched.every((message) => message.createdTimestamp < cutoff)) break;
  }

  return total;
}

async function confirmAll(client, interaction, channel) {
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(CONFIRM_ID)
      .setLabel('Confirmer la purge')
      .setStyle(ButtonStyle.Danger)
      .setEmoji('🗑️'),
    new ButtonBuilder()
      .setCustomId(CANCEL_ID)
      .setLabel('Annuler')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('❌'),
  );

  const confirmation = await channel.send({
    content:
      `⚠️ **Purge totale de ${channel}** — tous les messages récents seront supprimés ` +
      '(sauf les messages épinglés et ceux de plus de 14 jours, limite Discord).\n' +
      'Clique sur **Confirmer** dans les 60 secondes.',
    components: [row],
    allowedMentions: NO_MENTIONS,
  });

  const choice = await confirmation.awaitMessageComponent({
    filter: (i) =>
      i.user.id === interaction.user.id &&
      (i.customId === CONFIRM_ID || i.customId === CANCEL_ID),
    time: 60_000,
  }).catch(() => null);

  if (!choice) {
    await confirmation.edit({ content: '⏰ Purge annulée (délai dépassé).', components: [] }).catch(() => {});
    return;
  }
  await choice.deferUpdate().catch(() => {});
  if (choice.customId === CANCEL_ID) {
    await confirmation.edit({ content: '✅ Purge annulée.', components: [] }).catch(() => {});
    return;
  }

  await confirmation.edit({ content: '🧹 Purge en cours…', components: [] }).catch(() => {});
  const deletedCount = await purgeAll(client, channel);

  await logEvent({
    client,
    guild: interaction.guild,
    event: {
      action: 'Messages Purged (all)',
      target: `${channel} (${deletedCount} messages)`,
      executor: `<@${interaction.user.id}> (${interaction.user.id})`,
      reason: 'Purge totale confirmée',
      metadata: {
        channelId: channel.id,
        messageCount: deletedCount,
        requestedAmount: 'all',
        moderatorId: interaction.user.id,
      },
    },
  });

  const embed = createEmbed({
    title: '🗑️ Purge totale terminée',
    description: `${formatNumber(deletedCount)} message(s) supprimé(s) dans <#${channel.id}>.`,
    color: 'success',
    fields: [
      { name: 'Supprimés', value: `\`${formatNumber(deletedCount)}\``, inline: true },
      { name: 'Modérateur', value: `<@${interaction.user.id}>`, inline: true },
      { name: 'Conservés', value: 'Épinglés + messages de plus de 14 jours', inline: false },
    ],
    footer: brandFooter(CONTEXT),
  });
  await confirmation.edit({ content: null, embeds: [embed], components: [] }).catch(() => {});
  await deliver(interaction, embed);
}

/**
 * En serveur, les commandes préfixées ne peuvent pas être éphémères : on
 * envoie le résultat en message privé pour garder la discrétion du slash.
 */
async function deliver(interaction, embed) {
    const message = payload(embed);
    if (interaction.isPrefixCommand?.()) {
        const sent = await interaction.user.send(message).catch((error) => {
            logger.debug(`[Clear] DM notice failed: ${error.code || error.message}`);
            return null;
        });
        if (sent) return true;
    }
    return InteractionHelper.safeEditReply(interaction, message);
}

export default {
    data: new SlashCommandBuilder()
        .setName('clear')
        .setDescription('Supprimer un nombre précis de messages')
        .addIntegerOption((option) =>
            option
                .setName('amount')
                .setDescription('Nombre de messages (1-100)')
                .setRequired(true),
        )
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages),
    category: 'moderation',
    // En préfixe, `!clear all` est accepté en plus d'un nombre.
    prefixOptions: [{
      name: 'amount',
      type: 3, // STRING
      required: true,
      description: 'Nombre de messages (1-100) ou "all" pour tout purger',
    }],

    async execute(interaction, config, client) {
        const isPrefix = interaction.isPrefixCommand?.() === true;

        if (!isPrefix) {
            const deferSuccess = await InteractionHelper.safeDefer(interaction);
            if (!deferSuccess) {
                logger.warn('Purge interaction defer failed', {
                    userId: interaction.user.id,
                    guildId: interaction.guildId,
                    commandName: 'clear',
                });
                return;
            }
        }

        if (
            !isBotOwner(interaction.member.id) &&
            !interaction.member.permissions.has(PermissionFlagsBits.ManageMessages)
        ) {
            return deliver(interaction, errorEmbed('Tu as besoin de la permission **Gérer les messages** pour supprimer des messages.'));
        }

        const rawAmount = interaction.options.getString?.('amount') ?? interaction.options.getInteger('amount');
        const parsed = parseClearAmount(rawAmount);
        const channel = interaction.channel;

        if (parsed.invalid) {
            return deliver(interaction, warningEmbed('Spécifie un nombre entre 1 et 100, ou `all` pour tout supprimer.'));
        }

        if (parsed.all) {
            if (isPrefix) return confirmAll(client, interaction, channel);
            return deliver(interaction, warningEmbed('La purge totale est disponible en préfixe : `!clear all`.'));
        }

        const amount = parsed.amount;

        try {
            const fetched = await channel.messages.fetch({ limit: amount + 1 });
            const ownReply = await interaction.fetchReply().catch(() => null);
            if (!isPrefix) {
                fetched.delete(ownReply?.id || interaction.id);
            }
            const deleted = await channel.bulkDelete(fetched, true);
            const deletedCount = deleted.size;

            await logEvent({
                client,
                guild: interaction.guild,
                event: {
                    action: 'Messages Purged',
                    target: `${channel} (${deletedCount} messages)`,
                    executor: `<@${interaction.user.id}> (${interaction.user.id})`,
                    reason: `${deletedCount} messages supprimés`,
                    metadata: {
                        channelId: channel.id,
                        messageCount: deletedCount,
                        requestedAmount: amount,
                        moderatorId: interaction.user.id,
                    },
                },
            });

            const total = Math.max(amount || 0, deletedCount);
            const embed = createEmbed({
                title: '🗑️ Messages supprimés',
                description: `${formatNumber(deletedCount)} message(s) supprimé(s) dans <#${channel.id}>.`,
                color: 'success',
                fields: [
                    { name: 'Demandés', value: `\`${formatNumber(amount)}\``, inline: true },
                    { name: 'Supprimés', value: `\`${formatNumber(deletedCount)}\``, inline: true },
                    { name: 'Progression', value: `\`${progressBar(deletedCount, total, 10)}\``, inline: false },
                    { name: 'Modérateur', value: `<@${interaction.user.id}>`, inline: false },
                ],
                footer: brandFooter(CONTEXT),
            });

            return deliver(interaction, embed);
        } catch (error) {
            logger.error('Purge command error:', error);
            return deliver(interaction, errorEmbed(
                'Impossible de supprimer les messages. Vérifie mes permissions et la limite de 14 jours pour une suppression en masse.',
            ));
        }
    },
};
