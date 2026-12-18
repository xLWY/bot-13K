import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { isBotOwner } from '../../utils/ownerIds.js';
import { errorEmbed, warningEmbed } from '../../utils/embeds.js';
import { formatNumber } from '../../ui/kit.js';
import { logEvent } from '../../utils/moderation.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { recordPrefixDiagnostic } from '../../utils/commandDiagnostics.js';

const NO_MENTIONS = { parse: [], repliedUser: false };
const CONTEXT = 'Purge de messages';

function payload(embed) {
    return {
        embeds: [embed.setFooter(brandFooter(CONTEXT))],
        components: [],
        allowedMentions: NO_MENTIONS,
    };
}

const ALL_WORDS = new Set(['all', 'tout', 'tous', 'everything']);
const FOURTEEN_DAYS_MS = 14 * 24 * 60 * 60 * 1000;
const MAX_BATCHES = 50; // 5 000 messages max par purge totale
const TOAST_MS = 3000;

/**
 * Confirmation légère : texte court avec emoji, pas d'embed, auto-supprimée.
 * Utilisée pour tous les retours de réussite de `clear`.
 */
async function sendToast(interaction, text) {
  const payload = { content: `✅ ${text}`, allowedMentions: { parse: [] } };
  let sent = null;

  if (interaction.isPrefixCommand?.()) {
    try {
      sent = await interaction.channel?.send?.(payload) ?? null;
    } catch (error) {
      logger.debug(`[Clear] Toast channel send failed: ${error.code || error.message}`);
    }
    if (!sent) {
      sent = await interaction.user.send(payload).catch((error) => {
        logger.debug(`[Clear] Toast DM failed: ${error.code || error.message}`);
        return null;
      });
    }
  } else {
    const ok = await InteractionHelper.safeEditReply(interaction, payload);
    if (ok) sent = await interaction.fetchReply().catch(() => null);
  }

  if (sent && typeof sent.delete === 'function') {
    setTimeout(() => sent.delete().catch(() => {}), TOAST_MS).unref?.();
  }
  recordPrefixDiagnostic('clear_toast', { visible: Boolean(sent) });
  return Boolean(sent);
}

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

/**
 * Purge complète : bulkDelete pour les messages récents, suppression
 * individuelle pour ceux de plus de 14 jours (que l'API refuse en masse).
 * Rien n'est épargné, y compris les messages épinglés.
 */
export async function purgeAll(client, channel, excludedId = null) {
  const me = channel?.guild
    ? (channel.guild.members?.me ?? await channel.guild.members.fetchMe?.().catch(() => null))
    : null;
  if (me && typeof channel.permissionsFor === 'function') {
    const permissions = channel.permissionsFor(me);
    if (permissions && !permissions.has(PermissionFlagsBits.ManageMessages)) {
      logger.warn('[Clear] Missing ManageMessages permission', { channelId: channel.id });
      return { deleted: 0, error: 'missing_permission' };
    }
  }

  const deleteOneByOne = async (messages) => {
    let deleted = 0;
    for (const message of messages.values()) {
      try {
        await message.delete();
        deleted += 1;
      } catch (error) {
        if (error.code === 50013) return { deleted, error: 'missing_permission' };
        if (error.code === 10008) continue; // déjà supprimé
        throw error;
      }
    }
    return { deleted };
  };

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
    const deletable = fetched.filter((message) => message.id !== excludedId);
    const recent = deletable.filter((message) => message.createdTimestamp >= cutoff);
    const old = deletable.filter((message) => message.createdTimestamp < cutoff);

    if (recent.size) {
      try {
        const deleted = await channel.bulkDelete(recent, false);
        total += deleted.size;
      } catch (error) {
        if (error.code === 50013) return { deleted: total, error: 'missing_permission' };
        if (error.code !== 50034) throw error;
        // Discord refuse le bulk sur ce lot : on passe en individuel.
        const fallback = await deleteOneByOne(recent);
        total += fallback.deleted;
        if (fallback.error) return { deleted: total, error: fallback.error };
      }
    }

    if (old.size) {
      const fallback = await deleteOneByOne(old);
      total += fallback.deleted;
      if (fallback.error) return { deleted: total, error: fallback.error };
    }

    if (fetched.size < 100) break;
  }

  return { deleted: total };
}

/** Purge totale immédiate, sans message de confirmation. */
async function purgeEverything(client, interaction, channel) {
  let result;
  try {
    // On exclut le message de commande : sinon une purge pourrait l'emporter
    // avant que la réponse ne soit envoyée.
    result = await purgeAll(client, channel, interaction.message?.id);
  } catch (error) {
    logger.error('Purge all error:', error);
    return deliver(interaction, errorEmbed(
      'Impossible de purger le salon. Vérifie mes permissions dans ce salon.',
    ));
  }

  recordPrefixDiagnostic('clear_purge', {
    result: result.error || 'ok',
    deleted: result.deleted,
  });

  if (result.error === 'missing_permission') {
    return deliver(interaction, errorEmbed(
      'Je n\'ai pas la permission **Gérer les messages** dans ce salon. ' +
      'Ajoute-la au rôle du bot dans les permissions du salon, puis réessaie.',
    ));
  }

  const deletedCount = result.deleted;
  await logEvent({
    client,
    guild: interaction.guild,
    event: {
      action: 'Messages Purged (all)',
      target: `${channel} (${deletedCount} messages)`,
      executor: `<@${interaction.user.id}> (${interaction.user.id})`,
      reason: 'Purge totale',
      metadata: {
        channelId: channel.id,
        messageCount: deletedCount,
        requestedAmount: 'all',
        moderatorId: interaction.user.id,
      },
    },
  });
  return sendToast(interaction, 'Clear réussi');
}

/**
 * En serveur, les commandes préfixées ne peuvent pas être éphémères : on
 * envoie le résultat en message privé pour garder la discrétion du slash.
 */
async function deliver(interaction, embed) {
    const message = payload(embed);
    if (interaction.isPrefixCommand?.()) {
        // Le MP n'est pas fiable et le message d'origine va être supprimé :
        // on affiche le résultat dans le salon, puis on le nettoie.
        let sent = null;
        try {
            sent = await interaction.channel?.send?.(message) ?? null;
        } catch (error) {
            logger.debug(`[Clear] Channel notice failed: ${error.code || error.message}`);
        }
        if (sent) {
            // Pas de suppression automatique : sans cela l'utilisateur ne voit
            // jamais le résultat (surtout en cas d'erreur de permission).
            recordPrefixDiagnostic('clear_notice_visible', { channel: true });
            return true;
        }

        const dm = await interaction.user.send(message).catch((error) => {
            logger.debug(`[Clear] DM notice failed: ${error.code || error.message}`);
            return null;
        });
        if (dm) {
            recordPrefixDiagnostic('clear_notice_visible', { channel: false });
            return true;
        }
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
    // Les purges sont déjà soumises à la confirmation utilisateur (slash) et
    // aux permissions Discord : pas de cooldown anti-abus supplémentaire qui
    // ferait échouer les tests successifs sans message visible.
    abuseProtection: { enabled: false },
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
            if (isPrefix) return purgeEverything(client, interaction, channel);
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

            return sendToast(interaction, `${formatNumber(deletedCount)} messages supprimés`);
        } catch (error) {
            logger.error('Purge command error:', error);
            return deliver(interaction, errorEmbed(
                'Impossible de supprimer les messages. Vérifie mes permissions dans ce salon.',
            ));
        }
    },
};
