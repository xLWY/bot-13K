import 'dotenv/config';
import { Client, Collection, GatewayIntentBits, ChannelType, Partials, Events } from 'discord.js';
import { REST } from '@discordjs/rest';
import express from 'express';
import cron from 'node-cron';

import config from './config/application.js';
import { initializeDatabase, getJoinToCreateConfig, unregisterTemporaryChannel } from './utils/database.js';
import { getServerCounters, updateCounter, getGuildCounterStats, resolveCounterChannel } from './services/serverstatsService.js';
import { logger, startupLog, shutdownLog } from './utils/logger.js';
import { checkBirthdays } from './services/birthdayService.js';
import { checkGiveaways } from './services/giveawayService.js';
import { autoCloseTicketV2 } from './services/ticketV2.js';
import { loadCommands, registerCommands as registerSlashCommands } from './handlers/commandLoader.js';
import { addBotOwnerIds, getApplicationOwnerIds, getBotOwnerIds } from './utils/ownerIds.js';
import { buildBotInviteUrl } from './utils/inviteUrl.js';
import { getPrefixDiagnostics } from './utils/commandDiagnostics.js';
import { getDashboardDiagnostics } from './commands/Ticket/modules/ticketconfig_dashboard.js';

const presenceDiagWarned = new Map();
const PRESENCE_DIAG_INTERVAL_MS = 30 * 60 * 1000;

class XlwyBot extends Client {
  constructor() {
    super({
      intents: [
GatewayIntentBits.Guilds,                        
        GatewayIntentBits.GuildMembers,                 
        GatewayIntentBits.GuildPresences,               
        


        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMessageReactions,        
        GatewayIntentBits.MessageContent,               
        
        GatewayIntentBits.GuildVoiceStates,             
        
        
GatewayIntentBits.GuildBans,
        GatewayIntentBits.GuildModeration,
      ],
      partials: [
        Partials.Channel,
        Partials.Message,
        Partials.Reaction,
      ],
    });

    this.config = config;
    this.commands = new Collection();
    this.commandAliases = new Collection();
    this.events = new Collection();
    this.buttons = new Collection();
    this.selectMenus = new Collection();
    this.modals = new Collection();
    this.cooldowns = new Collection();
    this.db = null;
    this.keepAliveTimer = null;
    this.rest = new REST({ version: '10' }).setToken(config.bot.token);
  }

