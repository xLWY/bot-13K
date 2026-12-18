import { PermissionsBitField, PermissionFlagsBits } from 'discord.js';
import { logger } from './logger.js';
import { getGuildConfig } from '../services/guildConfig.js';
import { BotConfig } from '../config/bot.js';
import { handleInteractionError } from './errorHandler.js';
import { enforceAbuseProtection, formatCooldownDuration } from './abuseProtection.js';
import { isBotOwner } from './ownerIds.js';
import { markMessageDeletionSilent, clearMessageDeletionSilent } from './messageCache.js';
import { DM_ENABLED_COMMANDS as DM_SAFE_COMMANDS } from '../config/commandMeta.js';
import { resolveCommandFuzzy } from './commandFuzzy.js';
import { recordPrefixDiagnostic } from './commandDiagnostics.js';

const OPTION_TYPE = {
    SUBCOMMAND: 1,
    SUBCOMMAND_GROUP: 2,
    STRING: 3,
    INTEGER: 4,
    BOOLEAN: 5,
    USER: 6,
    CHANNEL: 7,
    ROLE: 8,
    MENTIONABLE: 9,
    NUMBER: 10,
    ATTACHMENT: 11
};

/**
 * Splits a string into tokens, keeping "quoted phrases" and 'single quoted' together.
 */
function tokenize(str) {
    const tokens = [];
    const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
    let match;
    while ((match = regex.exec(str)) !== null) {
        tokens.push(match[1] ?? match[2] ?? match[3]);
    }
    return tokens;
}

function extractId(token, mentionPattern) {
    if (!token) return null;
    const mentionMatch = token.match(mentionPattern);
    if (mentionMatch) return mentionMatch[1];
    const rawIdMatch = token.match(/^(\d{15,20})$/);
    return rawIdMatch ? rawIdMatch[1] : null;
}

function resolveUser(message, token) {
    const id = extractId(token, /^<@!?(\d+)>$/);
    if (!id) return null;
    return message.mentions.users.get(id) || message.client.users.cache.get(id) || null;
}

