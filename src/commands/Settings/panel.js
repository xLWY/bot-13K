import { SlashCommandBuilder, PermissionFlagsBits, ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags, ComponentType } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { isBotOwner } from '../../utils/ownerIds.js';
import { logger } from '../../utils/logger.js';
import { createEmbed, errorEmbed } from '../../utils/embeds.js';
import { getWelcomeConfig } from '../../utils/database.js';
import { getGuildConfig } from '../../services/guildConfig.js';
import { getLevelingConfig } from '../../services/leveling.js';
import { getServerCounters } from '../../services/serverstatsService.js';
import { getConfiguration as getJtcConfig } from '../../services/joinToCreateService.js';
import { getAllReactionRoleMessages } from '../../services/reactionRoleService.js';
import { getAntiSpamConfig, getMissingAntiSpamPermissions } from '../../services/antiSpamService.js';
import { brandFooter, formatNumber, guildIconUrl, progressBar } from '../../ui/kit.js';
import greetDashboard from '../Welcome/modules/greet_dashboard.js';
import levelingDashboard from './modules/leveling_dashboard.js';
import giveawayDashboard from './modules/giveaway_dashboard.js';
import shopDashboard from './modules/shop_dashboard.js';
import serverstatsDashboard from './modules/serverstats_dashboard.js';
import jtcDashboard from './modules/jtc_dashboard.js';
import antispamDashboard from './modules/antispam_dashboard.js';
import { openReactionRolesPanel } from '../Reaction_roles/reactroles.js';
import { openStaff } from '../Moderation/staff.js';

const NO_MENTIONS = { parse: [], repliedUser: false };
const FOOTER_CONTEXT = 'Panneau de contrôle';

function errorReply(interaction, message) {
    const embed = errorEmbed(message);
    embed.setFooter(brandFooter(FOOTER_CONTEXT));
    return InteractionHelper.safeEditReply(interaction, {
        embeds: [embed],
        allowedMentions: NO_MENTIONS,
        flags: MessageFlags.Ephemeral,
    });
}