  async start() {
    try {
      startupLog('Starting xlwy bot...');
      await new Promise(resolve => setTimeout(resolve, 1000));
      
      startupLog('Initializing database...');
      const dbInstance = await initializeDatabase();
      this.db = dbInstance.db;

      // Check database status and report
      const dbStatus = this.db.getStatus();
      if (dbStatus.isDegraded) {
        logger.warn('');
        logger.warn('╔═══════════════════════════════════════════════════════╗');
        logger.warn('║ ⚠️  DATABASE RUNNING IN DEGRADED MODE                 ║');
        logger.warn('║                                                       ║');
        logger.warn('║ Connection: In-Memory Storage (PostgreSQL unavailable)║');
        logger.warn('║ Data Persistence: DISABLED - data lost on restart    ║');
        logger.warn('║ Action Required: Fix PostgreSQL and restart bot      ║');
        logger.warn('╚═══════════════════════════════════════════════════════╝');
        logger.warn('');
      } else {
        startupLog(`✅ Database Status: ${dbStatus.connectionType} (fully operational)`);
      }
      
      startupLog('Starting web server...');
      this.startWebServer();
      
      startupLog('Loading commands...');
      await loadCommands(this);
      startupLog(`Commands loaded: ${this.commands.size}`);
      
      startupLog('Loading handlers...');
      await this.loadHandlers();
      startupLog('Handlers loaded');

      await this.autoregisterTicketHandlers();

      startupLog('Logging into Discord...');
      await this.login(this.config.bot.token);
      startupLog('Discord login successful');

      // `login()` peut se résoudre avant que le paquet READY ne soit traité
      // par le client, donc avant que `client.application` soit disponible.
      // On attend le READY complet pour que le fallback owner fonctionne.
      if (!this.isReady()) {
        await new Promise((resolve) => this.once(Events.ClientReady, resolve));
      }

      // Si OWNER_IDS n'est pas configure, on considere le proprietaire de
      // l'application Discord comme owner du bot. Cela garantit que le owner
      // garde l'acces aux commandes protegees meme sans variable d'environnement.
      if (this.application) {
        await this.application.fetch().catch((error) => {
          logger.warn(`Could not fetch application owner: ${error?.message || error}`);
        });
      } else {
        logger.warn('client.application is unavailable; cannot use the application owner fallback.');
      }
      const applicationOwnerIds = getApplicationOwnerIds(this.application);
      if (applicationOwnerIds.length > 0) {
        addBotOwnerIds(applicationOwnerIds);
        startupLog(`Owner fallback: ${applicationOwnerIds.length} application owner(s) recognized [${applicationOwnerIds.join(', ')}]`);
      } else if (getBotOwnerIds().length === 0) {
        logger.warn('No bot owner id found from OWNER_IDS or Discord application owner.');
      }
      startupLog(`Bot owner(s): ${getBotOwnerIds().join(', ') || 'none'}`);

      // Le lien est affiché dans les logs : utile quand les MP Discord sont
      // bloqués et que le propriétaire ne peut pas exécuter /manage invite.
      const inviteUrl = buildBotInviteUrl(this.config.bot.clientId || this.user?.id);
      if (inviteUrl) {
        startupLog(`INVITE LINK: ${inviteUrl}`);
      }
      
      if (this.guilds.cache.size === 0) {
        startupLog('WARNING: bot is not in any guild. Use the INVITE LINK above to add it to a server.');
      }

      startupLog('ONLINE - bot is connected and handling messages');
      
      // Slash registration is deliberately NOT awaited: a slow or failing Discord
      // command API must never block or prevent the bot from processing messages.
      this.registerCommands().catch((error) => {
        logger.error('Slash command registration failed (non-fatal):', error?.message || error);
      });
      
      const databaseMode = dbStatus.isDegraded
        ? 'Optional in-memory mode (data resets after restart)'
        : 'Connected (persistent data enabled)';
      const handlerSummary = `${this.buttons.size} buttons, ${this.selectMenus.size} menus, ${this.modals.size} modals`;
      startupLog(
        `ONLINE ✅ | ${this.commands.size} commands loaded | ${handlerSummary} | Database: ${databaseMode}`
      );
      
      this.setupCronJobs();
    } catch (error) {
      logger.error('Failed to start bot:', error);
      process.exit(1);
    }
  }

