import { MessageFlags } from 'discord.js';
import { submitFeedbackV2 } from '../../services/ticketV2.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { logger } from '../../utils/logger.js';

const feedbackHandler = {
  name: 'tk2_feedback',
  async execute(interaction, client, args) {
    if (!interaction.inGuild()) return;
    const channelId = args[0] || interaction.channelId;
    const rating = interaction.values?.[0];

    try {
      const result = await submitFeedbackV2(client, interaction, channelId, rating);
      if (!result.success) {
        return await InteractionHelper.safeReply(interaction, {
          content: result.error,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      }

      const thanks = result.config?.messages?.feedbackThanks || 'Merci pour ton avis ! 🙏';
      await interaction.update({
        content: `⭐ **${rating}/5** — ${thanks}`,
        components: [],
        allowedMentions: { parse: [] },
      }).catch(async () => {
        await InteractionHelper.safeReply(interaction, {
          content: thanks,
          flags: MessageFlags.Ephemeral,
        }).catch(() => {});
      });
    } catch (error) {
      logger.error('[ticket-v2] tk2_feedback:', error);
      await InteractionHelper.safeReply(interaction, {
        content: 'Impossible d’enregistrer ton avis.',
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    }
  },
};

export default feedbackHandler;