export function openPanel(interaction, client, guildId) {
    const guild = interaction.guild || client.guilds.cache.get(guildId);

    return (async () => {
        await InteractionHelper.safeDeferOrUpdate(interaction, { flags: MessageFlags.Ephemeral });
        const welcomeConfig = await getWelcomeConfig(client, guildId);
        const guildConfig = await getGuildConfig(client, guildId).catch(() => ({}));

        const [levelingConfig, jtcConfig, counters, reactionRoles, antiSpamConfig] = await Promise.allSettled([
            getLevelingConfig(client, guildId).catch(() => null),
            getJtcConfig(client, guildId).catch(() => null),
            getServerCounters(client, guildId).catch(() => []),
            getAllReactionRoleMessages(client, guildId).catch(() => []),
            getAntiSpamConfig(client, guildId).catch(() => null),
        ]);

        const leveling = levelingConfig.status === 'fulfilled' ? levelingConfig.value : null;
        const jtc = jtcConfig.status === 'fulfilled' ? jtcConfig.value : null;
        const counterList = counters.status === 'fulfilled' ? counters.value : [];
        const rrList = reactionRoles.status === 'fulfilled' ? reactionRoles.value : [];
        const antiSpam = antiSpamConfig.status === 'fulfilled' ? antiSpamConfig.value : null;

        const welcomeChannelStatus = welcomeConfig?.channelId
            ? (guild.channels.cache.get(welcomeConfig.channelId) ? `<#${welcomeConfig.channelId}>` : '`⚠️ Introuvable`')
            : '`Non configuré`';
        const goodbyeChannelStatus = welcomeConfig?.goodbyeChannelId
            ? (guild.channels.cache.get(welcomeConfig.goodbyeChannelId) ? `<#${welcomeConfig.goodbyeChannelId}>` : '`⚠️ Introuvable`')
            : '`Non configuré`';
        const welcomeStatus = [
            `Bienvenue : ${welcomeConfig?.enabled ? '✅' : '❌'} ${welcomeChannelStatus}`,
            `Au revoir : ${welcomeConfig?.goodbyeEnabled ? '✅' : '❌'} ${goodbyeChannelStatus}`,
        ].join('\n');
        const ticketStatus = guildConfig?.ticketPanelChannelId
            ? (guild.channels.cache.get(guildConfig.ticketPanelChannelId) ? `<#${guildConfig.ticketPanelChannelId}>` : '`⚠️ Introuvable`')
            : '`Non configuré`';
        const levelingStatus = leveling?.enabled ? '✅ Activé' : '❌ Désactivé';
        const jtcTriggerList = Array.isArray(jtc?.triggerChannels)
            ? jtc.triggerChannels
            : (jtc?.triggerChannels ? [jtc.triggerChannels] : []);
        const jtcEnabled = jtc?.enabled === true || jtc?.enabled === 'true';
        const jtcStatus = jtcEnabled && jtcTriggerList.length
            ? `✅ ${formatNumber(jtcTriggerList.length)} salon(s)`
            : '❌ Désactivé';
        const counterStatus = counterList.length ? `✅ ${formatNumber(counterList.length)} compteur(s)` : '❌ Aucun';
        const rrStatus = rrList.length ? `✅ ${formatNumber(rrList.length)} message(s)` : '❌ Aucun';
        const antiSpamStatus = antiSpam?.enabled ? '✅ Activé' : '❌ Désactivé';

        const alerts = [];
        if (welcomeConfig?.channelId && !guild.channels.cache.get(welcomeConfig.channelId)) {
            alerts.push('⚠️ Le canal de bienvenue n’existe plus — reconfigure via `/panel` → **Bienvenue**.');
        }
        if (welcomeConfig?.pingChannelId && !guild.channels.cache.get(welcomeConfig.pingChannelId)) {
            alerts.push('⚠️ Le salon de ping de bienvenue n’existe plus.');
        }
        if (welcomeConfig?.goodbyeChannelId && !guild.channels.cache.get(welcomeConfig.goodbyeChannelId)) {
            alerts.push('⚠️ Le canal d’au revoir n’existe plus — reconfigure via `/panel` → **Bienvenue**.');
        }
        if (welcomeConfig?.goodbyeEnabled && !welcomeConfig?.goodbyeChannelId) {
            alerts.push('⚠️ L’au revoir est activé mais aucun canal n’est défini — configure-le via `/panel` → **Bienvenue**.');
        }
        if (guildConfig?.ticketPanelChannelId && !guild.channels.cache.get(guildConfig.ticketPanelChannelId)) {
            alerts.push('⚠️ Le salon du panneau de tickets n’existe plus.');
        }
        if (antiSpam?.enabled) {
            const missingAntiSpamPermissions = getMissingAntiSpamPermissions(guild.members.me, antiSpam);
            if (missingAntiSpamPermissions.length > 0) {
                alerts.push(`⚠️ L’anti-spam est activé, mais le bot n’a pas : ${missingAntiSpamPermissions.join(', ')}.`);
            }
        }

        const readyCount = [
            welcomeConfig?.enabled,
            guildConfig?.ticketPanelChannelId,
            leveling?.enabled,
            antiSpam?.enabled,
            jtcEnabled,
            counterList.length,
            rrList.length,
        ].filter(Boolean).length;

        const description = [
            alerts.length
                ? `**${formatNumber(alerts.length)} alerte(s) à corriger :**\n${alerts.slice(0, 6).join('\n')}${alerts.length > 6 ? '\n…' : ''}`
                : 'Tout est bien configuré. Ouvre un module pour le consulter ou le modifier.',
            `Modules actifs : \`${formatNumber(readyCount)}/7\` ${progressBar(readyCount, 7, 10)}`,
        ].join('\n\n');

        const embed = createEmbed({
            title: `⚙️ Panneau de contrôle · ${guild.name}`,
            description,
            color: alerts.length ? 'warning' : 'success',
            thumbnail: guildIconUrl(guild, 128),
            fields: [
                { name: '👋 Bienvenue / Au revoir', value: welcomeStatus, inline: true },
                { name: '🎫 Tickets', value: ticketStatus, inline: true },
                { name: '📈 Leveling / 🛡️ Anti-spam', value: `${levelingStatus}\n${antiSpamStatus}`, inline: true },
                { name: '🎤 Salon vocal / 📊 Compteurs', value: `${jtcStatus}\n${counterStatus}`, inline: true },
                { name: '🎭 Rôles réaction', value: rrStatus, inline: true },
                { name: '🎁 Giveaways / 🛒 Boutique', value: '`Via le dashboard`', inline: true },
            ],
            footer: brandFooter(FOOTER_CONTEXT),
        });

        const modules = [
            { id: 'panel_welcome', label: 'Bienvenue', emoji: '\u{1F44B}' },
            { id: 'panel_ticket', label: 'Tickets', emoji: '\u{1F3AB}' },
            { id: 'panel_leveling', label: 'Leveling', emoji: '\u{1F4C8}' },
            { id: 'panel_antispam', label: 'Anti-spam', emoji: '\u{1F6E1}\uFE0F' },
            { id: 'panel_jtc', label: 'Salon vocal', emoji: '\u{1F3A4}' },
            { id: 'panel_serverstats', label: 'Compteurs', emoji: '\u{1F4CA}' },
            { id: 'panel_giveaway', label: 'Giveaways', emoji: '\u{1F381}' },
            { id: 'panel_shop', label: 'Boutique', emoji: '\u{1F6D2}' },
            { id: 'panel_reactionroles', label: 'Rôles réaction', emoji: '\u{1F3AD}' },
            { id: 'panel_staff', label: 'Staff', emoji: '\u{1F6AB}' },
        ];
        const rows = [];
        for (let i = 0; i < modules.length; i += 5) {
            const row = new ActionRowBuilder();
            modules.slice(i, i + 5).forEach(m => {
                row.addComponents(
                    new ButtonBuilder()
                        .setCustomId(m.id)
                        .setLabel(m.label)
                        .setEmoji(m.emoji)
                        .setStyle(ButtonStyle.Primary),
                );
            });
            rows.push(row);
        }

        await InteractionHelper.safeEditReply(interaction, {
            embeds: [embed],
            components: rows,
            allowedMentions: NO_MENTIONS,
            flags: MessageFlags.Ephemeral,
        });

        InteractionHelper.armDashboardSession(interaction);

        const collector = interaction.channel.createMessageComponentCollector({
            componentType: ComponentType.Button,
            filter: i =>
                i.user.id === interaction.user.id &&
                ['panel_welcome', 'panel_ticket', 'panel_leveling', 'panel_antispam', 'panel_jtc', 'panel_serverstats', 'panel_giveaway', 'panel_shop', 'panel_reactionroles', 'panel_staff'].includes(i.customId),
            time: 300_000,
        });

        const onBack = (backInteraction) => openPanel(backInteraction, client, guildId);

        collector.on('collect', async btnInteraction => {
            InteractionHelper.armDashboardSession(interaction);
            try {
                switch (btnInteraction.customId) {
                    case 'panel_welcome':
                        return await greetDashboard.execute(btnInteraction, {}, client, onBack);
                    case 'panel_ticket':
                        return await InteractionHelper.safeReply(btnInteraction, {
                            content: '🎫 Utilise `/ticketconfig` pour gérer le panneau, les boutons et tous les réglages des tickets.',
                            flags: MessageFlags.Ephemeral,
                            allowedMentions: NO_MENTIONS,
                        });
                    case 'panel_leveling':
                        return await levelingDashboard.execute(btnInteraction, guildConfig, client, onBack);
                    case 'panel_antispam':
                        return await antispamDashboard.execute(btnInteraction, {}, client, onBack);
                    case 'panel_jtc':
                        return await jtcDashboard.execute(btnInteraction, {}, client, onBack);
                    case 'panel_serverstats':
                        return await serverstatsDashboard.execute(btnInteraction, {}, client, onBack);
                    case 'panel_giveaway':
                        return await giveawayDashboard.execute(btnInteraction, {}, client, onBack);
                    case 'panel_shop':
                        return await shopDashboard.execute(btnInteraction, {}, client, onBack);
                    case 'panel_reactionroles':
                        return await openReactionRolesPanel(btnInteraction, onBack);
                    case 'panel_staff':
                        if (!isBotOwner(btnInteraction.user.id)) {
                            return await errorReply(btnInteraction, 'Ce panneau est réservé au propriétaire du bot.');
                        }
                        return await openStaff(btnInteraction, client);
                }
            } catch (error) {
                logger.debug(`Panel module open failed (${btnInteraction.customId}):`, error.message);
                const message = error?.userMessage || 'Impossible d’ouvrir ce module. Vérifie qu’il est configuré, puis réessaie.';
                await errorReply(btnInteraction, message).catch(() => {});
            }
        });

    })();
}

export default {
    data: new SlashCommandBuilder()
        .setName('panel')
        .setDescription('Ouvrir le panneau de contrôle global du serveur')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild),

    deferEphemeral: true,

    async execute(interaction) {
        try {
            const { guild, client } = interaction;

            if (interaction.isPrefixCommand?.()) {
                return errorReply(interaction, 'Utilise `/panel` : la version préfixe est désactivée pour éviter un panneau public.');
            }

            if (!isBotOwner(interaction.user.id) && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
                return errorReply(interaction, 'Tu as besoin de la permission **Gérer le serveur** pour utiliser `/panel`.');
            }

            await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
            await openPanel(interaction, client, guild.id);
        } catch (error) {
            logger.error('Error in /panel:', error);
            return errorReply(interaction, 'Une erreur est survenue lors de l’ouverture du panneau.');
        }
    },
};