  startWebServer() {
    const app = express();
    const configuredPort = Number(this.config.api?.port || process.env.PORT || 3000);
    const maxPortRetryAttempts = Number(process.env.PORT_RETRY_ATTEMPTS || 5);
    const host = process.env.WEB_HOST || '0.0.0.0';
    const corsOrigin = this.config.api?.cors?.origin || '*';
    
    app.use((req, res, next) => {
      const allowedOrigins = Array.isArray(corsOrigin) ? corsOrigin : [corsOrigin];
      const origin = req.headers.origin;
      
      if (allowedOrigins.includes('*') || allowedOrigins.includes(origin)) {
        res.header('Access-Control-Allow-Origin', origin || '*');
      }
      res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      
      if (req.method === 'OPTIONS') {
        return res.sendStatus(200);
      }
      next();
    });

    const requestCounts = new Map();
    const windowMs = 60000;
    const maxRequests = this.config.api?.rateLimit?.max || 100;
    let lastSweep = Date.now();

    app.use((req, res, next) => {
      const ip = req.ip;
      const now = Date.now();
      const windowStart = now - windowMs;

      // Une passe de nettoyage par fenêtre suffit : O(1) par requête.
      if (now - lastSweep >= windowMs) {
        lastSweep = now;
        for (const [key, entry] of requestCounts) {
          if (entry.windowStart <= windowStart) requestCounts.delete(key);
        }
      }

      let entry = requestCounts.get(ip);
      if (!entry || entry.windowStart <= windowStart) {
        entry = { count: 0, windowStart: now };
        requestCounts.set(ip, entry);
      }

      if (entry.count >= maxRequests) {
        return res.status(429).json({ error: 'Too many requests' });
      }

      entry.count += 1;
      next();
    });

    app.get('/health', (req, res) => {
      const dbStatus = this.db?.getStatus?.() || { isDegraded: 'unknown' };
      const status = {
        status: 'healthy',
        timestamp: new Date().toISOString(),
        uptime: process.uptime(),
        build: 'TF-v5-single-button',
        database: {
          connected: dbStatus.connectionType !== 'none',
          degraded: dbStatus.isDegraded,
          type: dbStatus.connectionType
        },
        lastPrefixEvents: getPrefixDiagnostics(),
        ticketconfig: getDashboardDiagnostics(),
        keepAlive: {
          enabled: Boolean(process.env.RENDER_EXTERNAL_URL || process.env.KEEP_ALIVE_URL) && process.env.KEEP_ALIVE !== 'false',
          intervalMs: Math.max(60_000, Number(process.env.KEEP_ALIVE_INTERVAL_MS || 10 * 60 * 1000)),
        },
        memory: {
          rssMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
          heapMB: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
        },
      };
      res.status(200).json(status);
    });

    app.get('/ready', (req, res) => {
      const dbStatus = this.db?.getStatus?.() || { isDegraded: true };
      const isReady = this.isReady() && !dbStatus.isDegraded;

      if (isReady) {
        return res.status(200).json({
          ready: true,
          message: 'Bot is ready',
          build: 'TF-v5-single-button'
        });
      }

      res.status(503).json({
        ready: false,
        reason: !this.isReady() ? 'Bot not Ready' : 'Database degraded'
      });
    });

    app.get('/', (req, res) => {
      res.status(200).json({ 
        message: 'xlwy bot - System Online',
        version: '2.0.0',
        build: 'TF-v5-single-button',
        timestamp: new Date().toISOString()
      });
    });

    const startServer = (port, attempt = 0) => {
      let hasStartedListening = false;
      const server = app.listen(port, host, () => {
        hasStartedListening = true;
        this.webServer = server;
        startupLog(`✅ Web Server running on ${host}:${port}`);
        startupLog(`Health endpoint: http://localhost:${port}/health`);
        startupLog(`Ready endpoint: http://localhost:${port}/ready`);
        this.startKeepAlive();
      });

      server.on('error', (error) => {
        const errorCode = error?.code || 'UNKNOWN_ERROR';
        const errorMessage = error?.message || 'Unknown server error';

        if (!hasStartedListening && errorCode === 'EADDRINUSE' && attempt < maxPortRetryAttempts) {
          const nextPort = port + 1;
          startupLog(`Port ${port} is already in use. Trying port ${nextPort}...`);
          setTimeout(() => startServer(nextPort, attempt + 1), 250);
          return;
        }

        if (hasStartedListening && errorCode === 'EADDRINUSE') {
          logger.warn(`Web server reported a duplicate bind warning on ${host}:${port}, but the bot remains online.`);
          return;
        }

        logger.error(`❌ Web server error on port ${port} (${errorCode}): ${errorMessage}`);

        if (!hasStartedListening) {
          process.exit(1);
        }
      });
    };

    startServer(configuredPort, 0);
  }