function resolveChannel(message, token) {
    const id = extractId(token, /^<#(\d+)>$/);
    if (!id || !message.guild) return null;
    return message.guild.channels.cache.get(id) || null;
}

function resolveRole(message, token) {
    const id = extractId(token, /^<@&(\d+)>$/);
    if (!id || !message.guild) return null;
    return message.guild.roles.cache.get(id) || null;
}

function parseBoolean(token) {
    const normalized = token?.toLowerCase();
    if (['true', 'yes', 'oui', 'on', '1'].includes(normalized)) return true;
    if (['false', 'no', 'non', 'off', '0'].includes(normalized)) return false;
    return null;
}

/**
 * Walks the option schema pulled from the slash command definition and matches
 * tokens from the raw text against it, resolving mentions/ids into real objects.
 */
function buildOptionsFromTokens(message, optionDefs, tokens) {
    const values = {};

    for (let i = 0; i < optionDefs.length; i++) {
        const def = optionDefs[i];
        const isLast = i === optionDefs.length - 1;
        let rawToken;

        if (isLast && def.type === OPTION_TYPE.STRING) {
            rawToken = tokens.slice(i).join(' ').trim() || undefined;
        } else {
            rawToken = tokens[i];
        }

        if (rawToken === undefined || rawToken === '') {
            if (def.required) {
                const label = def.description ? `**${def.description}**` : `\`${def.name}\``;
                return { error: `Il manque : ${label}.` };
            }
            continue;
        }

        let value;
        switch (def.type) {
            case OPTION_TYPE.STRING:
                value = rawToken;
                break;
            case OPTION_TYPE.INTEGER: {
                const n = parseInt(rawToken, 10);
                if (Number.isNaN(n)) return { error: `\`${def.name}\` doit être un nombre entier.` };
                value = n;
                break;
            }
            case OPTION_TYPE.NUMBER: {
                const n = parseFloat(rawToken);
                if (Number.isNaN(n)) return { error: `\`${def.name}\` doit être un nombre.` };
                value = n;
                break;
            }
            case OPTION_TYPE.BOOLEAN: {
                const b = parseBoolean(rawToken);
                if (b === null) return { error: `\`${def.name}\` doit être « true » ou « false ».` };
                value = b;
                break;
            }
            case OPTION_TYPE.USER: {
                const user = resolveUser(message, rawToken);
                if (!user) return { error: `Impossible de trouver un utilisateur pour \`${def.name}\`. Mentionne-le ou utilise son ID.` };
                value = user;
                break;
            }
            case OPTION_TYPE.CHANNEL: {
                const channel = resolveChannel(message, rawToken);
                if (!channel) return { error: `Impossible de trouver un salon pour \`${def.name}\`. Mentionne-le ou utilise son ID.` };
                value = channel;
                break;
            }
            case OPTION_TYPE.ROLE: {
                const role = resolveRole(message, rawToken);
                if (!role) return { error: `Impossible de trouver un rôle pour \`${def.name}\`. Mentionne-le ou utilise son ID.` };
                value = role;
                break;
            }
            case OPTION_TYPE.MENTIONABLE: {
                const resolved = resolveUser(message, rawToken) || resolveRole(message, rawToken);
                if (!resolved) return { error: `Impossible de résoudre \`${def.name}\`.` };
                value = resolved;
                break;
            }
            case OPTION_TYPE.ATTACHMENT:
                return { error: `\`${def.name}\` nécessite une pièce jointe — utilise la version slash \`/\` de cette commande à la place.` };
            default:
                value = rawToken;
        }

        values[def.name] = { value, type: def.type };
    }

    return { values };
}

function usageLine(prefix, commandName, subcommand, optionDefs) {
    const argsPart = optionDefs.map(o => (o.required ? `<${o.name}>` : `[${o.name}]`)).join(' ');
    return `\`${prefix}${commandName}${subcommand ? ` ${subcommand}` : ''}${argsPart ? ` ${argsPart}` : ''}\``;
}

function makeOptionsAccessor(values, message, subcommand, subcommandGroup) {
    const get = (name) => (values[name] ? values[name].value : null);

    return {
        data: Object.entries(values).map(([name, v]) => ({
            name,
            type: v.type,
            value: (v.value && typeof v.value === 'object' && 'id' in v.value) ? v.value.id : v.value
        })),
        getString: (name) => { const v = get(name); return v === null ? null : String(v); },
        getInteger: (name) => get(name),
        getNumber: (name) => get(name),
        getBoolean: (name) => get(name),
        getUser: (name) => get(name),
        getMember: (name) => {
            const user = get(name);
            if (!user || !message.guild) return null;
            return message.mentions.members?.get(user.id)
                || message.guild.members.cache.get(user.id)
                || null;
        },
        getChannel: (name) => get(name),
        getRole: (name) => get(name),
        getMentionable: (name) => get(name),
        getAttachment: () => null,
        getFocused: () => null,
        getSubcommand: (required = true) => {
            if (!subcommand && required) throw new Error('No subcommand specified for this prefix command.');
            return subcommand || null;
        },
        getSubcommandGroup: (required = false) => {
            if (!subcommandGroup && required) throw new Error('No subcommand group specified for this prefix command.');
            return subcommandGroup || null;
        }
    };
}

function normalizeReplyPayload(options) {
    if (!options || typeof options !== 'object') return options;
    const { flags, ephemeral, ...rest } = options;
    return rest;
}

async function resolveSendable(message) {
    const channel = message.channel;
    if (!channel) return null;

    if (!channel.partial && typeof channel.send === 'function') return channel;

    try {
        const fetched = await message.client.channels.fetch(channel.id);
        if (fetched && typeof fetched.send === 'function') {
            logger.warn(`Resolved partial channel ${channel.id} for reply.`);
            return fetched;
        }
    } catch (error) {
        logger.warn(`Could not resolve channel ${channel.id}: ${error.message}`);
    }

    return channel.partial ? null : channel;
}

/**
 * Builds a lightweight object that mimics a discord.js ChatInputCommandInteraction
 * closely enough for our commands' execute() functions to run unmodified against
 * a plain text Message instead of a real slash interaction.
 */
function createPrefixInteraction(message, client, commandName, optionsAccessor) {
    let deferred = false;
    let replied = false;
    let replyMessage = null;

    const interaction = {
        id: message.id,
        type: 2,
        commandName,
        customId: undefined,
        user: message.author,
        member: message.member,
        guild: message.guild,
        guildId: message.guild?.id ?? null,
        channel: message.channel,
        channelId: message.channel?.id ?? null,
        message,
        client,
        createdTimestamp: message.createdTimestamp,
        memberPermissions: message.member?.permissions ?? new PermissionsBitField(),
        options: optionsAccessor,
        inGuild: () => Boolean(message.guild),
        inPrivateChannel: () => !message.guild,
        isChatInputCommand: () => true,
        isPrefixCommand: () => true,
        isAutocomplete: () => false,
        isButton: () => false,
        isStringSelectMenu: () => false,
        isModalSubmit: () => false,
        get deferred() { return deferred; },
        get replied() { return replied; },
        deferReply: async () => {
            const target = await resolveSendable(message);
            if (!target) throw new Error('Canal de reponse indisponible.');
            replyMessage = await target.send({ content: '... Je m\'en occupe...' });
            deferred = true;
            return replyMessage;
        },
        editReply: async (options) => {
            const payload = normalizeReplyPayload(options);
            const target = await resolveSendable(message);
            if (!target) throw new Error('Canal de reponse indisponible.');
            if (replyMessage) {
                replyMessage = await replyMessage.edit(payload);
            } else {
                replyMessage = await target.send(payload);
                replied = true;
            }
            return replyMessage;
        },
        reply: async (options) => {
            const payload = normalizeReplyPayload(options);
            const target = await resolveSendable(message);
            if (!target) throw new Error('Canal de reponse indisponible.');
            // Le message d'origine est supprimé après exécution et peut aussi
            // l'être par une purge : reply() échouerait alors (10008) et
            // masquerait la vraie erreur. On poste dans le salon à la place.
            replyMessage = await target.send(payload);
            replied = true;
            return replyMessage;
        },
        followUp: async (options) => {
            const payload = normalizeReplyPayload(options);
            const target = await resolveSendable(message);
            if (!target) throw new Error('Canal de reponse indisponible.');
            return await target.send(payload);
        },
        deleteReply: async () => {
            if (replyMessage && replyMessage.deletable) {
                await replyMessage.delete();
            }
        },
        fetchReply: async () => replyMessage,
        deferUpdate: async () => {
            if (!replyMessage) {
                replyMessage = await message.channel.send({ content: '... Je m\'en occupe...' });
            }
            deferred = true;
            return replyMessage;
        },
        showModal: async (modal) => {
            const builder = typeof modal?.toJSON === 'function' ? modal.toJSON() : modal;
            if (!builder?.custom_id) {
                throw new Error('La modale doit avoir un custom_id.');
            }

            const view = new (await import('discord.js')).ModalBuilder(builder).toJSON();
            await message.channel.send({ content: '?? **Modale requise**', components: [[view]] });
        }
    };

    return interaction;
}

/**
 * Attempts to handle `message` as a prefix command for the given client.
 * Returns true if the message was recognized and processed as a command
 * (whether it succeeded or errored), false if it should be treated as
 * a normal chat message instead.
 */

async function tryDeletePrefixMessage(message) {
    if (!message.deletable) return;
    // Suppression volontaire de la commande : elle ne doit pas apparaitre
    // dans les logs comme une suppression de message de membre.
    markMessageDeletionSilent(message.id);
    try {
        await message.delete();
    } catch (error) {
        clearMessageDeletionSilent(message.id);
        logger.debug(`Could not delete prefix command message (${error.code || error.message}):`);
    }
}

function scheduleNoticeDeletion(sent) {
    if (!sent) return;
    setTimeout(async () => {
        try { await sent.delete(); } catch (_) {
            // already deleted
        }
    }, 5000).unref?.();
}

/**
 * Avertissement « bloqué avant exécution » : ces refus doivent être visibles
 * dans le salon, sinon l'utilisateur a l'impression que le bot ne répond pas
 * (les MP sont souvent fermés). Message court, auto-supprimé.
 */
async function replyWithVisibleNotice(message, text) {
    const sent = await message.reply(`<@${message.author.id}> ${text}`, {
        allowedMentions: { parse: [] }
    }).catch((error) => {
        logger.warn(`Visible prefix notice failed: ${error.code || error.message}`);
        return null;
    });
    scheduleNoticeDeletion(sent);
}

async function replyWithNotice(message, text) {
    // En MP, le salon est déjà privé : pas besoin de créer un second MP.
    if (!message.guild) {
        await message.reply(text).catch((error) => {
            logger.warn(`replyWithNotice failed in DM: ${error.code || error.message}`);
        });
        return;
    }

    // Les commandes préfixées ne peuvent pas être éphémères côté Discord.
    // On envoie donc l'erreur en MP pour qu'elle reste invisible aux autres.
    try {
        await message.author.send({
            content: text,
            allowedMentions: { parse: [] }
        });
        return;
    } catch (error) {
        logger.warn(`Could not DM prefix notice to ${message.author.tag} (${message.author.id}): ${error.code || error.message}`);
    }

    // Filet de sécurité si les MP sont fermés : notification courte, auto-supprimée.
    const sent = await message.reply(`<@${message.author.id}> ${text}`).catch((error) => {
        logger.warn(`replyWithNotice fallback failed in guild: ${error.code || error.message}`);
        return null;
    });
    scheduleNoticeDeletion(sent);
}

export async function handlePrefixCommand(message, client) {
    if (message.author.bot) return false;

    logger.info(
        `[MSG] scope=${message.guild ? 'GUILD' : 'DM'} author=${message.author.id} ` +
        `owner=${isBotOwner(message.author.id)} raw=${JSON.stringify(message.content)}`
    );

    if (!message.content) {
        logger.warn(`[MSG] empty content received (MessageContent intent missing?) author=${message.author.id}`);
        return false;
    }

    const isDm = !message.guild;

    if (!isDm && message.content.startsWith('!')) {
        logger.debug(`[PREFIX_DEBUG] received "${message.content}" from ${message.author.tag}`);
    }

    let guildConfig = null;
    if (!isDm) {
        try {
            guildConfig = await getGuildConfig(client, message.guild.id);
        } catch (error) {
            logger.error('Failed to load guild config for prefix command check:', error);
        }
    }

    const configuredPrefix = guildConfig?.prefix || BotConfig.defaultPrefix || '!';

    if (!message.content.startsWith(configuredPrefix)) return false;

    if (isDm && !isBotOwner(message.author.id)) {
        await replyWithNotice(message, 'en message prive, les commandes sont reservees au owner du bot.');
        return true;
    }

    const withoutPrefix = message.content.slice(configuredPrefix.length).trim();
    if (!withoutPrefix) return false;

    const tokens = tokenize(withoutPrefix);
    let commandName = tokens.shift()?.toLowerCase();
    if (!commandName) return false;

    let command = client.commands.get(commandName) ?? client.commandAliases?.get(commandName);

    // Fautes de frappe : `!configticket` -> `ticketconfig`. Respecte les
    // alias enregistrés et n'exécute rien si plusieurs commandes sont proches.
    if (!command) {
      const names = [
        ...client.commands.keys(),
        ...(client.commandAliases?.keys() ?? []),
      ];
      const guess = resolveCommandFuzzy(commandName, names);
      if (guess) {
        const guessedCommand = client.commands.get(guess) ?? client.commandAliases?.get(guess);
        if (guessedCommand) {
          logger.info(`[PREFIX] correction: "${commandName}" -> "${guessedCommand.data.name}"`);
          command = guessedCommand;
          commandName = guessedCommand.data.name;
        }
      }
    }

    const resolvedCommandName = command?.data?.name ?? commandName;
    logger.info(
        `[MSG] prefix="${configuredPrefix}" command="${commandName}" resolved="${resolvedCommandName}" ` +
        `found=${Boolean(command)} inSafeList=${!isDm || DM_SAFE_COMMANDS.has(resolvedCommandName)}`
    );
    if (!command) return false;

    if (isDm && !DM_SAFE_COMMANDS.has(resolvedCommandName)) {
        await replyWithNotice(message, `\`${commandName}\` a besoin d\'un serveur. Utilise la commande dans un salon du serveur.`);
        return true;
    }

    logger.info(`[PREFIX] ${message.author.tag} ran "${configuredPrefix}${commandName}" (resolved=${resolvedCommandName}, owner=${isBotOwner(message.author.id)}, dm=${isDm})`);

    try {
        const abuseProtection = await enforceAbuseProtection(
            { guildId: message.guild?.id ?? null, user: message.author },
            command,
            resolvedCommandName
        );
        if (!abuseProtection.allowed) {
            const formattedCooldown = formatCooldownDuration(abuseProtection.remainingMs);
            recordPrefixDiagnostic('abuse_blocked', { command: resolvedCommandName });
            await replyWithVisibleNotice(message, `cette commande est en temps de recharge, attends ${formattedCooldown} avant de réessayer`);
            return true;
        }

        if (guildConfig?.disabledCommands?.[commandName] || guildConfig?.disabledCommands?.[resolvedCommandName]) {
            await replyWithVisibleNotice(message, 'cette commande a été désactivée sur ce serveur');
            return true;
        }

        const commandJSON = typeof command.data.toJSON === 'function' ? command.data.toJSON() : command.data;
        // Une commande peut fournir `prefixOptions: []` pour gérer elle-même ses
        // arguments préfixés (ex: addrole accepte les mentions dans n'importe quel ordre).
        let optionDefs = Array.isArray(command.prefixOptions)
            ? command.prefixOptions
            : (commandJSON.options || []);
        let subcommand = null;
        let subcommandGroup = null;

        if (optionDefs[0]?.type === OPTION_TYPE.SUBCOMMAND_GROUP) {
            const groupToken = tokens.shift();
            const group = optionDefs.find(o => o.name === groupToken?.toLowerCase());
            if (!group) {
                await replyWithNotice(message, `utilisation : ${usageLine(configuredPrefix, commandName, null, [])} — groupes disponibles : ${optionDefs.map(o => o.name).join(', ')}`);
                return true;
            }
            subcommandGroup = group.name;
            const subToken = tokens.shift();
            const sub = group.options?.find(o => o.name === subToken?.toLowerCase());
            if (!sub) {
                await replyWithNotice(message, `utilisation : \`${configuredPrefix}${commandName} ${group.name} <sous-commande>\` — disponibles : ${(group.options || []).map(o => o.name).join(', ')}`);
                return true;
            }
            subcommand = sub.name;
            optionDefs = sub.options || [];
        } else if (optionDefs[0]?.type === OPTION_TYPE.SUBCOMMAND) {
            const subToken = tokens.shift();
            if (subToken === undefined && command.allowPrefixWithoutSubcommand) {
                // La commande gère elle-même l'absence de sous-commande
                // (ex. `!manage` qui affiche la liste par défaut).
                optionDefs = [];
            } else {
                const sub = optionDefs.find(o => o.name === subToken?.toLowerCase());
                if (!sub) {
                    await replyWithNotice(message, `utilisation : \`${configuredPrefix}${commandName} <sous-commande>\` — disponibles : ${optionDefs.map(o => o.name).join(', ')}`);
                    return true;
                }
                subcommand = sub.name;
                optionDefs = sub.options || [];
            }
        }

        const requiredPerms = commandJSON.default_member_permissions;
        if (requiredPerms !== undefined && requiredPerms !== null && requiredPerms !== '') {
            const isOwner = isBotOwner(message.author.id);
            const perms = new PermissionsBitField(BigInt(requiredPerms));
            const isAdmin = Boolean(message.member?.permissions.has(PermissionFlagsBits.Administrator));
            const requiresExplicitPermission = perms.bitfield === 0n;
            if (!isOwner && !isAdmin && (requiresExplicitPermission || !message.member?.permissions.has(perms))) {
                await replyWithNotice(message, 'tu n\'as pas la permission d\'utiliser cette commande');
                return true;
            }
        }

        // Les membres mentionnés peuvent être absents du cache (gros serveur,
        // redémarrage récent). On les récupère avant de construire les options
        // pour que `getMember()` renvoie bien le membre ciblé.
        const needsMemberLookup = optionDefs.some(
            (def) => def.type === OPTION_TYPE.USER || def.type === OPTION_TYPE.MENTIONABLE
        );
        if (!isDm && needsMemberLookup && message.mentions?.users?.size > 0 && message.guild) {
            await Promise.all(
                [...message.mentions.users.keys()].map((id) =>
                    message.guild.members.fetch(id).catch(() => null)
                )
            );
        }

        const parsed = buildOptionsFromTokens(message, optionDefs, tokens);
        if (parsed.error) {
            await replyWithNotice(message, parsed.error);
            return true;
        }

        const optionsAccessor = makeOptionsAccessor(parsed.values, message, subcommand, subcommandGroup);
        const interaction = createPrefixInteraction(message, client, commandName, optionsAccessor);

        logger.info(`Prefix command executed: ${configuredPrefix}${commandName} by ${message.author.tag}`, {
            event: 'prefix.command.received',
            guildId: message.guild?.id ?? null,
            isDm,
            userId: message.author.id,
            command: commandName
        });
        recordPrefixDiagnostic('execute_start', { command: resolvedCommandName });

        await command.execute(interaction, guildConfig, client);
        recordPrefixDiagnostic('execute_done', { command: resolvedCommandName });
    } catch (error) {
        recordPrefixDiagnostic('execute_error', {
            command: resolvedCommandName,
            error: String(error?.message || error).slice(0, 160),
        });
        logger.error(`Error executing prefix command "${commandName}":`, error);
        try {
            const fallbackInteraction = createPrefixInteraction(message, client, commandName, makeOptionsAccessor({}, message, null, null));
            await handleInteractionError(fallbackInteraction, error, { type: 'prefix_command', commandName });
        } catch (innerError) {
            logger.error('Failed to send prefix command error response:', innerError);
        }
    } finally {
        await tryDeletePrefixMessage(message);
    }

    return true;
}
