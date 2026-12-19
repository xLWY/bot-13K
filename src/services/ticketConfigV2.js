/**
 * Configuration du système de tickets v2.
 *
 * Tout est stocké dans la clé `ticketsV2` de la configuration du serveur
 * (`guild:<guildId>:config`). Le ancien système (clés `ticket*`) reste intact
 * mais n'est plus utilisé par le v2.
 */
import { getGuildConfig, updateGuildConfig } from './guildConfig.js';
import { createEmbed } from '../utils/embeds.js';
import { safeEmoji } from '../utils/safeEmoji.js';

export const V2_CONFIG_KEY = 'ticketsV2';

const SNOWFLAKE_RE = /^\d{15,20}$/;
const BUTTON_STYLES = ['Primary', 'Secondary', 'Success', 'Danger'];

export const DEFAULT_PANEL_EMBED = {
  title: '🎫 Centre d’aide',
  description: 'Choisis le type de ticket qui correspond à ta demande en cliquant sur un bouton ci-dessous.',
  color: 'info',
  footer: 'Système de tickets',
  image: '',
  thumbnail: '',
  authorName: '',
  authorIcon: '',
  fields: [],
};

export const DEFAULT_OPEN_EMBED = {
  title: '🎫 Ticket #{number}',
  description: '{user}, ton ticket **{type}** a été créé.\n\nUn membre de l’équipe va s’occuper de ta demande. Décris précisément ton besoin dans ce salon.',
  color: 'info',
  footer: 'Ticket #{number} • {guild}',
  image: '',
  thumbnail: '',
  authorName: '',
  authorIcon: '',
  fields: [{ name: '📌 Type', value: '{type}', inline: true }],
};

/** Crée un type de ticket avec toutes les valeurs par défaut. */
export function createDefaultType(id = 'support', overrides = {}) {
  return {
    id,
    emoji: '🎫',
    label: 'Support',
    description: 'Une question ou un problème à régler',
    style: 'Primary',
    categoryId: null,
    staffRoleIds: [],
    askReason: false,
    openMode: 'embed',
    openText: '{user}, ton ticket **{type}** a été créé : {channel}.',
    openEmbed: { ...DEFAULT_OPEN_EMBED, fields: DEFAULT_OPEN_EMBED.fields.map((f) => ({ ...f })) },
    ping: true,
    ...overrides,
  };
}