  /**
   * Render (free plan) spins a web service down after 15 minutes without
   * inbound traffic. A Discord gateway connection is outbound, so it does not
   * count. Pinging our own public /health endpoint every 10 minutes keeps the
   * service awake without any external cron/monitor.
   *
   * Render injects RENDER_EXTERNAL_URL automatically. Disable with KEEP_ALIVE=false.
   */
  startKeepAlive() {
    if (this.keepAliveTimer || process.env.KEEP_ALIVE === 'false') return;

    const baseUrl = process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL;
    if (!baseUrl) {
      logger.debug('Keep-alive disabled (no RENDER_EXTERNAL_URL / KEEP_ALIVE_URL set).');
      return;
    }

    const url = `${baseUrl.replace(/\/+$/, '')}/health`;
    const intervalMs = Math.max(60_000, Number(process.env.KEEP_ALIVE_INTERVAL_MS || 10 * 60 * 1000));

    const ping = async () => {
      try {
        const res = await fetch(url, {
          headers: { 'user-agent': 'xlwy-bot-keepalive' },
        });
        logger.debug(`Keep-alive ping ${url} -> ${res.status}`);
      } catch (error) {
        logger.warn(`Keep-alive ping failed: ${error?.message || error}`);
      }
    };

    this.keepAliveTimer = setInterval(ping, intervalMs);
    const kickoff = setTimeout(ping, 30_000);
    if (typeof kickoff.unref === 'function') kickoff.unref();

    startupLog(`Keep-alive enabled: ${url} every ${Math.round(intervalMs / 60000)} min`);
  }

  setupCronJobs() {
    cron.schedule('0 6 * * *', () => checkBirthdays(this));
    cron.schedule('* * * * *', () => checkGiveaways(this));
    // Counter renames are rate limited by Discord (2 per 10 min per channel).
    // The service queues/throttles them, and this sweep only needs to run
    // occasionally to catch changes that no event reported.
    cron.schedule('*/5 * * * *', () => this.updateAllCounters());
    cron.schedule('*/5 * * * *', () => this.refreshOnlineCounterData());
    cron.schedule('*/5 * * * *', () => this.cleanupTemporaryChannels());
    cron.schedule('*/5 * * * *', () => autoCloseTicketV2(this));
  }

  async refreshOnlineCounterData() {
    for (const [, guild] of this.guilds.cache) {
      try {
        const counters = await getServerCounters(this, guild.id);
        const hasOnlineCounter = counters.some((c) => c.type === 'online' && c.enabled !== false);
        if (!hasOnlineCounter) continue;

        if (guild.presences.cache.size === 0) {
          const now = Date.now();
          if ((presenceDiagWarned.get(guild.id) || 0) < now - PRESENCE_DIAG_INTERVAL_MS) {
            presenceDiagWarned.set(guild.id, now);
            logger.warn(
              `[Presence diagnostic] Guild "${guild.name}" has an EMPTY presence cache ` +
              `(${guild.memberCount} members) with an online counter configured. ` +
              'Enable the PRESENCE intent (Discord Developer Portal → Bot → Privileged Gateway Intents) ' +
              'and restart the bot, otherwise the "En ligne" counter stays stuck at 0/stale.'
            );
          }
        } else {
          presenceDiagWarned.delete(guild.id);
        }
      } catch (error) {
        logger.debug(`Presence refresh failed for guild ${guild.id}:`, error.message);
      }
    }
  }

