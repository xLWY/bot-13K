import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { isBotOwner } from '../../utils/ownerIds.js';
import ticketConfigDashboard from './modules/ticketconfig_dashboard.js';

export default {
  data: new SlashCommandBuilder()
    .setName('ticketconfig')
    .setDescription('Configurer entièrement le système de tickets (panneau, boutons, messages, logs)')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

  category: 'Ticket',
  deferEphemeral: true,
  // Commande de configuration : pas de limite anti-abus (sinon le dashboard
  // se bloque après 2 essais et l'avertissement part uniquement en MP).
  abuseProtection: { enabled: false },

  async execute(interaction, config, client) {
    if (!interaction.inGuild()) {
      return InteractionHelper.safeReply(interaction, {
        content: 'Cette commande doit être utilisée dans un serveur.',
        flags: MessageFlags.Ephemeral,
      });
    }

    const allowed =
      isBotOwner(interaction.user.id) ||
      interaction.member?.permissions?.has(PermissionFlagsBits.ManageGuild);
    if (!allowed) {
      return InteractionHelper.safeReply(interaction, {
        content: 'Tu dois avoir la permission **Gérer le serveur** pour configurer les tickets.',
        flags: MessageFlags.Ephemeral,
      });
    }

    return ticketConfigDashboard.execute(interaction, client);
  },
};
