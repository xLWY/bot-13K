import {
  SlashCommandBuilder,
  PermissionFlagsBits,
  ChannelType,
  MessageFlags,
} from 'discord.js';
import { createEmbed, errorEmbed } from '../../utils/embeds.js';
import { buildTicketTypeButtons } from '../../services/ticket.js';
import { getGuildConfig } from '../../services/guildConfig.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { sendSuccessToast } from '../../utils/successToast.js';
import { logger } from '../../utils/logger.js';
import { isBotOwner } from '../../utils/ownerIds.js';
import { brandFooter, formatNumber, guildIconUrl } from '../../ui/kit.js';

import ticketConfig from './modules/ticket_dashboard.js';

const NO_MENTIONS = { parse: [], repliedUser: false };

function errorReply(interaction, message) {
    const embed = errorEmbed(message);
    embed.setFooter(brandFooter('Tickets'));
    return InteractionHelper.safeEditReply(interaction, {
        embeds: [embed],
        allowedMentions: NO_MENTIONS,
        flags: MessageFlags.Ephemeral,
    });
}

export default {
    data: new SlashCommandBuilder()
        .setName('ticket')
        .setDescription('G├¿re le syst├¿me de tickets du serveur.')
        .setDefaultMemberPermissions(PermissionFlagsBits.ManageChannels)
        .addSubcommand((subcommand) =>
            subcommand
                .setName('setup')
                .setDescription('Configure le panneau de cr├®ation de tickets dans un salon sp├®cifi├®.')
                .addChannelOption((option) =>
                    option
                        .setName('panel_channel')
                        .setDescription('Le salon o├╣ le panneau de tickets sera envoy├®.')
                        .addChannelTypes(ChannelType.GuildText)
                        .setRequired(true),
                )
                .addStringOption((option) =>
                    option
                        .setName('panel_message')
                        .setDescription('Le message principal / description du panneau de tickets.')
                        .setRequired(true),
                )
                .addStringOption((option) =>
                    option
                        .setName('button_label')
                        .setDescription('Le libell├® du bouton de cr├®ation de ticket (d├®faut : Ouvrir un ticket)')
                        .setRequired(false),
                )
                .addChannelOption((option) =>
                    option
                        .setName('category')
                        .setDescription('La cat├®gorie o├╣ les nouveaux tickets seront cr├®├®s (facultatif).')
                        .addChannelTypes(ChannelType.GuildCategory)
                        .setRequired(false),
                )
                .addChannelOption((option) =>
                    option
                        .setName('closed_category')
                        .setDescription('La cat├®gorie o├╣ les tickets ferm├®s seront d├®plac├®s (facultatif).')
                        .addChannelTypes(ChannelType.GuildCategory)
                        .setRequired(false),
                )
                .addRoleOption((option) =>
                    option
                        .setName('staff_role')
                        .setDescription('R├┤le ayant acc├¿s aux tickets. Ajoute les autres via /ticket dashboard.')
                        .setRequired(false),
                )
                .addIntegerOption((option) =>
                    option
                        .setName('max_tickets_per_user')
                        .setDescription('Nombre maximum de tickets quÔÇÖun utilisateur peut cr├®er (d├®faut : 3)')
                        .setMinValue(1)
                        .setMaxValue(10)
                        .setRequired(false),
                ),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('dashboard')
                .setDescription('Ouvre le tableau de bord interactif du syst├¿me de tickets'),
        )
        .addSubcommand((subcommand) =>
            subcommand
                .setName('debug')
                .setDescription('Diagnostique lÔÇÖ├®tat du syst├¿me de tickets (boutons, menus, modales)'),
        ),
    category: 'ticket',

    async execute(interaction, config, client) {
        try {
            const deferred = await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral });
            if (!deferred) {
                return;
            }

            if (
                !isBotOwner(interaction.user.id) &&
                !interaction.member.permissions.has(
                    PermissionFlagsBits.ManageChannels,
                )
            ) {
                logger.warn('Ticket command permission denied', {
                    userId: interaction.user.id,
                    guildId: interaction.guildId,
                    commandName: 'ticket'
                });
                return errorReply(interaction, 'Tu as besoin de la permission `G├®rer les salons` pour cette action.');
            }

            const subcommand = interaction.options.getSubcommand();

            if (subcommand === 'debug') {
                const check = (name, collection) =>
                    collection.has(name)
                        ? `Ô£à \`${name}\``
                        : `ÔØî \`${name}\``;

                const buttonNames = [
                    'create_ticket',
                    'create_ticket_direct',
                    'create_ticket_modal',
                    'ticket_close',
                    'ticket_close_modal',
                    'ticket_claim',
                    'ticket_pin',
                    'ticket_unclaim',
                    'ticket_reopen',
                    'ticket_delete',
                ];

                const botVersion = `\`${process.env.COMMIT_SHA || 'inconnu'}\``;
                const registeredButtons = buttonNames.filter((name) => client.buttons.has(name)).length;

                const debugEmbed = createEmbed({
                    title: '­ƒöì Diagnostic du syst├¿me de tickets',
                    description: [
                        `Version d├®ploy├®e : ${botVersion}`,
                        `Boutons attendus : \`${formatNumber(buttonNames.length)}\` (${formatNumber(registeredButtons)} charg├®s) ÔÇó Menus : \`${formatNumber(client.selectMenus.size)}\` ÔÇó Modales : \`${formatNumber(client.modals.size)}\``,
                    ].join('\n'),
                    color: 'info',
                    thumbnail: guildIconUrl(interaction.guild, 128),
                    fields: [
                        {
                            name: 'Boutons',
                            value: buttonNames
                                .map((n) => check(n, client.buttons))
                                .join('\n'),
                            inline: true,
                        },
                        {
                            name: 'Menus & modales',
                            value: `${check('ticket_type_select', client.selectMenus)}\n${check('create_ticket_modal', client.modals)}\n${check('ticket_close_modal', client.modals)}`,
                            inline: true,
                        },
                        {
                            name: '├ëtapes suivantes',
                            value: client.buttons.has('create_ticket_direct')
                                ? 'Tout est en ordre : recharge la page du panneau (r├®-envoie-le avec `/ticket setup` dans un salon de test si besoin).'
                                : 'Le bouton `create_ticket_direct` nÔÇÖest pas charg├® sur ce serveur. Le bot tourne avec une version p├®rim├®e de `handlers/ticketButtons.js` ÔÇö il faut red├®ployer.\n\nÔÜá´©Å Si une ligne `ÔØî` appara├«t pour TOUS les boutons, les interactions ne sont pas charg├®es du tout : v├®rifie `Error loading interaction` dans les logs.',
                        },
                    ],
                    footer: brandFooter('Diagnostic tickets'),
                });

                return await InteractionHelper.safeEditReply(interaction, {
                    embeds: [debugEmbed],
                    allowedMentions: NO_MENTIONS,
                    flags: MessageFlags.Ephemeral,
                });
            }

            if (subcommand === 'dashboard') {
                return ticketConfig.execute(interaction, config, client);
            }

            if (subcommand === 'setup') {
                const existingConfig = await getGuildConfig(client, interaction.guildId);
                if (existingConfig?.ticketPanelChannelId) {
                    return errorReply(interaction, `Ce serveur poss├¿de d├®j├á un syst├¿me de tickets (panneau dans <#${existingConfig.ticketPanelChannelId}>). Un seul syst├¿me est pris en charge : utilise \`/ticket dashboard\` pour le modifier.`);
                }

                const panelChannel = interaction.options.getChannel('panel_channel');
                const categoryChannel = interaction.options.getChannel('category');
                const closedCategoryChannel = interaction.options.getChannel('closed_category');
                const staffRole = interaction.options.getRole('staff_role');
                const panelMessage =
                    interaction.options.getString('panel_message') ||
                    'Bonjour ! Besoin dÔÇÖaide ou dÔÇÖune question ? Clique sur le bouton ci-dessous pour ouvrir un ticket.';
                const buttonLabel =
                    interaction.options.getString('button_label') ||
                    'Ouvrir un ticket';
                const maxTicketsPerUser = interaction.options.getInteger('max_tickets_per_user') || 3;

                const setupEmbed = createEmbed({
                    title: '­ƒÄ½ Centre dÔÇÖaide',
                    description: `${panelMessage}\n\nClique sur le bouton ci-dessous pour ouvrir un ticket.`,
                    color: 'info',
                    footer: brandFooter('Centre dÔÇÖaide'),
                });

                try {
                    await panelChannel.send({
                        embeds: [setupEmbed],
                        components: buildTicketTypeButtons(buttonLabel),
                    });

                    if (client.db && interaction.guildId) {
                        const currentConfig = existingConfig;
                        currentConfig.ticketCategoryId = categoryChannel ? categoryChannel.id : null;
                        currentConfig.ticketClosedCategoryId = closedCategoryChannel ? closedCategoryChannel.id : null;
                        currentConfig.ticketStaffRoleIds = staffRole ? [staffRole.id] : [];
                        currentConfig.ticketStaffRoleId = staffRole ? staffRole.id : null;
                        currentConfig.ticketPanelChannelId = panelChannel.id;
                        currentConfig.ticketPanelMessage = panelMessage;
                        currentConfig.ticketButtonLabel = buttonLabel;
                        currentConfig.maxTicketsPerUser = maxTicketsPerUser;

                        const { getGuildConfigKey } = await import('../../utils/database.js');
                        const configKey = getGuildConfigKey(interaction.guildId);
                        await client.db.set(configKey, currentConfig);
                        logger.info('Ticket configuration saved', {
                            guildId: interaction.guildId,
                            categoryId: categoryChannel?.id,
                            closedCategoryId: closedCategoryChannel?.id,
                            staffRoleId: staffRole?.id,
                            staffRoleIds: currentConfig.ticketStaffRoleIds,
                            maxTickets: maxTicketsPerUser
                        });
                    }

                    const successFields = [
                        { name: 'Salon du panneau', value: `${panelChannel}`, inline: true },
                        {
                            name: 'Cat├®gorie des tickets',
                            value: categoryChannel ? `${categoryChannel}` : 'Nouvelle cat├®gorie ┬½ Tickets ┬╗',
                            inline: true,
                        },
                        {
                            name: 'Cat├®gorie ferm├®e',
                            value: closedCategoryChannel ? `${closedCategoryChannel}` : 'Aucune',
                            inline: true,
                        },
                        {
                            name: 'R├┤le staff',
                            value: staffRole ? `${staffRole}` : 'Aucun (ajoutable via le dashboard)',
                            inline: true,
                        },
                        { name: 'Tickets max par membre', value: `\`${formatNumber(maxTicketsPerUser)}\``, inline: true },
                    ];

                    await sendSuccessToast(interaction, `Panneau de tickets configur\u00e9 dans ${channel}.`, '\u2705');

                    logger.info('Ticket panel setup completed', {
                        userId: interaction.user.id,
                        userTag: interaction.user.tag,
                        guildId: interaction.guildId,
                        panelChannelId: panelChannel.id,
                        categoryId: categoryChannel?.id,
                        closedCategoryId: closedCategoryChannel?.id,
                        staffRoleId: staffRole?.id,
                        maxTickets: maxTicketsPerUser,
                        commandName: 'ticket_setup'
                    });

                    const logEmbed = createEmbed({
                        title: '­ƒöº Mise en place du syst├¿me de tickets',
                        description: `Le panneau de tickets a ├®t├® configur├® dans ${panelChannel} par ${interaction.user}.`,
                        color: 'warning',
                        fields: [
                            { name: 'Salon du panneau', value: panelChannel.toString(), inline: true },
                            {
                                name: 'Cat├®gorie des tickets',
                                value: categoryChannel ? categoryChannel.toString() : 'Aucune sp├®cifi├®e.',
                                inline: true,
                            },
                            {
                                name: 'Cat├®gorie ferm├®e',
                                value: closedCategoryChannel ? closedCategoryChannel.toString() : 'Aucune sp├®cifi├®e.',
                                inline: true,
                            },
                            {
                                name: 'R├┤les staff',
                                value: staffRole ? staffRole.toString() : 'Aucun sp├®cifi├®.',
                                inline: true,
                            },
                            {
                                name: 'Tickets max par utilisateur',
                                value: maxTicketsPerUser.toString(),
                                inline: true,
                            },
                            {
                                name: 'Mod├®rateur',
                                value: `${interaction.user.tag} (${interaction.user.id})`,
                                inline: false,
                            },
                        ],
                        footer: brandFooter('Journal de configuration'),
                    });

                } catch (error) {
                    logger.error('Ticket setup error', {
                        error: error.message,
                        stack: error.stack,
                        userId: interaction.user.id,
                        guildId: interaction.guildId,
                        commandName: 'ticket_setup'
                    });
                    await errorReply(interaction, 'Impossible dÔÇÖenvoyer le panneau de tickets ou dÔÇÖenregistrer la configuration. V├®rifie les permissions du bot et la connexion ├á la base de donn├®es.');
                }
            }
        } catch (error) {
            logger.error('Error executing ticket command', {
                error: error.message,
                stack: error.stack,
                userId: interaction.user.id,
                guildId: interaction.guildId,
                commandName: 'ticket'
            });
            await errorReply(interaction, 'Impossible de terminer la commande tickets. R├®essaie dans un instant.');
        }
    },
};