/** Configuration complète par défaut (un seul type « Support »). */
export function createDefaultV2Config() {
  return {
    enabled: true,
    panelChannelId: null,
    panelMessageId: null,
    panelMode: 'embed',
    panelText: '🎫 **Centre d’aide**\nClique sur un bouton pour ouvrir un ticket.',
    panelEmbed: { ...DEFAULT_PANEL_EMBED, fields: [] },
    types: [createDefaultType()],
    categoryId: null,
    closedCategoryId: null,
    staffRoleIds: [],
    maxTicketsPerUser: 3,
    closeReasonModal: false,
    closeReasonDefault: 'Aucun motif précisé.',
    deleteDelaySeconds: 3,
    autoCloseHours: 0,
    messages: {
      openingPing: '',
      closeDmEnabled: false,
      closeDm: 'Ton ticket **#{number}** a été fermé.{reason}',
      feedbackEnabled: false,
      feedbackPrompt: 'Merci d’évaluer la qualité du support :',
      feedbackThanks: 'Merci pour ton avis ! 🙏',
    },
    logs: {
      enabled: true,
      channelId: null,
      mentionStaff: false,
      events: { open: true, claim: true, close: true, reopen: true, delete: true, feedback: true },
      transcriptEnabled: false,
      transcriptChannelId: null,
      transcriptOnClose: false,
    },
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Fusion récursive : les valeurs sauvegardées gagnent, les défauts complètent. */
function mergeDeep(saved, defaults) {
  const result = { ...defaults };
  if (!isPlainObject(saved)) return result;

  for (const [key, value] of Object.entries(saved)) {
    if (isPlainObject(value) && isPlainObject(defaults[key])) {
      result[key] = mergeDeep(value, defaults[key]);
    } else if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
}

function sanitizeId(value, fallback = 'ticket') {
  const id = String(value ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return id || fallback;
}

function sanitizeRoles(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(String).filter((id) => SNOWFLAKE_RE.test(id)))].slice(0, 20);
}

function normalizeEmbed(value, defaults) {
  const merged = mergeDeep(value, defaults);
  merged.title = String(merged.title ?? '').slice(0, 256);
  merged.description = String(merged.description ?? '').slice(0, 4096);
  merged.footer = String(merged.footer ?? '').slice(0, 2048);
  merged.image = typeof merged.image === 'string' ? merged.image : '';
  merged.thumbnail = typeof merged.thumbnail === 'string' ? merged.thumbnail : '';
  merged.authorName = String(merged.authorName ?? '').slice(0, 256);
  merged.authorIcon = typeof merged.authorIcon === 'string' ? merged.authorIcon : '';
  merged.fields = Array.isArray(merged.fields)
    ? merged.fields
        .filter((f) => f && f.name && f.value)
        .slice(0, 25)
        .map((f) => ({
          name: String(f.name).slice(0, 256),
          value: String(f.value).slice(0, 1024),
          inline: Boolean(f.inline),
        }))
    : [];
  return merged;
}

function normalizeTypes(types) {
  const source = Array.isArray(types) && types.length ? types : null;
  const list = source || [createDefaultType()];

  return list
    .slice(0, 25)
    .map((raw, index) => {
      const base = createDefaultType(sanitizeId(raw?.id || raw?.label || `type-${index + 1}`));
      const merged = { ...base, ...(isPlainObject(raw) ? raw : {}) };
      merged.id = sanitizeId(merged.id, base.id);
      merged.label = String(merged.label || '').trim().slice(0, 80) || base.label;
      merged.description = String(merged.description || '').slice(0, 120);
      merged.emoji = safeEmoji(merged.emoji, '🎫');
      merged.style = BUTTON_STYLES.includes(merged.style) ? merged.style : 'Primary';
      merged.categoryId = SNOWFLAKE_RE.test(String(merged.categoryId || '')) ? String(merged.categoryId) : null;
      merged.staffRoleIds = sanitizeRoles(merged.staffRoleIds);
      merged.askReason = Boolean(merged.askReason);
      merged.ping = merged.ping !== false;
      merged.openMode = merged.openMode === 'text' ? 'text' : 'embed';
      merged.openText = String(merged.openText || '').slice(0, 1800);
      merged.openEmbed = normalizeEmbed(merged.openEmbed, DEFAULT_OPEN_EMBED);
      return merged;
    })
    .filter((type, index, all) => type.label && all.findIndex((t) => t.id === type.id) === index);
}

/** Valide et complète une configuration v2 avant écriture. */
export function normalizeV2Config(input) {
  const defaults = createDefaultV2Config();
  const merged = mergeDeep(input, defaults);

  merged.enabled = merged.enabled !== false;
  merged.panelChannelId = SNOWFLAKE_RE.test(String(merged.panelChannelId || '')) ? String(merged.panelChannelId) : null;
  merged.panelMessageId = SNOWFLAKE_RE.test(String(merged.panelMessageId || '')) ? String(merged.panelMessageId) : null;
  merged.panelMode = merged.panelMode === 'text' ? 'text' : 'embed';
  merged.panelText = String(merged.panelText || '').slice(0, 1800);
  merged.panelEmbed = normalizeEmbed(merged.panelEmbed, DEFAULT_PANEL_EMBED);
  merged.types = normalizeTypes(merged.types);

  merged.categoryId = SNOWFLAKE_RE.test(String(merged.categoryId || '')) ? String(merged.categoryId) : null;
  merged.closedCategoryId = SNOWFLAKE_RE.test(String(merged.closedCategoryId || '')) ? String(merged.closedCategoryId) : null;
  merged.staffRoleIds = sanitizeRoles(merged.staffRoleIds);

  const clamp = (value, min, max, fallback) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, Math.round(num)));
  };
  merged.maxTicketsPerUser = clamp(merged.maxTicketsPerUser, 1, 25, 3);
  merged.deleteDelaySeconds = clamp(merged.deleteDelaySeconds, 0, 60, 3);
  merged.autoCloseHours = clamp(merged.autoCloseHours, 0, 720, 0);
  merged.closeReasonModal = Boolean(merged.closeReasonModal);
  merged.closeReasonDefault = String(merged.closeReasonDefault || '').slice(0, 200) || defaults.closeReasonDefault;

  merged.messages = mergeDeep(merged.messages, defaults.messages);
  merged.messages.openingPing = String(merged.messages.openingPing || '').slice(0, 300);
  merged.messages.closeDm = String(merged.messages.closeDm || '').slice(0, 1800);
  merged.messages.feedbackPrompt = String(merged.messages.feedbackPrompt || '').slice(0, 120);
  merged.messages.feedbackThanks = String(merged.messages.feedbackThanks || '').slice(0, 300);
  merged.messages.closeDmEnabled = Boolean(merged.messages.closeDmEnabled);
  merged.messages.feedbackEnabled = Boolean(merged.messages.feedbackEnabled);

  merged.logs = mergeDeep(merged.logs, defaults.logs);
  merged.logs.enabled = merged.logs.enabled !== false;
  merged.logs.channelId = SNOWFLAKE_RE.test(String(merged.logs.channelId || '')) ? String(merged.logs.channelId) : null;
  merged.logs.mentionStaff = Boolean(merged.logs.mentionStaff);
  merged.logs.transcriptEnabled = Boolean(merged.logs.transcriptEnabled);
  merged.logs.transcriptChannelId = SNOWFLAKE_RE.test(String(merged.logs.transcriptChannelId || '')) ? String(merged.logs.transcriptChannelId) : null;
  merged.logs.transcriptOnClose = Boolean(merged.logs.transcriptOnClose);
  merged.logs.events = mergeDeep(merged.logs.events, defaults.logs.events);
  for (const key of Object.keys(defaults.logs.events)) {
    merged.logs.events[key] = merged.logs.events[key] !== false;
  }

  return merged;
}

