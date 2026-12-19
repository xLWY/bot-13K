import { InteractionHelper } from './interactionHelper.js';
import { logger } from './logger.js';

const TOAST_MS = 3000;

/**
 * Confirmation légère et universelle : texte court avec emoji, aucun embed,
 * supprimée après 3 secondes. Fonce aussi bien pour une commande slash que
 * pour une commande préfixée (dont le message d'origine est supprimé).
 */
export async function sendSuccessToast(interaction, text, emoji = '?') {
  const content = `${emoji} ${String(text)}`.slice(0, 2000);
  const payload = {
    content,
    embeds: [],
    components: [],
    allowedMentions: { parse: [] },
  };

  try {
    if (interaction.isPrefixCommand?.()) {
      const sent = await interaction.channel?.send?.({ content, allowedMentions: { parse: [] } }).catch(() => null)
        ?? await interaction.user.send({ content, allowedMentions: { parse: [] } }).catch(() => null);
      if (sent && typeof sent.delete === 'function') {
        setTimeout(() => sent.delete().catch(() => {}), TOAST_MS).unref?.();
      }
      return Boolean(sent);
    }

    const isComponent = typeof interaction.isMessageComponent === 'function' && interaction.isMessageComponent();
    const ephemeralComponent = isComponent && Boolean(interaction.message?.flags?.has?.(64) || interaction.ephemeral);

    if (interaction.deferred || interaction.replied) {
      let ok = await InteractionHelper.safeEditReply(interaction, payload);
      if (!ok) {
        // Retry minimal payload (some interactions reject embeds:[] on edit)
        ok = await InteractionHelper.safeEditReply(interaction, { content, allowedMentions: { parse: [] } }).catch(() => false);
      }
      if (!ok) return false;
    } else {
      await interaction.reply(payload);
    }

    // Ne pas supprimer les messages persistants (panneaux/boutons) ; supprimer les confirmations.
    const shouldDelete = !isComponent || ephemeralComponent;
    if (shouldDelete) {
      setTimeout(() => {
        interaction.deleteReply().catch(() => {});
      }, TOAST_MS).unref?.();
    }
    return true;
  } catch (error) {
    logger.warn(`[Toast] send failed: ${error.code || error.message}`);
    // Last-resort: don't throw (confirmation is non-critical)
    return false;
  }
}
