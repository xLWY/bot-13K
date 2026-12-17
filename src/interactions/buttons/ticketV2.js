import {
  MessageFlags,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  PermissionFlagsBits,
} from 'discord.js';
import { getV2Config } from '../../services/ticketConfigV2.js';
import {
  createTicketV2,
  claimTicketV2,
  unclaimTicketV2,
  closeTicketV2,
  reopenTicketV2,
  deleteTicketV2,
  isV2Ticket,
} from '../../services/ticketV2.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { checkRateLimit } from '../../utils/rateLimiter.js';
import { isBotOwner } from '../../utils/ownerIds.js';
import { logger } from '../../utils/logger.js';

const SNOWFLAKE_RE = /^\d{15,20}$/;

async function guildOnly(interaction) {
  if (interaction.inGuild()) return true;
  await InteractionHelper.sendErrorNotice(interaction, 'Cette action doit être utilisée dans un serveur.');
  return false;
}

function canManage(interaction, config, ticketData) {
  if (isBotOwner(interaction.user.id)) return true;
  if (interaction.member?.permissions?.has(PermissionFlagsBits.ManageChannels)) return true;
  const roles = new Set([
    ...(config.staffRoleIds || []),
    ...(ticketData?.staffRoleIds || []),
  ]);
  const memberRoles = interaction.member?.roles?.cache;
  if (!memberRoles) return false;
  return [...roles].some((id) => SNOWFLAKE_RE.test(id) && memberRoles.has(id));
}

function canClose(interaction, config, ticketData) {
  if (canManage(interaction, config, ticketData)) return true;
  return Boolean(ticketData?.userId && ticketData.userId === interaction.user.id);
}

async function ephemeral(interaction, message) {
  return InteractionHelper.safeReply(interaction, {
    content: message,
    flags: MessageFlags.Ephemeral,
    allowedMentions: { parse: [] },
  }).catch(() => {});
}

const openHandler = {
  name: 'tk2_open',
  async execute(interaction, client, args) {
    if (!(await guildOnly(interaction))) return;
    try {
      const allowed = await checkRateLimit(`${interaction.user.id}:tk2_open`, 3, 60000);
      if (!allowed) {
        return await ephemeral(interaction, 'Tu crées des tickets trop rapidement. Attends une minute.');
      }

      const config = await getV2Config(client, interaction.guildId);
      const typeId = args[0] || config.types[0]?.id;
      const type = config.types.find((t) => t.id === typeId);
      if (!type) return await ephemeral(interaction, 'Ce type de ticket n’existe plus. Contacte un administrateur.');

      if (type.askReason) {
        const modal = new ModalBuilder()
          .setCustomId(`tk2_open_modal:${type.id}`)
          .setTitle('Ouvrir un ticket');
        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('reason')
              .setLabel('Précise ta demande')
              .setStyle(TextInputStyle.Paragraph)
              .setPlaceholder('Décris ton besoin en quelques mots…')
              .setRequired(true)
              .setMaxLength(1000),
          ),
        );
        return await interaction.showModal(modal);
      }

      await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
      const result = await createTicketV2(client, interaction.guild, interaction.member, { typeId: type.id });
      if (!result.success) return await ephemeral(interaction, result.error);
      return await ephemeral(interaction, `✅ Ton ticket a été créé : <#${result.channel.id}>`);
    } catch (error) {
      logger.error('[ticket-v2] tk2_open:', error);
      return await ephemeral(interaction, 'Impossible de créer le ticket.');
    }
  },
};

const claimHandler = {
  name: 'tk2_claim',
  async execute(interaction, client) {
    if (!(await guildOnly(interaction))) return;
    try {
      await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
      const [config, ticketData] = await Promise.all([
        getV2Config(client, interaction.guildId),
        isV2Ticket(interaction.guildId, interaction.channelId),
      ]);
      if (!ticketData) return await ephemeral(interaction, 'Ce salon n’est pas un ticket.');
      if (!canManage(interaction, config, ticketData)) {
        return await ephemeral(interaction, 'Tu n’as pas la permission de prendre ce ticket en charge.');
      }
      const result = await claimTicketV2(client, interaction.channel, interaction.user);
      return await ephemeral(interaction, result.success ? '✅ Tu as pris ce ticket en charge.' : result.error);
    } catch (error) {
      logger.error('[ticket-v2] tk2_claim:', error);
      return await ephemeral(interaction, 'Impossible de prendre le ticket en charge.');
    }
  },
};