  async cleanupTemporaryChannels() {
    for (const [guildId, guild] of this.guilds.cache) {
      try {
        const config = await getJoinToCreateConfig(this, guildId);
        const tempChannelIds = Object.keys(config.temporaryChannels || {});
        if (tempChannelIds.length === 0) continue;

        for (const channelId of tempChannelIds) {
          const channel = guild.channels.cache.get(channelId);

          if (!channel) {
            await unregisterTemporaryChannel(this, guildId, channelId);
            logger.info(`Nettoyage d'un salon temporaire fantôme : ${channelId}`);
            continue;
          }

          const humanMembers = channel.members.filter((member) => !member.user.bot);
          if (channel.type === ChannelType.GuildVoice && humanMembers.size === 0) {
            await channel.delete('Salon vocal temporaire vide (nettoyage automatique)').catch((error) => {
              logger.warn(`Impossible de supprimer le salon temporaire vide ${channelId} :`, error.message);
            });
            await unregisterTemporaryChannel(this, guildId, channelId);
            logger.info(`Salon vocal temporaire vide supprimé : ${channel.name}`);
          }
        }
      } catch (error) {
        logger.error(`Error cleaning up temporary channels for guild ${guildId}:`, error);
      }
    }
  }

  async updateAllCounters() {
    if (!this.db) {
      logger.warn('Database not available for counter updates');
      return;
    }
    
    for (const [guildId, guild] of this.guilds.cache) {
      try {
        const counters = await getServerCounters(this, guildId);
        const stats = await getGuildCounterStats(guild);

        for (const counter of counters) {
          if (!counter || !counter.type || !counter.channelId || counter.enabled === false) {
            continue;
          }

          const channel = await resolveCounterChannel(guild, counter.channelId);
          if (!channel) {
            logger.warn(
              `Compteur ${counter.type} : salon introuvable (configuration conservée)`,
            );
            continue;
          }

          await updateCounter(this, guild, counter, stats);
        }
      } catch (error) {
        logger.error(`Error updating counters for guild ${guildId}:`, error);
      }
    }
  }

  async loadHandlers() {
    const handlers = [
      { path: 'events', type: 'default', required: true },
      { path: 'interactions', type: 'default', required: true }
    ];

    for (const handler of handlers) {
      try {
        const module = await import(`./handlers/${handler.path}.js`);
        const loaderFn = handler.type.startsWith('named:') 
          ? module[handler.type.split(':')[1]] 
          : module.default;
        
        if (typeof loaderFn === 'function') {
          await loaderFn(this);
          logger.info(`✅ Loaded ${handler.path}`);
        } else {
          throw new Error(`Invalid loader export from ${handler.path}`);
        }
      } catch (error) {
        if (handler.required) {
          logger.error(`❌ Failed to load required handler ${handler.path}:`, error.message);
          throw error;
        } else if (error.code !== 'MODULE_NOT_FOUND') {
          logger.warn(`⚠️  Failed to load optional handler ${handler.path}:`, error.message);
        }
      }
    }
  }

  async autoregisterTicketHandlers() {
    try {
      const ticketButtons = await import('./handlers/ticketButtons.js');
      const buttonHandlers = [
        ticketButtons.createTicketHandler,
        ticketButtons.createTicketDirectHandler,
        ticketButtons.createTicketModalHandler,
        ticketButtons.closeTicketHandler,
        ticketButtons.closeTicketModalHandler,
        ticketButtons.claimTicketHandler,
        ticketButtons.pinTicketHandler,
        ticketButtons.unclaimTicketHandler,
        ticketButtons.reopenTicketHandler,
        ticketButtons.deleteTicketHandler,
      ];

      let registered = 0;
      for (const handler of buttonHandlers) {
        if (handler && handler.name && handler.execute && !this.buttons.has(handler.name)) {
          this.buttons.set(handler.name, handler);
          registered += 1;
        }
      }

      const selectModule = await import('./interactions/selectMenus/ticket.js');
      const selectHandler = selectModule.default;
      if (selectHandler && selectHandler.name && selectHandler.execute && !this.selectMenus.has(selectHandler.name)) {
        this.selectMenus.set(selectHandler.name, selectHandler);
        registered += 1;
      }

      const modalModule = await import('./interactions/modals/ticket.js');
      for (const modalHandler of modalModule.default) {
        if (modalHandler && modalHandler.name && modalHandler.execute && !this.modals.has(modalHandler.name)) {
          this.modals.set(modalHandler.name, modalHandler);
          registered += 1;
        }
      }

      startupLog(`Ticket handlers auto-registered (${registered} new)`);
    } catch (error) {
      logger.error('Ticket handlers auto-registration failed:', error);
    }

    startupLog(
      `Ticket handlers: ${this.buttons.has('create_ticket_direct') ? '✅ create_ticket_direct registered' : '⚠️ create_ticket_direct MISSING — tickets panel buttons will not work'}`
    );
    startupLog(
      `Ticket handlers: ${this.buttons.has('create_ticket_modal') ? '✅ create_ticket_modal registered' : '⚠️ create_ticket_modal MISSING'}`
    );
  }

