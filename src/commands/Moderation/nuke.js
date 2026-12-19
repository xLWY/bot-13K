import { SlashCommandBuilder, PermissionFlagsBits, MessageFlags } from 'discord.js';
import { isBotOwner } from '../../utils/ownerIds.js';
import { logEvent } from '../../utils/moderation.js';
import { logger } from '../../utils/logger.js';
import { errorEmbed } from '../../utils/embeds.js';
import { brandFooter } from '../../ui/kit.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { sendSuccessToast } from '../../utils/successToast.js';

const NO_MENTIONS = { parse: [], repliedUser: false };
const CONTEXT = 'Recr├®ation du salon';

function payload(embed) {
    return {
        embeds: [embed.setFooter(brandFooter(CONTEXT))],
        components: [],
        allowedMentions: NO_MENTIONS,
    };
}

export default {
    data: new SlashCommandBuilder()
        .setName('nuke')
        .setDescription('Supprime et recr├®e ce salon ├á lÔÇÖidentique, effa├ºant tous les messages.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels),
    category: 'moderation',

    async execute(interaction, config, client) {
        const deferSuccess = await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
        if (!deferSuccess) {
            logger.warn('Nuke interaction defer failed', {
                userId: interaction.user.id,
                guildId: interaction.guildId,
                commandName: 'nuke',
            });
            return;
        }

        if (!isBotOwner(interaction.member.id) && !interaction.member.permissions.has(PermissionFlagsBits.ManageChannels)) {
            return InteractionHelper.safeEditReply(interaction, payload(
                errorEmbed('Tu as besoin de la permission **G├®rer les salons** pour d├®truire un salon.'),
            ));
        }

        const channel = interaction.channel;

        if (!channel || !channel.guild || typeof channel.clone !== 'function') {
            return InteractionHelper.safeEditReply(interaction, payload(
                errorEmbed('Cette commande ne peut ├¬tre utilis├®e que dans un salon de serveur.'),
            ));
        }

        try {
            const position = channel.rawPosition ?? channel.position;

            const newChannel = await channel.clone({
                reason: `Salon d├®truit par ${interaction.user.tag}`,
            });

            await newChannel.setPosition(position).catch((err) => {
                logger.warn('Could not restore exact channel position after nuke:', err);
            });

            await channel.delete(`Salon d├®truit par ${interaction.user.tag}`);

            await logEvent({
                client,
                guild: interaction.guild,
                event: {
                    action: 'Channel Nuked',
                    target: newChannel.toString(),
                    executor: `<@${interaction.user.id}> (${interaction.user.id})`,
                    metadata: {
                        newChannelId: newChannel.id,
                        oldChannelId: channel.id,
                        category: newChannel.parent?.name || 'None',
                        moderatorId: interaction.user.id,
                    },
                },
            });

            const nukeMessage = await newChannel.send(`­ƒÆÑ Salon d├®truit avec succ├¿s, ${interaction.user} !`);
            setTimeout(() => nukeMessage.delete().catch(() => {}), 3000);

            return sendSuccessToast(interaction, `Salon recréé : <#${newChannel.id}>.`, '\uD83D\uDCA5');
        } catch (error) {
            logger.error('Nuke command error:', error);
            const message = payload(errorEmbed(
                'Impossible de recr├®er le salon. V├®rifie que je poss├¿de ┬½ G├®rer les salons ┬╗ et la permission de cr├®er des salons.',
            ));
            const delivered = await InteractionHelper.safeEditReply(interaction, message);
            if (!delivered) {
                await channel.send(message).catch(() => {});
            }
        }
    },
};