const unclaimHandler = {
  name: 'tk2_unclaim',
  async execute(interaction, client) {
    if (!(await guildOnly(interaction))) return;
    try {
      await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
      const [config, ticketData] = await Promise.all([
        getV2Config(client, interaction.guildId),
        isV2Ticket(interaction.guildId, interaction.channelId),
      ]);
      if (!ticketData) return await ephemeral(interaction, 'Ce salon n’est pas un ticket.');
      const allowed =
        canManage(interaction, config, ticketData) || ticketData.claimedBy === interaction.user.id;
      if (!allowed) return await ephemeral(interaction, 'Tu ne peux pas libérer ce ticket.');
      const result = await unclaimTicketV2(client, interaction.channel, interaction.user, config);
      return await ephemeral(interaction, result.success ? '✅ Ticket libéré.' : result.error);
    } catch (error) {
      logger.error('[ticket-v2] tk2_unclaim:', error);
      return await ephemeral(interaction, 'Impossible de libérer le ticket.');
    }
  },
};

const closeHandler = {
  name: 'tk2_close',
  async execute(interaction, client) {
    if (!(await guildOnly(interaction))) return;
    try {
      const [config, ticketData] = await Promise.all([
        getV2Config(client, interaction.guildId),
        isV2Ticket(interaction.guildId, interaction.channelId),
      ]);
      if (!ticketData) return await ephemeral(interaction, 'Ce salon n’est pas un ticket.');
      if (!canClose(interaction, config, ticketData)) {
        return await ephemeral(interaction, 'Tu n’as pas la permission de fermer ce ticket.');
      }

      if (config.closeReasonModal) {
        const modal = new ModalBuilder().setCustomId('tk2_close_modal').setTitle('Fermer le ticket');
        modal.addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('reason')
              .setLabel('Motif de fermeture')
              .setStyle(TextInputStyle.Short)
              .setPlaceholder('Raison (facultatif)')
              .setRequired(false)
              .setMaxLength(200),
          ),
        );
        return await interaction.showModal(modal);
      }

      await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
      const result = await closeTicketV2(client, interaction.channel, interaction.user);
      return await ephemeral(interaction, result.success ? '🔒 Ticket fermé.' : result.error);
    } catch (error) {
      logger.error('[ticket-v2] tk2_close:', error);
      return await ephemeral(interaction, 'Impossible de fermer le ticket.');
    }
  },
};

const reopenHandler = {
  name: 'tk2_reopen',
  async execute(interaction, client) {
    if (!(await guildOnly(interaction))) return;
    try {
      await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
      const [config, ticketData] = await Promise.all([
        getV2Config(client, interaction.guildId),
        isV2Ticket(interaction.guildId, interaction.channelId),
      ]);
      if (!ticketData) return await ephemeral(interaction, 'Ce salon n’est pas un ticket.');
      if (!canManage(interaction, config, ticketData)) {
        return await ephemeral(interaction, 'Tu n’as pas la permission de rouvrir ce ticket.');
      }
      const result = await reopenTicketV2(client, interaction.channel, interaction.user);
      return await ephemeral(interaction, result.success ? '✅ Ticket rouvert.' : result.error);
    } catch (error) {
      logger.error('[ticket-v2] tk2_reopen:', error);
      return await ephemeral(interaction, 'Impossible de rouvrir le ticket.');
    }
  },
};

const deleteHandler = {
  name: 'tk2_delete',
  async execute(interaction, client) {
    if (!(await guildOnly(interaction))) return;
    try {
      await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
      const [config, ticketData] = await Promise.all([
        getV2Config(client, interaction.guildId),
        isV2Ticket(interaction.guildId, interaction.channelId),
      ]);
      if (!ticketData) return await ephemeral(interaction, 'Ce salon n’est pas un ticket.');
      if (!canManage(interaction, config, ticketData)) {
        return await ephemeral(interaction, 'Tu n’as pas la permission de supprimer ce ticket.');
      }
      const result = await deleteTicketV2(client, interaction.channel, interaction.user);
      return await ephemeral(interaction, result.success ? '🗑️ Ticket en cours de suppression.' : result.error);
    } catch (error) {
      logger.error('[ticket-v2] tk2_delete:', error);
      return await ephemeral(interaction, 'Impossible de supprimer le ticket.');
    }
  },
};

export default [openHandler, claimHandler, unclaimHandler, closeHandler, reopenHandler, deleteHandler];