  async registerCommands() {
    try {
      await registerSlashCommands(this, this.config.bot.guildId);
    } catch (error) {
      logger.error('Error registering commands:', error);
    }
  }

  async shutdown(reason = 'UNKNOWN') {
    shutdownLog(`Bot is shutting down (${reason})...`);
    logger.info(`\n${'='.repeat(60)}`);
    logger.info(`🛑 Graceful Shutdown Initiated (${reason})`);
    logger.info(`${'='.repeat(60)}`);

    try {
      
      logger.info('Stopping cron jobs...');
      cron.getTasks().forEach(task => task.stop());
      logger.info('✅ Cron jobs stopped');

      if (this.keepAliveTimer) {
        clearInterval(this.keepAliveTimer);
        this.keepAliveTimer = null;
        logger.info('✅ Keep-alive stopped');
      }

      // Close database connection
      if (this.db && this.db.db) {
        logger.info('Closing database connection...');
        try {
          if (this.db.db.pool) {
            await this.db.db.pool.end();
            logger.info('✅ Database connection closed');
          }
        } catch (error) {
          logger.warn('Error closing database pool:', error.message);
        }
      }

      
      logger.info('Destroying Discord client...');
      if (this.isReady()) {
        try {
          this.destroy();
          logger.info('✅ Discord client destroyed');
        } catch (error) {
          
          
          logger.warn('Discord client destroy warning (non-critical):', error.message);
        }
      }

      logger.info('✅ Graceful shutdown complete');
  shutdownLog('Bot stopped successfully.');
      process.exit(0);
    } catch (error) {
      logger.error('Error during graceful shutdown:', error);
      process.exit(1);
    }
  }
}

try {
  const bot = new XlwyBot();
  
  const setupShutdown = () => {
    process.on('SIGTERM', () => bot.shutdown('SIGTERM'));
    process.on('SIGINT', () => bot.shutdown('SIGINT'));
    
    let uncaughtCount = 0;

    process.on('uncaughtException', (error) => {
      uncaughtCount += 1;
      logger.error('Uncaught Exception:', error);

      if (uncaughtCount >= 5) {
        logger.error(`Too many uncaught exceptions (${uncaughtCount}), shutting down for a clean restart.`);
        bot.shutdown('UNCAUGHT_EXCEPTION');
      } else {
        logger.warn(`Uncaught exception ${uncaughtCount}/5 contained, bot keeps running.`);
      }
    });
    
    const FATAL_REJECTION_CODES = new Set([
      'ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'ERR_SOCKET_CLOSED', 'EPIPE'
    ]);

    process.on('unhandledRejection', (reason, promise) => {
      const code = reason && typeof reason === 'object' ? reason.code : null;
      const message = reason && reason.message ? reason.message : String(reason);

      logger.error('Unhandled Rejection:', { code, message });

      if (code && FATAL_REJECTION_CODES.has(code)) {
        logger.error(`Fatal network error (${code}), shutting down.`);
        bot.shutdown('UNHANDLED_REJECTION');
        return;
      }

      logger.warn('Rejection contained, bot keeps running.');
    });
  };
  
  setupShutdown();
  bot.start();
} catch (error) {
  logger.error('Fatal error during bot startup:', error);
  process.exit(1);
}

export default XlwyBot;