/** Lit la config v2 d'un serveur (toujours normalisée). */
export async function getV2Config(client, guildId) {
  try {
    const guildConfig = await getGuildConfig(client, guildId);
    return normalizeV2Config(guildConfig?.[V2_CONFIG_KEY]);
  } catch (error) {
    return createDefaultV2Config();
  }
}

/** Écrit la config v2 d'un serveur. */
export async function saveV2Config(client, guildId, config) {
  const normalized = normalizeV2Config(config);
  await updateGuildConfig(client, guildId, { [V2_CONFIG_KEY]: normalized });
  return normalized;
}

/** Réinitialise complètement la config v2. */
export async function resetV2Config(client, guildId) {
  const fresh = createDefaultV2Config();
  await updateGuildConfig(client, guildId, { [V2_CONFIG_KEY]: fresh });
  return fresh;
}

/** Remplace les jetons {clé} d'un modèle par leurs valeurs. */
export function formatTemplate(template, variables = {}) {
  let text = String(template ?? '');
  for (const [key, value] of Object.entries(variables)) {
    const safe = value === null || value === undefined ? '' : String(value);
    text = text.split(`{${key}}`).join(safe);
  }
  return text;
}

/** Construit un EmbedBuilder à partir d'une config d'embed + variables. */
export function buildEmbedFromConfig(embedConfig, variables = {}) {
  const cfg = normalizeEmbed(embedConfig, DEFAULT_OPEN_EMBED);
  const fields = cfg.fields.map((field) => ({
    name: formatTemplate(field.name, variables),
    value: formatTemplate(field.value, variables),
    inline: Boolean(field.inline),
  }));

  return createEmbed({
    title: formatTemplate(cfg.title, variables),
    description: formatTemplate(cfg.description, variables),
    color: cfg.color || 'info',
    fields,
    footer: cfg.footer ? { text: formatTemplate(cfg.footer, variables) } : null,
    image: cfg.image ? formatTemplate(cfg.image, variables) : null,
    thumbnail: cfg.thumbnail ? formatTemplate(cfg.thumbnail, variables) : null,
    author: cfg.authorName
      ? { name: formatTemplate(cfg.authorName, variables), iconURL: cfg.authorIcon || undefined }
      : null,
    timestamp: false,
  });
}

/** Parse le champ « champs » d'un modal (une ligne = Nom::Valeur::inline). */
export function parseFieldsInput(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 25)
    .map((line) => {
      const parts = line.split('::');
      const name = (parts[0] || '').trim();
      const value = (parts[1] || '').trim();
      if (!name || !value) return null;
      const inline = /^(true|oui|1|yes)$/i.test((parts[2] || '').trim());
      return { name: name.slice(0, 256), value: value.slice(0, 1024), inline };
    })
    .filter(Boolean);
}

export function serializeFields(fields) {
  if (!Array.isArray(fields) || !fields.length) return '';
  return fields
    .map((f) => `${f.name}::${f.value}::${f.inline ? 'true' : 'false'}`)
    .join('\n')
    .slice(0, 4000);
}
