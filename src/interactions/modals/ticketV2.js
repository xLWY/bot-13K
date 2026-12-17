import { MessageFlags } from 'discord.js';
import { createTicketV2, closeTicketV2, isV2Ticket } from '../../services/ticketV2.js';
import { getV2Config } from '../../services/ticketConfigV2.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { isBotOwner } from '../../utils/ownerIds.js';
import { PermissionFlagsBits } from 'discord.js';
import { logger } from '../../utils/logger.js';

const openModal = {
  name: 'tk2_open_modal',
  async execute(interaction, client, args) {
    if (!interaction.inGuild()) return;
    try {
      await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
      const config = await getV2Config(client, interaction.guildId);
      const typeId = args[0] || config.types[0]?.id;
      const reason = interaction.fields?.getTextInputValue('reason') || '';
      const result = await createTicketV2(client, interaction.guild, interaction.member, { typeId, reason });
      const message = result.success
        ? `✅ Ton ticket a été créé : <#${result.channel.id}>`
        : result.error;
      await InteractionHelper.safeReply(interaction, {
        content: message,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      }).catch(() => {});
    } catch (error) {
      logger.error('[ticket-v2] tk2_open_modal:', error);
      await InteractionHelper.safeReply(interaction, {
        content: 'Impossible de créer le ticket.',
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }
  },
};

function canClose(interaction, config, ticketData) {
  if (isBotOwner(interaction.user.id)) return true;
  if (interaction.member?.permissions?.has(PermissionFlagsBits.ManageChannels)) return true;
  const roles = new Set([...(config.staffRoleIds || []), ...(ticketData?.staffRoleIds || [])]);
  const memberRoles = interaction.member?.roles?.cache;
  if (memberRoles && [...roles].some((id) => memberRoles.has(id))) return true;
  return ticketData?.userId === interaction.user.id;
}

const closeModal = {
  name: 'tk2_close_modal',
  async execute(interaction, client) {
    if (!interaction.inGuild()) return;
    try {
      await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
      const [config, ticketData] = await Promise.all([
        getV2Config(client, interaction.guildId),
        isV2Ticket(interaction.guildId, interaction.channelId),
      ]);
      if (!ticketData) {
        return await InteractionHelper.safeReply(interaction, {
          content: 'Ce salon n’est pas un ticket.',
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      if (!canClose(interaction, config, ticketData)) {
        return await InteractionHelper.safeReply(interaction, {
          content: 'Tu n’as pas la permission de fermer ce ticket.',
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }
      const reason = interaction.fields?.getTextInputValue('reason') || '';
      const result = await closeTicketV2(client, interaction.channel, interaction.user, reason);
      await InteractionHelper.safeReply(interaction, {
        content: result.success ? '🔒 Ticket fermé.' : result.error,
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    } catch (error) {
      logger.error('[ticket-v2] tk2_close_modal:', error);
      await InteractionHelper.safeReply(interaction, {
        content: 'Impossible de fermer le ticket.',
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }
  },
};

export default [openModal, closeModal];
