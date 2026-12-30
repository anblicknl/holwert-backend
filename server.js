const express = require('express');
const cors = require('cors');
const compression = require('compression');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const FormData = require('form-data');
const path = require('path');
const multer = require('multer');
const axios = require('axios');
const crypto = require('crypto');
require('dotenv').config();

const orgProfileBlocks = require('./orgProfileBlocks');
const publicFallback = require('./publicDataFallback');
const {
  parseUpdatedSince,
  mysqlAmsterdam,
  parseIdList,
  parseBoolFlag,
  organizationType,
  withNewsWebsiteFields,
  withEventWebsiteFields,
  withOrganizationWebsiteFields,
  createWebsiteSync,
} = require('./websiteSync');
const {
  folderSegmentForOrgUpload,
  uploadFileBufferToSharedHosting,
  uploadImageBufferToSharedHosting,
} = require('./sharedHostingUpload');
const { recompressHostedMediaBatch } = require('./mediaRecompress');
const {
  checkBrokenMediaLinks,
  clearBrokenMediaLinks,
  findOrphanUploads,
} = require('./mediaHealth');

const app = express();
const PORT = process.env.PORT || 3000;

// Simple in-memory cache for read queries (performance optimization)
const cache = new Map();
const CACHE_TTL = {
  stats: 60 * 1000, // 1 minuut voor stats
  moderation: 2 * 60 * 1000, // 2 minuten — badges pollen minder vaak
  organizations: 10 * 1000, // 10 seconden voor organizations list
  default: 5 * 1000 // 5 seconden default
};

/** Vaste organisatie-categorieën (slug → weergavelabel). */
const ORG_CATEGORY_LABELS = {
  vereniging: 'Vereniging',
  stichting: 'Stichting',
  gemeente: 'Gemeente',
  dorpsbelang: 'Dorpsbelang',
  activiteiten: 'Activiteiten',
  sport: 'Sport',
  cultuur: 'Cultuur',
  muziek: 'Muziek',
  onderwijs: 'Onderwijs',
  zorg: 'Zorg',
  welzijn: 'Welzijn',
  natuur: 'Natuur',
  kerk: 'Kerk',
  ondernemer: 'Onderneming',
  horeca: 'Horeca',
  overig: 'Overig',
};

function normalizeOrgCategory(input) {
  if (input == null || String(input).trim() === '') return 'vereniging';
  const raw = String(input).trim();
  const lower = raw.toLowerCase();
  if (ORG_CATEGORY_LABELS[lower]) return lower;
  for (const [id, label] of Object.entries(ORG_CATEGORY_LABELS)) {
    if (label.toLowerCase() === lower) return id;
    if (lower.includes(id) || lower.includes(label.toLowerCase())) return id;
  }
  return 'overig';
}

/** Ondernemer-vinkje of categorie ondernemer/horeca → zichtbaar bij Ondernemers in de app. */
function resolveIsOndernemer(category, isOndernemerInput) {
  if (isOndernemerInput === true || isOndernemerInput === 1 || isOndernemerInput === 'true') return true;
  const cat = normalizeOrgCategory(category);
  return cat === 'ondernemer' || cat === 'horeca';
}

/** Plain-text preview uit nieuws-inhoud (voor lijstweergave in app/admin). */
function stripHtmlForPreview(input, maxLen = 120) {
  if (!input) return '';
  const text = String(input)
    .replace(/<[^>]*>/g, ' ')
    .replace(/<[^>]*$/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return maxLen > 0 && text.length > maxLen ? text.slice(0, maxLen) : text;
}

/**
 * Gebruikersinvoer (reacties e.d.) als platte tekst: geen HTML/JS opslaan.
 * Output-escaping in dashboard/mail blijft nodig; dit is defense-in-depth.
 */
function sanitizeUserPlainText(input, maxLen = 4000) {
  let s = String(input ?? '')
    .replace(/\u0000/g, '')
    .replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n');
  // Tags en veelvoorkomende XSS-vectoren verwijderen vóór opslag
  s = s.replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, '');
  s = s.replace(/<\/?[a-z][^>]*>/gi, '');
  s = s.replace(/javascript\s*:/gi, '');
  s = s.replace(/vbscript\s*:/gi, '');
  s = s.replace(/on[a-z]+\s*=/gi, '');
  s = s.replace(/&lt;/gi, '<').replace(/&gt;/gi, '>');
  // Eventuele overgebleven tag-achtige resten nogmaals strippen
  s = s.replace(/<\/?[a-z][^>]*>/gi, '');
  s = s.replace(/\n{3,}/g, '\n\n').trim();
  if (maxLen > 0 && s.length > maxLen) s = s.slice(0, maxLen);
  return s;
}

/** Lijst-endpoints: geen data:-URI's (vaak 50–100 KB per logo → trage app). */
function listSafeMediaUrl(url) {
  if (url == null) return null;
  const s = String(url).trim();
  if (!s || /^data:/i.test(s)) return null;
  return s;
}

function reactionsOpenFlag(value) {
  return value === true || value === 1 || value === '1' || value === 'true';
}

function newsBodyHasContent(value) {
  const raw = String(value ?? '');
  if (/<img\b/i.test(raw)) return true;
  const text = raw.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').trim();
  return text.length > 0;
}

function sanitizeListNewsItem(article) {
  if (!article || typeof article !== 'object') return article;
  return {
    ...article,
    image_url: listSafeMediaUrl(article.image_url),
    organization_logo: listSafeMediaUrl(article.organization_logo),
    pdf_url: article.pdf_url ? publicHostedPdfUrl(article.pdf_url) : article.pdf_url,
    reactions_open: reactionsOpenFlag(article.reactions_open),
  };
}

function sanitizeListOrganization(org) {
  if (!org || typeof org !== 'object') return org;
  const logo = listSafeMediaUrl(org.logo_url);
  return {
    ...org,
    logo_url: logo,
    has_logo: logo != null || org.has_logo === true,
  };
}

/** Blok-HTML (RSS, Drupal). Een losse link of vetgedrukte tekst uit de textarea hoort hier niet bij. */
const RICH_TEXT_BLOCK_TAG =
  /<\/?(?:p|div|h[1-6]|ul|ol|li|blockquote|section|article|figure|figcaption|picture|table|tr|td|th|thead|tbody)\b/i;

/**
 * Web/HTML-weergave: behoud regeleinden uit textarea (plain text of lichte opmaak).
 * Zelfde regel als prepareRichTextHtml in de mobile app.
 */
function formatRichTextForWeb(raw) {
  if (!raw) return '';
  let s = String(raw).replace(/\r\n/g, '\n');
  s = s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  if (RICH_TEXT_BLOCK_TAG.test(s)) {
    return s.replace(/>\s+</g, '><').replace(/>\s*,\s*</g, '><').trim();
  }
  const hasHtml = /<[a-z][\s\S]*>/i.test(s);
  if (!hasHtml) {
    s = s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  return s.replace(/\n/g, '<br />');
}

/**
 * API-content voor app/clients: bij lichte textarea-HTML (\n + strong/em/a)
 * enters omzetten naar <br />, zodat ook oudere app-builds en HTML-renderers
 * alinea's tonen. Blok-HTML (RSS) onaangeroerd laten.
 */
function prepareNewsContentForClient(raw) {
  if (raw == null || raw === '') return raw == null ? raw : '';
  let s = String(raw).replace(/\r\n/g, '\n');
  if (RICH_TEXT_BLOCK_TAG.test(s)) return s;
  return s.replace(/\n/g, '<br />');
}

function getCacheKey(endpoint, params = {}) {
  return `${endpoint}:${JSON.stringify(params)}`;
}

function getCached(key) {
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) {
    return cached.data;
  }
  cache.delete(key);
  return null;
}

function setCache(key, data, ttl = CACHE_TTL.default) {
  cache.set(key, {
    data,
    expires: Date.now() + ttl
  });
}

function invalidateCache(pattern) {
  // Invalidate all cache entries that match the pattern
  for (const key of cache.keys()) {
    if (key.includes(pattern)) {
      cache.delete(key);
    }
  }
}

function invalidatePublicNewsCaches(newsId) {
  invalidateCache('/api/news');
  invalidateCache('/api/news/head');
  invalidateCache('/api/app/bootstrap');
  invalidateCache('/api/featured');
  if (newsId != null) {
    invalidateCache(`/api/news/${newsId}`);
  }
}

// Cleanup old cache entries every minute
setInterval(() => {
  const now = Date.now();
  for (const [key, value] of cache.entries()) {
    if (value.expires <= now) {
      cache.delete(key);
    }
  }
}, 60000);

// ===== JWT & SECURITY CONFIG =====
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  // Fail fast if JWT_SECRET is not configured – we never want to run with een hardcoded fallback
  throw new Error('[SECURITY] JWT_SECRET environment variable is required but not set');
}

/** Optioneel: Personal Access Token van expo.dev/settings/access-tokens als Bearer op de push-API. Vereist als enhanced push security aan staat. */
const EXPO_PUSH_ACCESS_TOKEN = (process.env.EXPO_PUSH_ACCESS_TOKEN || '').trim();

/**
 * Push afwachten vóór HTTP-response (Vercel stopt anders vaak te vroeg).
 * Fouten loggen we wel, maar publicatie/opslaan blijft slagen.
 */
async function awaitPushSafe(label, fn) {
  try {
    await fn();
  } catch (err) {
    console.error(`[push] ${label}:`, err && err.message ? err.message : err);
  }
}

// PHP Proxy URL (fallback als direct MySQL niet werkt)
const PHP_PROXY_URL = process.env.PHP_PROXY_URL || 'https://holwert.appenvloed.com/admin/db-proxy.php';
const PHP_PROXY_API_KEY = process.env.PHP_PROXY_API_KEY || 'holwert-db-proxy-2026-secure-key-change-in-production';
const MAIL_PROXY_URL = process.env.MAIL_PROXY_URL || 'https://holwert.appenvloed.com/admin/send-mail.php';

// ===== SIMPLE RATE LIMITING (no external deps) =====
const loginAttempts = new Map();
const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 minuten
const LOGIN_MAX_ATTEMPTS = 10; // max 10 pogingen per window

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  if (Array.isArray(forwarded) && forwarded.length > 0) {
    return forwarded[0].split(',')[0].trim();
  }
  return req.ip || req.connection?.remoteAddress || 'unknown';
}

function loginRateLimiter(req, res, next) {
  const ip = getClientIp(req);
  const now = Date.now();
  const existing = loginAttempts.get(ip) || { count: 0, first: now };

  // Reset window als het oude window voorbij is
  if (now - existing.first > LOGIN_WINDOW_MS) {
    existing.count = 0;
    existing.first = now;
  }

  existing.count += 1;
  loginAttempts.set(ip, existing);

  if (existing.count > LOGIN_MAX_ATTEMPTS) {
    return res.status(429).json({
      error: 'Te veel mislukte inlogpogingen, probeer het later opnieuw',
      retry_after_seconds: Math.ceil((LOGIN_WINDOW_MS - (now - existing.first)) / 1000)
    });
  }

  return next();
}

// Rate limiter voor publieke organisatie-registratie (max 5 per 15 min per IP)
const orgRegisterAttempts = new Map();
const ORG_REGISTER_WINDOW_MS = 15 * 60 * 1000;
const ORG_REGISTER_MAX = 5;
function orgRegisterRateLimiter(req, res, next) {
  const ip = getClientIp(req);
  const now = Date.now();
  const existing = orgRegisterAttempts.get(ip) || { count: 0, first: now };
  if (now - existing.first > ORG_REGISTER_WINDOW_MS) {
    existing.count = 0;
    existing.first = now;
  }
  existing.count += 1;
  orgRegisterAttempts.set(ip, existing);
  if (existing.count > ORG_REGISTER_MAX) {
    return res.status(429).json({
      error: 'Te veel registraties. Probeer het later opnieuw.',
      retry_after_seconds: Math.ceil((ORG_REGISTER_WINDOW_MS - (now - existing.first)) / 1000)
    });
  }
  return next();
}

const newsReactionAttempts = new Map();
const NEWS_REACTION_WINDOW_MS = 15 * 60 * 1000;
const NEWS_REACTION_MAX = 8;
function newsReactionRateLimiter(req, res, next) {
  const key = String(req.user?.userId || getClientIp(req));
  const now = Date.now();
  const existing = newsReactionAttempts.get(key) || { count: 0, first: now };
  if (now - existing.first > NEWS_REACTION_WINDOW_MS) {
    existing.count = 0;
    existing.first = now;
  }
  existing.count += 1;
  newsReactionAttempts.set(key, existing);
  if (existing.count > NEWS_REACTION_MAX) {
    return res.status(429).json({
      error: 'Te veel reacties. Probeer het later opnieuw.',
    });
  }
  return next();
}

// Rate limiter: logo-upload bij publieke org-aanmelding (los van registratie-teller)
const orgRegLogoAttempts = new Map();
const ORG_REG_LOGO_WINDOW_MS = 15 * 60 * 1000;
const ORG_REG_LOGO_MAX = 25;
function orgRegisterLogoRateLimiter(req, res, next) {
  const ip = getClientIp(req);
  const now = Date.now();
  const existing = orgRegLogoAttempts.get(ip) || { count: 0, first: now };
  if (now - existing.first > ORG_REG_LOGO_WINDOW_MS) {
    existing.count = 0;
    existing.first = now;
  }
  existing.count += 1;
  orgRegLogoAttempts.set(ip, existing);
  if (existing.count > ORG_REG_LOGO_MAX) {
    return res.status(429).json({
      error: 'Te veel uploads. Probeer het later opnieuw.',
      retry_after_seconds: Math.ceil((ORG_REG_LOGO_WINDOW_MS - (now - existing.first)) / 1000),
    });
  }
  return next();
}

// Wachtwoord vergeten (organisatie-dashboard)
const orgForgotPasswordAttempts = new Map();
const ORG_FORGOT_WINDOW_MS = 15 * 60 * 1000;
const ORG_FORGOT_MAX = 8;
function orgForgotPasswordRateLimiter(req, res, next) {
  const ip = getClientIp(req);
  const now = Date.now();
  const existing = orgForgotPasswordAttempts.get(ip) || { count: 0, first: now };
  if (now - existing.first > ORG_FORGOT_WINDOW_MS) {
    existing.count = 0;
    existing.first = now;
  }
  existing.count += 1;
  orgForgotPasswordAttempts.set(ip, existing);
  if (existing.count > ORG_FORGOT_MAX) {
    return res.status(429).json({
      error: 'Te veel aanvragen. Probeer het later opnieuw.',
      retry_after_seconds: Math.ceil((ORG_FORGOT_WINDOW_MS - (now - existing.first)) / 1000),
    });
  }
  return next();
}

// Helper: haal user op met fallback als kolommen niet bestaan
async function getUserById(id) {
  try {
    const r = await executeQuery(
      'SELECT id, email, first_name, last_name, profile_image_url, profile_number, role, is_active, created_at, updated_at FROM users WHERE id = ?',
      [id]
    );
    return r.rows?.[0] ?? null;
  } catch (e) {
    const r = await executeQuery(
      'SELECT id, email, first_name, last_name, role, is_active, created_at, updated_at FROM users WHERE id = ?',
      [id]
    );
    return r.rows?.[0] ?? null;
  }
}


// Verwijder bestand op shared hosting (afbeelding of PDF onder uploads/…)
function parseHostedUploadPath(fileUrl) {
  if (!fileUrl || typeof fileUrl !== 'string') return null;
  // PDF’s via /upload/serve.php/uploads/… of ?f=… (nginx blokkeert directe .pdf)
  try {
    const u = new URL(fileUrl);
    const pathInfo = u.pathname.match(
      /\/upload\/serve\.php\/(uploads\/\d{4}\/\d{2}\/\d{2}\/[a-zA-Z0-9._-]+\.pdf)$/i
    );
    if (pathInfo) return pathInfo[1];
    if (/\/upload\/serve\.php$/i.test(u.pathname)) {
      const f = (u.searchParams.get('f') || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (/^uploads\/\d{4}\/\d{2}\/\d{2}\/[a-zA-Z0-9._-]+\.pdf$/i.test(f)) return f;
    }
  } catch (_) { /* geen absolute URL */ }
  const match = fileUrl.match(/holwert\.appenvloed\.com\/(uploads\/\d{4}\/\d{2}\/\d{2}\/[^?#]+)/i);
  return match ? match[1] : null;
}

/** Publieke PDF-URL: directe /uploads/…/*.pdf → serve.php/… (voorkomt nginx 403). */
function publicHostedPdfUrl(fileUrl) {
  if (!fileUrl || typeof fileUrl !== 'string') return fileUrl;
  const path = parseHostedUploadPath(fileUrl);
  if (path && /\.pdf$/i.test(path)) {
    return `https://holwert.appenvloed.com/upload/serve.php/${path}`;
  }
  return fileUrl;
}

async function deleteHostedUploadFile(fileUrl) {
  const filePath = parseHostedUploadPath(fileUrl);
  if (!filePath) return;
  try {
    const form = new FormData();
    form.append('path', filePath);
    form.append('secret', process.env.DELETE_SECRET || 'holwert-delete-2026');
    await axios.post('https://holwert.appenvloed.com/upload/delete.php', form, {
      headers: { ...form.getHeaders() },
      timeout: 10000,
      httpsAgent: new (require('https').Agent)({ rejectUnauthorized: false })
    });
    console.log('🗑️ Hosting-bestand verwijderd:', filePath);
  } catch (e) {
    console.warn('⚠️ Kon hosting-bestand niet verwijderen:', filePath, e.message);
  }
}

/** Tel hoeveel nieuws/events nog naar dezelfde pdf_url verwijzen. */
async function countHostedPdfUrlReferences(fileUrl, { excludeNewsId, excludeEventId } = {}) {
  if (!fileUrl) return 0;
  let total = 0;
  const newsSql = excludeNewsId != null
    ? 'SELECT COUNT(*) AS c FROM news WHERE pdf_url = ? AND id != ?'
    : 'SELECT COUNT(*) AS c FROM news WHERE pdf_url = ?';
  const newsParams = excludeNewsId != null ? [fileUrl, excludeNewsId] : [fileUrl];
  const newsRes = await executeQuery(newsSql, newsParams);
  total += parseInt(newsRes.rows?.[0]?.c ?? 0, 10) || 0;

  const evSql = excludeEventId != null
    ? 'SELECT COUNT(*) AS c FROM events WHERE pdf_url = ? AND id != ?'
    : 'SELECT COUNT(*) AS c FROM events WHERE pdf_url = ?';
  const evParams = excludeEventId != null ? [fileUrl, excludeEventId] : [fileUrl];
  const evRes = await executeQuery(evSql, evParams);
  total += parseInt(evRes.rows?.[0]?.c ?? 0, 10) || 0;
  return total;
}

/** Verwijder PDF op hosting als geen enkel record er meer naar verwijst. */
async function cleanupHostedPdfIfUnreferenced(fileUrl, opts = {}) {
  if (!parseHostedUploadPath(fileUrl)) return;
  try {
    const refs = await countHostedPdfUrlReferences(fileUrl, opts);
    if (refs > 0) return;
    await deleteHostedUploadFile(fileUrl);
  } catch (e) {
    console.warn('⚠️ PDF-opruiming mislukt:', fileUrl, e.message);
  }
}

// Verwijder oude profielfoto van externe server
async function deleteOldProfileImage(imageUrl) {
  await deleteHostedUploadFile(imageUrl);
}

// Cleanup loginAttempts periodiek
setInterval(() => {
  const now = Date.now();
  for (const [ip, data] of loginAttempts.entries()) {
    if (now - data.first > LOGIN_WINDOW_MS) {
      loginAttempts.delete(ip);
    }
  }
  for (const [ip, data] of orgForgotPasswordAttempts.entries()) {
    if (now - data.first > ORG_FORGOT_WINDOW_MS) {
      orgForgotPasswordAttempts.delete(ip);
    }
  }
}, LOGIN_WINDOW_MS);

// ===== Middleware =====
app.use(compression()); // Compress responses for faster transfer
app.use(cors({
  origin: [
    'https://holwert.appenvloed.com',
    'https://holwert-backend.vercel.app',
    /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/,
    /^https:\/\/holwert-backend-[a-z0-9-]+\.vercel\.app$/,
    /^exp:\/\//,
  ],
  credentials: true
}));
app.use(express.json({ limit: '50mb' })); // Verhoogd voor afbeelding uploads
app.use(express.urlencoded({ limit: '50mb', extended: true }));

/** App-versie en platform uit mobiele client. */
app.use((req, res, next) => {
  const raw = req.headers['x-app-version'];
  req.appVersion = typeof raw === 'string' ? raw.trim().slice(0, 32) : null;
  const platRaw = req.headers['x-app-platform'];
  req.appPlatform =
    typeof platRaw === 'string' ? normalizeAppPlatform(platRaw) : null;
  next();
});

function normalizeAppPlatform(raw) {
  const p = String(raw || '').trim().toLowerCase().slice(0, 16);
  if (p === 'ios' || p === 'android' || p === 'web') return p;
  return p || null;
}

const appVersionLastSaved = new Map();

async function ensureUserAppClientColumn(name, type) {
  try {
    await executeQuery(`SELECT ${name} FROM users LIMIT 1`);
    return;
  } catch (probeErr) {
    const msg = String(probeErr.message || probeErr.sqlMessage || '').toLowerCase();
    if (!msg.includes('unknown column') || !msg.includes(name.toLowerCase())) {
      console.warn(`ensureUserAppClientColumn ${name} probe:`, probeErr.message || probeErr);
      return;
    }
  }
  try {
    await executeQuery(`ALTER TABLE users ADD COLUMN ${name} ${type}`);
    console.log(`✅ users.${name} toegevoegd`);
  } catch (e) {
    if (e.code === 'ER_DUP_FIELDNAME' || String(e.message || '').includes('Duplicate')) return;
    console.warn(`ensureUserAppClientColumn ${name} alter:`, e.message);
  }
}

async function ensureUserAppVersionColumns() {
  await ensureUserAppClientColumn('last_app_version', 'VARCHAR(32) NULL');
  await ensureUserAppClientColumn('last_app_version_at', 'DATETIME NULL');
  await ensureUserAppClientColumn('last_app_platform', 'VARCHAR(16) NULL');
}

async function recordUserAppClientIfNeeded(userId, version, platform) {
  if (!userId || (!version && !platform)) return;
  const now = Date.now();
  const last = appVersionLastSaved.get(userId) || 0;
  if (now - last < 60 * 60 * 1000) return;
  appVersionLastSaved.set(userId, now);
  await ensureUserAppVersionColumns();
  const sets = [];
  const params = [];
  if (version) {
    sets.push('last_app_version = ?');
    params.push(String(version).slice(0, 32));
    sets.push('last_app_version_at = NOW()');
  }
  if (platform) {
    sets.push('last_app_platform = ?');
    params.push(platform);
  }
  if (!sets.length) return;
  params.push(userId);
  await executeQuery(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
}

// Wacht op database-migraties voor elke request (Vercel serverless cold start)
let _migrationsReady = null;
function getMigrationsReady() {
  if (!_migrationsReady) {
    _migrationsReady = (async () => {
      try {
        await ensureProfileImageUrlColumn();
        await ensureProfileNumberColumn();
        await ensureHolwertRelationshipColumn();
        await ensureUsersPhoneColumn();
        await ensureUserAppVersionColumns();
        await ensureUsersOrganizationIdColumn();
        await ensurePrivacyStatementColumn();
        await ensurePracticalInfoTable();
        await ensureContentPagesTable();
        await ensureAfvalkalenderTable();
        await ensureOrganizationProfileBlocksTable();
        await initializePushNotificationsTables();
        await ensureOrgPasswordResetsTable();
        await ensureOrgEmailChangesTable();
        console.log('✅ Migraties voltooid');
      } catch (e) {
        console.error('Migraties fout:', e?.message || e);
      }
    })();
  }
  return _migrationsReady;
}
app.use(async (req, res, next) => {
  await getMigrationsReady();
  next();
});

// Multer configuration for image uploads
const storage = multer.memoryStorage();
const upload = multer({
  storage: storage,
  limits: {
    fileSize: 10 * 1024 * 1024, // 10MB limit
  },
  fileFilter: (req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'), false);
    }
  }
});

// Database connection - MySQL
const dbConfig = {
  host: process.env.DB_HOST || process.env.MYSQL_HOST || 'localhost',
  port: process.env.DB_PORT || process.env.MYSQL_PORT || 3306,
  user: process.env.DB_USER || process.env.MYSQL_USER || 'root',
  password: process.env.DB_PASSWORD || process.env.MYSQL_PASSWORD || '',
  database: process.env.DB_NAME || process.env.MYSQL_DATABASE || 'holwert',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0,
  charset: 'utf8mb4',
  connectTimeout: 2000, // 2 seconden timeout voor connectie
  acquireTimeout: 2000, // 2 seconden timeout
  timeout: 5000 // 5 seconden timeout voor queries
};

// Log database config (zonder password)
console.log('[MySQL] Database config:', {
  host: dbConfig.host,
  port: dbConfig.port,
  user: dbConfig.user,
  database: dbConfig.database,
  hasPassword: !!dbConfig.password
});

const pool = mysql.createPool(dbConfig);

// Export pool for use in routes
module.exports.pool = pool;

// Helper om query via PHP proxy uit te voeren
async function executeQueryViaProxy(query, params = [], action = 'execute') {
  const debugProxy = process.env.DEBUG_DB_PROXY === '1' || process.env.DEBUG_DB_PROXY === 'true';
  try {
    if (debugProxy) {
      console.log(`[PHP Proxy] Executing ${action} query via proxy...`);
      console.log(`[PHP Proxy] Query: ${query.substring(0, 100)}...`);
      console.log(`[PHP Proxy] Params count: ${params.length}`);
    }
    
    const response = await axios.post(PHP_PROXY_URL, {
      action: action,
      query: query,
      params: params
    }, {
      headers: {
        'X-API-Key': PHP_PROXY_API_KEY,
        'Content-Type': 'application/json'
      },
      timeout: 10000 // 10 seconden timeout (verlaagd voor snellere failures)
    });

    if (debugProxy) {
      console.log(`[PHP Proxy] Response status: ${response.status}`);
      console.log(`[PHP Proxy] Response data:`, JSON.stringify(response.data).substring(0, 200));
    }

    // Check for error in response
    if (response.data.error) {
      throw new Error(`PHP Proxy error: ${response.data.error} - ${response.data.message || ''}`);
    }

    if (action === 'insert') {
      const insertId = response.data.insertId ? parseInt(response.data.insertId) : null;
      const affectedRows = response.data.affectedRows || 0;
      if (debugProxy) {
        console.log(`[PHP Proxy] Insert result - insertId: ${insertId}, affectedRows: ${affectedRows}`);
      }
      
      // insertId kan null zijn bij ON DUPLICATE KEY UPDATE (update in plaats van insert)
      // Dit is normaal en geen error
      
      return {
        rows: insertId ? [{ id: insertId }] : [],
        rowCount: affectedRows,
        insertId: insertId
      };
    }

    if (action === 'update' || action === 'delete') {
      return {
        rows: [],
        rowCount: response.data.affectedRows || 0
      };
    }

    return {
      rows: response.data.rows || [],
      rowCount: response.data.rowCount || response.data.affectedRows || 0
    };
  } catch (error) {
    console.error('[PHP Proxy] Error:', error.message);
    if (error.response) {
      const status = error.response.status;
      const data = error.response.data;
      console.error('[PHP Proxy] Response status:', status);
      console.error('[PHP Proxy] Response data:', typeof data === 'string' ? data.substring(0, 500) : JSON.stringify(data));
      const proxyMsg = (data && typeof data === 'object')
        ? (data.message || data.error)
        : (typeof data === 'string' ? data.substring(0, 300) : null);
      const msgStr = proxyMsg || `HTTP ${status} van db-proxy.php`;
      const err = new Error(msgStr);
      if (data && typeof data === 'object') err.code = data.code;
      err.originalError = error;
      throw err;
    }
    throw error;
  }
}

// Flag: zodra directe MySQL faalt, alleen proxy gebruiken (voorkomt herhaalde timeouts)
let _useProxyOnly = false;

// Helper function voor query execution (MySQL compatible)
// Probeert eerst direct MySQL, fallback naar PHP proxy
async function executeQuery(query, params = []) {
  // Converteer $1, $2, $3 naar ? voor MySQL
  let mysqlQuery = query.replace(/\$(\d+)/g, '?');
  
  // Converteer ILIKE naar LIKE (case-insensitive)
  mysqlQuery = mysqlQuery.replace(/ILIKE/gi, 'LIKE');
  
  const queryUpper = mysqlQuery.trim().toUpperCase();
  let proxyAction = 'execute';
  if (queryUpper.startsWith('INSERT')) proxyAction = 'insert';
  else if (queryUpper.startsWith('UPDATE')) proxyAction = 'update';
  else if (queryUpper.startsWith('DELETE')) proxyAction = 'delete';

  if (_useProxyOnly) {
    return await executeQueryViaProxy(mysqlQuery, params, proxyAction);
  }

  try {
    if (params && params.length > 0) {
      const [result] = await pool.execute(mysqlQuery, params);
      return {
        rows: Array.isArray(result) ? result : [result],
        rowCount: result.affectedRows || result.length || 0
      };
    } else {
      const [result] = await pool.execute(mysqlQuery);
      return {
        rows: Array.isArray(result) ? result : [result],
        rowCount: result.affectedRows || result.length || 0
      };
    }
  } catch (error) {
    if (error.code === 'ETIMEDOUT' || error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND') {
      console.log('[MySQL] Direct connection failed, switching to proxy-only mode');
      _useProxyOnly = true;
      return await executeQueryViaProxy(mysqlQuery, params, proxyAction);
    }
    throw error;
  }
}

const websiteSync = createWebsiteSync({ executeQuery });

// Helper voor INSERT queries met LAST_INSERT_ID (MySQL equivalent van RETURNING)
async function executeInsert(query, params = []) {
  let mysqlQuery = query.replace(/\$(\d+)/g, '?');
  mysqlQuery = mysqlQuery.replace(/RETURNING\s+id/gi, '');
  mysqlQuery = mysqlQuery.replace(/RETURNING\s+\*/gi, '');
  
  if (_useProxyOnly) {
    return await executeQueryViaProxy(mysqlQuery, params, 'insert');
  }

  try {
    if (params && params.length > 0) {
      const [result] = await pool.execute(mysqlQuery, params);
      const insertId = result.insertId;
      return {
        rows: insertId ? [{ id: insertId }] : [],
        rowCount: result.affectedRows || 0,
        insertId: insertId
      };
    } else {
      const [result] = await pool.execute(mysqlQuery);
      return {
        rows: result.insertId ? [{ id: result.insertId }] : [],
        rowCount: result.affectedRows || 0,
        insertId: result.insertId
      };
    }
  } catch (error) {
    if (error.code === 'ETIMEDOUT' || error.code === 'ECONNREFUSED' || error.code === 'ENOTFOUND') {
      console.log('[MySQL] Direct connection failed, switching to proxy-only mode');
      _useProxyOnly = true;
      return await executeQueryViaProxy(mysqlQuery, params, 'insert');
    }
    throw error;
  }
}

/**
 * Browser datetime-local en ISO-strings naar MySQL DATETIME ('YYYY-MM-DD HH:MM:SS').
 * Zonder dit geeft o.a. `2026-04-12T20:00` vaak ER_WRONG_VALUE / Incorrect datetime value.
 */
function toMysqlDateTime(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const d = value;
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  const s0 = String(value).trim();
  const s = s0.replace('T', ' ');
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(s)) return `${s}:00`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return `${s} 00:00:00`;
  const t = Date.parse(s0);
  if (!Number.isNaN(t)) {
    const d = new Date(t);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  return null;
}

/**
 * Publiek zichtbaar nieuws: gepubliceerd én publicatietijd niet in de toekomst.
 * Zo werkt "inplannen": is_published=true + published_at in de toekomst blijft verborgen
 * tot die tijd (geen aparte cron nodig voor zichtbaarheid).
 */
function sqlNewsPubliclyVisible(alias = 'n') {
  const a = alias ? `${alias}.` : '';
  return `(${a}is_published = true OR ${a}is_published = 1) AND COALESCE(${a}published_at, ${a}created_at) <= NOW()`;
}

function isNewsPublishAtInFuture(publishedAt) {
  if (publishedAt == null || publishedAt === '') return false;
  const t = new Date(publishedAt).getTime();
  if (!Number.isFinite(t)) return false;
  return t > Date.now() + 45 * 1000;
}

/** linked_event_id uit request: undefined = niet meegestuurd, null = wissen, number = zetten */
function normalizeLinkedEventId(v) {
  if (v === undefined) return undefined;
  if (v === null || v === '' || v === 'null' || v === false) return null;
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

async function fetchPublicLinkedEvent(linkedEventId) {
  const id = normalizeLinkedEventId(linkedEventId);
  if (!id) return null;
  try {
    // Publieke agenda filtert niet op events.is_published (die kolom bestaat
    // in de live events-tabel niet). Een filter daarop liet de query falen,
    // waarna het gekoppelde agendapunt uit het nieuwsdetail verdween.
    const r = await executeQuery(
      `SELECT e.id, e.title, e.event_date, e.event_end_date, e.location, e.organization_id, e.image_url,
              o.name AS organization_name, o.brand_color AS organization_brand_color, o.logo_url AS organization_logo
       FROM events e
       LEFT JOIN organizations o ON o.id = e.organization_id
       WHERE e.id = ?
       LIMIT 1`,
      [id]
    );
    return r.rows?.[0] || null;
  } catch (e) {
    console.warn('[fetchPublicLinkedEvent]', e.message);
    return null;
  }
}

async function assertOrgOwnsLinkedEvent(orgId, linkedEventId) {
  if (linkedEventId === undefined) return undefined;
  const id = normalizeLinkedEventId(linkedEventId);
  if (id === null) return null;
  const r = await executeQuery(
    'SELECT id FROM events WHERE id = ? AND organization_id = ? LIMIT 1',
    [id, orgId]
  );
  if (!r.rows?.length) {
    const err = new Error('Gekoppeld agendapunt hoort niet bij deze organisatie');
    err.statusCode = 400;
    throw err;
  }
  return id;
}

const NEWS_GALLERY_MAX = 8;

/** Normaliseer gallery_json uit request/DB tot array van { url, alt }. undefined = niet meegestuurd. */
function normalizeNewsGallery(raw) {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '' || raw === 'null') return [];
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(parsed)) return [];
  const out = [];
  for (const item of parsed) {
    if (!item) continue;
    const url = String(typeof item === 'string' ? item : (item.url || item.image_url || '')).trim();
    if (!url || !/^https?:\/\//i.test(url)) continue;
    const alt = String(typeof item === 'object' && item.alt != null ? item.alt : '').trim().slice(0, 255);
    out.push({ url: url.slice(0, 2000), alt });
    if (out.length >= NEWS_GALLERY_MAX) break;
  }
  return out;
}

function serializeNewsGallery(raw) {
  const arr = normalizeNewsGallery(raw);
  if (arr === undefined) return undefined;
  return arr.length ? JSON.stringify(arr) : null;
}

function parseNewsGalleryFromRow(raw) {
  const arr = normalizeNewsGallery(raw == null || raw === '' ? [] : raw);
  return Array.isArray(arr) ? arr : [];
}

let _lastScheduledNewsFlushAt = 0;
/**
 * Stuur uitgestelde follower-pushes zodra geplande artikelen live mogen.
 * Wordt throttled aangeroepen vanuit publieke news-endpoints (geen extra Vercel-cron nodig).
 */
async function flushDueScheduledNewsPushes() {
  if (Date.now() - _lastScheduledNewsFlushAt < 60 * 1000) return;
  _lastScheduledNewsFlushAt = Date.now();
  try {
    await ensureNewsColumns();
    const due = await executeQuery(`
      SELECT id, title, organization_id
      FROM news
      WHERE (is_published = true OR is_published = 1)
        AND organization_id IS NOT NULL
        AND COALESCE(published_at, created_at) <= NOW()
        AND COALESCE(published_at, created_at) > DATE_SUB(NOW(), INTERVAL 3 DAY)
        AND followers_notified_at IS NULL
      ORDER BY COALESCE(published_at, created_at) ASC
      LIMIT 8
    `);
    const rows = due.rows || [];
    if (!rows.length) return;
    let anySent = false;
    for (const row of rows) {
      // notifyFollowersOfNewsArticle claimt atomisch → concurrent flushes sturen geen dubbele push
      const sent = await notifyFollowersOfNewsArticle(
        row.organization_id,
        row.id,
        row.title
      );
      if (sent) anySent = true;
    }
    if (anySent) {
      invalidateCache('/api/news');
      invalidateCache('/api/app/bootstrap');
      invalidateCache('/api/featured');
    }
  } catch (e) {
    console.warn('[news] scheduled push flush:', e && e.message ? e.message : e);
  }
}

function normalizeEventPrice(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : parseFloat(String(value).replace(',', '.'));
  if (Number.isNaN(n)) return null;
  return n;
}

/** Ticket-/meer-info-URL normaliseren: trim, optioneel https://, max lengte. */
function normalizeTicketUrl(value) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  let s = String(value).trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  if (s.length > 2000) s = s.slice(0, 2000);
  return s;
}

/** Korte knoptekst (ticket / meer info). */
function normalizeOptionalShortLabel(value, maxLen = 255) {
  if (value === undefined) return undefined;
  if (value === null) return null;
  let s = String(value).trim();
  if (!s) return null;
  if (s.length > maxLen) s = s.slice(0, maxLen);
  return s;
}

/** MySQL TEXT ≈ 64KB; te lange image_url (vaak base64) geeft ER_DATA_TOO_LONG → 500 bij opslaan. */
function sanitizeEventImageUrlForDb(url) {
  if (url == null || url === '') return null;
  const s = String(url).trim();
  if (s.length === 0) return null;
  const bytes = Buffer.byteLength(s, 'utf8');
  if (bytes > 65000) {
    console.warn('[events] image_url te groot voor TEXT-kolom (bytes=' + bytes + '), wordt genegeerd');
    return null;
  }
  return s;
}

function isMysqlMissingColumnError(err) {
  if (!err) return false;
  if (err.code === 'ER_BAD_FIELD_ERROR' || err.errno === 1054) return true;
  const m = err.message || err.sqlMessage || '';
  return typeof m === 'string' && m.includes('Unknown column');
}

function isMysqlMissingTableError(err) {
  if (!err) return false;
  if (err.code === 'ER_NO_SUCH_TABLE' || err.errno === 1146) return true;
  const m = String(err.message || err.sqlMessage || '').toLowerCase();
  return m.includes("doesn't exist") && m.includes('table');
}

function isMysqlDataTooLongError(err) {
  if (!err) return false;
  if (err.code === 'ER_DATA_TOO_LONG' || err.errno === 1406) return true;
  const m = err.message || err.sqlMessage || '';
  return typeof m === 'string' && (m.includes('Data too long') || m.includes('too long for column'));
}

function isMysqlForeignKeyError(err) {
  if (!err) return false;
  if (err.code === 'ER_ROW_IS_REFERENCED_2' || err.errno === 1451) return true;
  if (err.code === '23503') return true;
  const m = String(err.message || err.sqlMessage || '').toLowerCase();
  return m.includes('foreign key') || m.includes('a foreign key constraint fails');
}

async function deleteOrganizationAndRelated(orgId) {
  const orgCheck = await executeQuery('SELECT id, name FROM organizations WHERE id = ? LIMIT 1', [orgId]);
  if (!orgCheck.rows?.length) return { ok: false, status: 404, error: 'Organization not found' };

  const userRows = await executeQuery('SELECT id FROM users WHERE organization_id = ?', [orgId]);
  const userIds = (userRows.rows || []).map((r) => r.id).filter((id) => id != null);

  for (const uid of userIds) {
    try {
      await executeQuery('DELETE FROM org_password_resets WHERE user_id = ?', [uid]);
    } catch (e) {
      if (!isMysqlMissingTableError(e)) throw e;
    }
  }

  const safeDelete = async (sql, params) => {
    try {
      await executeQuery(sql, params);
    } catch (e) {
      if (!isMysqlMissingTableError(e)) throw e;
    }
  };

  await safeDelete('DELETE FROM push_notification_mutes WHERE organization_id = ?', [orgId]);
  await executeQuery('DELETE FROM follows WHERE organization_id = ?', [orgId]);
  try {
    await executeQuery(
      'DELETE news_user_opens FROM news_user_opens INNER JOIN news ON news.id = news_user_opens.news_id WHERE news.organization_id = ?',
      [orgId]
    );
  } catch (e) {
    console.warn('[org-delete] news_user_opens:', e.message);
  }
  try {
    const doomedNews = await executeQuery('SELECT id FROM news WHERE organization_id = ?', [orgId]);
    for (const row of doomedNews.rows || []) await websiteSync.recordDeletion('news', row.id);
    const doomedEvents = await executeQuery('SELECT id FROM events WHERE organization_id = ?', [orgId]);
    for (const row of doomedEvents.rows || []) await websiteSync.recordDeletion('event', row.id);
  } catch (e) {
    console.warn('[org-delete] website deletions:', e.message);
  }
  await executeQuery('DELETE FROM news WHERE organization_id = ?', [orgId]);
  await executeQuery('DELETE FROM events WHERE organization_id = ?', [orgId]);
  if (userIds.length) {
    await executeQuery('DELETE FROM users WHERE organization_id = ?', [orgId]);
  }

  const result = await executeQuery('DELETE FROM organizations WHERE id = ?', [orgId]);
  if (!result.rowCount) return { ok: false, status: 404, error: 'Organization not found' };
  await websiteSync.recordDeletion('organization', orgId);

  return { ok: true, name: orgCheck.rows[0].name };
}

/**
 * Extra WHERE voor publieke event-routes. Leeg bewust: goedkeuring van organisaties geldt voor
 * de organisatielijst in de app, niet voor agenda-items — anders verdwijnen alle events van een
 * nog-niet-goedgekeurde org (bv. "The Sound") terwijl ze wél in het org-dashboard staan.
 */
function sqlPublicEventVisibility(_eAlias = 'e', _oAlias = 'o') {
  return '';
}

/**
 * Komende / nog lopende evenementen (serverdatum).
 * Niet: COALESCE(eind, start) — als eind vóór start staat of fout in het verleden zit,
 * verdween het hele item uit de app terwijl het wél in het org-dashboard stond.
 * GREATEST(start, COALESCE(eind, start)) gebruikt effectief het laatst relevante moment.
 */
function sqlEventUpcomingCutoff(eAlias = 'e') {
  return ` AND GREATEST(${eAlias}.event_date, COALESCE(${eAlias}.event_end_date, ${eAlias}.event_date)) >= CURDATE()`;
}

/** Lijst-response klein houden: base64 in logo/image maakt JSON megabytes → app timeout (30s). Detailroute levert volledige velden. */
function stripHeavyMediaFromEventRow(row) {
  if (!row || typeof row !== 'object') return row;
  const out = { ...row };
  if (typeof out.organization_logo === 'string') {
    if (out.organization_logo.startsWith('data:image/') || out.organization_logo.length > 2048) {
      out.organization_logo = null;
    }
  }
  if (typeof out.image_url === 'string' && out.image_url.startsWith('data:image/')) {
    out.image_url = null;
  }
  if (typeof out.description === 'string' && out.description.length > 6000) {
    out.description = `${out.description.slice(0, 6000)}…`;
  }
  return out;
}

/** Zorg dat de app altijd `event_end_date` krijgt (proxy/legacy-sleutels). */
function normalizePublicEventRow(row) {
  if (!row || typeof row !== 'object') return row;
  const e = stripHeavyMediaFromEventRow(row);
  const end =
    e.event_end_date ??
    e.end_date ??
    e.EVENT_END_DATE ??
    e.eventEndDate;
  if (end != null && String(end).trim() !== '') {
    e.event_end_date = String(end).trim();
  }
  return e;
}

// Test route
app.get('/', async (req, res) => {
  try {
    await executeQuery('SELECT 1');
    const dbHost = process.env.DATABASE_URL?.includes('supabase.co') ? 'Supabase' : 
                   process.env.DATABASE_URL?.includes('neon.tech') ? 'Neon' : 'PostgreSQL';
  res.json({ 
    message: 'Holwert Backend is running!',
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development',
      database: `Connected to ${dbHost}`
    });
  } catch (error) {
    res.json({ 
      message: 'Holwert Backend is running!',
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || 'development',
      database: 'Database connection failed',
      error: error.message
    });
  }
});

// Setup admin user - SECURITY: Use environment variables only!
app.get('/api/setup-admin', async (req, res) => {
  try {
    // SECURITY: Get credentials from environment variables only
    const email = process.env.ADMIN_EMAIL;
    const password = process.env.ADMIN_PASSWORD;
    
    if (!email || !password) {
      return res.status(400).json({ 
        success: false,
        error: 'Admin credentials not configured',
        message: 'Set ADMIN_EMAIL and ADMIN_PASSWORD environment variables'
      });
    }
    
    const hashedPassword = await bcrypt.hash(password, 10);
    
    // Check if admin already exists
    const existingUser = await executeQuery(
      'SELECT id, email, first_name, last_name FROM users WHERE email = ?',
      [email]
    );
    
    let userId;
    
    if (existingUser.rows.length > 0) {
      // Update existing admin
      await executeQuery(
        'UPDATE users SET password_hash = ?, role = ?, is_active = true WHERE email = ?',
        [hashedPassword, 'admin', email]
      );
      
      userId = existingUser.rows[0].id;
      const user = existingUser.rows[0];
      
      // Generate NEW token with admin role
      const newToken = jwt.sign(
        { 
          userId: user.id, 
          email: user.email, 
          role: 'admin' 
        },
        JWT_SECRET,
        { expiresIn: '30d' }
      );
      
      res.json({ 
        success: true,
        message: 'Admin user updated',
        email: email,
        token: newToken,
        instruction: 'Copy this token and run: localStorage.setItem("authToken", "' + newToken + '") then refresh the page'
      });
    } else {
      // Create new admin
      const result = await executeInsert(
        `INSERT INTO users (email, password_hash, first_name, last_name, role, is_active)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [email, hashedPassword, 'Admin', 'Holwert', 'admin', true]
      );
      
      // Fetch the created user
      const userResult = await executeQuery(
        'SELECT id, email, first_name, last_name FROM users WHERE id = ?',
        [result.insertId]
      );
      const user = userResult.rows[0];
      
      // Generate token
      const newToken = jwt.sign(
        { 
          userId: user.id, 
          email: user.email, 
          role: 'admin' 
        },
        JWT_SECRET,
        { expiresIn: '30d' }
      );
      
      res.json({ 
        success: true,
        message: 'Admin user created',
        email: email,
        token: newToken,
        instruction: 'Copy this token and run: localStorage.setItem("authToken", "' + newToken + '") then refresh the page'
      });
    }
  } catch (error) {
    console.error('Setup admin error:', error);
    res.status(500).json({ 
      success: false,
      error: 'Failed to setup admin user',
      message: error.message 
    });
  }
});

// Health check
app.get('/api/debug/columns', async (req, res) => {
  const log = [];
  try {
    // Skip migrations, test directly
    log.push('Testing basic query...');
    try {
      const basic = await executeQuery('SELECT id, email, first_name, last_name FROM users LIMIT 1');
      log.push('Basic query OK: ' + JSON.stringify(basic.rows?.[0] ?? null));
    } catch (e) { log.push('Basic query FAIL: ' + e.message); }

    log.push('Testing information_schema...');
    try {
      const cols = await executeQuery(
        "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'"
      );
      const colNames = (cols.rows || []).map(c => c.COLUMN_NAME || c.column_name);
      log.push('Columns: ' + colNames.join(', '));

      if (!colNames.includes('profile_image_url')) {
        log.push('Attempting ALTER TABLE...');
        try {
          await executeQuery('ALTER TABLE users ADD COLUMN profile_image_url TEXT NULL');
          log.push('ALTER TABLE profile_image_url: OK');
        } catch (ae) {
          log.push('ALTER TABLE profile_image_url FAIL: ' + ae.message);
        }
      }

      if (!colNames.includes('profile_number')) {
        log.push('Attempting ALTER TABLE profile_number...');
        try {
          await executeQuery("ALTER TABLE users ADD COLUMN profile_number VARCHAR(10) NULL");
          log.push('ALTER TABLE profile_number: OK');
        } catch (ae) {
          log.push('ALTER TABLE profile_number FAIL: ' + ae.message);
        }
      }

    } catch (e) { log.push('information_schema FAIL: ' + e.message); }

    res.json({ log });
  } catch (e) {
    log.push('Fatal: ' + e.message);
    res.json({ error: e.message, log });
  }
});

app.get('/api/health', async (req, res) => {
  try {
    // Test database connection
    await executeQuery('SELECT 1');
    const dbHost = process.env.DB_HOST || process.env.MYSQL_HOST || 'localhost';
    const dbName = process.env.DB_NAME || process.env.MYSQL_DATABASE || 'holwert';
    
    res.json({ 
      status: 'OK', 
      apiVersion: 'holwert-frl-sync-1',
      timezone: 'Europe/Amsterdam',
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || 'development',
      database: `Connected to MySQL (${dbHost}/${dbName})`
    });
  } catch (error) {
    const dbHost = process.env.DB_HOST || process.env.MYSQL_HOST || 'localhost (NOT SET!)';
    const dbUser = process.env.DB_USER || process.env.MYSQL_USER || 'NOT SET';
    const dbName = process.env.DB_NAME || process.env.MYSQL_DATABASE || 'NOT SET';
    
    res.status(500).json({
      status: 'ERROR',
      timestamp: new Date().toISOString(),
      environment: process.env.NODE_ENV || 'development',
      database: 'Connection failed',
      error: error.message,
      config: {
        host: dbHost,
        user: dbUser,
        database: dbName,
        hasPassword: !!(process.env.DB_PASSWORD || process.env.MYSQL_PASSWORD)
      },
      hint: 'Check Vercel environment variables: DB_HOST, DB_USER, DB_PASSWORD, DB_NAME'
    });
  }
});

// Simple test endpoint
app.get('/api/test', (req, res) => {
    res.json({
    success: true,
    message: 'Test endpoint working - FIXED VERSION',
      timestamp: new Date().toISOString()
    });
});

// ===== WEATHER PROXY (OpenWeather achter backend; API-key niet in app) =====
const HOLWERT_LAT = 53.368;
const HOLWERT_LON = 5.968;
const WEATHER_CACHE_TTL = 10 * 60 * 1000; // 10 min
let weatherCache = { current: null, forecast: null, expires: 0 };

app.get('/api/weather/current', async (req, res) => {
  try {
    const apiKey = process.env.OPENWEATHER_API_KEY;
    if (!apiKey) {
      return res.status(503).json({ error: 'Weer niet beschikbaar', message: 'OpenWeather API key niet geconfigureerd' });
    }
    const cacheKey = 'weather:current';
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    const url = `https://api.openweathermap.org/data/2.5/weather?lat=${HOLWERT_LAT}&lon=${HOLWERT_LON}&units=metric&lang=nl&appid=${apiKey}`;
    const response = await axios.get(url, { timeout: 10000 });
    const d = response.data;
    const data = {
      temperature: d.main?.temp ?? 0,
      feels_like: d.main?.feels_like ?? d.main?.temp ?? 0,
      description: d.weather?.[0]?.description ?? 'Onbekend',
      icon: d.weather?.[0]?.icon ?? '01d',
      humidity: d.main?.humidity ?? 0,
      wind_speed: ((d.wind?.speed ?? 0) * 3.6),
      sunrise: d.sys?.sunrise ?? null,
      sunset: d.sys?.sunset ?? null,
    };
    setCache(cacheKey, data, WEATHER_CACHE_TTL);
    res.json(data);
  } catch (error) {
    const msg = error.response?.data?.message || error.message || 'Weer kon niet worden geladen';
    const status = error.response?.status === 401 ? 502 : 502;
    res.status(status).json({ error: 'Weer niet beschikbaar', message: msg });
  }
});

app.get('/api/weather/forecast', async (req, res) => {
  try {
    const apiKey = process.env.OPENWEATHER_API_KEY;
    if (!apiKey) {
      return res.status(503).json({ error: 'Weer niet beschikbaar', message: 'OpenWeather API key niet geconfigureerd' });
    }
    const cacheKey = 'weather:forecast';
    const cached = getCached(cacheKey);
    if (cached) return res.json(cached);

    const [currentRes, forecastRes] = await Promise.all([
      axios.get(`https://api.openweathermap.org/data/2.5/weather?lat=${HOLWERT_LAT}&lon=${HOLWERT_LON}&units=metric&lang=nl&appid=${apiKey}`, { timeout: 10000 }),
      axios.get(`https://api.openweathermap.org/data/2.5/forecast?lat=${HOLWERT_LAT}&lon=${HOLWERT_LON}&units=metric&lang=nl&appid=${apiKey}`, { timeout: 10000 }),
    ]);
    const currentData = currentRes.data;
    const forecastData = forecastRes.data;

    const current = {
      temperature: currentData.main?.temp ?? 0,
      feels_like: currentData.main?.feels_like ?? currentData.main?.temp ?? 0,
      description: currentData.weather?.[0]?.description ?? 'Onbekend',
      icon: currentData.weather?.[0]?.icon ?? '01d',
      humidity: currentData.main?.humidity ?? 0,
      wind_speed: ((currentData.wind?.speed ?? 0) * 3.6),
      sunrise: currentData.sys?.sunrise ?? null,
      sunset: currentData.sys?.sunset ?? null,
    };

    const list = forecastData.list || [];
    const hourly = list.slice(0, 8).map((h) => ({
      dt: h.dt,
      temperature: h.main?.temp ?? 0,
      icon: h.weather?.[0]?.icon ?? '01d',
      description: h.weather?.[0]?.description ?? '',
      pop: h.pop != null ? Math.round(h.pop * 100) : null,
      wind_speed: ((h.wind?.speed ?? 0) * 3.6),
      wind_gust: h.wind?.gust != null ? h.wind.gust * 3.6 : null,
    }));

    const dailyMap = new Map();
    list.forEach((item) => {
      const dateKey = new Date(item.dt * 1000).toISOString().split('T')[0];
      if (!dailyMap.has(dateKey)) dailyMap.set(dateKey, []);
      dailyMap.get(dateKey).push(item);
    });
    const daily = Array.from(dailyMap.entries()).slice(0, 7).map(([dateKey, items]) => {
      const temps = items.map((i) => i.main?.temp ?? 0);
      const pops = items.map((i) => i.pop != null ? i.pop * 100 : 0);
      const avgPop = pops.length ? Math.round(pops.reduce((a, b) => a + b, 0) / pops.length) : null;
      const iconCounts = new Map();
      items.forEach((i) => {
        const icon = i.weather?.[0]?.icon ?? '01d';
        iconCounts.set(icon, (iconCounts.get(icon) || 0) + 1);
      });
      const mostCommon = Array.from(iconCounts.entries()).sort((a, b) => b[1] - a[1])[0]?.[0] ?? '01d';
      const mid = items[Math.floor(items.length / 2)];
      return {
        dt: new Date(dateKey).getTime() / 1000,
        temp_min: Math.min(...temps),
        temp_max: Math.max(...temps),
        icon: mostCommon,
        description: mid?.weather?.[0]?.description ?? '',
        pop: avgPop,
      };
    });

    const data = { current, hourly, daily, sunrise: current.sunrise, sunset: current.sunset };
    setCache(cacheKey, data, WEATHER_CACHE_TTL);
    res.json(data);
  } catch (error) {
    const msg = error.response?.data?.message || error.message || 'Weer kon niet worden geladen';
    res.status(502).json({ error: 'Weer niet beschikbaar', message: msg });
  }
});

// Middleware to verify JWT token
const authenticateToken = (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(401).json({
      error: 'Access denied',
      message: 'No token provided'
    });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({
        error: 'Invalid token',
        message: 'Token is invalid or expired'
      });
    }
    req.user = user;
    if ((req.appVersion || req.appPlatform) && user?.userId) {
      recordUserAppClientIfNeeded(user.userId, req.appVersion, req.appPlatform).catch(() => {});
    }
    next();
  });
};

// Admin-rollen (JWT kan ontbreken of afwijken van DB na handmatige fixes)
const ELEVATED_ADMIN_ROLES = new Set(['admin', 'superadmin', 'editor']);
const SUPERADMIN_ROLES = new Set(['superadmin']);
/** Dorpsomroeper: hoofdbeheerder (admin) + superadmin, niet editor. */
const DORPSOMROEPER_ADMIN_ROLES = new Set(['admin', 'superadmin']);

function normalizeAdminRole(roleRaw) {
  if (roleRaw == null) return '';
  const s = String(roleRaw).trim().toLowerCase();
  if (!s || s === 'null' || s === 'undefined') return '';
  return s;
}

/** Async: valideert JWT-rol, zo niet aanwezig of geweigerd dan rol uit database (zelfde userId). */
const requireAdmin = async (req, res, next) => {
  try {
    const jwtRole = normalizeAdminRole(req.user && req.user.role);
    if (jwtRole && ELEVATED_ADMIN_ROLES.has(jwtRole)) {
      return next();
    }
    const userId = req.user && req.user.userId;
    if (userId == null) {
      return res.status(403).json({
        error: 'Admin privileges required',
        message: 'Token mist gebruikers-id. Log opnieuw in.'
      });
    }
    const r = await executeQuery('SELECT role FROM users WHERE id = ?', [userId]);
    const dbRole = normalizeAdminRole(r.rows?.[0]?.role);
    if (dbRole && ELEVATED_ADMIN_ROLES.has(dbRole)) {
      return next();
    }
    return res.status(403).json({
      error: 'Admin privileges required',
      message:
        'Geen beheerdersrechten (admin, superadmin of editor). Controleer in de database het veld `role` voor jouw account, of log uit en opnieuw in.',
      jwtRole: req.user && req.user.role != null ? req.user.role : null,
      dbRole: r.rows?.[0]?.role != null ? r.rows[0].role : null
    });
  } catch (err) {
    console.error('requireAdmin:', err);
    return res.status(500).json({ error: 'Auth check failed', message: err.message });
  }
};

/** Alleen superadmin — o.a. globale app-banner. */
const requireSuperAdmin = async (req, res, next) => {
  try {
    const jwtRole = normalizeAdminRole(req.user && req.user.role);
    if (jwtRole && SUPERADMIN_ROLES.has(jwtRole)) {
      return next();
    }
    const userId = req.user && req.user.userId;
    if (userId == null) {
      return res.status(403).json({
        error: 'Superadmin privileges required',
        message: 'Token mist gebruikers-id. Log opnieuw in.',
      });
    }
    const r = await executeQuery('SELECT role FROM users WHERE id = ?', [userId]);
    const dbRole = normalizeAdminRole(r.rows?.[0]?.role);
    if (dbRole && SUPERADMIN_ROLES.has(dbRole)) {
      return next();
    }
    return res.status(403).json({
      error: 'Superadmin privileges required',
      message: 'Alleen een superadmin kan deze actie uitvoeren.',
      jwtRole: req.user && req.user.role != null ? req.user.role : null,
      dbRole: r.rows?.[0]?.role != null ? r.rows[0].role : null,
    });
  } catch (err) {
    console.error('requireSuperAdmin:', err);
    return res.status(500).json({ error: 'Auth check failed', message: err.message });
  }
};

/** Dorpsomroeper — admin of superadmin (niet editor). */
const requireDorpsomroeperAdmin = async (req, res, next) => {
  try {
    const jwtRole = normalizeAdminRole(req.user && req.user.role);
    if (jwtRole && DORPSOMROEPER_ADMIN_ROLES.has(jwtRole)) {
      return next();
    }
    const userId = req.user && req.user.userId;
    if (userId == null) {
      return res.status(403).json({
        error: 'Dorpsomroeper privileges required',
        message: 'Token mist gebruikers-id. Log opnieuw in.',
      });
    }
    const r = await executeQuery('SELECT role FROM users WHERE id = ?', [userId]);
    const dbRole = normalizeAdminRole(r.rows?.[0]?.role);
    if (dbRole && DORPSOMROEPER_ADMIN_ROLES.has(dbRole)) {
      return next();
    }
    return res.status(403).json({
      error: 'Dorpsomroeper privileges required',
      message: 'Alleen admin of superadmin kan de Dorpsomroeper beheren.',
      jwtRole: req.user && req.user.role != null ? req.user.role : null,
      dbRole: r.rows?.[0]?.role != null ? r.rows[0].role : null,
    });
  } catch (err) {
    console.error('requireDorpsomroeperAdmin:', err);
    return res.status(500).json({ error: 'Auth check failed', message: err.message });
  }
};

// Organisatie-portal: JWT moet organizationId hebben. Zonder org-koppeling: beheerders naar /admin sturen.
// Met organizationId: altijd toestaan (ook editor) – veel org-accounts hebben rol "editor".
const requireOrgPortal = (req, res, next) => {
  const orgId = req.user && (req.user.organizationId ?? req.user.organization_id);
  const jwtRole = normalizeAdminRole(req.user && req.user.role);

  if (!orgId) {
    if (jwtRole && ELEVATED_ADMIN_ROLES.has(jwtRole)) {
      return res.status(403).json({
        error: 'Verkeerd portaal',
        message:
          'Log in op het beheerderspaneel (/admin). Dit portaal is alleen voor accounts die aan één organisatie zijn gekoppeld.',
      });
    }
    return res.status(403).json({
      error: 'Geen organisatie gekoppeld aan dit account. Neem contact op met de beheerder.',
    });
  }

  req.organizationId = parseInt(orgId, 10);
  if (isNaN(req.organizationId)) return res.status(403).json({ error: 'Ongeldige organisatie' });
  next();
};

/**
 * CDN-uploadmap: dashboard-gebruiker (JWT.organizationId) → altijd die org, `organizationId` uit body wordt genegeerd.
 * Admin zonder org in JWT mag body.organizationId meegeven; anders 00.
 */
function resolveUploadOrganizationIdForRequest(req, clientOrganizationId) {
  const jwtRaw = req.user && (req.user.organizationId ?? req.user.organization_id);
  if (jwtRaw != null && jwtRaw !== '') {
    const n = parseInt(jwtRaw, 10);
    if (!Number.isNaN(n) && n > 0) return n;
  }
  if (clientOrganizationId != null && clientOrganizationId !== '') {
    const c = parseInt(clientOrganizationId, 10);
    if (!Number.isNaN(c) && c > 0) return c;
  }
  return null;
}

const ALLOWED_UPLOAD_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);

function normalizeImageMime(mime) {
  const raw = String(mime || '').toLowerCase().trim();
  if (raw === 'image/jpg') return 'image/jpeg';
  return raw;
}

function extFromImageMime(mime) {
  if (mime === 'image/webp') return 'webp';
  if (mime === 'image/png') return 'png';
  if (mime === 'image/gif') return 'gif';
  return 'jpg';
}

function parseImageDataUrl(imageData) {
  const raw = String(imageData || '');
  const m = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/i);
  const mime = normalizeImageMime(m ? m[1] : 'image/jpeg');
  if (!ALLOWED_UPLOAD_IMAGE_MIMES.has(mime)) return null;
  return { mime, base64Data: m ? m[2] : raw.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, '') };
}

function filenameWithImageMimeExt(filename, mime) {
  const ext = extFromImageMime(mime);
  const name = String(filename || `image-${Date.now()}`).trim() || `image-${Date.now()}`;
  if (/\.(jpe?g|png|gif|webp)$/i.test(name)) {
    return name.replace(/\.(jpe?g|png|gif|webp)$/i, `.${ext}`);
  }
  return `${name}.${ext}`;
}

async function migrateOneEmbeddedOrgLogo(org) {
  const parsed = parseImageDataUrl(org.logo_url);
  if (!parsed) throw new Error('Ongeldige afbeeldingsdata');
  const buffer = Buffer.from(parsed.base64Data, 'base64');
  if (!buffer.length || buffer.length > 12 * 1024 * 1024) {
    throw new Error('Logo leeg of te groot');
  }
  const filename = `org-logo-${org.id}-${Date.now()}.${extFromImageMime(parsed.mime)}`;
  const imageUrl = await uploadImageBufferToSharedHosting(
    buffer,
    filename,
    parsed.mime,
    folderSegmentForOrgUpload(org.id),
  );
  await executeQuery(
    'UPDATE organizations SET logo_url = ?, updated_at = NOW() WHERE id = ?',
    [imageUrl, org.id],
  );
  return imageUrl;
}

async function migrateEmbeddedOrganizationLogos(limit = 6) {
  const cap = Math.min(Math.max(parseInt(limit, 10) || 6, 1), 12);
  const result = await executeQuery(
    `SELECT id, name, logo_url FROM organizations
     WHERE logo_url LIKE 'data:image%'
     ORDER BY id ASC
     LIMIT ?`,
    [cap],
  );
  const rows = result.rows || [];
  const converted = [];
  const failed = [];
  for (const org of rows) {
    try {
      const imageUrl = await migrateOneEmbeddedOrgLogo(org);
      converted.push({ id: org.id, name: org.name, imageUrl });
    } catch (err) {
      console.error('[migrate-logos]', org.id, err);
      failed.push({ id: org.id, name: org.name, error: err.message || String(err) });
    }
  }
  const remainResult = await executeQuery(
    `SELECT COUNT(*) AS total FROM organizations WHERE logo_url LIKE 'data:image%'`,
  );
  const remaining = parseInt(remainResult.rows?.[0]?.total || 0, 10);
  if (converted.length) {
    invalidateCache('/api/organizations');
    invalidateCache('/api/admin/organizations');
  }
  return { converted, failed, remaining };
}

// Publieke logo-upload voor organisatie-aanmelding (geen account); bestanden in map 00 tot org bestaat.
app.post(
  '/api/organizations/register-logo',
  orgRegisterLogoRateLimiter,
  (req, res, next) => {
    upload.single('image')(req, res, (err) => {
      if (err) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          return res.status(400).json({ error: 'Bestand te groot', message: 'Maximaal 10 MB.' });
        }
        return res.status(400).json({
          error: 'Ongeldig bestand',
          message: err.message || String(err),
        });
      }
      next();
    });
  },
  async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({
          error: 'Geen afbeelding',
          message: 'Stuur een bestand met veldnaam "image" (multipart/form-data).',
        });
      }
      const imageUrl = await uploadImageBufferToSharedHosting(
        req.file.buffer,
        req.file.originalname,
        req.file.mimetype,
        '00',
      );
      console.log('[POST /api/organizations/register-logo] OK:', imageUrl);
      res.json({
        success: true,
        url: imageUrl,
        imageUrl: imageUrl,
        message: 'Logo geüpload.',
      });
    } catch (error) {
      console.error('[POST /api/organizations/register-logo]', error);
      res.status(500).json({
        error: 'Upload mislukt',
        message: error.message,
      });
    }
  },
);

// ===== FIXED IMAGE UPLOAD TO EXTERNAL SERVER =====
app.post('/api/upload', authenticateToken, upload.single('image'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No image provided' });
    }

    console.log('Uploading to external server:', {
      filename: req.file.originalname,
      size: req.file.size,
      mimetype: req.file.mimetype,
    });

    const resolvedOrg = resolveUploadOrganizationIdForRequest(req, req.body && req.body.organizationId);
    const orgFolder = folderSegmentForOrgUpload(resolvedOrg);
    const imageUrl = await uploadImageBufferToSharedHosting(
      req.file.buffer,
      req.file.originalname,
      req.file.mimetype,
      orgFolder,
    );
    console.log('Image uploaded successfully:', imageUrl);
    res.json({
      message: 'Image uploaded successfully to external server',
      url: imageUrl,
      imageUrl: imageUrl,
      image_data: JSON.stringify({
        original: { url: imageUrl },
        full: { url: imageUrl },
        large: { url: imageUrl },
        medium_large: { url: imageUrl },
        medium: { url: imageUrl },
        thumbnail: { url: imageUrl },
      }),
      sizes: {
        original: { url: imageUrl },
        full: { url: imageUrl },
        large: { url: imageUrl },
        medium_large: { url: imageUrl },
        medium: { url: imageUrl },
        thumbnail: { url: imageUrl },
      },
    });
  } catch (error) {
    console.error('Image upload error:', error);
    res.status(500).json({
      error: 'Failed to upload image',
      message: error.message,
      details: error.response?.data || error.toString(),
    });
  }
});

// ===== FIXED IMAGE UPLOAD FOR EDITING (base64 fallback) =====
app.post('/api/upload/image', authenticateToken, async (req, res) => {
  try {
    const { imageData, filename, organizationId } = req.body;

    if (!imageData) {
      return res.status(400).json({
        error: 'No image data provided',
        message: 'Please provide imageData (base64 encoded image)'
      });
    }

    console.log('Uploading edit image to external server:', {
      filename: filename || 'unknown',
      dataLength: imageData.length,
      organizationId: organizationId ?? 'none'
    });

    const parsed = parseImageDataUrl(imageData);
    if (!parsed) {
      return res.status(400).json({ error: 'Ongeldige afbeeldingsdata' });
    }
    const { mime, base64Data } = parsed;
    if (base64Data.length > 14 * 1024 * 1024) {
      return res.status(400).json({ error: 'Afbeelding te groot', message: 'Maximaal ongeveer 10 MB na base64.' });
    }
    let buffer;
    try {
      buffer = Buffer.from(base64Data, 'base64');
    } catch (e) {
      return res.status(400).json({ error: 'Ongeldige afbeeldingsdata' });
    }
    if (!buffer.length || buffer.length > 12 * 1024 * 1024) {
      return res.status(400).json({ error: 'Afbeelding te groot of leeg' });
    }

    const uniqueFilename = filenameWithImageMimeExt(
      filename || `image-${Date.now()}-${Math.round(Math.random() * 1E9)}`,
      mime,
    );
    const resolvedOrg = resolveUploadOrganizationIdForRequest(req, organizationId);
    const orgFolder = folderSegmentForOrgUpload(resolvedOrg);
    const imageUrl = await uploadImageBufferToSharedHosting(
      buffer,
      uniqueFilename,
      mime,
      orgFolder,
    );

    res.json({
      message: 'Image uploaded successfully to external server (for editing)',
      imageUrl: imageUrl,
      filename: uniqueFilename,
      note: 'Uploaded to external server (server-side resize/compress applied when needed)',
    });

  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({
      error: 'Failed to process image',
      message: error.message,
      details: error.response?.data || error.toString()
    });
  }
});

// PDF / document upload (base64) — zelfde CDN-map als afbeeldingen
app.post('/api/upload/file', authenticateToken, async (req, res) => {
  try {
    const { fileData, filename, mimeType, organizationId } = req.body;
    if (!fileData || typeof fileData !== 'string') {
      return res.status(400).json({ error: 'No file data provided', message: 'Provide fileData (base64)' });
    }
    const mime = (mimeType || '').toLowerCase().trim();
    if (mime !== 'application/pdf') {
      return res.status(400).json({ error: 'Ongeldig bestandstype', message: 'Alleen PDF is toegestaan.' });
    }
    const base64Data = fileData.replace(/^data:application\/pdf;base64,/, '');
    if (base64Data.length > 20 * 1024 * 1024) {
      return res.status(400).json({ error: 'PDF te groot', message: 'Maximaal ongeveer 15 MB.' });
    }
    let buffer;
    try {
      buffer = Buffer.from(base64Data, 'base64');
    } catch (e) {
      return res.status(400).json({ error: 'Ongeldige bestandsdata' });
    }
    if (!buffer.length || buffer.length > 15 * 1024 * 1024) {
      return res.status(400).json({ error: 'PDF te groot of leeg' });
    }
    const safeName = (filename && String(filename).trim()) || `document-${Date.now()}.pdf`;
    const pdfName = safeName.toLowerCase().endsWith('.pdf') ? safeName : `${safeName}.pdf`;
    const resolvedOrg = resolveUploadOrganizationIdForRequest(req, organizationId);
    const orgFolder = folderSegmentForOrgUpload(resolvedOrg);
    const fileUrl = await uploadFileBufferToSharedHosting(buffer, pdfName, 'application/pdf', orgFolder);
    res.json({
      message: 'PDF uploaded successfully',
      fileUrl,
      filename: pdfName,
    });
  } catch (error) {
    console.error('PDF upload error:', error);
    res.status(500).json({ error: 'Failed to upload PDF', message: error.message });
  }
});

// Bootstrap: news (eerste pagina) + organizations in één request voor snelle app-opstart
app.get('/api/app/bootstrap', async (req, res) => {
  await publicFallback.sendPublicOrFallback(res, {
    key: 'bootstrap',
    kind: 'bootstrap',
    cacheControl: 'public, max-age=30',
    failBody: {
      news: [],
      newsPagination: { page: 1, limit: 10, total: 0, pages: 0 },
      organizations: [],
      organizationsPagination: { page: 1, limit: 100, total: 0, pages: 1 },
    },
    live: async () => {
      await ensureBookmarksTable();
      await ensureNewsColumns();
      flushDueScheduledNewsPushes().catch(() => {});
      let userId = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        try {
          const decoded = jwt.verify(authHeader.substring(7), JWT_SECRET);
          userId = decoded.userId;
        } catch (e) { /* ignore */ }
      }

      const newsParams = [];
      let newsQuery = `
      SELECT n.id, n.title, '' as content,
        LEFT(COALESCE(n.content, ''), 2000) as excerpt,
        n.image_url, n.youtube_url, n.source_name, n.source_url, n.pdf_url, n.reactions_open, n.created_at, n.updated_at,
        COALESCE(n.published_at, n.created_at) as published_at,
        n.organization_id, n.category, n.custom_category,
        o.name as organization_name, o.logo_url as organization_logo,
        o.brand_color as organization_brand_color
        ${userId ? ', CASE WHEN b.user_id IS NOT NULL THEN true ELSE false END as is_bookmarked' : ', false as is_bookmarked'}
      FROM news n
      LEFT JOIN organizations o ON n.organization_id = o.id
      ${userId ? 'LEFT JOIN bookmarks b ON b.news_id = n.id AND b.user_id = ?' : ''}
      WHERE ${sqlNewsPubliclyVisible('n')}
      ORDER BY COALESCE(n.published_at, n.created_at) DESC, n.id DESC LIMIT 10 OFFSET 0`;
      if (userId) newsParams.push(userId);

      const orgFields = `id, name, description, logo_url, brand_color, category, is_ondernemer,
      CASE WHEN logo_url IS NOT NULL AND logo_url <> '' THEN true ELSE false END as has_logo`;
      const orgQuery = `SELECT ${orgFields} FROM organizations WHERE is_approved = true ORDER BY name ASC LIMIT 100`;
      const countNewsQuery = `SELECT COUNT(*) as total FROM news n WHERE ${sqlNewsPubliclyVisible('n')}`;

      const [newsResult, orgResult, countResult] = await Promise.all([
        executeQuery(newsQuery, newsParams),
        executeQuery(orgQuery, []),
        executeQuery(countNewsQuery, [])
      ]);

      const newsRows = (newsResult.rows || []).map((article) =>
        sanitizeListNewsItem({
          ...article,
          excerpt: stripHtmlForPreview(article.excerpt, 120),
        }),
      );

      let orgRows = orgResult.rows || [];
      orgRows = orgRows.map((o) =>
        sanitizeListOrganization({
          ...o,
          description: typeof o.description === 'string' ? o.description.slice(0, 200) : o.description,
        }),
      );

      const totalNews = parseInt(countResult.rows?.[0]?.total || 0);
      return {
        news: newsRows,
        newsPagination: { page: 1, limit: 10, total: totalNews, pages: Math.ceil(totalNews / 10) },
        organizations: orgRows,
        organizationsPagination: { page: 1, limit: 100, total: orgRows.length, pages: 1 }
      };
    },
  });
});

// ── Lazy migratie voor extra news-kolommen ──────────────────────────────────
// Draait één keer per server-instantie. Vangt foutcode 1060 (kolom bestaat al)
// af zodat het veilig is om bij elke cold start opnieuw te draaien.
let _newsColsMigrated = false;
async function ensureNewsColumns() {
  if (_newsColsMigrated) return;
  const cols = [
    ['youtube_url', 'VARCHAR(500)'],
    ['source_name', 'VARCHAR(255)'],
    ['source_url',  'VARCHAR(500)'],
    ['pdf_url',     'VARCHAR(500)'],
    ['reactions_open', 'TINYINT(1) NOT NULL DEFAULT 0'],
    ['followers_notified_at', 'DATETIME NULL'],
    ['linked_event_id', 'INT NULL'],
    ['gallery_json', 'TEXT NULL'],
    ['show_on_website', 'TINYINT(1) NOT NULL DEFAULT 1'],
    ['open_count', 'INT NOT NULL DEFAULT 0'],
    ['user_open_count', 'INT NOT NULL DEFAULT 0'],
  ];
  let addedFollowersNotified = false;
  for (const [col, def] of cols) {
    try {
      await executeQuery(`ALTER TABLE news ADD COLUMN ${col} ${def}`);
      console.log(`[ensureNewsColumns] news.${col} toegevoegd`);
      if (col === 'followers_notified_at') addedFollowersNotified = true;
    } catch (e) {
      if (!String(e.message).includes('Duplicate column') && !String(e.message).includes('1060')) {
        console.warn(`[ensureNewsColumns] news.${col}:`, e.message);
      }
    }
  }
  // Voorkom dat een backfill-push alle oude gepubliceerde artikelen opnieuw notificeert.
  if (addedFollowersNotified) {
    try {
      await executeQuery(`
        UPDATE news
        SET followers_notified_at = COALESCE(published_at, created_at, NOW())
        WHERE (is_published = true OR is_published = 1)
          AND COALESCE(published_at, created_at) <= NOW()
          AND followers_notified_at IS NULL
      `);
      console.log('[ensureNewsColumns] followers_notified_at backfill voor bestaande publicaties');
    } catch (e) {
      console.warn('[ensureNewsColumns] followers_notified_at backfill:', e.message);
    }
  }
  _newsColsMigrated = true;
}

let _newsReactionsTableReady = false;
async function ensureNewsReactionsTable() {
  if (_newsReactionsTableReady) return;
  await executeQuery(`
    CREATE TABLE IF NOT EXISTS news_reactions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      news_id INT NOT NULL,
      organization_id INT NOT NULL,
      user_id INT NOT NULL,
      author_name VARCHAR(255) NOT NULL,
      author_email VARCHAR(255) NOT NULL,
      body TEXT NOT NULL,
      image_url VARCHAR(500) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_news_reactions_org (organization_id, created_at),
      INDEX idx_news_reactions_news (news_id)
    )
  `);
  _newsReactionsTableReady = true;
}

let _newsOpensReady = false;
const newsOpenRecent = new Map();

function readOptionalUserId(req) {
  const header = req.headers.authorization || req.headers.Authorization;
  if (!header || !String(header).startsWith('Bearer ')) return null;
  try {
    const decoded = jwt.verify(String(header).slice(7), JWT_SECRET);
    const id = parseInt(decoded.userId || decoded.id, 10);
    return Number.isFinite(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}

async function ensureNewsOpens() {
  if (_newsOpensReady) return;
  await ensureNewsColumns();
  await executeQuery(`
    CREATE TABLE IF NOT EXISTS news_user_opens (
      news_id INT NOT NULL,
      user_id INT NOT NULL,
      opened_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (news_id, user_id),
      INDEX idx_news_user_opens_news (news_id)
    )
  `);
  _newsOpensReady = true;
}

app.post('/api/news/:id/open', async (req, res) => {
  try {
    const newsId = parseInt(req.params.id, 10);
    if (!Number.isFinite(newsId) || newsId <= 0) {
      return res.status(400).json({ error: 'Ongeldig id' });
    }
    await ensureNewsOpens();
    const userId = readOptionalUserId(req);
    const key = `${newsId}:${userId || getClientIp(req)}`;
    const now = Date.now();
    if (now - (newsOpenRecent.get(key) || 0) < 8000) {
      return res.json({ counted: false });
    }
    newsOpenRecent.set(key, now);

    const updated = await executeQuery(
      `UPDATE news SET open_count = COALESCE(open_count, 0) + 1
       WHERE id = ? AND ${sqlNewsPubliclyVisible('')}`,
      [newsId]
    );
    if (!updated.rowCount) {
      newsOpenRecent.delete(key);
      return res.status(404).json({ error: 'Artikel niet gevonden' });
    }
    if (newsOpenRecent.size > 4000) {
      const cutoff = now - 60000;
      for (const [seenKey, seenAt] of newsOpenRecent) {
        if (seenAt < cutoff) newsOpenRecent.delete(seenKey);
      }
    }

    if (userId) {
      try {
        await executeQuery(
          'INSERT INTO news_user_opens (news_id, user_id) VALUES (?, ?)',
          [newsId, userId]
        );
        await executeQuery(
          'UPDATE news SET user_open_count = COALESCE(user_open_count, 0) + 1 WHERE id = ?',
          [newsId]
        );
      } catch (error) {
        const msg = String(error.message || '');
        if (!/duplicate/i.test(msg) && !msg.includes('1062')) {
          console.warn('[news open] unieke gebruiker niet geteld:', msg);
        }
      }
    }
    res.json({ counted: true });
  } catch (error) {
    console.error('POST /api/news/:id/open error:', error);
    res.status(500).json({ error: 'Open niet geteld' });
  }
});

let _orgColsMigrated = false;
async function ensureOrgColumns() {
  if (_orgColsMigrated) return;
  // Flag alleen na succesvolle ronde, zodat een mislukte ALTER later opnieuw wordt geprobeerd.
  const cols = [
    { name: 'show_email', sql: `ALTER TABLE organizations ADD COLUMN show_email BOOLEAN DEFAULT true` },
    { name: 'is_ondernemer', sql: `ALTER TABLE organizations ADD COLUMN is_ondernemer BOOLEAN DEFAULT false` },
    { name: 'rss_feed_url', sql: `ALTER TABLE organizations ADD COLUMN rss_feed_url VARCHAR(2000) NULL` },
    { name: 'rss_last_synced_at', sql: `ALTER TABLE organizations ADD COLUMN rss_last_synced_at DATETIME NULL` },
    { name: 'show_on_website', sql: `ALTER TABLE organizations ADD COLUMN show_on_website TINYINT(1) NOT NULL DEFAULT 1` },
  ];
  let allOk = true;
  for (const col of cols) {
    try {
      await executeQuery(col.sql);
      console.log(`[ensureOrgColumns] organizations.${col.name} toegevoegd`);
    } catch (e) {
      const msg = String(e.message || '');
      if (!msg.includes('Duplicate column') && !msg.includes('1060')) {
        console.warn(`[ensureOrgColumns] ${col.name}:`, e.message);
        allOk = false;
      }
    }
  }
  try {
    const sync = await executeQuery(
      `UPDATE organizations SET is_ondernemer = 1
       WHERE LOWER(TRIM(category)) IN ('ondernemer', 'horeca')
         AND (is_ondernemer IS NULL OR is_ondernemer = 0 OR is_ondernemer = false)`,
    );
    if (sync.rowCount > 0) {
      console.log(`[ensureOrgColumns] is_ondernemer gesynchroniseerd voor ${sync.rowCount} organisatie(s)`);
      invalidateCache('/api/organizations');
    }
  } catch (e) {
    console.warn('[ensureOrgColumns] sync is_ondernemer:', e.message);
  }
  if (allOk) _orgColsMigrated = true;
}

let _eventColsMigrated = false;
async function ensureEventColumns() {
  if (_eventColsMigrated) return;
  const cols = [
    `ALTER TABLE events ADD COLUMN pdf_url VARCHAR(500)`,
    `ALTER TABLE events ADD COLUMN ticket_url VARCHAR(500)`,
    `ALTER TABLE events ADD COLUMN ticket_label VARCHAR(255)`,
    `ALTER TABLE events ADD COLUMN more_info_url VARCHAR(2000)`,
    `ALTER TABLE events ADD COLUMN more_info_label VARCHAR(255)`,
    `ALTER TABLE events ADD COLUMN presale_price DECIMAL(10,2) NULL`,
  ];
  for (const sql of cols) {
    try {
      await executeQuery(sql);
      console.log('[ensureEventColumns]', sql.match(/ADD COLUMN (\w+)/)?.[1], 'toegevoegd');
    } catch (e) {
      if (!String(e.message).includes('Duplicate column') && !String(e.message).includes('1060')) {
        console.warn('[ensureEventColumns]', e.message);
      }
    }
  }
  // Geen MODIFY hier: ALTER TABLE op shared hosting kan requests laten hangen.
  // Verruimen via /api/migrate-columns indien nodig.
  _eventColsMigrated = true;
}
// ─────────────────────────────────────────────────────────────────────────────

// Get all published news (public, with optional bookmark status if authenticated)
app.get('/api/news', async (req, res) => {
  const { organization_id, category, search, minimal = false } = req.query;
  const limit = req.query.limit ?? 20;
  const page = req.query.page ?? 1;
  const limitValue = Math.min(parseInt(limit) || 20, 100);
  const pageValue = Math.max(parseInt(page) || 1, 1);
  const offset = (pageValue - 1) * limitValue;
  const minimalMode = minimal === 'true';
  const orgIds = parseIdList(organization_id);
  const updatedSince = parseUpdatedSince(req.query.updated_since || req.query.updated_after);
  const showOnWebsite = parseBoolFlag(req.query.show_on_website);

  const liveNews = async () => {
    await ensureNewsColumns();
    await websiteSync.ensureTables().catch((e) => console.warn('[websiteSync]', e.message));
    await ensureBookmarksTable();
    flushDueScheduledNewsPushes().catch(() => {});

    let userId = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.substring(7);
      try {
        const decoded = jwt.verify(token, JWT_SECRET);
        userId = decoded.userId;
      } catch (e) {
        console.log('Invalid token in /api/news, continuing without auth');
      }
    }

    const params = [];
    let query = `
      SELECT 
        n.id, 
        n.title, 
        ${minimalMode ? `'' as content` : `COALESCE(n.content, '') as content`},
        LEFT(COALESCE(n.content, ''), 2000) as excerpt,
        n.image_url, n.youtube_url, n.source_name, n.source_url, n.pdf_url, n.reactions_open,
        n.gallery_json, n.show_on_website,
        n.created_at, 
        n.updated_at, 
        COALESCE(n.published_at, n.created_at) as published_at,
        n.organization_id,
        n.category,
        n.custom_category,
        o.name as organization_name, 
        o.logo_url as organization_logo,
        o.brand_color as organization_brand_color
        ${userId ? ', CASE WHEN b.user_id IS NOT NULL THEN true ELSE false END as is_bookmarked' : ', false as is_bookmarked'}
      FROM news n
      LEFT JOIN organizations o ON n.organization_id = o.id
      ${userId ? `LEFT JOIN bookmarks b ON b.news_id = n.id AND b.user_id = ?` : ''}
      WHERE ${sqlNewsPubliclyVisible('n')}
    `;

    if (userId) params.push(userId);
    if (orgIds.length === 1) {
      query += ` AND n.organization_id = ?`;
      params.push(orgIds[0]);
    } else if (orgIds.length > 1) {
      query += ` AND n.organization_id IN (${orgIds.map(() => '?').join(',')})`;
      params.push(...orgIds);
    }
    if (category) {
      query += ` AND (n.category = ? OR n.custom_category = ?)`;
      params.push(category, category);
    }
    if (search) {
      const s = `%${String(search)}%`;
      query += ` AND (n.title LIKE ? OR n.excerpt LIKE ? OR n.content LIKE ? OR o.name LIKE ?)`;
      params.push(s, s, s, s);
    }
    if (updatedSince) {
      query += ` AND n.updated_at >= ?`;
      params.push(mysqlAmsterdam(updatedSince));
    }
    if (showOnWebsite === true) {
      query += ` AND (n.show_on_website = 1 OR n.show_on_website IS NULL)`;
    } else if (showOnWebsite === false) {
      query += ` AND n.show_on_website = 0`;
    }
    query += ` ORDER BY COALESCE(n.published_at, n.created_at) DESC, n.id DESC LIMIT ? OFFSET ?`;
    params.push(limitValue, offset);

    const countParams = [];
    let countQuery = `SELECT COUNT(*) as total FROM news n LEFT JOIN organizations o ON n.organization_id = o.id WHERE ${sqlNewsPubliclyVisible('n')}`;
    if (orgIds.length === 1) {
      countQuery += ` AND n.organization_id = ?`;
      countParams.push(orgIds[0]);
    } else if (orgIds.length > 1) {
      countQuery += ` AND n.organization_id IN (${orgIds.map(() => '?').join(',')})`;
      countParams.push(...orgIds);
    }
    if (category) {
      countQuery += ` AND (n.category = ? OR n.custom_category = ?)`;
      countParams.push(category, category);
    }
    if (search) {
      const s = `%${String(search)}%`;
      countQuery += ` AND (n.title LIKE ? OR n.excerpt LIKE ? OR n.content LIKE ? OR o.name LIKE ?)`;
      countParams.push(s, s, s, s);
    }
    if (updatedSince) {
      countQuery += ` AND n.updated_at >= ?`;
      countParams.push(mysqlAmsterdam(updatedSince));
    }
    if (showOnWebsite === true) {
      countQuery += ` AND (n.show_on_website = 1 OR n.show_on_website IS NULL)`;
    } else if (showOnWebsite === false) {
      countQuery += ` AND n.show_on_website = 0`;
    }

    const [result, countResult] = await Promise.all([
      executeQuery(query, params),
      executeQuery(countQuery, countParams)
    ]);
    const total = parseInt(countResult.rows?.[0]?.total || 0);

    const processedNews = (result.rows || []).map((article) => {
      const cleanExcerpt = minimalMode
        ? stripHtmlForPreview(article.excerpt, 120)
        : stripHtmlForPreview(article.excerpt, 0);
      const gallery = parseNewsGalleryFromRow(article.gallery_json);
      const item = withNewsWebsiteFields(sanitizeListNewsItem({
        ...article,
        excerpt: cleanExcerpt,
        gallery,
        gallery_json: undefined,
      }));
      if (!minimalMode) {
        item.image_variants = {
          original: item.image_url,
          full: item.image_url,
          large: item.image_url,
          medium: item.image_url,
          thumbnail: item.image_url
        };
      }
      return item;
    });

    return {
      news: processedNews,
      pagination: {
        page: pageValue,
        limit: limitValue,
        total: total,
        pages: Math.ceil(total / limitValue)
      }
    };
  };

  const isDefaultSnapshot =
    pageValue === 1 && !organization_id && !category && !search && !updatedSince && showOnWebsite == null;

  if (isDefaultSnapshot) {
    await publicFallback.sendPublicOrFallback(res, {
      key: minimalMode ? 'news-list-minimal' : 'news-list',
      kind: 'news-list',
      cacheControl: 'public, max-age=30',
      failBody: {
        news: [],
        pagination: { page: 1, limit: limitValue, total: 0, pages: 0 },
      },
      live: liveNews,
    });
    return;
  }

  try {
    const payload = await publicFallback.withTimeout(liveNews(), publicFallback.READ_TIMEOUT_MS);
    if (!publicFallback.isStructurallyValid(payload)) throw new Error('invalid_news_payload');
    res.set('Cache-Control', 'public, max-age=30');
    res.json(publicFallback.attachMeta(payload, { fallback: false }));
  } catch (error) {
    console.error('Get news error:', error);
    try {
      await publicFallback.recordFallbackHit({
        key: 'news-list-filtered',
        reason: 'live_unavailable_no_snapshot',
      });
    } catch {
      /* ignore */
    }
    res.status(503).json(
      publicFallback.attachMeta(
        {
          news: [],
          pagination: { page: pageValue, limit: limitValue, total: 0, pages: 0 },
        },
        { fallback: true, error: 'Service temporarily unavailable' }
      )
    );
  }
});

// Related news by organization (public)
app.get('/api/news/related', async (req, res) => {
  try {
    const { organization_id, exclude, limit = 5 } = req.query;
    if (!organization_id) {
      return res.status(400).json({ error: 'organization_id is required' });
    }
    const params = [organization_id];
    let query = `
      SELECT n.id, n.title, COALESCE(n.content, '') as content, n.image_url,
             n.created_at, 
             COALESCE(n.published_at, n.created_at) as published_at,
             u.first_name, u.last_name,
             o.name as organization_name, o.logo_url as organization_logo, o.brand_color as organization_brand_color
      FROM news n
      LEFT JOIN users u ON n.author_id = u.id
      LEFT JOIN organizations o ON n.organization_id = o.id
      WHERE ${sqlNewsPubliclyVisible('n')} AND n.organization_id = ?`;
    if (exclude) {
      params.push(parseInt(exclude));
      query += ` AND n.id <> ?`;
    }
    params.push(parseInt(limit));
    // Sorteer op published_at (publicatiedatum), fallback naar created_at; id voor stabiele paginering
    query += ` ORDER BY COALESCE(n.published_at, n.created_at) DESC, n.id DESC LIMIT ?`;

    const result = await executeQuery(query, params);

    const items = result.rows.map(article => ({
      ...article,
      image_url: article.image_url
    }));
    res.json({ news: items });
  } catch (error) {
    console.error('Get related news error:', error);
    res.status(500).json({ error: 'Failed to get related news', message: error.message });
  }
});

// ===== APP BOOKMARKS (server-side, per gebruiker) =====
async function ensureBookmarksTable() {
  try {
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS bookmarks (
        user_id INT NOT NULL,
        news_id INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, news_id),
        INDEX idx_bookmarks_user (user_id),
        INDEX idx_bookmarks_news (news_id)
      )
    `);
  } catch (e) {
    console.error('ensureBookmarksTable error:', e);
  }
}

// Alleen de expliciete proxy-weigering (niet elke fout waarin "bookmarks" voorkomt, bv. "table doesn't exist")
function isBookmarksTableDisallowed(error) {
  const msg = (error?.message || '') + (error?.response?.data?.message || '');
  return /disallowed table/i.test(msg);
}

function isProfileBlocksTableDisallowed(error) {
  const msg = (error?.message || '') + (error?.response?.data?.message || '');
  return /disallowed table/i.test(msg) && /organization_profile_blocks/i.test(msg);
}

function profileBlocksSetupErrorResponse(res) {
  return res.status(503).json({
    error: 'Profielblokken nog niet geconfigureerd',
    message: 'Voeg tabel organization_profile_blocks toe aan db-proxy.php op de hosting en upload het bestand opnieuw via FTP (zie docs/DB_PROXY_PUSH_MUTES.md).',
    blocks: [],
  });
}

/** Verwijder bookmarks naar niet-gepubliceerd of verwijderd nieuws. */
async function pruneStaleBookmarks(userId) {
  await executeQuery(`
    DELETE b FROM bookmarks b
    LEFT JOIN news n ON n.id = b.news_id AND ${sqlNewsPubliclyVisible('n')}
    WHERE b.user_id = ? AND n.id IS NULL
  `, [userId]);
}

// Fast bookmark count for profile stats
app.get('/api/app/bookmarks/count', authenticateToken, async (req, res) => {
  try {
    await ensureBookmarksTable();
    const userId = req.user.userId;
    await pruneStaleBookmarks(userId);
    const result = await executeQuery(`
      SELECT COUNT(*) as count
      FROM bookmarks b
      INNER JOIN news n ON n.id = b.news_id AND ${sqlNewsPubliclyVisible('n')}
      WHERE b.user_id = ?
    `, [userId]);
    res.json({ count: result.rows?.[0]?.count ?? 0 });
  } catch (error) {
    if (isBookmarksTableDisallowed(error)) {
      console.warn('Bookmarks: tabel niet toegestaan in proxy – voeg bookmarks toe aan whitelist (zie docs/DB_PROXY_PUSH_MUTES.md)');
    }
    res.json({ count: 0 });
  }
});

// List bookmarks for current user (optionally with joined news)
app.get('/api/app/bookmarks', authenticateToken, async (req, res) => {
  try {
    await ensureBookmarksTable();
    const userId = req.user.userId;
    const { with_news } = req.query;

    await pruneStaleBookmarks(userId);

    if (with_news === '1' || with_news === 'true') {
      const result = await executeQuery(`
        SELECT n.id, n.title, LEFT(COALESCE(n.content, ''), 500) as excerpt, n.image_url, n.created_at, b.created_at as bookmarked_at
        FROM bookmarks b
        INNER JOIN news n ON n.id = b.news_id AND ${sqlNewsPubliclyVisible('n')}
        WHERE b.user_id = ?
        ORDER BY b.created_at DESC
        LIMIT 100
      `, [userId]);
      const bookmarks = (result.rows || []).map((row) => ({
        ...row,
        excerpt: stripHtmlForPreview(row.excerpt, 120),
      }));
      return res.json({ bookmarks });
    } else {
      const result = await executeQuery(`
        SELECT news_id, created_at FROM bookmarks WHERE user_id = ? ORDER BY created_at DESC LIMIT 500
      `, [userId]);
      return res.json({ bookmarks: result.rows || [] });
    }
  } catch (error) {
    if (isBookmarksTableDisallowed(error)) {
      console.warn('Bookmarks: tabel niet toegestaan in proxy');
      return res.status(503).json({
        error: 'Bookmarks temporarily unavailable',
        message: 'Database-configuratie: voeg tabel "bookmarks" toe aan de proxy-whitelist. Zie docs/DB_PROXY_PUSH_MUTES.md'
      });
    }
    console.error('Get bookmarks error:', error);
    res.status(500).json({ error: 'Failed to get bookmarks', message: error.message });
  }
});

// Check if specific news is bookmarked
app.get('/api/app/bookmarks/:news_id', authenticateToken, async (req, res) => {
  try {
    await ensureBookmarksTable();
    const userId = req.user.userId;
    const newsId = parseInt(req.params.news_id);
    const result = await executeQuery(`SELECT 1 FROM bookmarks WHERE user_id = ? AND news_id = ?`, [userId, newsId]);
    res.json({ bookmarked: (result.rows && result.rows.length > 0) });
  } catch (error) {
    if (isBookmarksTableDisallowed(error)) {
      return res.json({ bookmarked: false });
    }
    console.error('Check bookmark error:', error);
    res.status(500).json({ error: 'Failed to check bookmark', message: error.message });
  }
});

// Add bookmark
app.post('/api/app/bookmarks', authenticateToken, async (req, res) => {
  try {
    await ensureBookmarksTable();
    const userId = req.user.userId;
    const { news_id } = req.body;
    if (!news_id) return res.status(400).json({ error: 'news_id is required' });
    await executeQuery(`
      INSERT INTO bookmarks (user_id, news_id) VALUES (?, ?)
      ON DUPLICATE KEY UPDATE user_id = user_id
    `, [userId, news_id]);
    res.status(201).json({ success: true });
  } catch (error) {
    if (isBookmarksTableDisallowed(error)) {
      console.warn('Bookmarks: tabel niet toegestaan in proxy – voeg bookmarks toe aan whitelist');
      return res.status(503).json({
        error: 'Bookmarks temporarily unavailable',
        message: 'Opslaan werkt nog niet: tabel "bookmarks" moet in de database-proxy whitelist. Zie docs/DB_PROXY_PUSH_MUTES.md'
      });
    }
    console.error('Add bookmark error:', error);
    res.status(500).json({ error: 'Failed to add bookmark', message: error.message });
  }
});

// Remove bookmark
app.delete('/api/app/bookmarks/:news_id', authenticateToken, async (req, res) => {
  try {
    await ensureBookmarksTable();
    const userId = req.user.userId;
    const newsId = parseInt(req.params.news_id);
    const result = await executeQuery(`DELETE FROM bookmarks WHERE user_id = ? AND news_id = ?`, [userId, newsId]);
    res.json({ success: true, removed: result.affectedRows > 0 });
  } catch (error) {
    if (isBookmarksTableDisallowed(error)) {
      console.warn('Bookmarks: tabel niet toegestaan in proxy');
      return res.status(503).json({
        error: 'Bookmarks temporarily unavailable',
        message: 'Database-configuratie: voeg tabel "bookmarks" toe aan de proxy-whitelist.'
      });
    }
    console.error('Remove bookmark error:', error);
    res.status(500).json({ error: 'Failed to remove bookmark', message: error.message });
  }
});

// ===== APP FOLLOWS (organizations) =====
async function ensureFollowsTable() {
  try {
    // Check of tabel bestaat via proxy (CREATE TABLE wordt geblokkeerd door proxy)
    try {
      await executeQueryViaProxy(`SELECT 1 FROM follows LIMIT 1`, [], 'execute');
      // Tabel bestaat al
      return;
    } catch (checkError) {
      // Tabel bestaat niet - probeer aan te maken via proxy
      // Maar CREATE TABLE wordt geblokkeerd, dus we kunnen alleen checken
      console.log('[ensureFollowsTable] Table check failed, but CREATE TABLE is blocked by proxy');
      // Tabel moet handmatig aangemaakt worden of via een andere methode
    }
  } catch (e) {
    console.error('[ensureFollowsTable] Error details:', {
      message: e.message,
      code: e.code,
      errno: e.errno,
      sqlState: e.sqlState,
      stack: e.stack
    });
    // Don't throw - table might already exist
  }
}

/** Alleen volgers met een bestaand gebruikersaccount (geen wees-records in follows). */
async function getOrganizationFollowersCount(orgId) {
  await ensureFollowsTable();
  const result = await executeQueryViaProxy(
    `SELECT COUNT(DISTINCT f.user_id) AS count
     FROM follows f
     INNER JOIN users u ON u.id = f.user_id
     WHERE f.organization_id = ?`,
    [orgId],
    'execute'
  );
  const raw = result.rows?.[0]?.count;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) ? n : 0;
}

let _orphanFollowsPruned = false;
async function pruneOrphanFollows() {
  if (_orphanFollowsPruned) return;
  try {
    await ensureFollowsTable();
    await executeQueryViaProxy(
      `DELETE f FROM follows f
       LEFT JOIN users u ON u.id = f.user_id
       WHERE u.id IS NULL`,
      [],
      'execute'
    );
    console.log('[pruneOrphanFollows] Wees-volgers opgeruimd');
  } catch (e) {
    console.warn('[pruneOrphanFollows]', e.message);
  }
  _orphanFollowsPruned = true;
}

// List following orgs
app.get('/api/app/following', authenticateToken, async (req, res) => {
  try {
    await ensureFollowsTable();
    const userId = req.user.userId;
    // Gebruik altijd proxy voor follow queries (Vercel serverless heeft geen directe MySQL)
    const result = await executeQueryViaProxy(
      `SELECT organization_id, created_at FROM follows WHERE user_id = ? ORDER BY created_at DESC`,
      [userId],
      'execute'
    );
    res.json({ following: result.rows });
  } catch (error) {
    console.error('Get following error:', error);
    res.status(500).json({ error: 'Failed to get following', message: error.message });
  }
});

// Check following for specific org
app.get('/api/app/following/:organization_id', authenticateToken, async (req, res) => {
  try {
    await ensureFollowsTable();
    const userId = req.user.userId;
    const orgId = parseInt(req.params.organization_id);
    // Gebruik altijd proxy voor follow queries (Vercel serverless heeft geen directe MySQL)
    const result = await executeQueryViaProxy(
      `SELECT 1 FROM follows WHERE user_id = ? AND organization_id = ?`,
      [userId, orgId],
      'execute'
    );
    res.json({ following: result.rows.length > 0 });
  } catch (error) {
    console.error('Check following error:', error);
    res.status(500).json({ error: 'Failed to check following', message: error.message });
  }
});

// Follow org
app.post('/api/app/follow', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { organization_id } = req.body;
    if (!organization_id) return res.status(400).json({ error: 'organization_id is required' });
    
    console.log(`[Follow] User ${userId} following org ${organization_id}`);
    
    // Eerst checken of tabel bestaat
    try {
      await executeQueryViaProxy(`SELECT 1 FROM follows LIMIT 1`, [], 'execute');
    } catch (tableError) {
      console.error('[Follow] Table check failed:', tableError.message);
      // Tabel bestaat mogelijk niet, maar we proberen toch de insert
    }
    
    // Gebruik altijd proxy voor follow queries (Vercel serverless heeft geen directe MySQL)
    // ON DUPLICATE KEY UPDATE zorgt ervoor dat dubbele entries worden geupdate in plaats van error
    const result = await executeQueryViaProxy(
      `INSERT INTO follows (user_id, organization_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE user_id = user_id`,
      [userId, organization_id],
      'insert'
    );
    console.log(`[Follow] Success - affectedRows: ${result.rowCount}, insertId: ${result.insertId}`);
    res.status(201).json({ success: true });
  } catch (error) {
    console.error('[Follow] Error details:', {
      message: error.message,
      stack: error.stack,
      code: error.code,
      errno: error.errno,
      sqlState: error.sqlState,
      response: error.response?.data,
      responseStatus: error.response?.status,
      responseHeaders: error.response?.headers
    });
    const errorMessage = error.response?.data?.message || error.message || 'Unknown error';
    res.status(500).json({ error: 'Failed to follow', message: errorMessage });
  }
});

// Unfollow org
app.delete('/api/app/follow/:organization_id', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const orgId = parseInt(req.params.organization_id);
    
    console.log(`[Unfollow] User ${userId} unfollowing org ${orgId}`);
    // Gebruik altijd proxy voor follow queries (Vercel serverless heeft geen directe MySQL)
    const result = await executeQueryViaProxy(
      `DELETE FROM follows WHERE user_id = ? AND organization_id = ?`,
      [userId, orgId],
      'delete'
    );
    console.log(`[Unfollow] Success - affectedRows: ${result.rowCount}`);
    res.json({ success: true, removed: result.rowCount > 0 });
  } catch (error) {
    console.error('[Unfollow] Error details:', {
      message: error.message,
      stack: error.stack,
      code: error.code,
      errno: error.errno,
      sqlState: error.sqlState,
      response: error.response?.data,
      responseStatus: error.response?.status,
      responseHeaders: error.response?.headers
    });
    const errorMessage = error.response?.data?.message || error.message || 'Unknown error';
    res.status(500).json({ error: 'Failed to unfollow', message: errorMessage });
  }
});

// Followers count for a given organization (public) – telt unieke gebruikers (geen dubbele rijen)
app.get('/api/organizations/:id/followers/count', async (req, res) => {
  try {
    await pruneOrphanFollows();
    const orgId = parseInt(req.params.id);
    const count = await getOrganizationFollowersCount(orgId);
    res.json({ count });
  } catch (error) {
    console.error('Get followers count error:', error);
    res.status(500).json({ error: 'Failed to get followers count', message: error.message });
  }
});

// ==================== PUSH NOTIFICATIONS ENDPOINTS ====================

// Register/Update push token
app.post('/api/push/token', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { token, device_type, device_name, notification_preferences } = req.body;
    
    if (!token) {
      return res.status(400).json({ error: 'Push token is required' });
    }
    
    // Check if token already exists
    const existingToken = await executeQuery(
      'SELECT id, notification_preferences FROM push_tokens WHERE token = ?',
      [token]
    );
    
    if (existingToken.rows.length > 0) {
      const mergedPrefs = notification_preferences
        ? mergeNotificationPreferencesPayload(
            existingToken.rows[0].notification_preferences,
            notification_preferences
          )
        : null;
      // Update existing token
      await executeQuery(
        `UPDATE push_tokens 
         SET user_id = ?, 
             device_type = ?, 
             device_name = ?,
             notification_preferences = COALESCE(?, notification_preferences),
             is_active = true,
             last_used_at = CURRENT_TIMESTAMP,
             updated_at = CURRENT_TIMESTAMP
         WHERE token = ?`,
        [userId, device_type, device_name, mergedPrefs ? JSON.stringify(mergedPrefs) : null, token]
      );
      
      console.log(`✅ Updated push token for user ${userId}`);
    } else {
      // Insert new token
      await executeQuery(
        `INSERT INTO push_tokens (user_id, token, device_type, device_name, notification_preferences)
         VALUES (?, ?, ?, ?, ?)`,
        [userId, token, device_type, device_name, notification_preferences ? JSON.stringify(notification_preferences) : null]
      );
      
      console.log(`✅ Registered new push token for user ${userId}`);
    }

    // Eén actief token per apparaattype — voorkomt dubbele pushes (vooral iOS na herinstallatie/update)
    await executeQuery(
      `UPDATE push_tokens
       SET is_active = false, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = ? AND token != ? AND (device_type <=> ? OR (? IS NULL AND device_type IS NULL))`,
      [userId, token, device_type ?? null, device_type ?? null]
    );

    res.json({ success: true, message: existingToken.rows.length > 0 ? 'Push token updated' : 'Push token registered' });
  } catch (error) {
    console.error('Register push token error:', error);
    res.status(500).json({ error: 'Failed to register push token', message: error.message });
  }
});

// Update notification preferences for current user
app.put('/api/push/preferences', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { notification_preferences } = req.body;
    
    if (!notification_preferences) {
      return res.status(400).json({ error: 'Notification preferences are required' });
    }

    const tokenRows = await executeQuery(
      'SELECT id, notification_preferences FROM push_tokens WHERE user_id = ?',
      [userId]
    );
    for (const row of tokenRows.rows || []) {
      const merged = mergeNotificationPreferencesPayload(
        row.notification_preferences,
        notification_preferences
      );
      await executeQuery(
        'UPDATE push_tokens SET notification_preferences = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [JSON.stringify(merged), row.id]
      );
    }
    
    res.json({ success: true, message: 'Notification preferences updated' });
  } catch (error) {
    console.error('Update notification preferences error:', error);
    res.status(500).json({ error: 'Failed to update preferences', message: error.message });
  }
});

const DEFAULT_PUSH_PREFERENCES = {
  news: true,
  agenda: true,
  organizations: true,
  new_organizations: true,
  practical: true,
  practical_oud_papier: true,
  practical_containers: true,
  practical_reminder_hour: 18,
};

const PRACTICAL_REMINDER_HOURS = [17, 18, 19, 20, 21];

function normalizePracticalReminderHour(value) {
  const hour = parseInt(value, 10);
  return PRACTICAL_REMINDER_HOURS.includes(hour) ? hour : 18;
}

function parseNotificationPreferences(raw) {
  if (!raw) return { ...DEFAULT_PUSH_PREFERENCES };
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const practicalLegacy =
      parsed.practical !== undefined
        ? !!parsed.practical
        : parsed.weather !== undefined
          ? !!parsed.weather
          : true;
    const practical_oud_papier =
      parsed.practical_oud_papier !== undefined ? !!parsed.practical_oud_papier : practicalLegacy;
    const practical_containers =
      parsed.practical_containers !== undefined ? !!parsed.practical_containers : practicalLegacy;
    return {
      news: parsed.news !== undefined ? !!parsed.news : true,
      agenda: parsed.agenda !== undefined ? !!parsed.agenda : true,
      organizations: parsed.organizations !== undefined ? !!parsed.organizations : true,
      new_organizations: parsed.new_organizations !== undefined ? !!parsed.new_organizations : true,
      practical: practical_oud_papier || practical_containers,
      practical_oud_papier,
      practical_containers,
      practical_reminder_hour: normalizePracticalReminderHour(parsed.practical_reminder_hour),
    };
  } catch {
    return { ...DEFAULT_PUSH_PREFERENCES };
  }
}

function extractMutedOrganizationIds(raw) {
  if (!raw) return [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed.muted_organization_ids)) return [];
    return parsed.muted_organization_ids
      .map((id) => parseInt(id, 10))
      .filter((id) => Number.isFinite(id) && id > 0);
  } catch {
    return [];
  }
}

function mergeNotificationPreferencesPayload(existingRaw, incoming) {
  const existing = parseNotificationPreferences(existingRaw);
  const muted = extractMutedOrganizationIds(existingRaw);
  const practical_oud_papier =
    incoming?.practical_oud_papier !== undefined
      ? !!incoming.practical_oud_papier
      : existing.practical_oud_papier;
  const practical_containers =
    incoming?.practical_containers !== undefined
      ? !!incoming.practical_containers
      : existing.practical_containers;
  let practical =
    incoming?.practical !== undefined
      ? !!incoming.practical
      : incoming?.weather !== undefined
        ? !!incoming.weather
        : existing.practical;
  if (
    incoming?.practical_oud_papier !== undefined ||
    incoming?.practical_containers !== undefined
  ) {
    practical = practical_oud_papier || practical_containers;
  }
  return {
    news: incoming?.news !== undefined ? !!incoming.news : existing.news,
    agenda: incoming?.agenda !== undefined ? !!incoming.agenda : existing.agenda,
    organizations:
      incoming?.organizations !== undefined ? !!incoming.organizations : existing.organizations,
    new_organizations:
      incoming?.new_organizations !== undefined
        ? !!incoming.new_organizations
        : existing.new_organizations,
    practical,
    practical_oud_papier,
    practical_containers,
    practical_reminder_hour: incoming?.practical_reminder_hour !== undefined
      ? normalizePracticalReminderHour(incoming.practical_reminder_hour)
      : existing.practical_reminder_hour,
    muted_organization_ids: muted,
  };
}

async function syncMutedOrgOnUserPushTokens(userId, organizationId, muted) {
  const orgIdNum = parseInt(organizationId, 10);
  if (!Number.isFinite(orgIdNum)) return;
  const rows = await executeQuery(
    'SELECT id, notification_preferences FROM push_tokens WHERE user_id = ?',
    [userId]
  );
  for (const row of rows.rows || []) {
    const mutedIds = new Set(extractMutedOrganizationIds(row.notification_preferences));
    if (muted) mutedIds.add(orgIdNum);
    else mutedIds.delete(orgIdNum);
    const merged = {
      ...parseNotificationPreferences(row.notification_preferences),
      muted_organization_ids: [...mutedIds],
    };
    await executeQuery(
      'UPDATE push_tokens SET notification_preferences = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [JSON.stringify(merged), row.id]
    );
  }
}

async function getMutedOrganizationIdsForUser(userId) {
  const ids = new Set();
  try {
    const result = await executeQuery(
      'SELECT organization_id FROM push_notification_mutes WHERE user_id = ?',
      [userId]
    );
    (result.rows || []).forEach((row) => {
      const id = parseInt(row.organization_id, 10);
      if (Number.isFinite(id)) ids.add(id);
    });
  } catch (error) {
    if (!isPushMutesTableDisallowed(error)) throw error;
  }
  const tokenRows = await executeQuery(
    'SELECT notification_preferences FROM push_tokens WHERE user_id = ?',
    [userId]
  );
  for (const row of tokenRows.rows || []) {
    extractMutedOrganizationIds(row.notification_preferences).forEach((id) => ids.add(id));
  }
  return [...ids];
}

async function getMutedUserIdsForOrganization(organizationId, userIds) {
  const muted = new Set();
  if (!userIds.length) return muted;
  const orgIdNum = parseInt(organizationId, 10);
  try {
    const placeholders = userIds.map(() => '?').join(',');
    const mutedResult = await executeQuery(
      `SELECT user_id FROM push_notification_mutes WHERE organization_id = ? AND user_id IN (${placeholders})`,
      [orgIdNum, ...userIds]
    );
    (mutedResult.rows || []).forEach((row) => muted.add(row.user_id));
  } catch (error) {
    if (!isPushMutesTableDisallowed(error)) throw error;
  }
  const placeholders = userIds.map(() => '?').join(',');
  const tokenRows = await executeQuery(
    `SELECT user_id, notification_preferences FROM push_tokens WHERE user_id IN (${placeholders})`,
    userIds
  );
  for (const row of tokenRows.rows || []) {
    if (extractMutedOrganizationIds(row.notification_preferences).includes(orgIdNum)) {
      muted.add(row.user_id);
    }
  }
  return muted;
}

// Get notification preferences for current user (from most recently updated active token)
app.get('/api/push/preferences', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const result = await executeQuery(
      `SELECT notification_preferences, is_active
       FROM push_tokens
       WHERE user_id = ?
       ORDER BY is_active DESC, updated_at DESC
       LIMIT 1`,
      [userId]
    );

    if (!result.rows.length) {
      return res.json({
        notification_preferences: { ...DEFAULT_PUSH_PREFERENCES },
        has_token: false,
        is_active: false,
      });
    }

    const row = result.rows[0];
    res.json({
      notification_preferences: parseNotificationPreferences(row.notification_preferences),
      has_token: true,
      is_active: !!row.is_active,
    });
  } catch (error) {
    console.error('Get notification preferences error:', error);
    res.status(500).json({ error: 'Failed to get preferences', message: error.message });
  }
});

// Delete push token (unregister device)
app.delete('/api/push/token/:token', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { token } = req.params;
    
    const result = await executeQuery(
      'DELETE FROM push_tokens WHERE token = ? AND user_id = ?',
      [token, userId]
    );
    
    if (result.rowCount > 0) {
      console.log(`✅ Deleted push token for user ${userId}`);
      res.json({ success: true, message: 'Push token deleted' });
    } else {
      res.status(404).json({ error: 'Push token not found' });
    }
  } catch (error) {
    console.error('Delete push token error:', error);
    res.status(500).json({ error: 'Failed to delete push token', message: error.message });
  }
});

// Deactivate all push tokens for current user
app.post('/api/push/deactivate', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    
    await executeQuery(
      'UPDATE push_tokens SET is_active = false, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
      [userId]
    );
    
    console.log(`✅ Deactivated all push tokens for user ${userId}`);
    res.json({ success: true, message: 'All push tokens deactivated' });
  } catch (error) {
    console.error('Deactivate push tokens error:', error);
    res.status(500).json({ error: 'Failed to deactivate push tokens', message: error.message });
  }
});

// Heractiveer hooguit het meest recente token per apparaattype (niet alle oude tokens).
async function reactivateLatestPushTokensForUser(userId) {
  const rows = await executeQuery(
    `SELECT id, device_type FROM push_tokens
     WHERE user_id = ?
     ORDER BY last_used_at DESC, updated_at DESC, id DESC`,
    [userId]
  );
  await executeQuery(
    'UPDATE push_tokens SET is_active = false, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
    [userId]
  );
  const seenTypes = new Set();
  for (const row of rows.rows || []) {
    const dt = row.device_type || 'unknown';
    if (seenTypes.has(dt)) continue;
    seenTypes.add(dt);
    await executeQuery(
      'UPDATE push_tokens SET is_active = true, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [row.id]
    );
  }
}

// Reactivate all push tokens for current user (bijv. na hoofdschakelaar weer aan)
app.post('/api/push/reactivate', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;

    await reactivateLatestPushTokensForUser(userId);

    console.log(`✅ Reactivated latest push token(s) per device for user ${userId}`);
    res.json({ success: true, message: 'Push tokens reactivated' });
  } catch (error) {
    console.error('Reactivate push tokens error:', error);
    res.status(500).json({ error: 'Failed to reactivate push tokens', message: error.message });
  }
});

// Helper: of de fout komt doordat de proxy tabel push_notification_mutes niet toestaat
function isPushMutesTableDisallowed(error) {
  const msg = (error?.message || '') + (error?.response?.data?.message || '');
  return /disallowed table|push_notification_mutes/i.test(msg);
}

// Mute push notifications for one organization (per user)
app.post('/api/push/mute-organization', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { organization_id } = req.body;
    if (!organization_id) {
      return res.status(400).json({ error: 'organization_id is required' });
    }
    await syncMutedOrgOnUserPushTokens(userId, organization_id, true);
    try {
      await executeQuery(
        'INSERT IGNORE INTO push_notification_mutes (user_id, organization_id) VALUES (?, ?)',
        [userId, organization_id]
      );
    } catch (error) {
      if (!isPushMutesTableDisallowed(error)) throw error;
      console.warn('Push mute: push_notification_mutes niet beschikbaar – mute opgeslagen in push_tokens');
    }
    res.json({ success: true, muted: true });
  } catch (error) {
    console.error('Mute organization error:', error);
    res.status(500).json({ error: 'Failed to mute organization', message: error.message });
  }
});

// Unmute push notifications for one organization
app.delete('/api/push/mute-organization/:organizationId', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const organizationId = req.params.organizationId;
    await syncMutedOrgOnUserPushTokens(userId, organizationId, false);
    try {
      await executeQuery(
        'DELETE FROM push_notification_mutes WHERE user_id = ? AND organization_id = ?',
        [userId, organizationId]
      );
    } catch (error) {
      if (!isPushMutesTableDisallowed(error)) throw error;
      console.warn('Push unmute: push_notification_mutes niet beschikbaar – unmute via push_tokens');
    }
    res.json({ success: true, muted: false });
  } catch (error) {
    console.error('Unmute organization error:', error);
    res.status(500).json({ error: 'Failed to unmute organization', message: error.message });
  }
});

// List organizations this user has muted (for UI)
app.get('/api/push/muted-organizations', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const ids = await getMutedOrganizationIdsForUser(userId);
    res.json({ muted_organization_ids: ids });
  } catch (error) {
    console.warn('Get muted organizations error (returning empty list):', error?.message || error);
    return res.json({ muted_organization_ids: [] });
  }
});

// Cron: herinnering 18:00 (Europe/Amsterdam) dag vóór oud papier / containers
app.get('/api/cron/afval-reminders', async (req, res) => {
  try {
    const cronSecret = process.env.CRON_SECRET;
    const auth = req.headers.authorization || '';
    const isVercelCron = String(req.headers['x-vercel-cron'] || '') === '1';
    const isVercelSchedule = String(req.headers['user-agent'] || '').includes('vercel-cron')
      || !!req.headers['x-vercel-cron-schedule'];
    const authOk = !cronSecret || auth === `Bearer ${cronSecret}`;
    if (cronSecret && !authOk && !isVercelCron && !isVercelSchedule) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    const force = req.query.force === '1';
    const result = await runAfvalReminderJob({
      force,
      fromCron: isVercelCron || isVercelSchedule || authOk,
    });
    console.log('[afval-reminders]', JSON.stringify(result));
    res.json(result);
  } catch (error) {
    console.error('Afval reminder cron error:', error);
    res.status(500).json({ error: 'Cron failed', message: error.message });
  }
});

// Privacy cleanup is fail-closed: CRON_SECRET is mandatory and the default is dry-run.
app.get('/api/cron/privacy-cleanup', require('./privacyCleanup').createPrivacyCleanupHandler({ executeQuery }));

// RSS nieuws-import voor organisaties met rss_feed_url
app.get(
  '/api/cron/rss-news-sync',
  require('./rssNewsSync').createRssNewsSyncHandler({
    executeQuery,
    executeInsert,
    ensureOrgColumns,
    ensureNewsColumns,
    invalidatePublicNewsCaches,
    notifyFollowersOfNewsArticle,
    onNewsCreated: () => bumpPublicContentTotal('news'),
  }),
);

// Get user's push tokens (for debugging/management)
app.get('/api/push/tokens', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    
    const result = await executeQuery(
      `SELECT id, device_type, device_name, notification_preferences, is_active, 
              last_used_at, created_at, updated_at
       FROM push_tokens 
       WHERE user_id = ?
       ORDER BY last_used_at DESC`,
      [userId]
    );
    
    res.json({ tokens: result.rows });
  } catch (error) {
    console.error('Get push tokens error:', error);
    res.status(500).json({ error: 'Failed to get push tokens', message: error.message });
  }
});

// Get news count (public)
app.get('/api/news/count', async (req, res) => {
  try {
    const { organization_id } = req.query;
    
    let query = `SELECT COUNT(*) as total FROM news WHERE ${sqlNewsPubliclyVisible('')}`;
    const params = [];
    
    if (organization_id) {
      query += ' AND organization_id = ?';
      params.push(parseInt(organization_id));
    }
    
    const result = await executeQuery(query, params);
    const total = result.rows[0]?.total || 0;
    
    res.json({ total: parseInt(total) });
  } catch (error) {
    console.error('Get news count error:', error);
    res.status(500).json({ error: 'Failed to get news count', message: error.message });
  }
});

// Light "head" voor eerste paint – MOET vóór /api/news/:id staan zodat "head" niet als id wordt gezien
app.get('/api/news/head', async (req, res) => {
  const limit = Math.min(parseInt(req.query.limit, 10) || 7, 20);
  await publicFallback.sendPublicOrFallback(res, {
    key: 'news-head',
    kind: 'news-head',
    cacheControl: 'public, max-age=30',
    failBody: { news: [] },
    live: async () => {
      await ensureBookmarksTable();
      await ensureNewsColumns();
      let userId = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        try {
          const decoded = jwt.verify(authHeader.substring(7), JWT_SECRET);
          userId = decoded.userId;
        } catch (e) { /* ignore */ }
      }
      const newsParams = [];
      const newsQuery = `
      SELECT n.id, n.title,
        LEFT(COALESCE(n.content, ''), 500) as excerpt,
        n.image_url, n.reactions_open, n.created_at, n.updated_at,
        COALESCE(n.published_at, n.created_at) as published_at,
        n.organization_id, n.category, n.custom_category,
        o.name as organization_name, o.logo_url as organization_logo,
        o.brand_color as organization_brand_color
        ${userId ? ', CASE WHEN b.user_id IS NOT NULL THEN true ELSE false END as is_bookmarked' : ', false as is_bookmarked'}
      FROM news n
      LEFT JOIN organizations o ON n.organization_id = o.id
      ${userId ? 'LEFT JOIN bookmarks b ON b.news_id = n.id AND b.user_id = ?' : ''}
      WHERE ${sqlNewsPubliclyVisible('n')}
      ORDER BY COALESCE(n.published_at, n.created_at) DESC, n.id DESC LIMIT ?`;
      if (userId) newsParams.push(userId);
      newsParams.push(limit);

      const newsResult = await executeQuery(newsQuery, newsParams);
      const newsRows = (newsResult.rows || []).map((article) =>
        sanitizeListNewsItem({
          ...article,
          excerpt: stripHtmlForPreview(article.excerpt, 120),
        }),
      );
      return { news: newsRows };
    },
  });
});

// Get single published news (public, with optional bookmark status if authenticated)
app.get('/api/news/:id', async (req, res) => {
  const { id } = req.params;
  const newsId = parseInt(id, 10);
  if (!Number.isFinite(newsId)) {
    return res.status(400).json({ error: 'Invalid news id' });
  }

  await publicFallback.sendPublicOrFallback(res, {
    key: `news/${newsId}`,
    kind: 'news-detail',
    failBody: { error: 'Service temporarily unavailable', article: null },
    isNotFound: (p) => p && p.__notFound === true,
    notFoundStatus: 404,
    live: async () => {
      await ensureNewsColumns();
      await ensureBookmarksTable();

      let userId = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        const token = authHeader.substring(7);
        try {
          const decoded = jwt.verify(token, JWT_SECRET);
          userId = decoded.userId;
        } catch (e) {
          console.log('Invalid token in /api/news/:id, continuing without auth');
        }
      }

      const result = await executeQuery(`
      SELECT n.id, n.title, COALESCE(n.content, '') as content, n.excerpt,
             n.image_url, n.youtube_url, n.source_name, n.source_url, n.pdf_url, n.reactions_open,
             n.linked_event_id, n.gallery_json, n.show_on_website,
             n.created_at, n.updated_at, 
             COALESCE(n.published_at, n.created_at) as published_at,
             n.category, n.custom_category, n.is_published,
             u.first_name, u.last_name,
             o.id as organization_id, o.name as organization_name, o.logo_url as organization_logo, o.brand_color as organization_brand_color
             ${userId ? ', CASE WHEN b.user_id IS NOT NULL THEN true ELSE false END as is_bookmarked' : ', false as is_bookmarked'}
      FROM news n
      LEFT JOIN users u ON n.author_id = u.id
      LEFT JOIN organizations o ON n.organization_id = o.id
      ${userId ? `LEFT JOIN bookmarks b ON b.news_id = n.id AND b.user_id = ${userId}` : ''}
      WHERE n.id = ? AND ${sqlNewsPubliclyVisible('n')}
      LIMIT 1
    `, [newsId]);

      if (!result.rows || result.rows.length === 0) {
        return { __notFound: true, error: 'Article not found' };
      }

      const article = result.rows[0];
      let content = article.content || '';
      // Alleen echte RSS/CMS-blok-HTML opschonen. Admin-artikelen met bron-URL +
      // <strong>/enters mogen niet door cleanRssHtml (dat at regeleinden op).
      if (article.source_url && content) {
        try {
          const { cleanRssHtml, looksLikeRssBlockHtml } = require('./rssNewsSync');
          if (looksLikeRssBlockHtml(content)) {
            const cleaned = cleanRssHtml(content, article.source_url);
            if (cleaned && cleaned !== content) {
              content = cleaned;
              executeQuery('UPDATE news SET content = ?, updated_at = NOW() WHERE id = ?', [
                cleaned,
                article.id,
              ]).catch(() => {});
            }
          }
        } catch (e) {
          console.warn('[news] cleanRssHtml on read:', e.message);
        }
      }
      content = prepareNewsContentForClient(content);

      const imageVariants = {
        original: article.image_url,
        full: article.image_url,
        large: article.image_url,
        medium: article.image_url,
        thumbnail: article.image_url
      };

      const linked_event = await fetchPublicLinkedEvent(article.linked_event_id);
      const gallery = parseNewsGalleryFromRow(article.gallery_json);

      return {
        article: {
          ...article,
          content,
          pdf_url: article.pdf_url ? publicHostedPdfUrl(article.pdf_url) : article.pdf_url,
          reactions_open: reactionsOpenFlag(article.reactions_open),
          image_variants: imageVariants,
          linked_event_id: linked_event ? linked_event.id : null,
          linked_event,
          gallery_json: undefined,
          gallery,
          ...withNewsWebsiteFields({ id: article.id, title: article.title, published_at: article.published_at, created_at: article.created_at, updated_at: article.updated_at, show_on_website: article.show_on_website }),
        }
      };
    },
  });
});

// Public share page for a single news article with Open Graph meta tags
app.get('/news/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await executeQuery(
      `SELECT n.id, n.title, COALESCE(n.content, '') as content, n.excerpt, n.image_url,
              COALESCE(n.published_at, n.created_at) as published_at
       FROM news n
       WHERE n.id = ? AND ${sqlNewsPubliclyVisible('n')}
       LIMIT 1`,
      [id]
    );
    if (!result.rows || result.rows.length === 0) {
      return res.status(404).set('Content-Type', 'text/html; charset=utf-8').send('<!doctype html><html><head><meta charset="utf-8"><title>Bericht niet gevonden</title></head><body><h1>Bericht niet gevonden</h1><p>Dit nieuwsbericht bestaat niet (meer).</p></body></html>');
    }
    const article = result.rows[0];
    const title = article.title || 'Nieuws uit Holwert';
    const description = stripHtmlForPreview(article.content, 200) || 'Nieuws uit Holwert.';
    const image = article.image_url || '';
    const url = `${req.protocol}://${req.get('host')}${req.originalUrl}`;

    const iosStoreUrl = 'https://apps.apple.com/nl/app/idXXXXXXXXX'; // TODO: vervang door echte App Store-link
    const androidStoreUrl = 'https://play.google.com/store/apps/details?id=com.holwert.dorpsapp';
    const appDeepLink = `holwert://news/${id}`;

    const html = `<!doctype html>
<html lang="nl">
  <head>
    <meta charset="utf-8" />
    <title>${title}</title>
    <meta name="description" content="${description}" />
    <meta property="og:type" content="article" />
    <meta property="og:title" content="${title}" />
    <meta property="og:description" content="${description}" />
    <meta property="og:url" content="${url}" />
    ${image ? `<meta property="og:image" content="${image}" />` : ''}
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${title}" />
    <meta name="twitter:description" content="${description}" />
    ${image ? `<meta name="twitter:image" content="${image}" />` : ''}
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      body { font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; margin: 0; padding: 24px; background: #f5f5f5; color: #222; }
      .card { max-width: 720px; margin: 0 auto; background: #fff; border-radius: 16px; padding: 24px; box-shadow: 0 10px 30px rgba(0,0,0,0.08); }
      h1 { font-size: 26px; margin-bottom: 12px; }
      .meta { font-size: 14px; color: #666; margin-bottom: 16px; }
      img { max-width: 100%; border-radius: 12px; margin-bottom: 16px; }
      .content { font-size: 16px; line-height: 1.6; }
      .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; background: #2563EB; color: #fff; font-size: 12px; margin-bottom: 12px; }
      .store-hint { margin-top: 24px; font-size: 14px; color: #555; }
      .store-buttons { margin-top: 12px; display: flex; flex-wrap: wrap; gap: 8px; }
      .btn { display: inline-flex; align-items: center; justify-content: center; padding: 10px 16px; border-radius: 999px; font-size: 14px; text-decoration: none; border: none; cursor: pointer; }
      .btn-primary { background: #2563EB; color: #fff; }
      .btn-outline { background: #fff; color: #2563EB; border: 1px solid #2563EB; }
    </style>
  </head>
  <body>
    <main class="card">
      <div class="badge">Holwert Dorpsapp</div>
      <h1>${title}</h1>
      ${
        article.published_at
          ? `<div class="meta">${new Date(article.published_at).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</div>`
          : ''
      }
      ${image ? `<img src="${image}" alt="${title}" />` : ''}
      <div class="content">
        ${formatRichTextForWeb(article.content || '')}
      </div>
      <div class="store-hint">
        <p>Dit bericht staat in de Holwert Dorpsapp.</p>
        <div class="store-buttons">
          <a class="btn btn-primary" href="${appDeepLink}">Open in de app</a>
          <a class="btn btn-outline" href="${androidStoreUrl}" target="_blank" rel="noopener">Open in Google Play</a>
          <a class="btn btn-outline" href="${iosStoreUrl}" target="_blank" rel="noopener">Binnenkort in de App Store</a>
        </div>
      </div>
    </main>
  </body>
</html>`;
    res.status(200).set('Content-Type', 'text/html; charset=utf-8').send(html);
  } catch (error) {
    console.error('Share news page error:', error);
    res
      .status(500)
      .set('Content-Type', 'text/html; charset=utf-8')
      .send('<!doctype html><html><head><meta charset="utf-8"><title>Fout</title></head><body><h1>Er ging iets mis</h1><p>Het nieuwsbericht kon niet geladen worden.</p></body></html>');
  }
});

// Create news article with workflow logic
app.post('/api/news', authenticateToken, async (req, res) => {
  try {
    await ensureNewsColumns();
    const { title, content, category, custom_category, organization_id, image_url, published_at } = req.body;
    let authorId = req.user?.userId || null;

    // Validation
    if (!title || !content) {
      return res.status(400).json({
        error: 'Title and content are required'
      });
    }

    // Determine publication status
    let isPublished = false;

    // Admin mag direct publiceren op basis van aangevinkte optie
    if (req.user?.role === 'admin' || req.user?.role === 'superadmin') {
      isPublished = req.body.is_published === true;
    } else if (organization_id) {
      // Niet-admin: publiceer alleen meteen als organisatie goedgekeurd is
      const orgResult = await executeQuery(
        'SELECT is_approved FROM organizations WHERE id = ?',
        [organization_id]
      );
      
      if (orgResult.rows.length > 0 && orgResult.rows[0].is_approved) {
        isPublished = true;
      }
    }

    // Handle category logic
    let finalCategory = category || 'dorpsnieuws';
    let finalCustomCategory = null;
    
    if (category === 'overig' && custom_category) {
      finalCustomCategory = custom_category;
    }

    // Validate author exists; if niet gevonden, zet op null om FK-fouten te voorkomen
    if (authorId) {
      try {
        const authorCheck = await executeQuery('SELECT id FROM users WHERE id = ? LIMIT 1', [authorId]);
        if (!authorCheck.rows.length) {
          console.warn('Author not found, storing news without author_id');
          authorId = null;
        }
      } catch (e) {
        console.warn('Author check failed, fallback to null author_id:', e.message);
        authorId = null;
      }
    }

    // Insert into news table (MySQL: geen RETURNING; gebruik executeInsert)
    // Gebruik published_at uit request, of zet automatisch bij publicatie
    let publishedAtValue = null;
    if (published_at) {
      // Gebruik opgegeven publicatiedatum
      publishedAtValue = published_at;
    } else if (isPublished) {
      // Als artikel wordt gepubliceerd maar geen datum is opgegeven, gebruik NOW()
      publishedAtValue = 'NOW()';
    }
    
    // Probeer eerst met published_at, fallback naar zonder als kolom niet bestaat
    let insertResult;
    try {
      if (publishedAtValue) {
        // Probeer met published_at kolom
        // Gebruik STR_TO_DATE voor published_at om zeker te zijn van correcte parsing
        const publishedAtSQL = publishedAtValue === 'NOW()' 
          ? 'NOW()' 
          : `STR_TO_DATE(?, '%Y-%m-%d %H:%i:%s')`;
        const insertParams = publishedAtValue === 'NOW()' 
          ? [title, content, null, authorId, organization_id || null, image_url || null, finalCategory, finalCustomCategory, isPublished]
          : [title, content, null, authorId, organization_id || null, image_url || null, finalCategory, finalCustomCategory, isPublished, publishedAtValue];
        
        insertResult = await executeInsert(
          `INSERT INTO news (title, content, excerpt, author_id, organization_id, image_url, category, custom_category, is_published, published_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ${publishedAtSQL}, NOW(), NOW())`,
          insertParams
        );
      } else {
        // Geen published_at (artikel niet gepubliceerd)
        insertResult = await executeInsert(
          'INSERT INTO news (title, content, excerpt, author_id, organization_id, image_url, category, custom_category, is_published, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())',
          [title, content, null, authorId, organization_id || null, image_url || null, finalCategory, finalCustomCategory, isPublished]
        );
      }
    } catch (insertError) {
      // Als published_at kolom niet bestaat, probeer zonder
      if (insertError.message && insertError.message.includes('published_at')) {
        console.log('⚠️ published_at kolom bestaat nog niet, gebruik fallback zonder published_at');
        insertResult = await executeInsert(
          'INSERT INTO news (title, content, excerpt, author_id, organization_id, image_url, category, custom_category, is_published, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())',
          [title, content, null, authorId, organization_id || null, image_url || null, finalCategory, finalCustomCategory, isPublished]
        );
      } else {
        throw insertError; // Re-throw als het een andere error is
      }
    }

    if (!insertResult.insertId) {
      throw new Error('Failed to insert news (no insertId returned)');
    }
    bumpPublicContentTotal('news');

    const extraSets = [];
    const extraVals = [];
    const pushExtra = (col, val) => {
      if (val !== undefined) {
        extraSets.push(`${col} = ?`);
        extraVals.push(val || null);
      }
    };
    pushExtra('youtube_url', req.body.youtube_url);
    pushExtra('source_name', req.body.source_name);
    pushExtra('source_url', req.body.source_url);
    pushExtra('pdf_url', req.body.pdf_url);
    {
      const linkedId = normalizeLinkedEventId(req.body.linked_event_id);
      if (linkedId !== undefined) pushExtra('linked_event_id', linkedId);
    }
    {
      const gallerySer = serializeNewsGallery(req.body.gallery);
      if (gallerySer !== undefined) pushExtra('gallery_json', gallerySer);
    }
    if (req.body.reactions_open !== undefined) {
      extraSets.push('reactions_open = ?');
      extraVals.push(reactionsOpenFlag(req.body.reactions_open) ? 1 : 0);
    }
    if (req.body.show_on_website !== undefined) {
      extraSets.push('show_on_website = ?');
      extraVals.push(parseBoolFlag(req.body.show_on_website) === false ? 0 : 1);
    }
    if (extraSets.length) {
      extraVals.push(insertResult.insertId);
      await executeQuery(`UPDATE news SET ${extraSets.join(', ')} WHERE id = ?`, extraVals);
    }

    const fetchResult = await executeQuery(
      'SELECT id, title, COALESCE(content, \'\') AS content, excerpt, category, custom_category, image_url, youtube_url, source_name, source_url, pdf_url, is_published, COALESCE(published_at, created_at) as published_at, author_id, organization_id, created_at, updated_at FROM news WHERE id = ? LIMIT 1',
      [insertResult.insertId]
    );

    if (!fetchResult.rows.length) {
      throw new Error(`Inserted news not found with id ${insertResult.insertId}`);
    }

    const newArticle = fetchResult.rows[0];
    const scheduledForLater = isPublished && isNewsPublishAtInFuture(newArticle.published_at);

    // Push alleen als het artikel nú zichtbaar is (niet bij toekomstige publicatiedatum)
    if (isPublished && organization_id && !scheduledForLater) {
      await awaitPushSafe('news create', () =>
        notifyFollowersOfNewsArticle(organization_id, newArticle.id, title),
      );
    } else if (scheduledForLater) {
      console.log(
        `[news] push uitgesteld (gepland) newsId=${newArticle.id} at=${newArticle.published_at}`
      );
    }
    if (isPublished && !scheduledForLater) {
      websiteSync.notifyWebsite({
        type: 'news',
        id: newArticle.id,
        action: 'created',
        organization_id: organization_id || null,
      });
    }

    // Invalidate cache for news endpoints
    invalidateCache('/api/news');
    invalidateCache('/api/featured');
    invalidateCache('/api/admin/news');
    invalidateCache('/api/admin/dashboard');

    const message = scheduledForLater
      ? 'News article scheduled successfully'
      : isPublished
        ? 'News article published successfully'
        : 'News article created and submitted for moderation';

    res.status(201).json({
      message: message,
      articleId: newArticle.id,
      article: newArticle,
      isPublished: isPublished,
      scheduled: scheduledForLater,
      requiresModeration: !isPublished
    });

  } catch (error) {
    console.error('Create news error:', error);
    res.status(500).json({
      error: 'Failed to create news article',
      message: error.message
    });
  }
});

// Update news article
app.put('/api/news/:id', authenticateToken, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, content, category, custom_category, organization_id, image_url } = req.body;
    const userId = req.user.userId;

    // Check if article exists and user has permission
    const existingArticle = await executeQuery(
      'SELECT id, author_id, is_published FROM news WHERE id = ?',
      [id]
    );

    if (existingArticle.rows.length === 0) {
      return res.status(404).json({
        error: 'Article not found'
      });
    }

    const article = existingArticle.rows[0];
    
    // Check permissions (author or admin)
    if (article.author_id !== userId && req.user.role !== 'admin') {
      return res.status(403).json({
        error: 'Not authorized to edit this article'
      });
    }

    // Validation
    if (!title || !content) {
      return res.status(400).json({
        error: 'Title and content are required'
      });
    }

    // Handle category logic
    let finalCategory = category || 'dorpsnieuws';
    let finalCustomCategory = null;
    
    if (category === 'overig' && custom_category) {
      finalCustomCategory = custom_category;
    }

    // Update article
    await executeQuery(
      'UPDATE news SET title = ?, content = ?, excerpt = ?, organization_id = ?, image_url = ?, category = ?, custom_category = ?, updated_at = NOW() WHERE id = ?',
      [title, content, null, organization_id || null, image_url || null, finalCategory, finalCustomCategory, id]
    );

    const fetchResult = await executeQuery(
      'SELECT id, title, COALESCE(content, \'\') as content, excerpt, category, custom_category, image_url, is_published, COALESCE(published_at, created_at) as published_at, author_id, organization_id, created_at, updated_at FROM news WHERE id = ? LIMIT 1',
      [id]
    );

    // Invalidate cache for news endpoints
    invalidateCache('/api/news');
    invalidateCache(`/api/news/${id}`);
    invalidateCache('/api/featured');
    invalidateCache('/api/admin/news');
    invalidateCache('/api/admin/dashboard');

    res.json({
      message: 'Article updated successfully',
      article: fetchResult.rows[0]
    });

  } catch (error) {
    console.error('Update news error:', error);
    res.status(500).json({
      error: 'Failed to update article',
      message: error.message
    });
  }
});

// ===== AUTH ENDPOINTS =====

// Login endpoint
app.post('/api/auth/login', loginRateLimiter, async (req, res) => {
  try {
    const { email, password } = req.body;
    
    if (!email || !password) {
      return res.status(400).json({
        error: 'Email and password are required',
        field: 'general'
      });
    }

    // Find user by email (inclusief organization_id indien kolom bestaat)
    let userResult;
    try {
      userResult = await executeQuery(
        'SELECT id, email, password_hash, first_name, last_name, profile_image_url, profile_number, role, is_active, organization_id FROM users WHERE email = ?',
        [email]
      );
    } catch (colErr) {
      try {
        userResult = await executeQuery(
          'SELECT id, email, password_hash, first_name, last_name, profile_image_url, profile_number, role, is_active FROM users WHERE email = ?',
          [email]
        );
      } catch (e2) {
        userResult = await executeQuery(
          'SELECT id, email, password_hash, first_name, last_name, role, is_active FROM users WHERE email = ?',
          [email]
        );
      }
    }

    if (userResult.rows.length === 0) {
      return res.status(401).json({
        error: 'Invalid email or password',
        field: 'email',
        suggestion: 'Check your email address'
      });
    }

    const activeRows = (userResult.rows || []).filter((row) => isMysqlUserActive(row.is_active));
    if (!activeRows.length) {
      return res.status(401).json({
        error: 'Account is deactivated',
        field: 'account',
        suggestion: 'Contact administrator'
      });
    }

    let user = null;
    for (const candidate of activeRows) {
      if (await bcrypt.compare(password, candidate.password_hash)) {
        user = candidate;
        break;
      }
    }
    if (!user) {
      return res.status(401).json({
        error: 'Invalid email or password',
        field: 'password',
        suggestion: 'Check your password'
      });
    }

    const organizationId = user.organization_id != null ? parseInt(user.organization_id, 10) : null;

    if (req.appVersion || req.appPlatform) {
      recordUserAppClientIfNeeded(user.id, req.appVersion, req.appPlatform).catch(() => {});
    }

    // Generate JWT token (organization_id voor dashboard /api/org/*)
    const token = jwt.sign(
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        ...(organizationId != null && !isNaN(organizationId) ? { organizationId } : {})
      },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    // Return success response
    res.json({
      message: 'Login successful',
      token: token,
      user: {
        id: user.id,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        profile_picture: user.profile_image_url ?? null,
        profile_image_url: user.profile_image_url ?? null,
        profile_number: user.profile_number ?? null,
        role: user.role,
        ...(organizationId != null && !isNaN(organizationId) ? { organization_id: organizationId } : {})
      }
    });

  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({
      error: 'Login failed',
      message: error.message
    });
  }
});

const ORG_DASHBOARD_ELEVATED_ROLES = new Set(['admin', 'superadmin', 'editor']);

function isMysqlUserActive(val) {
  if (val === true || val === 1) return true;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    return s === '1' || s === 'true';
  }
  return false;
}

function hashOrgPasswordResetToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken), 'utf8').digest('hex');
}

function getOrgDashboardPublicBaseUrl() {
  let base = (process.env.ORG_DASHBOARD_URL || '').trim();
  if (!base) {
    base = 'https://holwert.appenvloed.com/dashboard/';
  }
  return base.replace(/\/?$/, '/');
}

function parsePositiveOrgId(raw) {
  if (raw == null || raw === '') return null;
  const n = parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(n) || n < 1) return null;
  return n;
}

/** URL-/form-hint: numeriek org-id, of (toekomst) slug — hier alleen positieve int. */
function parseOrgHint(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s) return null;
  return parsePositiveOrgId(s);
}

async function findUserRowForOrgPasswordReset(emailNormalized, organizationIdHint = null) {
  const orgId = parsePositiveOrgId(organizationIdHint);
  let userResult;
  try {
    if (orgId) {
      userResult = await executeQuery(
        `SELECT id, email, role, is_active, organization_id
         FROM users
         WHERE LOWER(TRIM(email)) = ?
           AND organization_id = ?
         LIMIT 1`,
        [emailNormalized, orgId],
      );
    } else {
      userResult = await executeQuery(
        'SELECT id, email, role, is_active, organization_id FROM users WHERE LOWER(TRIM(email)) = ? LIMIT 1',
        [emailNormalized],
      );
    }
  } catch (colErr) {
    userResult = await executeQuery(
      'SELECT id, email, role, is_active FROM users WHERE LOWER(TRIM(email)) = ? LIMIT 1',
      [emailNormalized],
    );
  }
  return userResult.rows?.[0] ?? null;
}

async function lookupOrganizationNameForReset(organizationId) {
  const orgId = parsePositiveOrgId(organizationId);
  if (!orgId) return null;
  try {
    const r = await executeQuery('SELECT id, name FROM organizations WHERE id = ? LIMIT 1', [orgId]);
    const row = r.rows?.[0];
    if (!row) return null;
    const name = row.name != null ? String(row.name).trim() : '';
    return { id: orgId, name: name || null };
  } catch (_) {
    return { id: orgId, name: null };
  }
}

function isOrgDashboardPasswordResetEligible(u) {
  if (!u) return false;
  if (!isMysqlUserActive(u.is_active)) return false;
  const role = String(u.role || '').toLowerCase();
  // Platform-beheerders nooit via org-reset; editor/user mét organization_id wel.
  if (role === 'admin' || role === 'superadmin') return false;
  const oid = u.organization_id != null ? parseInt(u.organization_id, 10) : NaN;
  return !Number.isNaN(oid) && oid > 0;
}

async function sendMailViaHosting({ toEmail, subject, html, text }) {
  try {
    const response = await axios.post(
      MAIL_PROXY_URL,
      { to: toEmail, subject, html, text },
      {
        headers: {
          'X-API-Key': PHP_PROXY_API_KEY,
          'Content-Type': 'application/json',
        },
        timeout: 15000,
      },
    );
    if (response?.data?.ok === true) {
      console.log('[mail-proxy] ok naar', toEmail, response?.data?.via ? `via ${response.data.via}` : '');
      return { ok: true };
    }
    const msg = response?.data?.message || response?.data?.error || 'Mail versturen mislukt';
    console.warn('[mail-proxy] mislukt naar', toEmail, msg);
    return { ok: false, reason: msg };
  } catch (e) {
    const status = e?.response?.status;
    const data = e?.response?.data;
    const msg =
      (typeof data === 'object' && data ? (data.message || data.error) : null) ||
      e?.message ||
      'Mail versturen mislukt';
    console.error('[mail-proxy] error:', status || '-', msg, 'naar', toEmail);
    return { ok: false, reason: msg };
  }
}

async function sendOrgDashboardWelcomeEmailViaHosting({
  toEmail,
  orgName,
  loginEmail,
  temporaryPassword,
  variant = 'approved',
}) {
  const esc = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const dashUrl = getOrgDashboardPublicBaseUrl();
  const orgLabel = orgName ? String(orgName).trim() : 'jullie organisatie';
  const isCreated = variant === 'created';
  const subject = isCreated
    ? 'Holwert: inloggegevens voor jullie organisatie-dashboard'
    : 'Holwert: jullie organisatie-dashboard is goedgekeurd';
  const introHtml = isCreated
    ? `<p>Er is een inlog aangemaakt voor <strong>${esc(orgLabel)}</strong> op het organisatie-dashboard van Holwert.</p>
<p>Je kunt daarmee jullie profiel, nieuws en agenda beheren.</p>`
    : `<p>Goed nieuws: <strong>${esc(orgLabel)}</strong> is goedgekeurd voor de Holwert-app.</p>
<p>Je kunt nu inloggen op het <strong>organisatie-dashboard</strong> om jullie profiel, nieuws en agenda te beheren.</p>`;
  const introText = isCreated
    ? `Er is een inlog aangemaakt voor ${orgLabel} op het organisatie-dashboard van Holwert.`
    : `Goed nieuws: ${orgLabel} is goedgekeurd voor de Holwert-app.`;
  const html = `${introHtml}
<p><a href="${esc(dashUrl)}">Open het dashboard</a></p>
<p><strong>Inloggegevens</strong></p>
<ul>
  <li>E-mail: <strong>${esc(loginEmail)}</strong></li>
  <li>Wachtwoord: <strong>${esc(temporaryPassword)}</strong></li>
</ul>
<p>Wijzig dit wachtwoord na de eerste inlog. Bewaar deze gegevens veilig; deel ze niet via openbare kanalen.</p>
<p>Heb je vragen? Neem contact op met de beheerder van Holwert.</p>`;
  const text = `${introText}

Je kunt inloggen op het organisatie-dashboard:
${dashUrl}

Inloggegevens:
E-mail: ${loginEmail}
Wachtwoord: ${temporaryPassword}

Wijzig dit wachtwoord na de eerste inlog.`;

  return sendMailViaHosting({ toEmail, subject, html, text });
}

async function sendOrgPasswordResetEmailViaHosting({ toEmail, resetUrl, orgName }) {
  const esc = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const orgLabel = orgName ? String(orgName).trim() : '';
  const subject = orgLabel
    ? `Holwert: wachtwoord wijzigen (${orgLabel})`
    : 'Holwert: wachtwoord wijzigen (organisatie-dashboard)';
  const contextHtml = orgLabel
    ? `<p>Je hebt een nieuw wachtwoord aangevraagd voor het organisatie-dashboard van <strong>${esc(orgLabel)}</strong>.</p>`
    : `<p>Je hebt een nieuw wachtwoord aangevraagd voor het <strong>Holwert organisatie-dashboard</strong>.</p>`;
  const contextText = orgLabel
    ? `Je hebt een nieuw wachtwoord aangevraagd voor het organisatie-dashboard van ${orgLabel}.`
    : 'Je hebt een nieuw wachtwoord aangevraagd voor het Holwert organisatie-dashboard.';
  const html = `${contextHtml}
<p><a href="${esc(resetUrl)}">Klik hier om een nieuw wachtwoord in te stellen</a></p>
<p>Of kopieer deze link in je browser:<br><span style="word-break:break-all">${esc(resetUrl)}</span></p>
<p>Deze link is <strong>1 uur</strong> geldig. Als je dit niet zelf hebt aangevraagd, kun je deze e-mail negeren.</p>`;
  const text = `${contextText}

Open deze link om een nieuw wachtwoord in te stellen:
${resetUrl}

Deze link is 1 uur geldig. Als je dit niet zelf hebt aangevraagd, kun je deze e-mail negeren.`;

  return sendMailViaHosting({ toEmail, subject, html, text });
}

async function selectActiveOrgPasswordResetByHash(tokenHash) {
  try {
    return await executeQuery(
      `SELECT user_id, organization_id FROM org_password_resets
       WHERE token_hash = ?
         AND expires_at > NOW()
         AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)
       LIMIT 1`,
      [tokenHash],
    );
  } catch (colErr) {
    const msg = String(colErr?.message || colErr?.sqlMessage || '').toLowerCase();
    if (!msg.includes('unknown column') || !msg.includes('organization_id')) throw colErr;
    return executeQuery(
      `SELECT user_id FROM org_password_resets
       WHERE token_hash = ?
         AND expires_at > NOW()
         AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)
       LIMIT 1`,
      [tokenHash],
    );
  }
}

function orgHintMismatch(storedOrgId, hintOrgId) {
  const stored = parsePositiveOrgId(storedOrgId);
  const hint = parsePositiveOrgId(hintOrgId);
  if (!hint) return false;
  if (!stored) return false;
  return stored !== hint;
}

// Wachtwoord vergeten (alleen accounts met organisatie, geen beheerdersrollen)
// Dubbele pad-variant i.v.m. hosting die /api wel of niet doorgeeft (zelfde patroon als /auth/register).
async function handleOrgForgotPasswordRequest(req, res) {
  const generic = {
    message:
      'Als dit e-mailadres bij ons bekend is voor het organisatie-dashboard, ontvang je zo meteen een e-mail met een link om je wachtwoord te vernieuwen.',
  };
  try {
    const emailRaw =
      req.body?.email != null ? String(req.body.email).trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
      return res.status(200).json(generic);
    }
    const orgHint =
      parseOrgHint(req.body?.organizationId) ||
      parseOrgHint(req.body?.organization_id) ||
      parseOrgHint(req.body?.org);
    const user = await findUserRowForOrgPasswordReset(emailRaw, orgHint);
    if (!user || !isOrgDashboardPasswordResetEligible(user)) {
      console.log('[org-forgot-password] geen reset-mail (onbekend of niet-org-dashboard):', emailRaw);
      return res.status(200).json(generic);
    }
    const organizationId = parsePositiveOrgId(user.organization_id);
    if (!organizationId) {
      console.log('[org-forgot-password] geen reset-mail (geen organization_id):', emailRaw);
      return res.status(200).json(generic);
    }
    if (orgHint && orgHint !== organizationId) {
      console.log('[org-forgot-password] org-hint mismatch:', emailRaw, orgHint, organizationId);
      return res.status(200).json(generic);
    }
    const orgInfo = await lookupOrganizationNameForReset(organizationId);
    await ensureOrgPasswordResetsTable();
    await purgeExpiredOrgPasswordResets().catch(() => {});
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashOrgPasswordResetToken(rawToken);
    try {
      await executeQuery('DELETE FROM org_password_resets WHERE user_id = ?', [user.id]);
    } catch (delErr) {
      if (!isMysqlMissingTableError(delErr)) throw delErr;
      await ensureOrgPasswordResetsTable();
    }
    try {
      await executeInsert(
        'INSERT INTO org_password_resets (user_id, organization_id, token_hash, expires_at) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 1 HOUR))',
        [user.id, organizationId, tokenHash],
      );
    } catch (insErr) {
      const msg = String(insErr?.message || insErr?.sqlMessage || '').toLowerCase();
      if (!msg.includes('unknown column') || !msg.includes('organization_id')) throw insErr;
      await ensureOrgPasswordResetsTable();
      await executeInsert(
        'INSERT INTO org_password_resets (user_id, organization_id, token_hash, expires_at) VALUES (?, ?, ?, DATE_ADD(NOW(), INTERVAL 1 HOUR))',
        [user.id, organizationId, tokenHash],
      );
    }
    const resetUrl =
      `${getOrgDashboardPublicBaseUrl()}?reset=${encodeURIComponent(rawToken)}` +
      `&org=${encodeURIComponent(String(organizationId))}`;
    const sent = await sendOrgPasswordResetEmailViaHosting({
      toEmail: user.email,
      resetUrl,
      orgName: orgInfo?.name || null,
    });
    if (!sent.ok) {
      await executeQuery('DELETE FROM org_password_resets WHERE user_id = ?', [user.id]).catch(() => {});
      console.warn('[org-forgot-password] geen e-mail verstuurd:', sent.reason, 'naar', user.email);
    } else {
      console.log(
        '[org-forgot-password] reset-mail verstuurd naar',
        user.email,
        'org',
        organizationId,
        orgInfo?.name || '',
      );
    }
    return res.status(200).json(generic);
  } catch (error) {
    const msg = String(error?.message || '');
    if (/disallowed table/i.test(msg) && /org_password_resets/i.test(msg)) {
      console.error('org-forgot-password: org_password_resets niet op proxy-whitelist');
      return res.status(503).json({
        error: 'Wachtwoord-reset is tijdelijk niet beschikbaar. De beheerder moet db-proxy.php bijwerken (tabel org_password_resets).',
        message: msg,
      });
    }
    console.error('org-forgot-password error:', error);
    return res.status(500).json({
      error: 'Er ging iets mis. Probeer het later opnieuw.',
      message: error.message,
    });
  }
}

app.post('/api/auth/org-forgot-password', orgForgotPasswordRateLimiter, handleOrgForgotPasswordRequest);
app.post('/auth/org-forgot-password', orgForgotPasswordRateLimiter, handleOrgForgotPasswordRequest);

async function handleOrgResetPasswordRequest(req, res) {
  try {
    const token = req.body?.token != null ? String(req.body.token).trim() : '';
    const password = req.body?.password != null ? String(req.body.password) : '';
    const orgHint =
      parseOrgHint(req.body?.organizationId) ||
      parseOrgHint(req.body?.organization_id) ||
      parseOrgHint(req.body?.org);
    if (!/^[a-f0-9]{64}$/i.test(token)) {
      return res.status(400).json({ error: 'Ongeldige of verlopen link.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Het wachtwoord moet minimaal 6 tekens zijn.' });
    }
    await ensureOrgPasswordResetsTable();
    const tokenHash = hashOrgPasswordResetToken(token);
    await purgeExpiredOrgPasswordResets().catch(() => {});
    const row = await selectActiveOrgPasswordResetByHash(tokenHash);
    if (!row.rows.length) {
      return res.status(400).json({ error: 'Ongeldige of verlopen link. Vraag een nieuwe aan via «Wachtwoord vergeten».' });
    }
    const resetRow = row.rows[0];
    const userId = resetRow.user_id;
    const storedOrgId = parsePositiveOrgId(resetRow.organization_id);
    if (orgHintMismatch(storedOrgId, orgHint)) {
      return res.status(400).json({
        error: 'Deze resetlink hoort niet bij deze vereniging. Open de link opnieuw vanuit de e-mail.',
      });
    }
    // Bevestig dat het account nog bij deze org hoort (voorkomt stale token na org-wissel).
    let userCheck;
    try {
      userCheck = await executeQuery(
        'SELECT id, organization_id, role, is_active FROM users WHERE id = ? LIMIT 1',
        [userId],
      );
    } catch (_) {
      userCheck = await executeQuery('SELECT id, role, is_active FROM users WHERE id = ? LIMIT 1', [userId]);
    }
    const userRow = userCheck.rows?.[0];
    if (!userRow || !isOrgDashboardPasswordResetEligible(userRow)) {
      await executeQuery('DELETE FROM org_password_resets WHERE user_id = ?', [userId]).catch(() => {});
      return res.status(400).json({ error: 'Ongeldige of verlopen link. Vraag een nieuwe aan via «Wachtwoord vergeten».' });
    }
    const userOrgId = parsePositiveOrgId(userRow.organization_id);
    const expectedOrgId = storedOrgId || orgHint || userOrgId;
    if (expectedOrgId && userOrgId && expectedOrgId !== userOrgId) {
      return res.status(400).json({
        error: 'Deze resetlink hoort niet bij deze vereniging. Open de link opnieuw vanuit de e-mail.',
      });
    }
    const hashed = await bcrypt.hash(password, 10);
    if (expectedOrgId) {
      await executeQuery(
        'UPDATE users SET password_hash = ? WHERE id = ? AND organization_id = ?',
        [hashed, userId, expectedOrgId],
      );
    } else {
      await executeQuery('UPDATE users SET password_hash = ? WHERE id = ?', [hashed, userId]);
    }
    await executeQuery('DELETE FROM org_password_resets WHERE user_id = ?', [userId]);
    return res.json({
      message: 'Je wachtwoord is bijgewerkt. Je kunt nu inloggen.',
      organizationId: expectedOrgId || null,
    });
  } catch (error) {
    console.error('org-reset-password error:', error);
    return res.status(500).json({
      error: 'Er ging iets mis. Probeer het later opnieuw.',
      message: error.message,
    });
  }
}

async function handleOrgValidateResetTokenRequest(req, res) {
  try {
    const token =
      (req.body?.token != null ? String(req.body.token) : '') ||
      (req.query?.token != null ? String(req.query.token) : '');
    const trimmed = token.trim();
    const orgHint =
      parseOrgHint(req.body?.organizationId) ||
      parseOrgHint(req.body?.organization_id) ||
      parseOrgHint(req.body?.org) ||
      parseOrgHint(req.query?.organizationId) ||
      parseOrgHint(req.query?.organization_id) ||
      parseOrgHint(req.query?.org);
    if (!/^[a-f0-9]{64}$/i.test(trimmed)) {
      return res.status(400).json({ valid: false, error: 'Ongeldige of verlopen link.' });
    }
    await ensureOrgPasswordResetsTable();
    await purgeExpiredOrgPasswordResets().catch(() => {});
    const tokenHash = hashOrgPasswordResetToken(trimmed);
    const row = await selectActiveOrgPasswordResetByHash(tokenHash);
    if (!row.rows.length) {
      return res.status(400).json({
        valid: false,
        error: 'Deze resetlink is verlopen of al gebruikt. Vraag een nieuwe aan via «Wachtwoord vergeten».',
      });
    }
    const resetRow = row.rows[0];
    let organizationId = parsePositiveOrgId(resetRow.organization_id);
    if (!organizationId) {
      try {
        const u = await executeQuery(
          'SELECT organization_id FROM users WHERE id = ? LIMIT 1',
          [resetRow.user_id],
        );
        organizationId = parsePositiveOrgId(u.rows?.[0]?.organization_id);
      } catch (_) {
        organizationId = null;
      }
    }
    if (orgHintMismatch(organizationId, orgHint)) {
      return res.status(400).json({
        valid: false,
        error: 'Deze resetlink hoort niet bij deze vereniging. Open de link opnieuw vanuit de e-mail.',
      });
    }
    const orgInfo = organizationId ? await lookupOrganizationNameForReset(organizationId) : null;
    return res.json({
      valid: true,
      organizationId: organizationId || null,
      organizationName: orgInfo?.name || null,
    });
  } catch (error) {
    console.error('org-validate-reset-token error:', error);
    return res.status(500).json({ valid: false, error: 'Er ging iets mis. Probeer het later opnieuw.' });
  }
}

async function purgeExpiredOrgPasswordResets() {
  await executeQuery(
    `DELETE FROM org_password_resets
     WHERE expires_at <= NOW()
        OR created_at <= DATE_SUB(NOW(), INTERVAL 1 HOUR)`,
  );
}

async function purgeExpiredAppPasswordResets() {
  await executeQuery(
    `DELETE FROM app_password_resets
     WHERE expires_at <= NOW()
        OR created_at <= DATE_SUB(NOW(), INTERVAL 1 HOUR)`,
  );
}

app.post('/api/auth/org-reset-password', orgForgotPasswordRateLimiter, handleOrgResetPasswordRequest);
app.post('/auth/org-reset-password', orgForgotPasswordRateLimiter, handleOrgResetPasswordRequest);
app.post('/api/auth/org-validate-reset-token', orgForgotPasswordRateLimiter, handleOrgValidateResetTokenRequest);
app.post('/auth/org-validate-reset-token', orgForgotPasswordRateLimiter, handleOrgValidateResetTokenRequest);

const ADMIN_PANEL_ROLES = new Set(['admin', 'superadmin', 'editor']);

function isAdminPasswordResetEligible(u) {
  if (!u || !isMysqlUserActive(u.is_active)) return false;
  return ADMIN_PANEL_ROLES.has(String(u.role || '').toLowerCase());
}

function getAdminPanelPublicBaseUrl() {
  let base = (process.env.ADMIN_PANEL_URL || '').trim();
  if (!base) base = 'https://holwert.appenvloed.com/admin/';
  return base.replace(/\/?$/, '/');
}

async function ensureAdminPasswordResetsTable() {
  try {
    await executeQuery('SELECT 1 FROM admin_password_resets LIMIT 1');
    return;
  } catch (probeErr) {
    if (!isMysqlMissingTableError(probeErr)) {
      console.warn('ensureAdminPasswordResetsTable probe:', probeErr.message);
      return;
    }
  }
  await executeQuery(`
    CREATE TABLE IF NOT EXISTS admin_password_resets (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      token_hash CHAR(64) NOT NULL,
      expires_at DATETIME NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_admin_password_resets_user (user_id),
      KEY idx_admin_password_resets_token (token_hash)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

async function sendAdminPasswordResetEmailViaHosting({ toEmail, resetUrl }) {
  const esc = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const subject = 'Holwert: wachtwoord wijzigen (beheerderspaneel)';
  const html = `<p>Je hebt een nieuw wachtwoord aangevraagd voor het <strong>Holwert-beheerderspaneel</strong>.</p>
<p><a href="${esc(resetUrl)}">Klik hier om een nieuw wachtwoord in te stellen</a></p>
<p>Of kopieer deze link in je browser:<br><span style="word-break:break-all">${esc(resetUrl)}</span></p>
<p>Deze link is <strong>1 uur</strong> geldig. Als je dit niet zelf hebt aangevraagd, kun je deze e-mail negeren.</p>`;
  const text = `Je hebt een nieuw wachtwoord aangevraagd voor het Holwert-beheerderspaneel.

Open deze link om een nieuw wachtwoord in te stellen:
${resetUrl}

Deze link is 1 uur geldig. Als je dit niet zelf hebt aangevraagd, kun je deze e-mail negeren.`;
  return sendMailViaHosting({ toEmail, subject, html, text });
}

async function handleAdminForgotPasswordRequest(req, res) {
  const generic = {
    message:
      'Als dit e-mailadres bij ons bekend is voor het beheerderspaneel, ontvang je zo meteen een e-mail met een link om je wachtwoord te vernieuwen.',
  };
  try {
    const emailRaw = req.body?.email != null ? String(req.body.email).trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
      return res.status(200).json(generic);
    }
    const user = await findUserRowForOrgPasswordReset(emailRaw);
    if (!user || !isAdminPasswordResetEligible(user)) {
      console.log('[admin-forgot-password] geen reset-mail:', emailRaw);
      return res.status(200).json(generic);
    }
    await ensureAdminPasswordResetsTable();
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashOrgPasswordResetToken(rawToken);
    await executeQuery('DELETE FROM admin_password_resets WHERE user_id = ?', [user.id]);
    await executeInsert(
      'INSERT INTO admin_password_resets (user_id, token_hash, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 1 HOUR))',
      [user.id, tokenHash],
    );
    const resetUrl = `${getAdminPanelPublicBaseUrl()}?reset=${encodeURIComponent(rawToken)}`;
    const sent = await sendAdminPasswordResetEmailViaHosting({ toEmail: user.email, resetUrl });
    if (!sent.ok) {
      await executeQuery('DELETE FROM admin_password_resets WHERE user_id = ?', [user.id]).catch(() => {});
      console.warn('[admin-forgot-password] geen e-mail verstuurd:', sent.reason);
    }
    return res.status(200).json(generic);
  } catch (error) {
    const msg = String(error?.message || '');
    if (/disallowed table/i.test(msg) && /admin_password_resets/i.test(msg)) {
      return res.status(503).json({
        error: 'Wachtwoord-reset is tijdelijk niet beschikbaar. Upload db-proxy.php opnieuw (tabel admin_password_resets).',
        message: msg,
      });
    }
    console.error('admin-forgot-password error:', error);
    return res.status(500).json({
      error: 'Er ging iets mis. Probeer het later opnieuw.',
      message: error.message,
    });
  }
}

async function handleAdminResetPasswordRequest(req, res) {
  try {
    const token = req.body?.token != null ? String(req.body.token).trim() : '';
    const password = req.body?.password != null ? String(req.body.password) : '';
    if (!/^[a-f0-9]{64}$/i.test(token)) {
      return res.status(400).json({ error: 'Ongeldige of verlopen link.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Het wachtwoord moet minimaal 6 tekens zijn.' });
    }
    const tokenHash = hashOrgPasswordResetToken(token);
    await ensureAdminPasswordResetsTable();
    const row = await executeQuery(
      `SELECT r.user_id, u.role, u.is_active, u.email
       FROM admin_password_resets r
       INNER JOIN users u ON u.id = r.user_id
       WHERE r.token_hash = ?
         AND r.expires_at > NOW()
         AND r.created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)
       LIMIT 1`,
      [tokenHash],
    );
    const match = row.rows?.[0];
    if (!match || !isAdminPasswordResetEligible(match)) {
      return res.status(400).json({ error: 'Ongeldige of verlopen link. Vraag een nieuwe aan via «Wachtwoord vergeten».' });
    }
    const hashed = await bcrypt.hash(password, 10);
    const sameEmail = await executeQuery(
      'SELECT id, role, is_active FROM users WHERE LOWER(TRIM(email)) = LOWER(TRIM(?))',
      [match.email],
    );
    const ids = (sameEmail.rows || []).filter((u) => isAdminPasswordResetEligible(u)).map((u) => u.id);
    const targets = ids.length ? ids : [match.user_id];
    for (const id of targets) {
      await executeQuery('UPDATE users SET password_hash = ? WHERE id = ?', [hashed, id]);
    }
    await executeQuery('DELETE FROM admin_password_resets WHERE user_id = ?', [match.user_id]);
    return res.json({ message: 'Je wachtwoord is bijgewerkt. Je kunt nu inloggen.' });
  } catch (error) {
    console.error('admin-reset-password error:', error);
    return res.status(500).json({
      error: 'Er ging iets mis. Probeer het later opnieuw.',
      message: error.message,
    });
  }
}

app.post('/api/auth/admin-forgot-password', orgForgotPasswordRateLimiter, handleAdminForgotPasswordRequest);
app.post('/auth/admin-forgot-password', orgForgotPasswordRateLimiter, handleAdminForgotPasswordRequest);
app.post('/api/auth/admin-reset-password', orgForgotPasswordRateLimiter, handleAdminResetPasswordRequest);
app.post('/auth/admin-reset-password', orgForgotPasswordRateLimiter, handleAdminResetPasswordRequest);

function isAppPasswordResetEligible(u) {
  if (!u) return false;
  if (!isMysqlUserActive(u.is_active)) return false;
  const role = String(u.role || '').toLowerCase();
  if (role === 'admin' || role === 'superadmin' || role === 'editor') return false;
  const oid = u.organization_id != null ? parseInt(u.organization_id, 10) : NaN;
  if (!Number.isNaN(oid) && oid > 0) return false;
  return true;
}

async function findUserRowForAppPasswordReset(emailNormalized) {
  let userResult;
  try {
    userResult = await executeQuery(
      'SELECT id, email, role, is_active, organization_id FROM users WHERE LOWER(TRIM(email)) = ? LIMIT 1',
      [emailNormalized],
    );
  } catch (colErr) {
    userResult = await executeQuery(
      'SELECT id, email, role, is_active FROM users WHERE LOWER(TRIM(email)) = ? LIMIT 1',
      [emailNormalized],
    );
  }
  return userResult.rows?.[0] ?? null;
}

async function sendAppPasswordResetEmailViaHosting({ toEmail, code }) {
  const esc = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const subject = 'Holwert: wachtwoord wijzigen (app)';
  const html = `<p>Je hebt een nieuw wachtwoord aangevraagd voor de <strong>Holwert-app</strong>.</p>
<p>Je code: <strong style="font-size:1.35em;letter-spacing:0.12em">${esc(code)}</strong></p>
<p>Vul deze code in de app in bij «Wachtwoord vergeten» en kies een nieuw wachtwoord.</p>
<p>Deze code is <strong>1 uur</strong> geldig. Als je dit niet zelf hebt aangevraagd, kun je deze e-mail negeren.</p>`;
  const text = `Je hebt een nieuw wachtwoord aangevraagd voor de Holwert-app.

Je code: ${code}

Vul deze code in de app in bij Wachtwoord vergeten en kies een nieuw wachtwoord.
Deze code is 1 uur geldig. Als je dit niet zelf hebt aangevraagd, kun je deze e-mail negeren.`;

  return sendMailViaHosting({ toEmail, subject, html, text });
}

async function handleAppForgotPasswordRequest(req, res) {
  const generic = {
    message:
      'Als dit e-mailadres bij ons bekend is, ontvang je zo meteen een e-mail met een code om je wachtwoord te vernieuwen. Controleer ook je spam-map.',
  };
  try {
    const emailRaw =
      req.body?.email != null ? String(req.body.email).trim().toLowerCase() : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw)) {
      return res.status(200).json(generic);
    }
    const user = await findUserRowForAppPasswordReset(emailRaw);
    if (!user || !isAppPasswordResetEligible(user)) {
      console.log('[app-forgot-password] geen reset-mail (onbekend of geen app-account):', emailRaw);
      return res.status(200).json(generic);
    }
    await ensureAppPasswordResetsTable();
    await purgeExpiredAppPasswordResets().catch(() => {});
    const rawCode = String(crypto.randomInt(100000, 1000000));
    const tokenHash = hashOrgPasswordResetToken(rawCode);
    try {
      await executeQuery('DELETE FROM app_password_resets WHERE user_id = ?', [user.id]);
    } catch (delErr) {
      if (!isMysqlMissingTableError(delErr)) throw delErr;
      await ensureAppPasswordResetsTable();
    }
    await executeInsert(
      'INSERT INTO app_password_resets (user_id, token_hash, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 1 HOUR))',
      [user.id, tokenHash],
    );
    const sent = await sendAppPasswordResetEmailViaHosting({ toEmail: user.email, code: rawCode });
    if (!sent.ok) {
      await executeQuery('DELETE FROM app_password_resets WHERE user_id = ?', [user.id]).catch(() => {});
      console.warn('[app-forgot-password] geen e-mail verstuurd:', sent.reason, 'naar', user.email);
    } else {
      console.log('[app-forgot-password] reset-code verstuurd naar', user.email);
    }
    return res.status(200).json(generic);
  } catch (error) {
    const msg = String(error?.message || '');
    if (/disallowed table/i.test(msg) && /app_password_resets/i.test(msg)) {
      console.error('app-forgot-password: app_password_resets niet op proxy-whitelist');
      return res.status(503).json({
        error: 'Wachtwoord-reset is tijdelijk niet beschikbaar. De beheerder moet db-proxy.php bijwerken (tabel app_password_resets).',
        message: msg,
      });
    }
    console.error('app-forgot-password error:', error);
    return res.status(500).json({
      error: 'Er ging iets mis. Probeer het later opnieuw.',
      message: error.message,
    });
  }
}

async function handleAppResetPasswordRequest(req, res) {
  try {
    const emailRaw =
      req.body?.email != null ? String(req.body.email).trim().toLowerCase() : '';
    const code = req.body?.code != null ? String(req.body.code).trim().replace(/\s+/g, '') : '';
    const password = req.body?.password != null ? String(req.body.password) : '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Ongeldige code of e-mailadres.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Het wachtwoord moet minimaal 6 tekens zijn.' });
    }
    const user = await findUserRowForAppPasswordReset(emailRaw);
    if (!user || !isAppPasswordResetEligible(user)) {
      return res.status(400).json({ error: 'Ongeldige of verlopen code. Vraag een nieuwe aan via «Wachtwoord vergeten».' });
    }
    await purgeExpiredAppPasswordResets().catch(() => {});
    const tokenHash = hashOrgPasswordResetToken(code);
    const row = await executeQuery(
      `SELECT id FROM app_password_resets
       WHERE user_id = ? AND token_hash = ?
         AND expires_at > NOW()
         AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)
       LIMIT 1`,
      [user.id, tokenHash],
    );
    if (!row.rows.length) {
      return res.status(400).json({ error: 'Ongeldige of verlopen code. Vraag een nieuwe aan via «Wachtwoord vergeten».' });
    }
    const hashed = await bcrypt.hash(password, 10);
    await executeQuery('UPDATE users SET password_hash = ? WHERE id = ?', [hashed, user.id]);
    await executeQuery('DELETE FROM app_password_resets WHERE user_id = ?', [user.id]);
    return res.json({ message: 'Je wachtwoord is bijgewerkt. Je kunt nu inloggen.' });
  } catch (error) {
    console.error('app-reset-password error:', error);
    return res.status(500).json({
      error: 'Er ging iets mis. Probeer het later opnieuw.',
      message: error.message,
    });
  }
}

app.post('/api/auth/forgot-password', orgForgotPasswordRateLimiter, handleAppForgotPasswordRequest);
app.post('/auth/forgot-password', orgForgotPasswordRateLimiter, handleAppForgotPasswordRequest);
app.post('/api/auth/reset-password', orgForgotPasswordRateLimiter, handleAppResetPasswordRequest);
app.post('/auth/reset-password', orgForgotPasswordRateLimiter, handleAppResetPasswordRequest);

// Register handler (gebruikt voor beide route-varianten i.v.m. Vercel path-handling)
const handleRegister = async (req, res) => {
  try {
    const { email, password, first_name, last_name, phone, relationship_with_holwert } = req.body;

    if (!email || !password || !first_name || !last_name) {
      return res.status(400).json({
        error: 'Email, wachtwoord, voornaam en achternaam zijn verplicht',
        field: 'general'
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        error: 'Wachtwoord moet minimaal 6 tekens zijn',
        field: 'password'
      });
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({
        error: 'Ongeldig e-mailadres',
        field: 'email'
      });
    }

    const existing = await executeQuery('SELECT id FROM users WHERE email = ?', [email]);
    if (existing.rows.length > 0) {
      return res.status(409).json({
        error: 'Dit e-mailadres is al geregistreerd',
        field: 'email'
      });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const insertResult = await executeInsert(
      `INSERT INTO users (email, password_hash, first_name, last_name, role, is_active, relationship_with_holwert)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [email.trim(), hashedPassword, first_name.trim(), last_name.trim(), 'user', true, relationship_with_holwert || null]
    );

    const userId = insertResult.insertId || insertResult.rows?.[0]?.id;
    if (!userId) {
      return res.status(500).json({ error: 'Registratie mislukt', message: 'Kon gebruiker niet aanmaken' });
    }

    // Genereer profielnummer
    const profileNumber = String(userId).padStart(4, '0');
    try {
      await executeQuery('UPDATE users SET profile_number = ? WHERE id = ?', [profileNumber, userId]);
    } catch (pnErr) {
      console.warn('profile_number update failed (column may not exist):', pnErr.message);
    }

    let userResult;
    try {
      userResult = await executeQuery(
        'SELECT id, email, first_name, last_name, profile_image_url, profile_number, relationship_with_holwert, created_at, updated_at, role FROM users WHERE id = ?',
        [userId]
      );
    } catch (colErr) {
      userResult = await executeQuery(
        'SELECT id, email, first_name, last_name, role FROM users WHERE id = ?',
        [userId]
      );
    }
    const user = userResult.rows[0];

    const token = jwt.sign(
      { userId: user.id, email: user.email, role: user.role },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    if (req.appVersion || req.appPlatform) {
      recordUserAppClientIfNeeded(userId, req.appVersion, req.appPlatform).catch(() => {});
    }

    res.status(201).json({
      message: 'Account aangemaakt',
      token,
      user: {
        id: user.id,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        profile_picture: user.profile_image_url || null,
        profile_image_url: user.profile_image_url || null,
        profile_number: user.profile_number ?? null,
        relationship_with_holwert: user.relationship_with_holwert ?? null,
        created_at: user.created_at ?? null,
        updated_at: user.updated_at ?? null,
        role: user.role
      }
    });
  } catch (error) {
    const isDuplicateEmail = error.code === '23505' || error.code === 'ER_DUP_ENTRY' || error.errno === 1062 ||
      error.code === '23000' || error.code === 23000 ||
      (error.message && (error.message.includes('Duplicate entry') || error.message.includes('1062')));
    if (isDuplicateEmail) {
      return res.status(409).json({ error: 'Dit e-mailadres is al geregistreerd', field: 'email' });
    }
    console.error('Register error:', error);
    res.status(500).json({
      error: 'Registratie mislukt',
      message: error.message
    });
  }
};

app.post('/api/auth/register', loginRateLimiter, handleRegister);
app.post('/auth/register', loginRateLimiter, handleRegister);

// Verify token and return current user info (for debugging roles)
app.get('/api/auth/verify', authenticateToken, (req, res) => {
    res.json({
    valid: true,
    user: req.user,
    role: req.user && req.user.role ? req.user.role : null,
    issuedAt: new Date().toISOString()
  });
});

// Get current user profile (authenticated, zonder profile_image_url in SELECT i.v.m. oude DB)
app.get('/api/auth/profile', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    let result;
    try {
      result = await executeQuery(
        'SELECT id, email, first_name, last_name, profile_image_url, profile_number, role, relationship_with_holwert, organization_id, created_at, updated_at FROM users WHERE id = ?',
        [userId]
      );
    } catch (colErr) {
      try {
        result = await executeQuery(
          'SELECT id, email, first_name, last_name, profile_image_url, profile_number, role, relationship_with_holwert, created_at, updated_at FROM users WHERE id = ?',
          [userId]
        );
      } catch (colErr2) {
        result = await executeQuery(
          'SELECT id, email, first_name, last_name, role, created_at, updated_at FROM users WHERE id = ?',
          [userId]
        );
      }
    }
    if (!result.rows.length) {
      return res.status(404).json({ error: 'User not found' });
    }
    const user = result.rows[0];
    const organizationId = user.organization_id != null ? parseInt(user.organization_id, 10) : null;
    res.json({
      user: {
        id: user.id,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        profile_picture: user.profile_image_url ?? null,
        profile_image_url: user.profile_image_url ?? null,
        profile_number: user.profile_number ?? null,
        relationship_with_holwert: user.relationship_with_holwert ?? null,
        role: user.role,
        ...(organizationId != null && !isNaN(organizationId) ? { organization_id: organizationId } : {}),
        created_at: user.created_at,
        updated_at: user.updated_at
      }
    });
  } catch (error) {
    console.error('Get profile error:', error);
    res.status(500).json({ error: 'Failed to get profile', message: error.message });
  }
});

// Update current user profile (authenticated, own profile only)
app.put('/api/auth/profile', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    let raw = req.body;
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch(e) { raw = {}; } }
    raw = raw || {};
    const first_name = raw.first_name;
    const last_name = raw.last_name;
    const profile_image_url = raw.profile_image_url ?? raw.profileImageUrl ?? raw.imageUrl ?? raw.url;
    const profile_picture = raw.profile_picture ?? raw.profilePicture ?? profile_image_url;

    const sets = [];
    const params = [];
    const push = (v) => { params.push(v); return '?'; };

    if (first_name !== undefined) { sets.push(`first_name = ${push(first_name)}`); }
    if (last_name !== undefined) { sets.push(`last_name = ${push(last_name)}`); }
    const imageUrl = profile_image_url ?? profile_picture;
    const hasImageUpdate = imageUrl !== undefined;
    let oldImageUrl = null;
    if (hasImageUpdate) {
      sets.push(`profile_image_url = ${push(imageUrl)}`);
      try {
        const oldResult = await executeQuery('SELECT profile_image_url FROM users WHERE id = ?', [userId]);
        oldImageUrl = oldResult.rows?.[0]?.profile_image_url ?? null;
      } catch (e) { /* kolom bestaat mogelijk niet */ }
    }

    if (!sets.length) {
      // Geen velden om te updaten: gewoon huidige user teruggeven (geen 400)
      let currentResult;
      try {
        currentResult = await executeQuery(
          'SELECT id, email, first_name, last_name, profile_image_url, profile_number, role, created_at, updated_at FROM users WHERE id = ?',
          [userId]
        );
      } catch (colErr) {
        currentResult = await executeQuery(
          'SELECT id, email, first_name, last_name, role, created_at, updated_at FROM users WHERE id = ?',
          [userId]
        );
      }
      const cu = currentResult.rows?.[0];
      if (!cu) return res.status(404).json({ error: 'User not found' });
      return res.json({
        user: {
          id: cu.id, email: cu.email, first_name: cu.first_name, last_name: cu.last_name,
          profile_picture: cu.profile_image_url ?? null, profile_image_url: cu.profile_image_url ?? null,
          profile_number: cu.profile_number ?? null, role: cu.role,
          created_at: cu.created_at, updated_at: cu.updated_at
        }
      });
    }

    params.push(userId);
    try {
      await executeQuery(
        `UPDATE users SET ${sets.join(', ')}, updated_at = NOW() WHERE id = ?`,
        params
      );
    } catch (updateErr) {
      // Kolom profile_image_url bestaat nog niet in oude DB: opnieuw proberen zonder dat veld
      const msg = updateErr.message || '';
      if (hasImageUpdate && (msg.includes('profile_image_url') || msg.includes('1054') || msg.includes('Unknown column'))) {
        const setsFallback = [];
        const paramsFallback = [];
        const pushF = (v) => { paramsFallback.push(v); return '?'; };
        if (first_name !== undefined) { setsFallback.push(`first_name = ${pushF(first_name)}`); }
        if (last_name !== undefined) { setsFallback.push(`last_name = ${pushF(last_name)}`); }
        if (!setsFallback.length) {
          return res.status(400).json({ error: 'No fields to update' });
        }
        paramsFallback.push(userId);
        await executeQuery(
          `UPDATE users SET ${setsFallback.join(', ')}, updated_at = NOW() WHERE id = ?`,
          paramsFallback
        );
        // Foto niet in DB opgeslagen, maar we geven de URL wel terug zodat de app hem kan tonen
      } else {
        throw updateErr;
      }
    }

    const fetchResult = await executeQuery(
      'SELECT id, email, first_name, last_name, profile_image_url, profile_number, role, created_at, updated_at FROM users WHERE id = ?',
      [userId]
    );
    if (!fetchResult.rows.length) {
      return res.status(404).json({ error: 'User not found' });
    }
    const user = fetchResult.rows[0];
    const profilePic = user.profile_image_url ?? imageUrl ?? null;

    if (hasImageUpdate && oldImageUrl && oldImageUrl !== profilePic) {
      deleteOldProfileImage(oldImageUrl).catch(() => {});
    }

    res.json({
      user: {
        id: user.id,
        email: user.email,
        first_name: user.first_name,
        last_name: user.last_name,
        profile_picture: profilePic,
        profile_image_url: profilePic,
        profile_number: user.profile_number ?? null,
        role: user.role,
        created_at: user.created_at,
        updated_at: user.updated_at
      }
    });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ error: 'Failed to update profile', message: error.message });
  }
});

// ===== ADMIN ENDPOINTS =====

async function fetchAdminStatsCounts() {
  const baseQuery = `
    SELECT 
      (SELECT COUNT(*) FROM users) as users_count,
      (SELECT COUNT(*) FROM users
        WHERE LOWER(TRIM(COALESCE(role, ''))) = 'user'
          AND relationship_with_holwert IS NOT NULL
          AND TRIM(relationship_with_holwert) != '') as app_users_count,
      (SELECT COUNT(*) FROM users
        WHERE organization_id IS NOT NULL AND organization_id > 0
          AND LOWER(TRIM(COALESCE(role, ''))) = 'user'
          AND (relationship_with_holwert IS NULL OR TRIM(relationship_with_holwert) = '')) as org_dashboard_users_count,
      (SELECT COUNT(*) FROM organizations) as organizations_count,
      (SELECT COUNT(*) FROM news) as news_count,
      (SELECT COUNT(*) FROM events) as events_count,
      (SELECT COUNT(*) FROM events WHERE GREATEST(event_date, COALESCE(event_end_date, event_date)) < CURDATE()) as events_past_count,
      (SELECT COUNT(*) FROM events WHERE GREATEST(event_date, COALESCE(event_end_date, event_date)) >= CURDATE()) as events_upcoming_count
  `;
  try {
    const result = await executeQuery(baseQuery);
    return attachPublicContentTotals(result.rows[0] || {});
  } catch (err) {
    if (!isMysqlMissingColumnError(err)) throw err;
    const fallback = await executeQuery(`
      SELECT 
        (SELECT COUNT(*) FROM users) as users_count,
        (SELECT COUNT(*) FROM users WHERE LOWER(TRIM(COALESCE(role, ''))) = 'user') as app_users_count,
        (SELECT COUNT(*) FROM users
          WHERE organization_id IS NOT NULL AND organization_id > 0
            AND LOWER(TRIM(COALESCE(role, ''))) = 'user') as org_dashboard_users_count,
        (SELECT COUNT(*) FROM organizations) as organizations_count,
        (SELECT COUNT(*) FROM news) as news_count,
        (SELECT COUNT(*) FROM events) as events_count,
        (SELECT COUNT(*) FROM events WHERE GREATEST(event_date, COALESCE(event_end_date, event_date)) < CURDATE()) as events_past_count,
        (SELECT COUNT(*) FROM events WHERE GREATEST(event_date, COALESCE(event_end_date, event_date)) >= CURDATE()) as events_upcoming_count
    `);
    return attachPublicContentTotals(fallback.rows[0] || {});
  }
}

async function attachPublicContentTotals(row) {
  const out = { ...(row || {}) };
  try {
    await ensurePublicContentTotals();
    const totals = await executeQuery(
      'SELECT news_total, events_total FROM public_content_totals WHERE id = 1 LIMIT 1'
    );
    out.news_total = totals.rows?.[0]?.news_total;
    out.events_total = totals.rows?.[0]?.events_total;
  } catch (error) {
    console.warn('[admin stats] totalen:', error.message);
  }
  return out;
}

let _publicTotalsReady = false;

async function ensurePublicContentTotals() {
  if (_publicTotalsReady) return;
  await executeQuery(`
    CREATE TABLE IF NOT EXISTS public_content_totals (
      id TINYINT NOT NULL PRIMARY KEY,
      news_total INT NOT NULL DEFAULT 0,
      events_total INT NOT NULL DEFAULT 0
    )
  `);
  try {
    await executeQuery(`
      INSERT INTO public_content_totals (id, news_total, events_total)
      SELECT 1, n.cnt, e.cnt
      FROM (SELECT COUNT(*) AS cnt FROM news) n
      CROSS JOIN (SELECT COUNT(*) AS cnt FROM events) e
      WHERE NOT EXISTS (SELECT 1 FROM public_content_totals WHERE id = 1)
    `);
  } catch (error) {
    const msg = String(error.message || '');
    if (!/duplicate/i.test(msg) && !msg.includes('1062')) throw error;
  }
  _publicTotalsReady = true;
}

/** Telt een nieuw nieuwsbericht of agendapunt. Verwijderen verlaagt dit getal niet. */
async function bumpPublicContentTotal(kind) {
  const column = kind === 'events' ? 'events_total' : 'news_total';
  try {
    await ensurePublicContentTotals();
    await executeQuery(
      `UPDATE public_content_totals SET ${column} = ${column} + 1 WHERE id = 1`
    );
  } catch (error) {
    console.warn('[public stats] teller niet bijgewerkt:', error.message);
  }
}

function mapAdminStatsRow(row) {
  const totalUsers = parseInt(row.users_count, 10) || 0;
  const appUsers = parseInt(row.app_users_count, 10) || 0;
  const orgDashboardUsers = parseInt(row.org_dashboard_users_count, 10) || 0;
  return {
    users: totalUsers,
    app_users: appUsers,
    org_dashboard_users: orgDashboardUsers,
    organizations: parseInt(row.organizations_count, 10) || 0,
    news: parseInt(row.news_count, 10) || 0,
    events: parseInt(row.events_count, 10) || 0,
    news_total: Math.max(Number(row.news_total) || 0, parseInt(row.news_count, 10) || 0),
    events_total: Math.max(Number(row.events_total) || 0, parseInt(row.events_count, 10) || 0),
    events_past: parseInt(row.events_past_count, 10) || 0,
    events_upcoming: parseInt(row.events_upcoming_count, 10) || 0,
  };
}

// Get admin dashboard in one request (stats + moderation counts) - fastest admin load
app.get('/api/admin/dashboard', authenticateToken, async (req, res) => {
  try {
    const cacheKey = getCacheKey('/api/admin/dashboard');
    const cached = getCached(cacheKey);
    if (cached) {
      return res.json(cached);
    }
    const statsRow = await fetchAdminStatsCounts();
    const pendingResult = await executeQuery(`
      SELECT
        (SELECT COUNT(*) FROM organizations WHERE is_approved = false) as pending_orgs,
        (SELECT COUNT(*) FROM events WHERE is_published = false) as pending_events
    `);
    const pendingRow = pendingResult.rows[0] || {};
    const pendingOrgs = parseInt(pendingRow.pending_orgs, 10) || 0;
    const pendingEvents = parseInt(pendingRow.pending_events, 10) || 0;
    const payload = {
      stats: mapAdminStatsRow(statsRow),
      moderation: {
        count: pendingOrgs + pendingEvents,
        organizations: pendingOrgs,
        news: 0,
        events: pendingEvents
      }
    };
    setCache(cacheKey, payload, CACHE_TTL.stats);
    res.json(payload);
  } catch (error) {
    try {
      const statsRow = await fetchAdminStatsCounts();
      const pendingResult = await executeQuery(`
        SELECT (SELECT COUNT(*) FROM organizations WHERE is_approved = false) as pending_orgs
      `);
      const pendingOrgs = parseInt(pendingResult.rows[0]?.pending_orgs, 10) || 0;
      const payload = {
        stats: mapAdminStatsRow(statsRow),
        moderation: {
          count: pendingOrgs,
          organizations: pendingOrgs,
          news: 0,
          events: 0
        }
      };
      setCache(getCacheKey('/api/admin/dashboard'), payload, CACHE_TTL.stats);
      return res.json(payload);
    } catch (e) {
      console.error('Get admin dashboard error:', error);
      res.status(500).json({ error: 'Failed to get dashboard', message: error.message });
    }
  }
});

// Get admin dashboard statistics - OPTIMIZED: Single query + caching
app.get('/api/admin/stats', authenticateToken, async (req, res) => {
  try {
    const cacheKey = getCacheKey('/api/admin/stats');
    const cached = getCached(cacheKey);
    
    if (cached) {
      return res.json(cached);
    }
    
    const row = await fetchAdminStatsCounts();
    const stats = mapAdminStatsRow(row);
    
    setCache(cacheKey, stats, CACHE_TTL.stats);
    res.json(stats);
  } catch (error) {
    console.error('Get admin stats error:', error);
    res.status(500).json({ error: 'Failed to get stats', message: error.message });
  }
});

// Get moderation count (admin) - OPTIMIZED: Single query + caching
app.get('/api/admin/moderation/count', authenticateToken, async (req, res) => {
  try {
    const cacheKey = getCacheKey('/api/admin/moderation/count');
    const cached = getCached(cacheKey);
    
    if (cached) {
      res.setHeader('Cache-Control', 'private, no-store');
      return res.json(cached);
    }
    
    // Single query to get all pending counts at once
    const result = await executeQuery(`
      SELECT 
        (SELECT COUNT(*) FROM organizations WHERE is_approved = false) as orgs_count,
        (SELECT COUNT(*) FROM events WHERE is_published = false) as events_count
    `);
    
    const row = result.rows[0] || {};
    const orgs = parseInt(row.orgs_count) || 0;
    const events = parseInt(row.events_count) || 0;
    const response = { count: orgs + events, organizations: orgs, news: 0, events };
    setCache(cacheKey, response, CACHE_TTL.moderation);
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(response);
  } catch (error) {
    // If events table doesn't exist, try without it
    try {
      const result = await executeQuery(`
        SELECT 
          (SELECT COUNT(*) FROM organizations WHERE is_approved = false) as orgs_count
      `);
      const row = result.rows[0] || {};
      const orgs = parseInt(row.orgs_count) || 0;
      const response = { count: orgs, organizations: orgs, news: 0, events: 0 };
      setCache(getCacheKey('/api/admin/moderation/count'), response, CACHE_TTL.moderation);
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(response);
    } catch (e) {
      console.error('Get moderation count error:', error);
      res.status(500).json({ error: 'Failed to get moderation count', message: error.message });
    }
  }
});

// Get all pending items for moderation (admin)
app.get('/api/admin/pending', authenticateToken, async (req, res) => {
  try {
    let orgsResult = { rows: [] };
    let eventsResult = { rows: [] };
    
    try {
      orgsResult = await executeQuery(`
        SELECT id, name, description, email as contact_email, is_approved, created_at, 
               'organization' as type
        FROM organizations 
        WHERE is_approved = false 
        ORDER BY created_at DESC 
        LIMIT 10
      `);
    } catch (e) {
      console.warn('Error fetching pending organizations:', e.message);
    }
    
    try {
      eventsResult = await executeQuery(`
        SELECT e.id, e.title as name, e.description, e.is_published, e.created_at,
               'event' as type, u.first_name, u.last_name
        FROM events e
        LEFT JOIN users u ON e.organizer_id = u.id
        WHERE e.is_published = false
        ORDER BY e.event_date DESC
        LIMIT 10
      `);
    } catch (e) {
      // Events table might not exist, that's OK
      console.warn('Error fetching pending events (table might not exist):', e.message);
    }

    res.json({
      organizations: orgsResult.rows,
      news: [],
      events: eventsResult.rows
    });
  } catch (error) {
    console.error('Get pending items error:', error);
    res.status(500).json({ error: 'Failed to get pending items', message: error.message });
  }
});

// Get all news articles (admin)
app.get('/api/admin/news', authenticateToken, async (req, res) => {
  try {
    await ensureNewsColumns();
    const { page = 1, limit = 20, status, category, minimal, organization_id } = req.query;
    const offset = (page - 1) * limit;
    const isMinimal = minimal === '1' || minimal === 'true';
    const orgIdFilter = organization_id != null && String(organization_id).trim() !== ''
      ? parseInt(organization_id, 10)
      : null;

    const contentField = isMinimal ? 'NULL as content' : 'n.content';
    const imageField = isMinimal ? 'n.image_url' : 'n.image_url';
    let query = `
      SELECT n.id, n.title, ${contentField}, n.excerpt, n.category, n.custom_category, ${imageField}, 
             n.is_published, n.open_count, n.user_open_count, n.author_id, n.organization_id, n.created_at, n.updated_at,
             COALESCE(n.published_at, n.created_at) as published_at,
             u.first_name, u.last_name, o.name as organization_name, o.logo_url as organization_logo
      FROM news n
      LEFT JOIN users u ON n.author_id = u.id
      LEFT JOIN organizations o ON n.organization_id = o.id
      WHERE 1=1
    `;
    const params = [];

    if (orgIdFilter && !Number.isNaN(orgIdFilter)) {
      params.push(orgIdFilter);
      query += ` AND n.organization_id = ?`;
    }

    if (status) {
      params.push(status);
      query += ` AND n.status = ?`;
    }

    if (category) {
      params.push(category);
      query += ` AND n.category = ?`;
    }

    // Sorteer op published_at (publicatiedatum), fallback naar created_at; id voor stabiele paginering
    query += ` ORDER BY COALESCE(n.published_at, n.created_at) DESC, n.id DESC LIMIT ? OFFSET ?`;
    params.push(parseInt(limit));
    params.push(parseInt(offset));

    const result = await executeQuery(query, params);

    // Get total count
    let countQuery = 'SELECT COUNT(*) as total FROM news n WHERE 1=1';
    const countParams = [];

    if (orgIdFilter && !Number.isNaN(orgIdFilter)) {
      countParams.push(orgIdFilter);
      countQuery += ` AND n.organization_id = ?`;
    }
    
    if (status) {
      countParams.push(status);
      countQuery += ` AND n.status = ?`;
    }
    
    if (category) {
      countParams.push(category);
      countQuery += ` AND n.category = ?`;
    }

    const countResult = await executeQuery(countQuery, countParams);

    res.json({
      news: result.rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: parseInt(countResult.rows[0].total),
        pages: Math.ceil(countResult.rows[0].total / limit)
      }
    });

  } catch (error) {
    console.error('Get admin news error:', error);
    res.status(500).json({
      error: 'Failed to get news articles',
      message: error.message
    });
  }
});

// Get single news article (admin) - same as public endpoint but with auth
app.get('/api/admin/news/:id', authenticateToken, async (req, res) => {
  try {
    await ensureNewsColumns();
    const { id } = req.params;

    const result = await executeQuery(`
      SELECT n.id, n.title, COALESCE(n.content, '') as content, n.excerpt, n.image_url, n.youtube_url, n.source_name, n.source_url, n.pdf_url, n.reactions_open, n.linked_event_id, n.gallery_json, n.organization_id,
             n.created_at, n.updated_at, 
             COALESCE(n.published_at, n.created_at) as published_at,
             n.category, n.custom_category, n.is_published, n.show_on_website,
             u.first_name, u.last_name, o.name as organization_name, o.logo_url as organization_logo
      FROM news n
      LEFT JOIN users u ON n.author_id = u.id
      LEFT JOIN organizations o ON n.organization_id = o.id
      WHERE n.id = ?
    `, [id]);

    if (result.rows.length === 0) {
      return res.status(404).json({
        error: 'Article not found'
      });
    }

    const article = result.rows[0];

    // Use image_url directly - no more base64 processing!
    const imageVariants = {
          original: article.image_url,
          full: article.image_url,
          large: article.image_url,
          medium: article.image_url,
          thumbnail: article.image_url
        };

    const linked_event = await fetchPublicLinkedEvent(article.linked_event_id);

    res.json({
      article: {
        ...article,
        pdf_url: article.pdf_url ? publicHostedPdfUrl(article.pdf_url) : article.pdf_url,
        gallery: parseNewsGalleryFromRow(article.gallery_json),
        image_variants: imageVariants,
        linked_event,
      }
    });

  } catch (error) {
    console.error('Get admin news article error:', error);
    res.status(500).json({
      error: 'Failed to get news article',
      message: error.message
    });
  }
});

// Update news article (admin) - allows changing organization
app.put('/api/admin/news/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureNewsColumns();
    const { id } = req.params;
    const { title, content, category, custom_category, organization_id, image_url, youtube_url, source_name, source_url, pdf_url, image_data, is_published, published_at, reactions_open, linked_event_id, gallery } = req.body;

    const prevNews = await executeQuery(
      'SELECT pdf_url, is_published, organization_id FROM news WHERE id = ? LIMIT 1',
      [id]
    );
    const oldPdfUrl = prevNews.rows?.[0]?.pdf_url || null;
    const wasPublished = !!prevNews.rows?.[0]?.is_published;

    // Validation
    if (!title || !content) {
      return res.status(400).json({
        error: 'Title and content are required'
      });
    }

    // Handle category logic
    let finalCategory = category || 'dorpsnieuws';
    let finalCustomCategory = null;
    
    if (category === 'overig' && custom_category) {
      finalCustomCategory = custom_category;
    }

    // Build update query dynamically to handle optional fields (MySQL syntax)
    let updateFields = [];
    let values = [];

    updateFields.push(`title = ?`);
    values.push(title);

    updateFields.push(`content = ?`);
    values.push(content);

    updateFields.push(`excerpt = ?`);
    values.push(null);

    updateFields.push(`category = ?`);
    values.push(finalCategory);

    updateFields.push(`custom_category = ?`);
    values.push(finalCustomCategory);

    updateFields.push(`organization_id = ?`);
    values.push(organization_id || null);

    if (image_url !== undefined) {
      updateFields.push(`image_url = ?`);
      values.push(image_url || null);
    }

    if (youtube_url !== undefined) {
      updateFields.push(`youtube_url = ?`);
      values.push(youtube_url || null);
    }

    if (source_name !== undefined) {
      updateFields.push(`source_name = ?`);
      values.push(source_name || null);
    }

    if (source_url !== undefined) {
      updateFields.push(`source_url = ?`);
      values.push(source_url || null);
    }

    if (pdf_url !== undefined) {
      updateFields.push(`pdf_url = ?`);
      values.push(pdf_url || null);
    }

    {
      const linkedId = normalizeLinkedEventId(linked_event_id);
      if (linkedId !== undefined) {
        updateFields.push(`linked_event_id = ?`);
        values.push(linkedId);
      }
    }

    {
      const gallerySer = serializeNewsGallery(gallery !== undefined ? gallery : req.body.gallery_json);
      if (gallerySer !== undefined) {
        updateFields.push(`gallery_json = ?`);
        values.push(gallerySer);
      }
    }

    if (reactions_open !== undefined) {
      updateFields.push(`reactions_open = ?`);
      values.push(reactionsOpenFlag(reactions_open) ? 1 : 0);
    }

    if (image_data !== undefined) {
      updateFields.push(`image_data = ?`);
      values.push(image_data || null);
    }

    if (is_published !== undefined) {
      updateFields.push(`is_published = ?`);
      values.push(is_published);
      // Bij depubliceren: push-claim resetten zodat een latere herpublicatie wél mag pushen
      if (is_published === false) {
        updateFields.push('followers_notified_at = NULL');
      }
    }

    if (req.body.show_on_website !== undefined) {
      updateFields.push('show_on_website = ?');
      values.push(parseBoolFlag(req.body.show_on_website) === false ? 0 : 1);
    }
    
    // Handle published_at: gebruik waarde uit request, of zet automatisch bij publicatie
    if (published_at !== undefined && published_at !== null && published_at !== '') {
      // Gebruik de opgegeven publicatiedatum (formaat: YYYY-MM-DD HH:MM:SS)
      // MySQL accepteert dit formaat direct, maar we gebruiken STR_TO_DATE voor zekerheid
      updateFields.push(`published_at = STR_TO_DATE(?, '%Y-%m-%d %H:%i:%s')`);
      values.push(published_at);
    } else if (is_published === true) {
      // Als artikel wordt gepubliceerd maar geen datum is opgegeven, gebruik NOW()
      // Alleen als published_at nog NULL is (nieuwe publicatie)
      updateFields.push(`published_at = COALESCE(published_at, NOW())`);
    } else if (is_published === false) {
      // Optioneel: zet published_at op NULL wanneer artikel wordt gedepubliceerd
      // Laat dit uit voor nu, zodat historische data behouden blijft
    }

    updateFields.push('updated_at = NOW()');

    values.push(id);
    
    // MySQL: geen RETURNING, gebruik separate SELECT
    try {
      await executeQuery(`UPDATE news SET ${updateFields.join(', ')} WHERE id = ?`, values);
    } catch (updateError) {
      // Als published_at kolom niet bestaat, verwijder die uit updateFields en probeer opnieuw
      if (updateError.message && updateError.message.includes('published_at')) {
        console.log('⚠️ published_at kolom bestaat nog niet, update zonder published_at');
        const fieldsWithoutPublishedAt = updateFields.filter(f => !f.includes('published_at'));
        await executeQuery(`UPDATE news SET ${fieldsWithoutPublishedAt.join(', ')} WHERE id = ?`, values.filter((v, i) => !updateFields[i].includes('published_at')));
      } else {
        throw updateError;
      }
    }
    
    const result = await executeQuery(
      'SELECT id, title, COALESCE(content, \'\') as content, excerpt, category, custom_category, organization_id, image_url, is_published, COALESCE(published_at, created_at) as published_at, author_id, created_at, updated_at FROM news WHERE id = ? LIMIT 1',
      [id]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Article not found' });
    }

    // Invalidate cache for news endpoints
    invalidateCache('/api/news');
    invalidateCache(`/api/news/${id}`);
    invalidateCache('/api/featured');
    invalidateCache('/api/admin/news');
    invalidateCache('/api/admin/dashboard');

    if (pdf_url !== undefined) {
      const newPdfUrl = pdf_url || null;
      if (oldPdfUrl && oldPdfUrl !== newPdfUrl) {
        cleanupHostedPdfIfUnreferenced(oldPdfUrl).catch(() => {});
      }
    }

    const updatedArticle = result.rows[0];
    const orgIdForPush = updatedArticle.organization_id ?? organization_id;
    const nowPublished = !!updatedArticle.is_published;
    if (wasPublished && !nowPublished) {
      await websiteSync.recordDeletion('news', id);
    } else if (nowPublished) {
      websiteSync.notifyWebsite({
        type: 'news',
        id: Number(id),
        action: wasPublished ? 'updated' : 'created',
        organization_id: orgIdForPush,
      });
    }
    const scheduledForLater =
      nowPublished && isNewsPublishAtInFuture(updatedArticle.published_at);
    if (nowPublished && orgIdForPush && !wasPublished && !scheduledForLater) {
      await awaitPushSafe('news update→publish', () =>
        notifyFollowersOfNewsArticle(orgIdForPush, updatedArticle.id, updatedArticle.title),
      );
    } else if (scheduledForLater && !wasPublished) {
      console.log(
        `[news] push uitgesteld (gepland) newsId=${updatedArticle.id} at=${updatedArticle.published_at}`
      );
    }

    res.json({
      message: scheduledForLater
        ? 'Article scheduled successfully'
        : 'Article updated successfully',
      article: updatedArticle,
      scheduled: scheduledForLater,
    });

  } catch (error) {
    console.error('Update admin news error:', error);
    res.status(500).json({
      error: 'Failed to update article',
      message: error.message
    });
  }
});

// Publiceren vanuit moderatie (alleen is_published + published_at)
app.post('/api/admin/news/:id/publish', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const prevResult = await executeQuery(
      'SELECT title, organization_id, is_published FROM news WHERE id = ? LIMIT 1',
      [id]
    );
    if (!prevResult.rows?.length) {
      return res.status(404).json({ error: 'Artikel niet gevonden' });
    }
    const prevArticle = prevResult.rows[0];
    const wasPublished = !!prevArticle.is_published;

    let upd;
    try {
      upd = await executeQuery(
        `UPDATE news SET is_published = true, published_at = COALESCE(published_at, NOW()), updated_at = NOW() WHERE id = ?`,
        [id],
      );
    } catch (e) {
      if (e.message && String(e.message).includes('published_at')) {
        upd = await executeQuery(
          `UPDATE news SET is_published = true, updated_at = NOW() WHERE id = ?`,
          [id],
        );
      } else {
        throw e;
      }
    }
    if (!upd.rowCount) {
      return res.status(404).json({ error: 'Artikel niet gevonden' });
    }
    let publishedAt = null;
    try {
      const after = await executeQuery(
        'SELECT COALESCE(published_at, created_at) as published_at FROM news WHERE id = ? LIMIT 1',
        [id],
      );
      publishedAt = after.rows?.[0]?.published_at || null;
    } catch {
      /* ignore */
    }
    const scheduledForLater = isNewsPublishAtInFuture(publishedAt);
    if (!wasPublished && prevArticle.organization_id && !scheduledForLater) {
      await awaitPushSafe('news publish', () =>
        notifyFollowersOfNewsArticle(
          prevArticle.organization_id,
          id,
          prevArticle.title,
        ),
      );
    } else if (scheduledForLater) {
      console.log(`[news] push uitgesteld (gepland) newsId=${id} at=${publishedAt}`);
    }
    if (!scheduledForLater) {
      websiteSync.notifyWebsite({
        type: 'news',
        id: Number(id),
        action: wasPublished ? 'updated' : 'created',
        organization_id: prevArticle.organization_id,
      });
    }
    invalidateCache('/api/news');
    invalidateCache(`/api/news/${id}`);
    invalidateCache('/api/featured');
    invalidateCache('/api/admin/news');
    invalidateCache('/api/admin/moderation/count');
    invalidateCache('/api/admin/dashboard');
    invalidateCache('/api/admin/pending');
    res.json({
      message: scheduledForLater ? 'Nieuws ingepland' : 'Nieuws gepubliceerd',
      scheduled: scheduledForLater,
    });
  } catch (error) {
    console.error('Publish news error:', error);
    res.status(500).json({ error: 'Publiceren mislukt', message: error.message });
  }
});

// Delete news article (admin)
app.delete('/api/admin/news/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const prev = await executeQuery(
      'SELECT pdf_url, source_url, organization_id FROM news WHERE id = ? LIMIT 1',
      [id],
    );
    const row = prev.rows?.[0];
    const oldPdfUrl = row?.pdf_url || null;
    if (row?.source_url && row?.organization_id) {
      try {
        const { suppressRssSourceUrl } = require('./rssNewsSync');
        await suppressRssSourceUrl(executeQuery, row.organization_id, row.source_url);
      } catch (e) {
        console.warn('[rss-suppress] admin delete:', e.message);
      }
    }
    const result = await executeQuery('DELETE FROM news WHERE id = ?', [id]);
    if (!result.rowCount) {
      return res.status(404).json({ error: 'Article not found' });
    }
    await websiteSync.recordDeletion('news', id);
    await executeQuery('DELETE FROM bookmarks WHERE news_id = ?', [id]).catch(() => {});
    await executeQuery('DELETE FROM news_reactions WHERE news_id = ?', [id]).catch(() => {});
    await executeQuery('DELETE FROM news_user_opens WHERE news_id = ?', [id]).catch(() => {});
    if (oldPdfUrl) {
      cleanupHostedPdfIfUnreferenced(oldPdfUrl).catch(() => {});
    }
    
    // Invalidate cache for news endpoints
    invalidateCache('/api/news');
    invalidateCache(`/api/news/${id}`);
    invalidateCache('/api/featured');
    invalidateCache('/api/admin/news');
    invalidateCache('/api/admin/dashboard');
    invalidateCache('/api/admin/moderation/count');
    invalidateCache('/api/admin/pending');

    res.json({ success: true });
  } catch (error) {
    console.error('Delete news error:', error);
    res.status(500).json({ error: 'Failed to delete article', message: error.message });
  }
});

// Get organization followers (admin) — vóór /:id zodat "followers" geen id wordt
app.get('/api/admin/organizations/:id/followers', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await pruneOrphanFollows();
    const { id } = req.params;
    if (!id || isNaN(parseInt(id))) {
      return res.status(400).json({ error: 'Invalid organization ID' });
    }
    const orgId = parseInt(id, 10);
    const limitRaw = parseInt(req.query.limit, 10);
    const limit = Number.isNaN(limitRaw) ? 500 : Math.min(Math.max(limitRaw, 1), 500);

    const result = await executeQuery(
      `SELECT u.id, u.first_name, u.last_name, u.email, u.profile_image_url, f.created_at AS followed_at
       FROM follows f
       INNER JOIN users u ON u.id = f.user_id
       WHERE f.organization_id = ?
       ORDER BY f.created_at DESC
       LIMIT ?`,
      [orgId, limit],
    );

    const followers = (result.rows || []).map((row) => ({
      id: row.id,
      first_name: row.first_name != null ? String(row.first_name).trim() : '',
      last_name: row.last_name != null ? String(row.last_name).trim() : '',
      email: row.email != null ? String(row.email).trim() : '',
      profile_image_url: row.profile_image_url || null,
      followed_at: row.followed_at,
    }));
    const count = await getOrganizationFollowersCount(orgId);

    res.json({ followers, count });
  } catch (error) {
    console.error('[GET /api/admin/organizations/:id/followers] Error:', error);
    res.status(500).json({ error: 'Failed to get followers', message: error.message });
  }
});

// Profielblokken (admin) — vóór /:id zodat het pad niet als id wordt gelezen
app.get('/api/admin/organizations/:id/profile-blocks/meta', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const orgId = parseInt(req.params.id, 10);
    if (Number.isNaN(orgId)) return res.status(400).json({ error: 'Invalid organization ID' });
    const orgRow = await executeQuery('SELECT id, category FROM organizations WHERE id = ? LIMIT 1', [orgId]);
    if (!orgRow.rows?.length) return res.status(404).json({ error: 'Organization not found' });
    const category = orgRow.rows[0].category || 'vereniging';
    res.json({
      block_types: orgProfileBlocks.ORG_PROFILE_BLOCK_TYPES.map((id) => ({
        id,
        label: orgProfileBlocks.BLOCK_TYPE_LABELS[id] || id,
      })),
      suggested_types: orgProfileBlocks.suggestedTypesForCategory(category),
      weekday_labels: orgProfileBlocks.WEEKDAY_LABELS,
      header_icons: orgProfileBlocks.HEADER_ICON_PRESETS,
      upcoming_holidays: orgProfileBlocks.upcomingPublicHolidays(120),
    });
  } catch (error) {
    console.error('GET /api/admin/organizations/:id/profile-blocks/meta error:', error);
    res.status(500).json({ error: 'Kon bloktypes niet laden', message: error.message });
  }
});

app.get('/api/admin/organizations/:id/profile-blocks', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureOrganizationProfileBlocksTable();
    const orgId = parseInt(req.params.id, 10);
    if (Number.isNaN(orgId)) return res.status(400).json({ error: 'Invalid organization ID' });
    const orgRow = await executeQuery('SELECT id FROM organizations WHERE id = ? LIMIT 1', [orgId]);
    if (!orgRow.rows?.length) return res.status(404).json({ error: 'Organization not found' });
    const result = await executeQuery(
      `SELECT id, block_type, title, data_json, sort_order, is_visible, created_at, updated_at
       FROM organization_profile_blocks WHERE organization_id = ? ORDER BY sort_order ASC, id ASC`,
      [orgId]
    );
    const blocks = (result.rows || []).map((row) => orgProfileBlocks.mapBlockRow(row));
    res.json({ blocks });
  } catch (error) {
    console.error('GET /api/admin/organizations/:id/profile-blocks error:', error);
    if (isProfileBlocksTableDisallowed(error)) {
      return profileBlocksSetupErrorResponse(res);
    }
    res.status(500).json({ error: 'Kon profielblokken niet laden', message: error.message });
  }
});

app.post('/api/admin/organizations/:id/profile-blocks', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureOrganizationProfileBlocksTable();
    const orgId = parseInt(req.params.id, 10);
    if (Number.isNaN(orgId)) return res.status(400).json({ error: 'Invalid organization ID' });
    const orgRow = await executeQuery('SELECT id FROM organizations WHERE id = ? LIMIT 1', [orgId]);
    if (!orgRow.rows?.length) return res.status(404).json({ error: 'Organization not found' });
    const { block_type, title, data, is_visible, sort_order } = req.body || {};
    if (!orgProfileBlocks.isAllowedBlockType(block_type)) {
      return res.status(400).json({ error: 'Ongeldig bloktype' });
    }
    const finalTitle = String(title || orgProfileBlocks.defaultTitleForType(block_type)).trim().slice(0, 255);
    if (!finalTitle) return res.status(400).json({ error: 'Titel is verplicht' });
    const normalized = orgProfileBlocks.normalizeBlockData(block_type, data ?? orgProfileBlocks.defaultDataForType(block_type));
    if (block_type === 'download') {
      const pdfError = orgProfileBlocks.downloadBlockError(normalized);
      if (pdfError) return res.status(400).json({ error: pdfError });
    }
    const countRes = await executeQuery(
      'SELECT COUNT(*) AS total FROM organization_profile_blocks WHERE organization_id = ?',
      [orgId]
    );
    const nextSort = sort_order != null ? parseInt(sort_order, 10) : (parseInt(countRes.rows?.[0]?.total, 10) || 0);
    const insert = await executeInsert(
      `INSERT INTO organization_profile_blocks (organization_id, block_type, title, data_json, sort_order, is_visible, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [orgId, block_type, finalTitle, JSON.stringify(normalized), nextSort, is_visible !== false]
    );
    const id = insert.insertId;
    const row = await executeQuery(
      'SELECT id, block_type, title, data_json, sort_order, is_visible, created_at, updated_at FROM organization_profile_blocks WHERE id = ? AND organization_id = ?',
      [id, orgId]
    );
    invalidateCache(`/api/organizations/${orgId}/profile-blocks`);
    res.status(201).json({ block: orgProfileBlocks.mapBlockRow(row.rows[0]) });
  } catch (error) {
    console.error('POST /api/admin/organizations/:id/profile-blocks error:', error);
    res.status(500).json({ error: 'Kon profielblok niet aanmaken', message: error.message });
  }
});

app.put('/api/admin/organizations/:id/profile-blocks/:blockId', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureOrganizationProfileBlocksTable();
    const orgId = parseInt(req.params.id, 10);
    const blockId = parseInt(req.params.blockId, 10);
    if (Number.isNaN(orgId) || Number.isNaN(blockId)) return res.status(400).json({ error: 'Ongeldig id' });
    const existing = await executeQuery(
      'SELECT id, block_type FROM organization_profile_blocks WHERE id = ? AND organization_id = ? LIMIT 1',
      [blockId, orgId]
    );
    if (!existing.rows?.length) return res.status(404).json({ error: 'Blok niet gevonden' });
    const blockType = existing.rows[0].block_type;
    const { title, data, is_visible, sort_order } = req.body || {};
    const sets = [];
    const params = [];
    if (title !== undefined) {
      const finalTitle = String(title).trim().slice(0, 255);
      if (!finalTitle) return res.status(400).json({ error: 'Titel is verplicht' });
      sets.push('title = ?');
      params.push(finalTitle);
    }
    if (data !== undefined) {
      const normalized = orgProfileBlocks.normalizeBlockData(blockType, data);
      if (blockType === 'download') {
        const pdfError = orgProfileBlocks.downloadBlockError(normalized);
        if (pdfError) return res.status(400).json({ error: pdfError });
      }
      sets.push('data_json = ?');
      params.push(JSON.stringify(normalized));
    }
    if (is_visible !== undefined) {
      sets.push('is_visible = ?');
      params.push(!!is_visible);
    }
    if (sort_order !== undefined) {
      sets.push('sort_order = ?');
      params.push(parseInt(sort_order, 10) || 0);
    }
    if (sets.length === 0) return res.status(400).json({ error: 'Geen velden om bij te werken' });
    sets.push('updated_at = NOW()');
    params.push(blockId, orgId);
    await executeQuery(
      `UPDATE organization_profile_blocks SET ${sets.join(', ')} WHERE id = ? AND organization_id = ?`,
      params
    );
    const row = await executeQuery(
      'SELECT id, block_type, title, data_json, sort_order, is_visible, created_at, updated_at FROM organization_profile_blocks WHERE id = ? AND organization_id = ?',
      [blockId, orgId]
    );
    invalidateCache(`/api/organizations/${orgId}/profile-blocks`);
    res.json({ block: orgProfileBlocks.mapBlockRow(row.rows[0]) });
  } catch (error) {
    console.error('PUT /api/admin/organizations/:id/profile-blocks/:blockId error:', error);
    res.status(500).json({ error: 'Kon profielblok niet bijwerken', message: error.message });
  }
});

app.delete('/api/admin/organizations/:id/profile-blocks/:blockId', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureOrganizationProfileBlocksTable();
    const orgId = parseInt(req.params.id, 10);
    const blockId = parseInt(req.params.blockId, 10);
    if (Number.isNaN(orgId) || Number.isNaN(blockId)) return res.status(400).json({ error: 'Ongeldig id' });
    const del = await executeQuery(
      'DELETE FROM organization_profile_blocks WHERE id = ? AND organization_id = ?',
      [blockId, orgId]
    );
    if (!(del.rowCount ?? del.rows?.length)) return res.status(404).json({ error: 'Blok niet gevonden' });
    invalidateCache(`/api/organizations/${orgId}/profile-blocks`);
    res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/admin/organizations/:id/profile-blocks/:blockId error:', error);
    res.status(500).json({ error: 'Kon profielblok niet verwijderen', message: error.message });
  }
});

/**
 * Overzicht alle organisaties: volgers + nieuws/events (totaal en recente periode).
 * Voor admin-tabel + CSV. Dagen via ?days=30 (1–365, default 30).
 */
app.get('/api/admin/organizations/overview', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureOrgColumns();
    await pruneOrphanFollows();
    const daysRaw = parseInt(req.query.days, 10);
    const days = Number.isFinite(daysRaw) ? Math.min(Math.max(daysRaw, 1), 365) : 30;

    const result = await executeQuery(
      `SELECT
         o.id,
         o.name,
         o.category,
         o.is_ondernemer,
         o.is_approved,
         o.created_at,
         (
           SELECT COUNT(DISTINCT f.user_id)
           FROM follows f
           INNER JOIN users u ON u.id = f.user_id
           WHERE f.organization_id = o.id
         ) AS followers_total,
         (
           SELECT COUNT(DISTINCT f.user_id)
           FROM follows f
           INNER JOIN users u ON u.id = f.user_id
           WHERE f.organization_id = o.id
             AND f.created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
         ) AS followers_period,
         (
           SELECT COUNT(*) FROM news n
           WHERE n.organization_id = o.id AND n.is_published = true
         ) AS news_total,
         (
           SELECT COUNT(*) FROM news n
           WHERE n.organization_id = o.id
             AND n.is_published = true
             AND COALESCE(n.published_at, n.created_at) >= DATE_SUB(NOW(), INTERVAL ? DAY)
         ) AS news_period,
         (
           SELECT COUNT(*) FROM events e WHERE e.organization_id = o.id
         ) AS events_total,
         (
           SELECT COUNT(*) FROM events e
           WHERE e.organization_id = o.id
             AND COALESCE(e.created_at, e.event_date) >= DATE_SUB(NOW(), INTERVAL ? DAY)
         ) AS events_period,
         (
           SELECT COUNT(*) FROM users u
           WHERE u.organization_id = o.id
             AND LOWER(TRIM(COALESCE(u.role, ''))) NOT IN ('admin', 'superadmin', 'editor')
         ) AS dashboard_accounts
       FROM organizations o
       ORDER BY followers_total DESC, o.name ASC`,
      [days, days, days],
    );

    const organizations = (result.rows || []).map((row) => ({
      id: row.id,
      name: row.name || '',
      category: row.category || '',
      is_ondernemer: !!(row.is_ondernemer === true || row.is_ondernemer === 1 || row.is_ondernemer === '1'),
      is_approved: !!(row.is_approved === true || row.is_approved === 1 || row.is_approved === '1'),
      created_at: row.created_at || null,
      followers_total: parseInt(row.followers_total, 10) || 0,
      followers_period: parseInt(row.followers_period, 10) || 0,
      news_total: parseInt(row.news_total, 10) || 0,
      news_period: parseInt(row.news_period, 10) || 0,
      events_total: parseInt(row.events_total, 10) || 0,
      events_period: parseInt(row.events_period, 10) || 0,
      dashboard_accounts: parseInt(row.dashboard_accounts, 10) || 0,
    }));

    const totals = organizations.reduce(
      (acc, o) => {
        acc.followers_total += o.followers_total;
        acc.followers_period += o.followers_period;
        acc.news_total += o.news_total;
        acc.news_period += o.news_period;
        acc.events_total += o.events_total;
        acc.events_period += o.events_period;
        return acc;
      },
      {
        followers_total: 0,
        followers_period: 0,
        news_total: 0,
        news_period: 0,
        events_total: 0,
        events_period: 0,
      },
    );

    res.json({
      days,
      generated_at: new Date().toISOString(),
      totals,
      organizations,
    });
  } catch (error) {
    console.error('[GET /api/admin/organizations/overview] Error:', error);
    res.status(500).json({ error: 'Failed to load organization overview', message: error.message });
  }
});

// Get single organization (admin) - MUST BE BEFORE /api/admin/organizations (without :id)
app.get('/api/admin/organizations/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureOrgColumns();
    const { id } = req.params;
    console.log(`[GET /api/admin/organizations/:id] Request for organization ID: ${id}, user:`, req.user);
    
    if (!id || isNaN(parseInt(id))) {
      return res.status(400).json({ error: 'Invalid organization ID' });
    }
    
    const result = await executeQuery(
      `SELECT id, name, category, description, bio, is_approved, is_ondernemer, show_on_website, website, email, show_email, phone, whatsapp, address, 
              facebook, instagram, twitter, linkedin, brand_color, logo_url, privacy_statement, rss_feed_url, rss_last_synced_at, created_at, updated_at
       FROM organizations 
       WHERE id = $1`,
      [id]
    );
    
    if (!result.rows.length) {
      console.log(`[GET /api/admin/organizations/:id] Organization ${id} not found in database`);
      return res.status(404).json({ error: 'Organization not found' });
    }
    
    console.log(`[GET /api/admin/organizations/:id] Successfully retrieved organization ${id}`);
    res.json({ organization: result.rows[0] });
  } catch (error) {
    console.error('[GET /api/admin/organizations/:id] Error:', error);
    res.status(500).json({ error: 'Failed to get organization', message: error.message });
  }
});

// Get all organizations (admin) - OPTIMIZED: Caching + combined queries
app.get('/api/admin/organizations', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureOrgColumns();
    await pruneOrphanFollows();
    const { page = 1, limit = 20, status, lite } = req.query;
    const offset = (page - 1) * limit;
    const liteMode = lite === '1' || lite === 'true';
    
    // Check cache
    const cacheKey = getCacheKey('/api/admin/organizations', { page, limit, status, lite: liteMode });
    const cached = getCached(cacheKey);
    
    if (cached) {
      return res.json(cached);
    }

    const followerSelect = liteMode
      ? '0 AS followers_count'
      : `(
          SELECT COUNT(DISTINCT f.user_id)
          FROM follows f
          INNER JOIN users u ON u.id = f.user_id
          WHERE f.organization_id = o.id
        ) AS followers_count`;

    let query = `
      SELECT 
        o.id, 
        o.name, 
        o.description,
        o.category,
        o.is_ondernemer,
        o.is_approved, 
        o.created_at,
        o.logo_url,
        ${followerSelect}
      FROM organizations o
      WHERE 1=1
    `;
    const params = [];
    let paramCount = 0;

    if (status) {
      paramCount++;
      // Convert status string to boolean: 'pending' = false, 'approved' = true
      const isApproved = status === 'approved';
      params.push(isApproved);
      query += ` AND o.is_approved = ?`;
    }

    query += ` ORDER BY o.name ASC, o.id ASC LIMIT ? OFFSET ?`;
    params.push(parseInt(limit), parseInt(offset));

    // Get data and count in parallel (but still only 2 queries instead of sequential)
    const [result, countResult] = await Promise.all([
      executeQuery(query, params),
      executeQuery(
        `SELECT COUNT(*) as total FROM organizations o WHERE 1=1${status ? ` AND o.is_approved = ?` : ''}`,
        status ? [status === 'approved'] : []
      )
    ]);

    const organizations = result.rows || [];

    // Dashboard-accounts (users.organization_id) — niet in lite-modus (dropdowns)
    if (!liteMode && organizations.length > 0) {
      try {
        const orgIds = organizations.map((o) => o.id);
        const placeholders = orgIds.map(() => '?').join(',');
        const accountsRes = await executeQuery(
          `SELECT id, email, first_name, last_name, is_active, organization_id, role
           FROM users
           WHERE organization_id IN (${placeholders})
             AND LOWER(TRIM(COALESCE(role, ''))) NOT IN ('admin', 'superadmin', 'editor')
           ORDER BY email ASC`,
          orgIds,
        );
        const byOrg = new Map();
        for (const row of accountsRes.rows || []) {
          const oid = row.organization_id;
          if (!byOrg.has(oid)) byOrg.set(oid, []);
          byOrg.get(oid).push({
            id: row.id,
            email: row.email || '',
            first_name: row.first_name || '',
            last_name: row.last_name || '',
            is_active: row.is_active === true || row.is_active === 1 || row.is_active === '1',
          });
        }
        for (const org of organizations) {
          const list = byOrg.get(org.id) || [];
          org.dashboard_accounts = list;
          org.dashboard_accounts_count = list.length;
        }
      } catch (e) {
        console.warn('[GET /api/admin/organizations] dashboard accounts:', e.message);
        for (const org of organizations) {
          org.dashboard_accounts = org.dashboard_accounts || [];
          org.dashboard_accounts_count = org.dashboard_accounts_count ?? 0;
        }
      }
    }

    const response = {
      organizations,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: parseInt(countResult.rows[0].total),
        pages: Math.ceil(countResult.rows[0].total / limit)
      }
    };
    
    // Cache for 10 seconds
    setCache(cacheKey, response, CACHE_TTL.organizations);
    res.json(response);

  } catch (error) {
    console.error('Get admin organizations error:', error);
    console.error('Error details:', {
      message: error.message,
      stack: error.stack,
      params: params
    });
    res.status(500).json({
      error: 'Failed to get organizations',
      message: error.message,
      details: error.stack
    });
  }
});

// Zet ingesloten base64-logo's om naar bestanden op de hosting (lichte URL in de app-lijst).
app.post('/api/admin/organizations/migrate-logos', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const limit = req.body && req.body.limit != null ? req.body.limit : 6;
    const result = await migrateEmbeddedOrganizationLogos(limit);
    res.json({
      message: result.converted.length
        ? `${result.converted.length} logo's omgezet`
        : 'Geen ingesloten logos meer om te zetten',
      ...result,
    });
  } catch (error) {
    console.error('[POST /api/admin/organizations/migrate-logos]', error);
    res.status(500).json({
      error: 'Omzetten van logos mislukt',
      message: error.message,
    });
  }
});

// Bestaande CDN-foto's opnieuw comprimeren (nieuws/agenda/profiel/praktisch).
app.post('/api/admin/media/recompress', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const result = await recompressHostedMediaBatch({
      executeQuery,
      uploadImageBufferToSharedHosting,
      folderSegmentForOrgUpload,
      limit: body.limit != null ? body.limit : 6,
      type: body.type || 'all',
      afterNewsId: body.afterNewsId,
      afterEventsId: body.afterEventsId,
      cursors: body.cursors,
    });
    if (result.converted.length) {
      invalidateCache('/api/news');
      invalidateCache('/api/events');
      invalidateCache('/api/app/bootstrap');
      invalidateCache('/api/admin/news');
      invalidateCache('/api/admin/events');
      invalidateCache('/api/admin/users');
      invalidateCache('/api/app/practical-info');
    }
    const savedMb = ((result.stats.bytesSaved || 0) / (1024 * 1024)).toFixed(2);
    res.json({
      message: result.converted.length
        ? `${result.converted.length} foto's verkleind (−${savedMb} MB in deze ronde)`
        : result.done
          ? 'Klaar: geen CDN-foto’s meer in deze scan'
          : 'Geen winst in deze ronde; scan gaat verder',
      ...result,
    });
  } catch (error) {
    console.error('[POST /api/admin/media/recompress]', error);
    res.status(500).json({
      error: 'Afbeeldingen verkleinen mislukt',
      message: error.message,
    });
  }
});

// Profielfoto's die nog als base64 in de DB staan → CDN-bestand.
app.post('/api/admin/media/migrate-profile-images', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.body?.limit, 10) || 6, 1), 12);
    const result = await executeQuery(
      `SELECT id, email, profile_image_url FROM users
       WHERE profile_image_url LIKE 'data:image%'
       ORDER BY id ASC
       LIMIT ?`,
      [limit],
    );
    const rows = result.rows || [];
    const converted = [];
    const failed = [];
    for (const user of rows) {
      try {
        const parsed = parseImageDataUrl(user.profile_image_url);
        if (!parsed) throw new Error('Ongeldige afbeeldingsdata');
        const buffer = Buffer.from(parsed.base64Data, 'base64');
        if (!buffer.length || buffer.length > 12 * 1024 * 1024) throw new Error('Leeg of te groot');
        const filename = `profile-${user.id}-${Date.now()}.${extFromImageMime(parsed.mime)}`;
        const imageUrl = await uploadImageBufferToSharedHosting(buffer, filename, parsed.mime, '00');
        await executeQuery(
          'UPDATE users SET profile_image_url = ?, updated_at = NOW() WHERE id = ?',
          [imageUrl, user.id],
        );
        converted.push({ id: user.id, email: user.email, imageUrl });
      } catch (err) {
        failed.push({ id: user.id, email: user.email, error: err.message || String(err) });
      }
    }
    const remain = await executeQuery(
      `SELECT COUNT(*) AS total FROM users WHERE profile_image_url LIKE 'data:image%'`,
    );
    if (converted.length) {
      invalidateCache('/api/admin/users');
      invalidateCache('/api/users');
    }
    res.json({
      message: converted.length ? `${converted.length} profielfoto's omgezet` : 'Geen base64-profielfoto’s meer',
      converted,
      failed,
      remaining: parseInt(remain.rows?.[0]?.total || 0, 10),
    });
  } catch (error) {
    console.error('[POST /api/admin/media/migrate-profile-images]', error);
    res.status(500).json({ error: 'Profielfoto’s omzetten mislukt', message: error.message });
  }
});

// Dode CDN-links scannen (HEAD/GET).
app.post('/api/admin/media/check-links', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const result = await checkBrokenMediaLinks({
      executeQuery,
      limit: body.limit != null ? body.limit : 8,
      cursors: body.cursors,
    });
    res.json({
      message: result.broken.length
        ? `${result.broken.length} dode link(s) in deze ronde`
        : 'Geen dode links in deze ronde',
      ...result,
    });
  } catch (error) {
    console.error('[POST /api/admin/media/check-links]', error);
    res.status(500).json({ error: 'Linkcheck mislukt', message: error.message });
  }
});

// Dode links uit DB halen (kolom NULL; content blijft).
app.post('/api/admin/media/clear-broken', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const result = await clearBrokenMediaLinks({
      executeQuery,
      items: req.body?.items || [],
    });
    if (result.cleared.length) {
      invalidateCache('/api/news');
      invalidateCache('/api/events');
      invalidateCache('/api/organizations');
      invalidateCache('/api/app/bootstrap');
      invalidateCache('/api/app/practical-info');
    }
    res.json({
      message: `${result.cleared.length} dode link(s) gewist`,
      ...result,
    });
  } catch (error) {
    console.error('[POST /api/admin/media/clear-broken]', error);
    res.status(500).json({ error: 'Wissen mislukt', message: error.message });
  }
});

// Weesbestanden: op CDN maar niet in DB.
app.post('/api/admin/media/find-orphans', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const result = await findOrphanUploads({ executeQuery });
    res.json({
      message: result.orphanCount
        ? `${result.orphanCount} weesbestand(en) gevonden`
        : 'Geen weesbestanden gevonden',
      ...result,
    });
  } catch (error) {
    console.error('[POST /api/admin/media/find-orphans]', error);
    const needsPhp = error.code === 'LIST_UPLOADS_FAILED';
    res.status(needsPhp ? 503 : 500).json({
      error: 'Weesscan mislukt',
      message: error.message,
      hint: needsPhp
        ? 'Upload list-uploads.php via FTP naar upload/list-uploads.php (zelfde secret als delete.php).'
        : undefined,
    });
  }
});

app.post('/api/admin/media/delete-orphans', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const paths = Array.isArray(req.body?.paths) ? req.body.paths.slice(0, 100) : [];
    const deleted = [];
    const failed = [];
    for (const path of paths) {
      if (typeof path !== 'string' || !path.startsWith('uploads/')) {
        failed.push({ path, error: 'ongeldig pad' });
        continue;
      }
      try {
        await deleteHostedUploadFile(`https://holwert.appenvloed.com/${path}`);
        deleted.push(path);
      } catch (err) {
        failed.push({ path, error: err.message || String(err) });
      }
    }
    res.json({
      message: `${deleted.length} weesbestand(en) verwijderd`,
      deleted,
      failed,
    });
  } catch (error) {
    console.error('[POST /api/admin/media/delete-orphans]', error);
    res.status(500).json({ error: 'Verwijderen mislukt', message: error.message });
  }
});

// Leeg API-geheugencache (Vercel instance).
app.post('/api/admin/cache/flush', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const before = cache.size;
    cache.clear();
    res.json({
      message: `Cache geleegd (${before} entries)`,
      cleared: before,
    });
  } catch (error) {
    console.error('[POST /api/admin/cache/flush]', error);
    res.status(500).json({ error: 'Cache legen mislukt', message: error.message });
  }
});

// Fallback-media op holwert.frl: scan of verwijder bestanden die niet meer in snapshots staan.
app.post('/api/admin/fallback/prune-media', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const dryRun = req.body?.dryRun !== false && req.body?.delete !== true;
    const result = await publicFallback.pruneUnreferencedFallbackMedia({ dryRun });
    const mb = ((result.orphanBytes || 0) / (1024 * 1024)).toFixed(2);
    res.json({
      message: dryRun
        ? (result.orphanCount
          ? `${result.orphanCount} ongebruikte fallback-bestanden (±${mb} MB) — nog niet verwijderd`
          : 'Geen ongebruikte fallback-media')
        : `${(result.deleted || []).length} fallback-bestanden verwijderd`,
      ...result,
    });
  } catch (error) {
    console.error('[POST /api/admin/fallback/prune-media]', error);
    res.status(error.code === 'NO_STORE_CONFIG' ? 503 : 500).json({
      error: 'Fallback-media opruimen mislukt',
      message: error.message,
      hint:
        error.code === 'STORE_ACTION_FAILED'
          ? 'Upload de bijgewerkte store.php naar holwert.frl (list-store / delete-media).'
          : undefined,
    });
  }
});

// Create organization (admin)
app.post('/api/admin/organizations', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureOrgColumns();
    const {
      name, category, description, bio, is_approved = true, is_ondernemer = false,
      website, email, phone, whatsapp, address,
      facebook, instagram, twitter, linkedin,
      brand_color, logo_url
    } = req.body;
    
    if (!name) return res.status(400).json({ error: 'name is required' });
    
    console.log('[POST /api/admin/organizations] Creating organization:', { name, category, is_ondernemer, hasLogo: !!logo_url });
    
    const result = await executeInsert(
      `INSERT INTO organizations (
        name, category, description, bio, is_approved, is_ondernemer,
        website, email, phone, whatsapp, address,
        facebook, instagram, twitter, linkedin,
        brand_color, logo_url, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [
        name,
        normalizeOrgCategory(category),
        description || null,
        bio || null,
        is_approved !== false,
        resolveIsOndernemer(category, is_ondernemer),
        website || null,
        email || null,
        phone || null,
        whatsapp || null,
        address || null,
        facebook || null,
        instagram || null,
        twitter || null,
        linkedin || null,
        brand_color || null,
        logo_url || null
      ]
    );
    
    console.log('[POST /api/admin/organizations] Insert result:', { 
      insertId: result.insertId, 
      rowCount: result.rowCount,
      hasRows: !!result.rows && result.rows.length > 0
    });
    
    if (!result.insertId) {
      console.error('[POST /api/admin/organizations] No insertId returned from executeInsert');
      throw new Error('Failed to get insert ID from database. Insert may have failed.');
    }
    
    // Fetch the created organization
    console.log('[POST /api/admin/organizations] Fetching created organization with id:', result.insertId);
    const orgResult = await executeQuery(
      `SELECT id, name, category, description, bio, is_approved, is_ondernemer, website, email, phone, whatsapp, address,
              facebook, instagram, twitter, linkedin, brand_color, logo_url, created_at, updated_at
       FROM organizations WHERE id = ?`,
      [result.insertId]
    );
    
    console.log('[POST /api/admin/organizations] Fetch result:', { 
      rowCount: orgResult.rowCount,
      hasRows: !!orgResult.rows && orgResult.rows.length > 0
    });
    
    if (!orgResult.rows || orgResult.rows.length === 0) {
      console.error('[POST /api/admin/organizations] Organization not found after insert. InsertId was:', result.insertId);
      throw new Error(`Failed to fetch created organization with id ${result.insertId}. Organization may not have been created.`);
    }
    
    console.log('[POST /api/admin/organizations] Successfully created organization:', orgResult.rows[0].id);

    if (is_approved !== false) {
      await queueNewOrganizationPush(result.insertId, false);
    }
    
    // Invalidate cache
    invalidateCache('/api/admin/organizations');
    invalidateCache('/api/admin/stats');
    invalidateCache('/api/admin/moderation/count');
    invalidateCache('/api/admin/dashboard');
    invalidateCache('/api/organizations');
    
    res.status(201).json({ organization: orgResult.rows[0] });
  } catch (error) {
    console.error('Create organization error:', error);
    res.status(500).json({ error: 'Failed to create organization', message: error.message });
  }
});

// Update organization (admin)
app.put('/api/admin/organizations/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureOrgColumns();
    const { id } = req.params;
    const wasApprovedBefore = await wasOrganizationApproved(id);
    const { name, category, description, bio, is_approved, is_ondernemer, website, email, show_email, phone, whatsapp, address,
            facebook, instagram, twitter, linkedin, brand_color, logo_url, privacy_statement, rss_feed_url } = req.body;
    const sets = [];
    const params = [];
    const push = (v) => { params.push(v); return '?'; }; // MySQL uses ? instead of $1, $2, etc.
    if (name !== undefined) sets.push(`name = ${push(name)}`);
    if (category !== undefined) sets.push(`category = ${push(normalizeOrgCategory(category))}`);
    if (description !== undefined) sets.push(`description = ${push(description)}`);
    if (bio !== undefined) sets.push(`bio = ${push(bio)}`);
    if (is_approved !== undefined) sets.push(`is_approved = ${push(is_approved)}`);
    if (is_ondernemer !== undefined) {
      sets.push(`is_ondernemer = ${push(resolveIsOndernemer(category, is_ondernemer))}`);
    } else if (category !== undefined) {
      sets.push(`is_ondernemer = ${push(resolveIsOndernemer(category, false))}`);
    }
    if (website !== undefined) sets.push(`website = ${push(website)}`);
    if (email !== undefined) sets.push(`email = ${push(email)}`);
    if (show_email !== undefined) sets.push(`show_email = ${push(!!show_email)}`);
    if (phone !== undefined) sets.push(`phone = ${push(phone)}`);
    if (whatsapp !== undefined) sets.push(`whatsapp = ${push(whatsapp)}`);
    if (address !== undefined) sets.push(`address = ${push(address)}`);
    if (facebook !== undefined) sets.push(`facebook = ${push(facebook)}`);
    if (instagram !== undefined) sets.push(`instagram = ${push(instagram)}`);
    if (twitter !== undefined) sets.push(`twitter = ${push(twitter)}`);
    if (linkedin !== undefined) sets.push(`linkedin = ${push(linkedin)}`);
    if (brand_color !== undefined) sets.push(`brand_color = ${push(brand_color)}`);
    if (logo_url !== undefined) sets.push(`logo_url = ${push(logo_url)}`);
    if (privacy_statement !== undefined) sets.push(`privacy_statement = ${push(privacy_statement)}`);
    if (rss_feed_url !== undefined) {
      const rss = rss_feed_url == null || String(rss_feed_url).trim() === ''
        ? null
        : String(rss_feed_url).trim().slice(0, 2000);
      sets.push(`rss_feed_url = ${push(rss)}`);
    }
    if (req.body.show_on_website !== undefined) {
      sets.push(`show_on_website = ${push(parseBoolFlag(req.body.show_on_website) === false ? 0 : 1)}`);
    }
    if (!sets.length) return res.status(400).json({ error: 'No fields to update' });
    params.push(id);
    
    // MySQL UPDATE query (no RETURNING clause)
    await executeQuery(
      `UPDATE organizations SET ${sets.join(', ')}, updated_at = NOW() WHERE id = ?`,
      params
    );
    
    // Fetch the updated organization
    const result = await executeQuery(
      `SELECT id, name, category, description, bio, is_approved, is_ondernemer, website, email, phone, whatsapp, address, 
              facebook, instagram, twitter, linkedin, brand_color, logo_url, privacy_statement, rss_feed_url, rss_last_synced_at, created_at, updated_at
       FROM organizations WHERE id = ?`,
      [id]
    );
    
    if (!result.rows.length) return res.status(404).json({ error: 'Organization not found' });
    
    // Invalidate cache
    invalidateCache('/api/admin/organizations');
    invalidateCache('/api/admin/stats');
    invalidateCache('/api/admin/moderation/count');
    invalidateCache('/api/admin/dashboard');
    invalidateCache('/api/organizations');
    
    const nowApproved = isOrganizationApprovedValue(result.rows[0]?.is_approved);
    if (nowApproved && !wasApprovedBefore) {
      await queueNewOrganizationPush(id, wasApprovedBefore);
    }
    if (wasApprovedBefore && !nowApproved) {
      await websiteSync.recordDeletion('organization', id);
    } else if (nowApproved) {
      websiteSync.notifyWebsite({
        type: 'organization',
        id: Number(id),
        action: wasApprovedBefore ? 'updated' : 'created',
      });
    }

    res.json({ organization: result.rows[0] });
  } catch (error) {
    console.error('Update organization error:', error);
    res.status(500).json({ error: 'Failed to update organization', message: error.message });
  }
});

// Handmatige RSS-sync voor één organisatie (admin)
app.post('/api/admin/organizations/:id/rss-sync', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureOrgColumns();
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'Invalid organization ID' });

    // Optioneel: feed-URL meeleveren zodat sync werkt zonder aparte PUT
    const bodyUrl = req.body && req.body.rss_feed_url !== undefined
      ? (req.body.rss_feed_url == null || String(req.body.rss_feed_url).trim() === ''
          ? null
          : String(req.body.rss_feed_url).trim().slice(0, 2000))
      : undefined;
    if (bodyUrl !== undefined) {
      await executeQuery(
        'UPDATE organizations SET rss_feed_url = ?, updated_at = NOW() WHERE id = ?',
        [bodyUrl, id],
      );
    }

    const org = await executeQuery(
      'SELECT id, rss_feed_url FROM organizations WHERE id = ? LIMIT 1',
      [id],
    );
    if (!org.rows?.length) return res.status(404).json({ error: 'Organization not found' });
    if (!org.rows[0].rss_feed_url || !String(org.rows[0].rss_feed_url).trim()) {
      return res.status(400).json({
        error: 'Geen RSS-feed-URL ingesteld',
        message: 'Vul een RSS-URL in en probeer opnieuw.',
      });
    }
    const { runRssNewsSync } = require('./rssNewsSync');
    const result = await runRssNewsSync({
      executeQuery,
      executeInsert,
      ensureOrgColumns,
      ensureNewsColumns,
      invalidatePublicNewsCaches,
      notifyFollowersOfNewsArticle,
      onNewsCreated: () => bumpPublicContentTotal('news'),
      organizationId: id,
    });
    invalidateCache('/api/admin/organizations');
    res.json({ ok: true, ...result });
  } catch (error) {
    console.error('POST /api/admin/organizations/:id/rss-sync error:', error);
    res.status(500).json({ error: 'RSS sync mislukt', message: error.message });
  }
});

// Approve organization (admin) — goedkeuren + optioneel automatisch dashboard-gebruiker (zelfde contact-e-mail)
async function fetchAdminUserById(userId) {
  const queries = [
    'SELECT id, first_name, last_name, email, phone, profile_image_url, profile_number, relationship_with_holwert, role, is_active, organization_id, created_at, updated_at FROM users WHERE id = ?',
    'SELECT id, first_name, last_name, email, role, is_active, organization_id, created_at, updated_at FROM users WHERE id = ?',
    'SELECT id, first_name, last_name, email, role, is_active, created_at, updated_at FROM users WHERE id = ?',
  ];
  for (const q of queries) {
    try {
      const r = await executeQuery(q, [userId]);
      if (r.rows?.[0]) return r.rows[0];
    } catch (_) {
      /* probeer volgende variant */
    }
  }
  return null;
}

/** Maak of koppel dashboard-login; organisatie-contact-e-mail mag inlog-e-mail zijn. */
async function ensureOrLinkOrgDashboardUser({ orgId, email, password, orgName }) {
  await ensureUsersOrganizationIdColumn();

  const orgIdNum = parseInt(orgId, 10);
  if (Number.isNaN(orgIdNum) || orgIdNum < 1) {
    return { ok: false, reason: 'invalid_org', error: 'Ongeldige organisatie.' };
  }

  const emailTrim = email != null ? String(email).trim() : '';
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(emailTrim)) {
    return { ok: false, reason: 'invalid_email', error: 'Geen geldig e-mailadres.' };
  }

  const fn =
    orgName != null && String(orgName).trim()
      ? String(orgName).trim().slice(0, 80)
      : 'Organisatie';
  const ln = '—';

  let existing = null;
  try {
    const dup = await executeQuery(
      'SELECT id, organization_id, relationship_with_holwert FROM users WHERE LOWER(TRIM(email)) = LOWER(TRIM(?)) LIMIT 1',
      [emailTrim],
    );
    existing = dup.rows?.[0] ?? null;
  } catch (_) {
    const dup = await executeQuery('SELECT id, organization_id FROM users WHERE email = ? LIMIT 1', [emailTrim]);
    existing = dup.rows?.[0] ?? null;
  }

  if (existing) {
    let rel = null;
    try {
      const relRow = await executeQuery(
        'SELECT relationship_with_holwert FROM users WHERE id = ? LIMIT 1',
        [existing.id],
      );
      rel = relRow.rows?.[0]?.relationship_with_holwert;
    } catch (_) {
      /* kolom ontbreekt */
    }
    if (rel != null && String(rel).trim() !== '') {
      return {
        ok: false,
        reason: 'app_user_email',
        error: 'Dit e-mailadres hoort bij een app-gebruiker.',
        message:
          'Gebruik voor het organisatie-dashboard een ander adres, of een apart contactadres bij de organisatie.',
      };
    }

    const oi =
      existing.organization_id != null && existing.organization_id !== ''
        ? parseInt(existing.organization_id, 10)
        : null;

    if (oi != null && !Number.isNaN(oi) && oi === orgIdNum) {
      if (password && String(password).length >= 6) {
        const hashed = await bcrypt.hash(password, 10);
        await executeQuery('UPDATE users SET password_hash = ? WHERE id = ?', [hashed, existing.id]);
      }
      return { ok: true, userId: existing.id, created: false, linked: false, email: emailTrim };
    }

    if (oi != null && !Number.isNaN(oi) && oi > 0 && oi !== orgIdNum) {
      return {
        ok: false,
        reason: 'other_org',
        error: 'Dit e-mailadres is al gekoppeld aan een andere organisatie.',
      };
    }

    const sets = ['organization_id = ?', 'first_name = ?', 'last_name = ?'];
    const params = [orgIdNum, fn, ln];
    if (password && String(password).length >= 6) {
      sets.push('password_hash = ?');
      params.push(await bcrypt.hash(password, 10));
    }
    params.push(existing.id);
    await executeQuery(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, params);
    return { ok: true, userId: existing.id, created: false, linked: true, email: emailTrim };
  }

  if (!password || String(password).length < 6) {
    return { ok: false, reason: 'password_required', error: 'Wachtwoord is verplicht (minimaal 6 tekens).' };
  }

  const hashed = await bcrypt.hash(password, 10);
  const insertResult = await executeInsert(
    `INSERT INTO users (first_name, last_name, email, password_hash, role, is_active, organization_id)
     VALUES (?, ?, ?, ?, 'user', 1, ?)`,
    [fn, ln, emailTrim, hashed, orgIdNum],
  );

  let userId = insertResult.insertId || insertResult.rows?.[0]?.id;
  if (!userId) {
    const refetch = await executeQuery('SELECT id FROM users WHERE email = ? LIMIT 1', [emailTrim]);
    userId = refetch.rows?.[0]?.id;
  }
  if (!userId) {
    return {
      ok: false,
      reason: 'insert_failed',
      error: 'Account kon niet worden aangemaakt.',
      message: String(insertResult?.rowCount ? 'Insert zonder id' : 'Database-insert mislukt'),
    };
  }

  try {
    await executeQuery('UPDATE users SET profile_number = ? WHERE id = ?', [
      String(userId).padStart(4, '0'),
      userId,
    ]);
  } catch (_) {
    /* optioneel */
  }

  return { ok: true, userId, created: true, linked: false, email: emailTrim };
}

app.post('/api/admin/organizations/:id/approve', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const orgId = parseInt(req.params.id, 10);
    if (Number.isNaN(orgId) || orgId < 1) {
      return res.status(400).json({ error: 'Ongeldig organisatie-ID' });
    }

    const wasApprovedBefore = await wasOrganizationApproved(orgId);

    const upd = await executeQuery('UPDATE organizations SET is_approved = true WHERE id = ?', [orgId]);
    if (!upd.rowCount) return res.status(404).json({ error: 'Organization not found' });

    const orgResult = await executeQuery(
      'SELECT id, name, email FROM organizations WHERE id = ? LIMIT 1',
      [orgId],
    );
    const org = orgResult.rows[0] || {};
    let user_created = false;
    let user_linked = false;
    let dashboard_login_email = null;
    let temporary_password = null;
    let user_notice = null;
    let credentials_email_sent = false;
    let credentials_email_error = null;

    let alreadyLinked = false;
    try {
      const linkedUsers = await executeQuery(
        'SELECT id FROM users WHERE organization_id = ? LIMIT 1',
        [orgId],
      );
      alreadyLinked = linkedUsers.rows.length > 0;
    } catch (linkErr) {
      console.warn('[approve org] organization_id check:', linkErr.message);
      await ensureUsersOrganizationIdColumn();
    }

    if (alreadyLinked) {
      user_notice =
        'Er was al minstens één account gekoppeld aan deze organisatie; er is geen nieuw dashboard-account aangemaakt.';
    } else {
      const emailRaw = org.email != null ? String(org.email).trim() : '';
      if (!emailRaw) {
        user_notice =
          'Geen contact-e-mailadres bij deze organisatie. Voeg een e-mail toe onder Organisaties; dat adres kan ook als dashboard-inlog dienen.';
      } else {
        const plain = crypto.randomBytes(18).toString('base64url').slice(0, 24);
        const dashResult = await ensureOrLinkOrgDashboardUser({
          orgId,
          email: emailRaw,
          password: plain,
          orgName: org.name,
        });
        if (dashResult.ok) {
          dashboard_login_email = dashResult.email || emailRaw;
          user_created = !!dashResult.created;
          user_linked = !!dashResult.linked;
          if (dashResult.created) {
            temporary_password = plain;
            user_notice =
              'Dashboard-account aangemaakt met het contact-e-mailadres van de organisatie. Geef het tijdelijke wachtwoord veilig door (of wijzig het onder Gebruikers → Organisatie-inlog).';
          } else if (dashResult.linked) {
            temporary_password = plain;
            user_notice =
              'Bestaand account gekoppeld aan deze organisatie. Nieuw tijdelijk wachtwoord gegenereerd — geef dat veilig door.';
          } else {
            user_notice = 'Er bestond al een dashboard-account voor dit contact-e-mailadres.';
          }
        } else {
          user_notice = [dashResult.error, dashResult.message].filter(Boolean).join(' ') ||
            'Organisatie is goedgekeurd, maar het dashboard-account kon niet worden aangemaakt. Probeer handmatig onder Gebruikers → Organisatie-inlog.';
        }
      }
    }

    if (temporary_password && dashboard_login_email) {
      const mailResult = await sendOrgDashboardWelcomeEmailViaHosting({
        toEmail: dashboard_login_email,
        orgName: org.name,
        loginEmail: dashboard_login_email,
        temporaryPassword: temporary_password,
      });
      credentials_email_sent = !!mailResult.ok;
      if (mailResult.ok) {
        user_notice = `${user_notice || ''} Inloggegevens zijn ook per e-mail naar de organisatie verstuurd.`.trim();
      } else {
        credentials_email_error = mailResult.reason || 'Mail versturen mislukt';
        user_notice = `${user_notice || ''} Kon inloggegevens niet per e-mail versturen — geef ze handmatig door.`.trim();
        console.warn('[approve org] credentials mail mislukt:', credentials_email_error, 'naar', dashboard_login_email);
      }
    }

    invalidateCache('/api/admin/organizations');
    invalidateCache('/api/admin/stats');
    invalidateCache('/api/admin/moderation/count');
    invalidateCache('/api/admin/dashboard');
    invalidateCache('/api/admin/pending');

    await queueNewOrganizationPush(orgId, wasApprovedBefore);
    websiteSync.notifyWebsite({
      type: 'organization',
      id: Number(orgId),
      action: wasApprovedBefore ? 'updated' : 'created',
    });

    res.json({
      message: 'Organisatie goedgekeurd',
      user_created,
      user_linked,
      ...(dashboard_login_email ? { dashboard_login_email } : {}),
      ...(temporary_password ? { temporary_password } : {}),
      ...(user_notice ? { user_notice } : {}),
      ...(credentials_email_sent ? { credentials_email_sent: true } : {}),
      ...(credentials_email_error ? { credentials_email_error } : {}),
    });
  } catch (error) {
    console.error('Approve organization error:', error);
    res.status(500).json({ error: 'Failed to approve organization', message: error.message });
  }
});

// Reject organization (admin)
app.post('/api/admin/organizations/:id/reject', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await executeQuery('UPDATE organizations SET is_approved = false WHERE id = ?', [id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Organization not found' });
    await websiteSync.recordDeletion('organization', id);
    
    // Invalidate cache
    invalidateCache('/api/admin/organizations');
    invalidateCache('/api/admin/stats');
    invalidateCache('/api/admin/moderation/count');
    invalidateCache('/api/admin/dashboard');
    invalidateCache('/api/admin/pending');

    res.json({ message: 'Organization rejected successfully' });
  } catch (error) {
    console.error('Reject organization error:', error);
    res.status(500).json({ error: 'Failed to reject organization', message: error.message });
  }
});

// Delete organization (admin)
app.delete('/api/admin/organizations/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const orgId = parseInt(req.params.id, 10);
    if (Number.isNaN(orgId) || orgId < 1) {
      return res.status(400).json({ error: 'Ongeldig organisatie-ID' });
    }

    const deleted = await deleteOrganizationAndRelated(orgId);
    if (!deleted.ok) {
      return res.status(deleted.status || 500).json({ error: deleted.error || 'Failed to delete organization' });
    }

    invalidateCache('/api/admin/organizations');
    invalidateCache('/api/admin/stats');
    invalidateCache('/api/admin/moderation/count');
    invalidateCache('/api/admin/dashboard');
    invalidateCache('/api/admin/pending');
    invalidateCache('/api/admin/users');
    invalidateCache('/api/organizations');
    invalidateCache('/api/news');
    invalidateCache('/api/events');
    invalidateCache('/api/app/bootstrap');

    res.json({
      success: true,
      message: deleted.name ? `Organisatie "${deleted.name}" verwijderd` : 'Organisatie verwijderd',
    });
  } catch (error) {
    if (isMysqlForeignKeyError(error)) {
      return res.status(409).json({
        error: 'Cannot delete organization in use',
        message: 'Deze organisatie kan niet worden verwijderd omdat er nog gekoppelde gegevens zijn.',
      });
    }
    console.error('Delete organization error:', error);
    res.status(500).json({ error: 'Failed to delete organization', message: error.message });
  }
});

// Migration endpoint for events table
app.post('/api/migrate-events', async (req, res) => {
  try {
    const client = await pool.connect();
    
    // Check if events table exists
    const tableCheck = await client.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'events'
      );
    `);
    
    if (!tableCheck.rows[0].exists) {
      // Create events table
      await client.query(`
        CREATE TABLE events (
          id SERIAL PRIMARY KEY,
          title VARCHAR(255) NOT NULL,
          description TEXT,
          event_date TIMESTAMP NOT NULL,
          end_date TIMESTAMP NULL,
          location VARCHAR(255),
          location_details TEXT,
          organizer_id INTEGER NOT NULL,
          organization_id INTEGER NULL,
          category VARCHAR(50) DEFAULT 'evenement',
          price DECIMAL(10,2) DEFAULT 0.00,
          max_attendees INTEGER NULL,
          image_url VARCHAR(255) NULL,
          status VARCHAR(20) DEFAULT 'scheduled',
          published_at TIMESTAMP NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (organizer_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL
        )
      `);
      
      client.release();
      res.json({ message: 'Events table created successfully' });
    } else {
      client.release();
      res.json({ message: 'Events table already exists' });
    }
  } catch (error) {
    console.error('Migration error:', error);
    res.status(500).json({ error: 'Migration failed', message: error.message });
  }
});

// Get all events (public)
app.get('/events', async (req, res) => {
  try {
    // Check if events table exists (MySQL)
    const tableCheck = await executeQuery(`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.tables 
        WHERE table_schema = DATABASE() 
          AND table_name = 'events'
      ) AS exists;
    `);
    
    if (!tableCheck.rows[0].exists) {
      console.log('[GET /events] Events table does not exist, returning empty array');
      return res.json({
        events: [],
        pagination: {
          page: 1,
          limit: 20,
          total: 0,
          pages: 0
        }
      });
    }

    const { page = 1, limit = 20, organization_id, status } = req.query;
    const offset = (page - 1) * limit;

    let query = `
      SELECT e.*, o.name as organization_name, o.brand_color as organization_brand_color, o.logo_url as organization_logo
      FROM events e
      LEFT JOIN organizations o ON e.organization_id = o.id
      WHERE e.status = 'scheduled'
    `;
    query += sqlPublicEventVisibility('e', 'o');

    const params = [];

    let paramCount = 0;
    if (organization_id) {
      const orgId = parseInt(organization_id);
      if (isNaN(orgId)) return res.status(400).json({ error: 'Invalid organization_id' });
      paramCount++;
      query += ` AND e.organization_id = $${paramCount}`;
      params.push(orgId);
    }
    if (status) {
      paramCount++;
      query += ` AND e.status = $${paramCount}`;
      params.push(status);
    }

    query += ` ORDER BY e.event_date ASC LIMIT ? OFFSET ?`;
    params.push(parseInt(limit), parseInt(offset));

    const result = await executeQuery(query, params);

    // Get total count
    let countQuery = `SELECT COUNT(*) as total FROM events e
      LEFT JOIN organizations o ON e.organization_id = o.id
      WHERE e.status = 'scheduled'`;
    countQuery += sqlPublicEventVisibility('e', 'o');
    const countParams = [];

    if (organization_id) {
      const orgId = parseInt(organization_id);
      if (!isNaN(orgId)) {
        countParams.push(orgId);
        countQuery += ` AND e.organization_id = $${countParams.length}`;
      }
    }
    if (status) {
      countParams.push(status);
      countQuery += ` AND e.status = $${countParams.length}`;
    }

    const countResult = await executeQuery(countQuery, countParams);

    res.json({
      events: (result.rows || []).map(stripHeavyMediaFromEventRow),
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: parseInt(countResult.rows[0].total),
        pages: Math.ceil(countResult.rows[0].total / limit)
      }
    });

  } catch (error) {
    console.error('[GET /events] Error:', error);
    console.error('[GET /events] Error stack:', error.stack);
    // Return empty array instead of error to prevent breaking the app
    res.json({
      events: [],
      pagination: {
        page: 1,
        limit: 20,
        total: 0,
        pages: 0
      }
    });
  }
});

// Get single event (public)
app.get('/events/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await executeQuery(`
      SELECT e.*, o.name as organization_name, o.brand_color as organization_brand_color, o.logo_url as organization_logo
      FROM events e
      LEFT JOIN organizations o ON e.organization_id = o.id
      WHERE e.id = $1
      ${sqlPublicEventVisibility('e', 'o')}
      LIMIT 1
    `, [parseInt(id)]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Event not found' });
    res.json({ event: result.rows[0] });
  } catch (error) {
    console.error('Get event error:', error);
    res.status(500).json({ error: 'Failed to get event', message: error.message });
  }
});

// Get events count (public)
app.get('/api/events/count', async (req, res) => {
  try {
    const { organization_id, status } = req.query;
    const hasOrgScope = organization_id != null && String(organization_id).trim() !== '';
    const showOnlyUpcoming = hasOrgScope
      ? req.query.upcoming === 'true'
      : req.query.upcoming !== 'false';

    let query = `
      SELECT COUNT(*) as total
      FROM events e
      LEFT JOIN organizations o ON e.organization_id = o.id
      WHERE 1=1
    `;
    const params = [];
    if (showOnlyUpcoming) {
      query += sqlEventUpcomingCutoff('e');
    }
    query += sqlPublicEventVisibility('e', 'o');
    if (organization_id) {
      query += ` AND e.organization_id = ?`;
      params.push(parseInt(organization_id, 10));
    }
    if (status) {
      query += ` AND e.status = ?`;
      params.push(status);
    }

    const result = await executeQuery(query, params);
    const total = result.rows[0]?.total || 0;

    res.json({ total: parseInt(total) });
  } catch (error) {
    console.error('Get events count error:', error);
    // Return 0 instead of error to prevent breaking the app
    res.json({ total: 0 });
  }
});

// Alias route for mobile app expecting /api/events
// Zelfde database-pad als org-CRUD (executeQuery): anders schrijft org naar directe MySQL
// terwijl deze route alleen via de PHP-proxy las → events wel in dashboard, niet in app.
app.get('/api/events', async (req, res) => {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const rawLimit = parseInt(req.query.limit, 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 20;
  const { organization_id, status } = req.query;
  const offset = (page - 1) * limit;
  const orgIds = parseIdList(organization_id);
  const hasOrgScope = orgIds.length > 0;
  const updatedSince = parseUpdatedSince(req.query.updated_since || req.query.updated_after);
  const includePast = req.query.include_past === 'true' || req.query.include_past === '1';
  const fromDate = req.query.from ? String(req.query.from).slice(0, 10) : '';
  const toDate = req.query.to ? String(req.query.to).slice(0, 10) : '';
  const showOnlyUpcoming = updatedSince || includePast || fromDate || toDate
    ? false
    : hasOrgScope
      ? req.query.upcoming === 'true'
      : req.query.upcoming !== 'false';

  const liveEvents = async () => {
    await ensureEventColumns();

    let query = `
      SELECT e.*, o.name as organization_name, o.brand_color as organization_brand_color, o.logo_url as organization_logo
      FROM events e
      LEFT JOIN organizations o ON e.organization_id = o.id
      WHERE 1=1
    `;
    const params = [];
    if (showOnlyUpcoming) {
      query += sqlEventUpcomingCutoff('e');
    }
    if (orgIds.length === 1) {
      query += ` AND e.organization_id = ?`;
      params.push(orgIds[0]);
    } else if (orgIds.length > 1) {
      query += ` AND e.organization_id IN (${orgIds.map(() => '?').join(',')})`;
      params.push(...orgIds);
    }
    if (status) {
      query += ` AND e.status = ?`;
      params.push(status);
    }
    if (updatedSince) {
      query += ` AND e.updated_at >= ?`;
      params.push(mysqlAmsterdam(updatedSince));
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
      query += ` AND GREATEST(e.event_date, COALESCE(e.event_end_date, e.event_date)) >= ?`;
      params.push(fromDate);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      query += ` AND e.event_date <= ?`;
      params.push(`${toDate} 23:59:59`);
    }
    query += sqlPublicEventVisibility('e', 'o');
    let orderClause = 'ORDER BY e.event_date ASC';
    if (hasOrgScope && !showOnlyUpcoming) {
      orderClause = 'ORDER BY e.event_date DESC';
    } else if (!hasOrgScope && !showOnlyUpcoming) {
      orderClause = `ORDER BY (
          GREATEST(e.event_date, COALESCE(e.event_end_date, e.event_date)) < CURDATE()
        ) ASC,
        CASE WHEN GREATEST(e.event_date, COALESCE(e.event_end_date, e.event_date)) >= CURDATE()
          THEN e.event_date END ASC,
        CASE WHEN GREATEST(e.event_date, COALESCE(e.event_end_date, e.event_date)) < CURDATE()
          THEN e.event_date END DESC,
        e.id DESC`;
    }
    query += ` ${orderClause} LIMIT ? OFFSET ?`;
    params.push(parseInt(limit, 10), parseInt(offset, 10));

    let countSql = `
      SELECT COUNT(*) as total
      FROM events e
      LEFT JOIN organizations o ON e.organization_id = o.id
      WHERE 1=1
    `;
    const countParams = [];
    if (showOnlyUpcoming) {
      countSql += sqlEventUpcomingCutoff('e');
    }
    if (orgIds.length === 1) {
      countSql += ` AND e.organization_id = ?`;
      countParams.push(orgIds[0]);
    } else if (orgIds.length > 1) {
      countSql += ` AND e.organization_id IN (${orgIds.map(() => '?').join(',')})`;
      countParams.push(...orgIds);
    }
    if (status) {
      countSql += ` AND e.status = ?`;
      countParams.push(status);
    }
    if (updatedSince) {
      countSql += ` AND e.updated_at >= ?`;
      countParams.push(mysqlAmsterdam(updatedSince));
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(fromDate)) {
      countSql += ` AND GREATEST(e.event_date, COALESCE(e.event_end_date, e.event_date)) >= ?`;
      countParams.push(fromDate);
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      countSql += ` AND e.event_date <= ?`;
      countParams.push(`${toDate} 23:59:59`);
    }
    countSql += sqlPublicEventVisibility('e', 'o');

    const [result, countResult] = await Promise.all([
      executeQuery(query, params),
      executeQuery(countSql, countParams)
    ]);

    const events = (result.rows || []).map((row) => withEventWebsiteFields(normalizePublicEventRow(row)));
    const total = parseInt(countResult.rows?.[0]?.total ?? 0, 10) || 0;

    return {
      events,
      pagination: {
        page: parseInt(page, 10),
        limit: parseInt(limit, 10),
        total,
        pages: Math.ceil(total / parseInt(limit, 10))
      }
    };
  };

  // Snapshot alleen algemene agenda (page 1, geen org-filter)
  const isDefaultSnapshot = page === 1 && !hasOrgScope && !status && showOnlyUpcoming && !updatedSince;

  if (isDefaultSnapshot) {
    await publicFallback.sendPublicOrFallback(res, {
      key: 'events-list',
      kind: 'events-list',
      failBody: {
        events: [],
        pagination: { page: 1, limit, total: 0, pages: 0 },
      },
      live: liveEvents,
    });
    return;
  }

  try {
    const payload = await publicFallback.withTimeout(liveEvents(), publicFallback.READ_TIMEOUT_MS);
    if (!publicFallback.isStructurallyValid(payload)) throw new Error('invalid_events_payload');
    res.json(publicFallback.attachMeta(payload, { fallback: false }));
  } catch (error) {
    console.error('[GET /api/events] Error:', error);
    try {
      await publicFallback.recordFallbackHit({
        key: 'events-list-filtered',
        reason: 'live_unavailable_no_snapshot',
      });
    } catch {
      /* ignore */
    }
    res.status(503).json(
      publicFallback.attachMeta(
        {
          events: [],
          pagination: { page, limit, total: 0, pages: 0 },
        },
        { fallback: true, error: 'Service temporarily unavailable' }
      )
    );
  }
});

// Alias route for single event
app.get('/api/events/:id', async (req, res) => {
  const { id } = req.params;
  const eventId = parseInt(id, 10);
  if (!Number.isFinite(eventId)) {
    return res.status(400).json({ error: 'Invalid event id' });
  }

  await publicFallback.sendPublicOrFallback(res, {
    key: `events/${eventId}`,
    kind: 'events-detail',
    failBody: { error: 'Service temporarily unavailable', event: null },
    isNotFound: (p) => p && p.__notFound === true,
    notFoundStatus: 404,
    live: async () => {
      await ensureEventColumns();
      const result = await executeQuery(`
      SELECT e.*, o.name as organization_name, o.brand_color as organization_brand_color, o.logo_url as organization_logo
      FROM events e
      LEFT JOIN organizations o ON e.organization_id = o.id
      WHERE e.id = $1
      ${sqlPublicEventVisibility('e', 'o')}
      LIMIT 1
    `, [eventId]);
      if (!result.rows || result.rows.length === 0) {
        return { __notFound: true, error: 'Event not found' };
      }
      return { event: withEventWebsiteFields(normalizePublicEventRow(result.rows[0])) };
    },
  });
});

// Get all events (admin)
app.get('/api/admin/events', authenticateToken, async (req, res) => {
  try {
    // Default hoog genoeg voor admin-overzicht (oude default 20 sneed veel events af)
    const { page = 1, limit = 5000, status, organization_id } = req.query;
    const offset = (page - 1) * limit;
    const orgIdFilter = organization_id != null && String(organization_id).trim() !== ''
      ? parseInt(organization_id, 10)
      : null;

    let query = `
      SELECT e.*, u.first_name, u.last_name, o.name as organization_name
      FROM events e
      LEFT JOIN users u ON e.organizer_id = u.id
      LEFT JOIN organizations o ON e.organization_id = o.id
      WHERE 1=1
    `;
    const params = [];

    if (orgIdFilter && !Number.isNaN(orgIdFilter)) {
      params.push(orgIdFilter);
      query += ` AND e.organization_id = ?`;
    }

    if (status) {
      params.push(status);
      query += ` AND e.status = ?`;
    }

    query += ` ORDER BY e.event_date DESC LIMIT ? OFFSET ?`;
    params.push(parseInt(limit), parseInt(offset));

    const result = await executeQuery(query, params);

    // Get total count
    let countQuery = 'SELECT COUNT(*) as total FROM events e WHERE 1=1';
    const countParams = [];

    if (orgIdFilter && !Number.isNaN(orgIdFilter)) {
      countParams.push(orgIdFilter);
      countQuery += ` AND e.organization_id = ?`;
    }
    
    if (status) {
      countParams.push(status);
      countQuery += ` AND e.status = ?`;
    }

    const countResult = await executeQuery(countQuery, countParams);

    res.json({
      events: result.rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: parseInt(countResult.rows[0].total),
        pages: Math.ceil(countResult.rows[0].total / limit)
      }
    });

  } catch (error) {
    console.error('Get admin events error:', error);
    res.status(500).json({
      error: 'Failed to get events',
      message: error.message
    });
  }
});

// Single admin event (voor bewerken; voorkomt fallback op paginalijst zonder ticketvelden)
app.get('/api/admin/events/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureEventColumns();
    const id = parseInt(req.params.id, 10);
    if (!Number.isFinite(id)) return res.status(400).json({ error: 'Invalid event id' });
    const result = await executeQuery(
      `SELECT e.*, u.first_name, u.last_name, o.name as organization_name
       FROM events e
       LEFT JOIN users u ON e.organizer_id = u.id
       LEFT JOIN organizations o ON e.organization_id = o.id
       WHERE e.id = ?
       LIMIT 1`,
      [id]
    );
    if (!result.rows?.length) return res.status(404).json({ error: 'Event not found' });
    res.json({ event: result.rows[0] });
  } catch (error) {
    console.error('GET /api/admin/events/:id error:', error);
    res.status(500).json({ error: 'Failed to get event', message: error.message });
  }
});

// ===== ADMIN EVENTS CRUD =====
// Create event
app.post('/api/admin/events', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureEventColumns();
    const { title, description, event_date, end_date, event_end_date, location, organization_id, status = 'scheduled', price, presale_price, image_url, pdf_url, ticket_url, ticket_label, more_info_url, more_info_label } = req.body;
    if (!title || !event_date) return res.status(400).json({ error: 'title and event_date are required' });
    const eventDateSql = toMysqlDateTime(event_date);
    if (!eventDateSql) return res.status(400).json({ error: 'Invalid event_date', message: 'Use a valid date/time (YYYY-MM-DD or datetime-local).' });
    const endRaw = event_end_date || end_date || null;
    const endSql = endRaw ? toMysqlDateTime(endRaw) : null;
    if (endRaw && !endSql) return res.status(400).json({ error: 'Invalid event end date' });
    const priceVal = normalizeEventPrice(price);
    const presalePriceVal = normalizeEventPrice(presale_price);
    const ticketUrlVal = normalizeTicketUrl(ticket_url) ?? null;
    const ticketLabelVal = normalizeOptionalShortLabel(ticket_label) ?? null;
    const moreInfoUrlVal = normalizeTicketUrl(more_info_url) ?? null;
    const moreInfoLabelVal = normalizeOptionalShortLabel(more_info_label) ?? null;

    // Organizer mag ontbreken; als user niet bestaat, zet organizer_id op null
    let organizerId = req.user?.userId || null;
    if (organizerId) {
      try {
        const orgCheck = await executeQuery('SELECT id FROM users WHERE id = ?', [organizerId]);
        if (!orgCheck.rows.length) organizerId = null;
      } catch (e) {
        organizerId = null;
      }
    }

    const insertResult = await executeInsert(
      `INSERT INTO events (title, description, event_date, event_end_date, location, organization_id, status, organizer_id, price, presale_price, image_url, pdf_url, ticket_url, ticket_label, more_info_url, more_info_label, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [title, description || null, eventDateSql, endSql, location || null, organization_id || null, status, organizerId, priceVal, presalePriceVal, image_url || null, pdf_url || null, ticketUrlVal, ticketLabelVal, moreInfoUrlVal, moreInfoLabelVal]
    );

    if (!insertResult.insertId) {
      throw new Error('Failed to insert event (no insertId)');
    }
    bumpPublicContentTotal('events');

    const fetchResult = await executeQuery(
      `SELECT id, title, description, event_date, event_end_date, location, organization_id, status, organizer_id, price, presale_price, image_url, pdf_url, ticket_url, ticket_label, more_info_url, more_info_label, created_at, updated_at
       FROM events WHERE id = ? LIMIT 1`,
      [insertResult.insertId]
    );

    const newEvent = fetchResult.rows[0];
    
    // Send push notification if event is scheduled and has organization
    if (status === 'scheduled' && organization_id) {
      await awaitPushSafe('event create', () =>
        notifyFollowersOfEvent(organization_id, newEvent.id, title, event_date),
      );
    }
    websiteSync.notifyWebsite({
      type: 'event',
      id: newEvent.id,
      action: 'created',
      organization_id: organization_id || null,
    });
    
    res.status(201).json({ event: newEvent });
  } catch (error) {
    console.error('Create event error:', error);
    res.status(500).json({ error: 'Failed to create event', message: error.message });
  }
});

// Update event
app.put('/api/admin/events/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureEventColumns();
    const { id } = req.params;
    const { title, description, event_date, end_date, event_end_date, location, organization_id, status, price, presale_price, image_url, pdf_url, ticket_url, ticket_label, more_info_url, more_info_label } = req.body;
    const prevEv = await executeQuery('SELECT pdf_url FROM events WHERE id = ? LIMIT 1', [id]);
    const oldPdfUrl = prevEv.rows?.[0]?.pdf_url || null;
    const sets = [];
    const params = [];
    const push = (v) => { params.push(v); return `?`; };
    if (title !== undefined) sets.push(`title = ${push(title)}`);
    if (description !== undefined) sets.push(`description = ${push(description)}`);
    if (event_date !== undefined) sets.push(`event_date = ${push(toMysqlDateTime(event_date))}`);
    if (end_date !== undefined || event_end_date !== undefined) sets.push(`event_end_date = ${push(toMysqlDateTime(event_end_date !== undefined ? event_end_date : end_date))}`);
    if (location !== undefined) sets.push(`location = ${push(location)}`);
    if (organization_id !== undefined) sets.push(`organization_id = ${push(organization_id)}`);
    if (status !== undefined) sets.push(`status = ${push(status)}`);
    if (price !== undefined) sets.push(`price = ${push(normalizeEventPrice(price))}`);
    if (presale_price !== undefined) sets.push(`presale_price = ${push(normalizeEventPrice(presale_price))}`);
    if (image_url !== undefined) sets.push(`image_url = ${push(image_url)}`);
    if (pdf_url !== undefined) sets.push(`pdf_url = ${push(pdf_url)}`);
    if (ticket_url !== undefined) sets.push(`ticket_url = ${push(normalizeTicketUrl(ticket_url))}`);
    if (ticket_label !== undefined) sets.push(`ticket_label = ${push(normalizeOptionalShortLabel(ticket_label))}`);
    if (more_info_url !== undefined) sets.push(`more_info_url = ${push(normalizeTicketUrl(more_info_url))}`);
    if (more_info_label !== undefined) sets.push(`more_info_label = ${push(normalizeOptionalShortLabel(more_info_label))}`);
    if (!sets.length) return res.status(400).json({ error: 'No fields to update' });
    params.push(id);
    await executeQuery(
      `UPDATE events SET ${sets.join(', ')}, updated_at = NOW() WHERE id = ?`,
      params
    );

    const fetchResult = await executeQuery(
      `SELECT id, title, description, event_date, event_end_date, location, organization_id, status, organizer_id, price, presale_price, image_url, pdf_url, ticket_url, ticket_label, more_info_url, more_info_label, created_at, updated_at
       FROM events WHERE id = ? LIMIT 1`,
      [id]
    );
    if (!fetchResult.rows.length) return res.status(404).json({ error: 'Event not found' });
    if (pdf_url !== undefined) {
      const newPdfUrl = pdf_url || null;
      if (oldPdfUrl && oldPdfUrl !== newPdfUrl) {
        cleanupHostedPdfIfUnreferenced(oldPdfUrl).catch(() => {});
      }
    }
    websiteSync.notifyWebsite({
      type: 'event',
      id: Number(id),
      action: 'updated',
      organization_id: fetchResult.rows[0].organization_id,
    });
    res.json({ event: fetchResult.rows[0] });
  } catch (error) {
    console.error('Update event error:', error);
    res.status(500).json({ error: 'Failed to update event', message: error.message });
  }
});

// Evenement publiceren (moderatie)
app.post('/api/admin/events/:id/publish', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const prevResult = await executeQuery(
      'SELECT title, organization_id, event_date, status, is_published FROM events WHERE id = ? LIMIT 1',
      [id]
    );
    if (!prevResult.rows?.length) {
      return res.status(404).json({ error: 'Evenement niet gevonden' });
    }
    const prevEvent = prevResult.rows[0];
    const wasPublished = !!prevEvent.is_published;

    const upd = await executeQuery(
      'UPDATE events SET is_published = true, updated_at = NOW() WHERE id = ?',
      [id],
    );
    if (!upd.rowCount) {
      return res.status(404).json({ error: 'Evenement niet gevonden' });
    }
    const eventStatus = prevEvent.status || 'scheduled';
    if (!wasPublished && eventStatus === 'scheduled' && prevEvent.organization_id) {
      await awaitPushSafe('event publish', () =>
        notifyFollowersOfEvent(
          prevEvent.organization_id,
          id,
          prevEvent.title,
          prevEvent.event_date,
        ),
      );
    }
    invalidateCache('/api/admin/moderation/count');
    invalidateCache('/api/admin/dashboard');
    invalidateCache('/api/admin/pending');
    websiteSync.notifyWebsite({
      type: 'event',
      id: Number(id),
      action: wasPublished ? 'updated' : 'created',
      organization_id: prevEvent.organization_id,
    });
    res.json({ message: 'Evenement gepubliceerd' });
  } catch (error) {
    console.error('Publish event error:', error);
    res.status(500).json({ error: 'Publiceren mislukt', message: error.message });
  }
});

// Delete event
app.delete('/api/admin/events/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const prev = await executeQuery('SELECT pdf_url FROM events WHERE id = ? LIMIT 1', [id]);
    const oldPdfUrl = prev.rows?.[0]?.pdf_url || null;
    const result = await executeQuery('DELETE FROM events WHERE id = ?', [id]);
    if (!result.rowCount) return res.status(404).json({ error: 'Event not found' });
    await websiteSync.recordDeletion('event', id);
    if (oldPdfUrl) {
      cleanupHostedPdfIfUnreferenced(oldPdfUrl).catch(() => {});
    }
    invalidateCache('/api/admin/moderation/count');
    invalidateCache('/api/admin/pending');
    invalidateCache('/api/admin/dashboard');
    res.json({ success: true });
  } catch (error) {
    if (error.code === '23503') return res.status(409).json({ error: 'Cannot delete event in use' });
    console.error('Delete event error:', error);
    res.status(500).json({ error: 'Failed to delete event', message: error.message });
  }
});

// ===== ADMIN FOUND-LOST MODERATION =====
// ===== ADMIN PRACTICAL INFO ENDPOINTS =====
app.get('/api/admin/practical-info', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const result = await executeQuery('SELECT * FROM practical_info ORDER BY sort_order ASC, id ASC');
    res.json({ items: result.rows || [] });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get practical info', message: error.message });
  }
});

app.post('/api/admin/practical-info', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { title, subtitle, icon, content, type, url, sort_order, is_active } = req.body;
    if (!title) return res.status(400).json({ error: 'Title is required' });
    const result = await executeInsert(
      'INSERT INTO practical_info (title, subtitle, icon, content, type, url, sort_order, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [title, subtitle || null, icon || 'information-circle-outline', content || null, type || 'info', url || null, sort_order || 0, is_active !== false ? 1 : 0]
    );
    res.status(201).json({ success: true, id: result.insertId });
  } catch (error) {
    res.status(500).json({ error: 'Failed to create practical info', message: error.message });
  }
});

app.put('/api/admin/practical-info/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const { title, subtitle, icon, content, type, url, sort_order, is_active } = req.body;
    await executeQuery(
      'UPDATE practical_info SET title = ?, subtitle = ?, icon = ?, content = ?, type = ?, url = ?, sort_order = ?, is_active = ? WHERE id = ?',
      [title, subtitle || null, icon || 'information-circle-outline', content || null, type || 'info', url || null, sort_order || 0, is_active !== false ? 1 : 0, id]
    );
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update practical info', message: error.message });
  }
});

app.delete('/api/admin/practical-info/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    await executeQuery('DELETE FROM practical_info WHERE id = ?', [id]);
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to delete practical info', message: error.message });
  }
});

// ── App-instellingen (admin) ─────────────────────────────────
// Opgeslagen in content_pages (slug _setting_*) — werkt via db-proxy zonder extra tabel/whitelist.
const MODERATION_NOTIFICATION_EMAIL_SLUG = '_setting_moderation_notification_email';

function isInternalSettingSlug(slug) {
  return String(slug || '').startsWith('_setting_');
}

async function getModerationNotificationEmailFromDb() {
  const result = await executeQuery(
    'SELECT content FROM content_pages WHERE slug = ? LIMIT 1',
    [MODERATION_NOTIFICATION_EMAIL_SLUG],
  );
  const value = result.rows?.[0]?.content;
  return value != null && String(value).trim() !== '' ? String(value).trim() : '';
}

async function setModerationNotificationEmailInDb(email) {
  const existing = await executeQuery(
    'SELECT id FROM content_pages WHERE slug = ? LIMIT 1',
    [MODERATION_NOTIFICATION_EMAIL_SLUG],
  );
  if (existing.rows?.length > 0) {
    await executeQuery(
      'UPDATE content_pages SET title = ?, content = ? WHERE slug = ?',
      ['Moderatie notificatie e-mail', email, MODERATION_NOTIFICATION_EMAIL_SLUG],
    );
  } else {
    await executeInsert(
      'INSERT INTO content_pages (slug, title, content) VALUES (?, ?, ?)',
      [MODERATION_NOTIFICATION_EMAIL_SLUG, 'Moderatie notificatie e-mail', email],
    );
  }
}

async function getModerationNotificationEmail() {
  const fromDb = await getModerationNotificationEmailFromDb();
  const fromEnv = (process.env.MODERATION_NOTIFICATION_EMAIL || process.env.ADMIN_NOTIFICATION_EMAIL || '').trim();
  return fromDb || fromEnv || null;
}

app.get('/api/admin/settings/moderation-notification', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const email = await getModerationNotificationEmailFromDb();
    res.json({ email });
  } catch (error) {
    console.error('Get moderation notification email error:', error);
    res.status(500).json({ error: 'Kon instelling niet ophalen', message: error.message });
  }
});

app.put('/api/admin/settings/moderation-notification', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const email = req.body?.email != null ? String(req.body.email).trim() : '';
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: 'Ongeldig e-mailadres' });
    }
    await setModerationNotificationEmailInDb(email);
    res.json({ success: true, email });
  } catch (error) {
    console.error('Save moderation notification email error:', error);
    res.status(500).json({ error: 'Kon instelling niet opslaan', message: error.message });
  }
});

app.post('/api/admin/settings/moderation-notification/test', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const toEmail = await getModerationNotificationEmail();
    if (!toEmail) {
      return res.status(400).json({ error: 'Geen notificatie-adres ingesteld' });
    }
    const result = await sendMailViaHosting({
      toEmail,
      subject: 'Holwert: test moderatie-notificatie',
      html: '<p>Dit is een testmail van het Holwert admin-panel.</p><p>Als je dit leest, werken moderatie-notificaties.</p>',
      text: 'Dit is een testmail van het Holwert admin-panel. Als je dit leest, werken moderatie-notificaties.',
    });
    if (!result.ok) {
      return res.status(502).json({ error: 'Testmail mislukt', message: result.reason || 'Onbekende fout' });
    }
    res.json({ success: true, message: `Testmail verstuurd naar ${toEmail}` });
  } catch (error) {
    console.error('Test moderation notification email error:', error);
    res.status(500).json({ error: 'Testmail mislukt', message: error.message });
  }
});

const DORPSOMROEPER_SLUG = '_setting_global_app_banner';

function parseDorpsomroeperFromContent(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  try {
    const parsed = JSON.parse(String(raw));
    if (!parsed || typeof parsed !== 'object') return null;
    const text = parsed.text != null ? String(parsed.text).trim() : '';
    const bannerId = parsed.bannerId != null ? String(parsed.bannerId).trim() : '';
    const enabled = parsed.enabled === true || parsed.enabled === 'true';
    const until =
      parsed.until != null && String(parsed.until).trim() !== '' ? String(parsed.until).trim() : null;
    return { enabled, text, bannerId, until };
  } catch {
    return null;
  }
}

function isDorpsomroeperActive(banner) {
  if (!banner || !banner.enabled || !banner.text || !banner.bannerId) return false;
  if (banner.until) {
    const untilEnd = new Date(`${banner.until}T23:59:59`);
    if (!Number.isNaN(untilEnd.getTime()) && untilEnd < new Date()) return false;
  }
  return true;
}

function buildPublicDorpsomroeperResponse(banner) {
  if (!isDorpsomroeperActive(banner)) {
    return { active: false, text: null, bannerId: null };
  }
  return { active: true, text: banner.text, bannerId: banner.bannerId };
}

function generateDorpsomroeperId() {
  return `dorpsomroeper-${Date.now()}`;
}

async function getDorpsomroeperFromDb() {
  const result = await executeQuery(
    'SELECT content FROM content_pages WHERE slug = ? LIMIT 1',
    [DORPSOMROEPER_SLUG],
  );
  return parseDorpsomroeperFromContent(result.rows?.[0]?.content);
}

async function setDorpsomroeperInDb(banner) {
  const content = JSON.stringify({
    enabled: banner.enabled === true,
    text: banner.text || '',
    bannerId: banner.bannerId || '',
    until: banner.until || null,
  });
  await executeQuery(
    `INSERT INTO content_pages (slug, title, content) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE title = VALUES(title), content = VALUES(content)`,
    [DORPSOMROEPER_SLUG, 'Dorpsomroeper', content],
  );
}

/**
 * Push voor Dorpsomroeper — alle actieve apparaat-tokens, geen gebruikersvoorkeur (superadmin kiest bij publicatie).
 */
async function notifyAllUsersOfDorpsomroeper(text, bannerId) {
  const body = String(text || '').trim();
  if (!body) return { success: false, sent: 0 };

  const result = await executeQuery(
    `SELECT pt.id, pt.user_id, pt.token
     FROM push_tokens pt
     WHERE (pt.is_active = 1 OR pt.is_active = true)
     ORDER BY pt.last_used_at DESC, pt.updated_at DESC, pt.id DESC`,
  );

  const eligibleRows = pickLatestPushTokenPerUser(result.rows || []);
  if (!eligibleRows.length) {
    console.log('[dorpsomroeper push] geen actieve tokens');
    return { success: true, sent: 0 };
  }

  const notification = {
    title: 'Dorpsomroeper',
    body: body.length > 200 ? `${body.slice(0, 197)}…` : body,
    data: {
      type: 'dorpsomroeper',
      bannerId: bannerId || '',
    },
  };

  let sent = 0;
  for (const batch of chunkArray(eligibleRows, 100)) {
    const tokens = batch.map((row) => row.token).filter(Boolean);
    if (!tokens.length) continue;
    const sendResult = await sendPushNotification(tokens, notification);
    if (!sendResult.success) continue;
    sent += sendResult.sent ?? tokens.length;

    for (const row of batch) {
      try {
        await executeQuery(
          `INSERT INTO notification_history
           (user_id, push_token_id, notification_type, title, body, data, status)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            row.user_id,
            row.id,
            'dorpsomroeper',
            notification.title,
            notification.body,
            JSON.stringify(notification.data || {}),
            'sent',
          ],
        );
      } catch {
        /* history optioneel */
      }
    }
  }

  console.log(`📢 Dorpsomroeper push verstuurd naar ${sent} apparaat(en)`);
  return { success: sent > 0, sent };
}

async function handleDorpsomroeperGet(req, res) {
  await publicFallback.sendPublicOrFallback(res, {
    key: 'dorpsomroeper',
    kind: 'dorpsomroeper',
    failBody: { active: false, text: null, bannerId: null, error: 'Service temporarily unavailable' },
    live: async () => {
      const banner = await getDorpsomroeperFromDb();
      return buildPublicDorpsomroeperResponse(banner);
    },
  });
}

async function handleDorpsomroeperAdminGet(req, res) {
  try {
    res.set('Cache-Control', 'no-store');
    const banner = await getDorpsomroeperFromDb();
    if (!banner) {
      return res.json({ enabled: false, text: '', bannerId: '', until: null });
    }
    res.json({
      enabled: banner.enabled,
      text: banner.text,
      bannerId: banner.bannerId,
      until: banner.until,
    });
  } catch (error) {
    console.error('Get dorpsomroeper settings error:', error);
    res.status(500).json({ error: 'Kon instelling niet ophalen', message: error.message });
  }
}

async function handleDorpsomroeperAdminPut(req, res) {
  try {
    const enabled = req.body?.enabled === true || req.body?.enabled === 'true';
    const sendPush = req.body?.sendPush === true || req.body?.sendPush === 'true';
    const text = req.body?.text != null ? String(req.body.text).trim() : '';
    const untilRaw = req.body?.until;
    const until = untilRaw != null && String(untilRaw).trim() !== '' ? String(untilRaw).trim() : null;

    if (enabled && !text) {
      return res.status(400).json({ error: 'Tekst is verplicht wanneer de mededeling actief is' });
    }
    if (text.length > 500) {
      return res.status(400).json({ error: 'Tekst mag maximaal 500 tekens bevatten' });
    }
    if (until && Number.isNaN(new Date(`${until}T12:00:00`).getTime())) {
      return res.status(400).json({ error: 'Ongeldige einddatum' });
    }

    const existing = await getDorpsomroeperFromDb();
    let bannerId = existing?.bannerId || generateDorpsomroeperId();
    const textChanged = !existing || (existing.text || '') !== text;
    const enablingFresh = enabled && (!existing?.enabled || textChanged);
    if (enablingFresh) {
      bannerId = generateDorpsomroeperId();
    }

    const banner = { enabled, text, bannerId, until };
    await setDorpsomroeperInDb(banner);

    const saved = await getDorpsomroeperFromDb();
    const savedEnabled = saved?.enabled === true;
    if (savedEnabled !== enabled) {
      console.error('[dorpsomroeper] verify mislukt', { wanted: enabled, got: saved?.enabled, saved });
      return res.status(500).json({
        error: 'Instelling kon niet worden opgeslagen',
        message: 'De database bevestigde de wijziging niet. Probeer opnieuw of neem contact op.',
      });
    }

    const pushAttempted = sendPush && enabled && !!text;
    let pushSent = 0;
    if (pushAttempted) {
      const pushResult = await notifyAllUsersOfDorpsomroeper(text, bannerId);
      pushSent = pushResult.sent ?? 0;
    }

    res.json({ success: true, ...banner, pushQueued: pushAttempted, pushSent });
  } catch (error) {
    console.error('Save dorpsomroeper error:', error);
    res.status(500).json({ error: 'Kon instelling niet opslaan', message: error.message });
  }
}

app.get('/api/app/dorpsomroeper', handleDorpsomroeperGet);
app.get('/api/app/global-banner', handleDorpsomroeperGet);

/** Status van publieke fallback-snapshots (geen secrets; handig om Blob-opslag te controleren). */
app.get('/api/app/fallback-status', async (req, res) => {
  try {
    const summary = await publicFallback.getStatusSummary();
    res.set('Cache-Control', 'no-store');
    res.json(summary);
  } catch (error) {
    res.status(500).json({ error: 'Kon fallback-status niet ophalen', message: error.message });
  }
});

app.get('/api/admin/settings/dorpsomroeper', authenticateToken, requireDorpsomroeperAdmin, handleDorpsomroeperAdminGet);
app.get('/api/admin/settings/global-banner', authenticateToken, requireDorpsomroeperAdmin, handleDorpsomroeperAdminGet);

app.put('/api/admin/settings/dorpsomroeper', authenticateToken, requireDorpsomroeperAdmin, handleDorpsomroeperAdminPut);
app.put('/api/admin/settings/global-banner', authenticateToken, requireDorpsomroeperAdmin, handleDorpsomroeperAdminPut);

const DASHBOARD_BANNER_SLUG = '_setting_dashboard_banner';

function parseDashboardBannerFromContent(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  try {
    const parsed = JSON.parse(String(raw));
    if (!parsed || typeof parsed !== 'object') return null;
    const text = parsed.text != null ? String(parsed.text).trim() : '';
    const bannerId = parsed.bannerId != null ? String(parsed.bannerId).trim() : '';
    const enabled = parsed.enabled === true || parsed.enabled === 'true';
    return { enabled, text, bannerId };
  } catch {
    return null;
  }
}

function isDashboardBannerActive(banner) {
  return !!(banner && banner.enabled && banner.text && banner.bannerId);
}

async function getDashboardBannerFromDb() {
  const result = await executeQuery(
    'SELECT content FROM content_pages WHERE slug = ? LIMIT 1',
    [DASHBOARD_BANNER_SLUG],
  );
  return parseDashboardBannerFromContent(result.rows?.[0]?.content);
}

async function setDashboardBannerInDb(banner) {
  const content = JSON.stringify({
    enabled: banner.enabled === true,
    text: banner.text || '',
    bannerId: banner.bannerId || '',
  });
  await executeQuery(
    `INSERT INTO content_pages (slug, title, content) VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE title = VALUES(title), content = VALUES(content)`,
    [DASHBOARD_BANNER_SLUG, 'Dashboardmelding', content],
  );
}

app.get('/api/org/dashboard-banner', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const banner = await getDashboardBannerFromDb();
    if (!isDashboardBannerActive(banner)) {
      return res.json({ active: false, text: null, bannerId: null });
    }
    res.json({ active: true, text: banner.text, bannerId: banner.bannerId });
  } catch (error) {
    console.error('GET /api/org/dashboard-banner error:', error);
    res.status(500).json({ error: 'Kon melding niet ophalen', message: error.message });
  }
});

app.get('/api/admin/settings/dashboard-banner', authenticateToken, requireDorpsomroeperAdmin, async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const banner = await getDashboardBannerFromDb();
    if (!banner) return res.json({ enabled: false, text: '', bannerId: '' });
    res.json({ enabled: banner.enabled, text: banner.text, bannerId: banner.bannerId });
  } catch (error) {
    console.error('Get dashboard banner error:', error);
    res.status(500).json({ error: 'Kon melding niet ophalen', message: error.message });
  }
});

app.put('/api/admin/settings/dashboard-banner', authenticateToken, requireDorpsomroeperAdmin, async (req, res) => {
  try {
    const enabled = req.body?.enabled === true || req.body?.enabled === 'true';
    const text = req.body?.text != null ? String(req.body.text).trim() : '';
    if (enabled && !text) {
      return res.status(400).json({ error: 'Tekst is verplicht wanneer de balk actief is' });
    }
    if (text.length > 1000) {
      return res.status(400).json({ error: 'Tekst mag maximaal 1000 tekens bevatten' });
    }

    const existing = await getDashboardBannerFromDb();
    let bannerId = existing?.bannerId || `dashboard-${Date.now()}`;
    const textChanged = !existing || (existing.text || '') !== text;
    const enablingFresh = enabled && (!existing?.enabled || textChanged);
    if (enablingFresh) bannerId = `dashboard-${Date.now()}`;

    const banner = { enabled, text, bannerId };
    await setDashboardBannerInDb(banner);
    const saved = await getDashboardBannerFromDb();
    if ((saved?.enabled === true) !== enabled) {
      return res.status(500).json({
        error: 'Melding kon niet worden opgeslagen',
        message: 'De database bevestigde de wijziging niet. Probeer opnieuw.',
      });
    }
    res.json({ success: true, ...banner });
  } catch (error) {
    console.error('Save dashboard banner error:', error);
    res.status(500).json({ error: 'Kon melding niet opslaan', message: error.message });
  }
});

// ── Content Pages (admin) ────────────────────────────────────
app.get('/api/admin/content-pages', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const result = await executeQuery('SELECT * FROM content_pages ORDER BY slug ASC');
    let pages = (result.rows || []).filter((p) => !isInternalSettingSlug(p.slug));

    // Als er nog geen pagina's zijn, toon in ieder geval de twee standaard-pagina's
    if (!pages || pages.length === 0) {
      pages = [
        {
          slug: 'privacy',
          title: 'Privacybeleid (app)',
          content: '',
          updated_at: null,
        },
        {
          slug: 'terms',
          title: 'Gebruiksvoorwaarden (app)',
          content: '',
          updated_at: null,
        },
      ];
    }

    res.json({ pages });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get content pages', message: error.message });
  }
});

app.put('/api/admin/content-pages/:slug', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { slug } = req.params;
    const { title, content } = req.body;
    if (!title) return res.status(400).json({ error: 'Title is required' });
    const existing = await executeQuery('SELECT id FROM content_pages WHERE slug = ?', [slug]);
    if (existing.rows && existing.rows.length > 0) {
      await executeQuery(
        'UPDATE content_pages SET title = ?, content = ? WHERE slug = ?',
        [title, content || '', slug]
      );
    } else {
      await executeInsert(
        'INSERT INTO content_pages (slug, title, content) VALUES (?, ?, ?)',
        [slug, title, content || '']
      );
    }
    invalidateCache('/api/app/content-pages');
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: 'Failed to update content page', message: error.message });
  }
});

// ── Content Pages (public) ───────────────────────────────────
app.get('/api/app/content-pages/:slug', async (req, res) => {
  try {
    const { slug } = req.params;
    if (isInternalSettingSlug(slug)) {
      return res.status(404).json({ error: 'Page not found' });
    }
    const result = await executeQuery('SELECT slug, title, content, updated_at FROM content_pages WHERE slug = ?', [slug]);
    if (!result.rows || result.rows.length === 0) {
      return res.status(404).json({ error: 'Page not found' });
    }
    // Juridische teksten wijzigen soms; geen CDN/app-cache op oude terms/privacy
    res.set('Cache-Control', 'private, no-store, max-age=0');
    res.json({ page: result.rows[0] });
  } catch (error) {
    res.status(500).json({ error: 'Failed to get content page', message: error.message });
  }
});

// Public HTML pages for store links (Privacy Policy / Terms) – content from backend
function contentPageHtml(slug, title, content) {
  const safeTitle = String(title || slug).replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = content ? formatRichTextForWeb(content) : '<p>Geen inhoud.</p>';
  return `<!DOCTYPE html>
<html lang="nl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${safeTitle} – Dorpsapp Holwert</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 720px; margin: 0 auto; padding: 24px; line-height: 1.6; color: #1f2937; }
    h1, h2 { color: #1e3a8a; }
    a { color: #1e3a8a; }
  </style>
</head>
<body>
  ${body}
</body>
</html>`;
}
async function serveContentPageHtml(req, res, slug, defaultTitle, errorTitle) {
  try {
    const result = await executeQuery('SELECT slug, title, content FROM content_pages WHERE slug = ?', [slug]);
    if (!result.rows || result.rows.length === 0) {
      res.status(404).set('Content-Type', 'text/html; charset=utf-8').send(contentPageHtml(slug, defaultTitle, '<p>Pagina niet gevonden.</p>'));
      return;
    }
    const { title, content } = result.rows[0];
    res.set('Content-Type', 'text/html; charset=utf-8').send(contentPageHtml(slug, title, content));
  } catch (e) {
    res.status(500).set('Content-Type', 'text/html; charset=utf-8').send(contentPageHtml(slug, errorTitle, '<p>Kon pagina niet laden.</p>'));
  }
}
app.get('/privacy', (req, res) => serveContentPageHtml(req, res, 'privacy', 'Privacybeleid', 'Fout'));
app.get('/terms', (req, res) => serveContentPageHtml(req, res, 'terms', 'Gebruiksvoorwaarden', 'Fout'));
app.get('/api/privacy', (req, res) => serveContentPageHtml(req, res, 'privacy', 'Privacybeleid', 'Fout'));
app.get('/api/terms', (req, res) => serveContentPageHtml(req, res, 'terms', 'Gebruiksvoorwaarden', 'Fout'));

// Get all users (admin)
app.get('/api/admin/users', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { page = 1, limit = 20, role } = req.query;
    const offset = (page - 1) * limit;

    let query = `
      SELECT u.*
      FROM users u
      WHERE 1=1
    `;
    const params = [];

    let paramCount = 0;
    if (role) {
      paramCount++;
      params.push(role);
      query += ` AND u.role = $${paramCount}`;
    }

    paramCount++;
    query += ` ORDER BY u.created_at DESC LIMIT $${paramCount}`;
    params.push(parseInt(limit));
    
    paramCount++;
    query += ` OFFSET $${paramCount}`;
    params.push(parseInt(offset));

    const result = await executeQuery(query, params);

    // Get total count
    let countQuery = 'SELECT COUNT(*) as total FROM users u WHERE 1=1';
    const countParams = [];
    
    if (role) {
      countParams.push(role);
      countQuery += ` AND u.role = $${countParams.length}`;
    }

    const countResult = await executeQuery(countQuery, countParams);

    res.json({
      users: result.rows,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: parseInt(countResult.rows[0].total),
        pages: Math.ceil(countResult.rows[0].total / limit)
      }
    });

  } catch (error) {
    console.error('Get admin users error:', error);
    res.status(500).json({
      error: 'Failed to get users',
      message: error.message
    });
  }
});

// Create user (admin)
function isMysqlDuplicateError(error) {
  if (!error) return false;
  if (error.code === '23505' || error.code === 'ER_DUP_ENTRY' || error.errno === 1062) return true;
  const m = String(error.message || '').toLowerCase();
  return m.includes('duplicate entry') || m.includes('unique constraint') || m.includes('already exists');
}

app.post('/api/admin/users', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureUsersPhoneColumn();
    await ensureUsersOrganizationIdColumn();
    const {
      first_name,
      last_name,
      email,
      password,
      role = 'user',
      is_active = true,
      organization_id,
      phone,
      relationship_with_holwert,
    } = req.body;
    const hashed = await bcrypt.hash(password, 10);
    const orgId =
      organization_id != null && organization_id !== ''
        ? parseInt(organization_id, 10)
        : null;
    const orgIdValid = orgId != null && !Number.isNaN(orgId) && orgId > 0;
    const activeVal =
      is_active === false || is_active === 0 || is_active === '0' || is_active === 'false' ? 0 : 1;

    let fn = first_name != null ? String(first_name).trim() : '';
    let ln = last_name != null ? String(last_name).trim() : '';

    if (!email || !password) {
      return res.status(400).json({ error: 'E-mail en wachtwoord zijn verplicht.' });
    }

    const emailTrim = String(email).trim();
    const phoneTrim = phone != null && String(phone).trim() !== '' ? String(phone).trim().slice(0, 20) : null;
    const relRaw = relationship_with_holwert != null ? String(relationship_with_holwert).trim() : '';
    const allowedRel = new Set(['resident', 'former_resident', 'vacation_home', 'interested', 'tourist', 'entrepreneur', 'association', 'visitor']);
    const relVal = allowedRel.has(relRaw) ? relRaw : null;

    if (orgIdValid) {
      const orgR = await executeQuery('SELECT name, email FROM organizations WHERE id = ? LIMIT 1', [orgId]);
      if (!orgR.rows?.length) {
        return res.status(404).json({ error: 'Organisatie niet gevonden' });
      }
      const orgRow = orgR.rows[0];
      const orgName = String(orgRow.name || 'Organisatie').trim() || 'Organisatie';

      const dashResult = await ensureOrLinkOrgDashboardUser({
        orgId,
        email: emailTrim,
        password,
        orgName,
      });

      if (!dashResult.ok) {
        const status =
          dashResult.reason === 'app_user_email' || dashResult.reason === 'other_org' ? 409 : 400;
        return res.status(status).json({
          error: dashResult.error || 'Account kon niet worden aangemaakt.',
          ...(dashResult.message ? { message: dashResult.message } : {}),
        });
      }

      let credentials_email_sent = false;
      let credentials_email_error = null;
      if (String(password).length >= 6) {
        const mailResult = await sendOrgDashboardWelcomeEmailViaHosting({
          toEmail: emailTrim,
          orgName,
          loginEmail: emailTrim,
          temporaryPassword: String(password),
          variant: 'created',
        });
        credentials_email_sent = !!mailResult.ok;
        if (!mailResult.ok) {
          credentials_email_error = mailResult.reason || 'Mail versturen mislukt';
          console.warn(
            '[admin create org-dashboard user] credentials mail mislukt:',
            credentials_email_error,
            'naar',
            emailTrim,
          );
        }
      }

      const mailSuffix = credentials_email_sent
        ? ' Inloggegevens zijn per e-mail verstuurd.'
        : credentials_email_error
          ? ` Kon inloggegevens niet per e-mail versturen (${credentials_email_error}).`
          : '';

      const user = await fetchAdminUserById(dashResult.userId);
      const basePayload = {
        linked: dashResult.linked,
        created: dashResult.created,
        ...(credentials_email_sent ? { credentials_email_sent: true } : {}),
        ...(credentials_email_error ? { credentials_email_error } : {}),
      };

      if (!user) {
        return res.status(201).json({
          user: { id: dashResult.userId, email: emailTrim, organization_id: orgId },
          ...basePayload,
          message: `Dashboard-account aangemaakt.${mailSuffix}`.trim(),
        });
      }

      let message;
      if (dashResult.linked) {
        message = `Bestaand account gekoppeld aan de organisatie (zelfde e-mail als contactadres mag).${mailSuffix}`;
      } else if (dashResult.created) {
        message = `Dashboard-account aangemaakt.${mailSuffix}`;
      } else {
        message = `Dashboard-account bijgewerkt.${mailSuffix}`;
      }

      return res.status(dashResult.created ? 201 : 200).json({
        user,
        ...basePayload,
        message: message.trim(),
      });
    }

    if (!fn || !ln) {
      return res.status(400).json({
        error: 'Voornaam en achternaam zijn verplicht voor een app-gebruiker.',
      });
    }
    if (!relVal) {
      return res.status(400).json({
        error: 'Kies een relatie met Holwert (verplicht voor een app-gebruiker).',
      });
    }

    let existingUser = null;
    try {
      const dup = await executeQuery(
        'SELECT id FROM users WHERE LOWER(TRIM(email)) = LOWER(TRIM(?)) LIMIT 1',
        [emailTrim],
      );
      existingUser = dup.rows?.[0] ?? null;
    } catch (_) {
      const dup = await executeQuery('SELECT id FROM users WHERE email = ? LIMIT 1', [emailTrim]);
      existingUser = dup.rows?.[0] ?? null;
    }

    if (existingUser) {
      return res.status(409).json({ error: 'Dit e-mailadres is al geregistreerd.' });
    }

    const insertResult = await executeInsert(
      `INSERT INTO users (first_name, last_name, email, password_hash, role, is_active, organization_id, relationship_with_holwert, phone)
       VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
      [fn, ln, emailTrim, hashed, role, activeVal, relVal, phoneTrim],
    );

    let userId = insertResult.insertId || insertResult.rows?.[0]?.id;
    if (!userId) {
      const refetch = await executeQuery('SELECT id FROM users WHERE email = ? LIMIT 1', [emailTrim]);
      userId = refetch.rows?.[0]?.id;
    }
    if (!userId) {
      return res.status(500).json({
        error: 'Account kon niet worden aangemaakt.',
        message: 'De database gaf geen gebruikers-id terug.',
      });
    }

    try {
      await executeQuery('UPDATE users SET profile_number = ? WHERE id = ?', [
        String(userId).padStart(4, '0'),
        userId,
      ]);
    } catch (_) {
      /* optioneel */
    }

    const user = await fetchAdminUserById(userId);
    res.status(201).json({ user: user || { id: userId, email: emailTrim } });
  } catch (error) {
    if (isMysqlDuplicateError(error)) {
      return res.status(409).json({
        error: 'Dit e-mailadres is al in gebruik.',
        message:
          'Gebruik een ander e-mailadres, of koppel het bestaande account aan de organisatie via Gebruikers → Bewerken.',
      });
    }
    console.error('Create user error:', error);
    res.status(500).json({
      error: 'Account kon niet worden aangemaakt.',
      message: error.message || 'Onbekende serverfout',
    });
  }
});

// Update user (admin)
app.put('/api/admin/users/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureUsersPhoneColumn();
    await ensureUsersOrganizationIdColumn();
    const { id } = req.params;
    const { first_name, last_name, email, password, role, is_active, profile_image_url, relationship_with_holwert, profile_number, organization_id, phone } = req.body;
    const sets = [];
    const params = [];
    const push = (v) => { params.push(v); return '?'; };
    if (first_name !== undefined) { sets.push('first_name = ?'); params.push(first_name); }
    if (last_name !== undefined) { sets.push('last_name = ?'); params.push(last_name); }
    if (email !== undefined) { sets.push('email = ?'); params.push(email); }
    if (phone !== undefined) { sets.push('phone = ?'); params.push(phone === '' || phone == null ? null : String(phone).trim().slice(0, 20)); }
    if (role !== undefined) { sets.push('role = ?'); params.push(role); }
    if (is_active !== undefined) { sets.push('is_active = ?'); params.push(is_active); }
    if (profile_image_url !== undefined) { sets.push('profile_image_url = ?'); params.push(profile_image_url); }
    if (relationship_with_holwert !== undefined) { sets.push('relationship_with_holwert = ?'); params.push(relationship_with_holwert); }
    if (profile_number !== undefined) { sets.push('profile_number = ?'); params.push(profile_number); }
    if (organization_id !== undefined) { sets.push('organization_id = ?'); params.push(organization_id === '' || organization_id == null ? null : parseInt(organization_id, 10)); }
    if (password !== undefined && String(password).trim() !== '') {
      const nextPassword = String(password);
      if (nextPassword.length < 6) {
        return res.status(400).json({ error: 'Het wachtwoord moet minimaal 6 tekens zijn' });
      }
      const jwtRole = normalizeAdminRole(req.user && req.user.role);
      let isSuperAdmin = SUPERADMIN_ROLES.has(jwtRole);
      if (!isSuperAdmin && req.user?.userId != null) {
        const roleRow = await executeQuery('SELECT role FROM users WHERE id = ?', [req.user.userId]);
        isSuperAdmin = SUPERADMIN_ROLES.has(normalizeAdminRole(roleRow.rows?.[0]?.role));
      }
      if (!isSuperAdmin) {
        return res.status(403).json({ error: 'Alleen een superadmin kan een wachtwoord instellen' });
      }
      const hashed = await bcrypt.hash(nextPassword, 10);
      sets.push('password_hash = ?');
      params.push(hashed);
    }
    if (!sets.length) return res.status(400).json({ error: 'No fields to update' });
    params.push(id);

    await executeQuery(
      `UPDATE users SET ${sets.join(', ')}, updated_at = NOW() WHERE id = ?`,
      params
    );

    const user = await fetchAdminUserById(id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({
      user: {
        ...user,
        profile_picture: user.profile_image_url || null
      }
    });
  } catch (error) {
    if (error.code === '23505' || error.code === 'ER_DUP_ENTRY' || error.errno === 1062) {
      return res.status(409).json({ error: 'Email already exists' });
    }
    console.error('Update user error:', error);
    res.status(500).json({ error: 'Failed to update user', message: error.message });
  }
});

// Delete user (admin)
app.delete('/api/admin/users/:id', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const { id } = req.params;
    const result = await executeQuery('DELETE FROM users WHERE id = $1', [id]);
    if (!result.rowCount) return res.status(404).json({ error: 'User not found' });
    res.json({ success: true });
  } catch (error) {
    if (error.code === '23503') return res.status(409).json({ error: 'Cannot delete user in use' });
    console.error('Delete user error:', error);
    res.status(500).json({ error: 'Failed to delete user', message: error.message });
  }
});

// ===== ORGANISATIE-PORTAL (uitgeklede admin voor één organisatie) =====
// Vereist: user met organization_id in JWT (super-admin koppelt user aan org in admin).

app.get('/api/org/me', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureOrgColumns();
    const orgId = req.organizationId;
    let orgResult;
    try {
      orgResult = await executeQuery(
        `SELECT id, name, category, description, bio, is_approved, website, email, phone, whatsapp, address,
         facebook, instagram, twitter, linkedin, brand_color, logo_url, privacy_statement, rss_feed_url, rss_last_synced_at, created_at, updated_at
         FROM organizations WHERE id = ?`,
        [orgId]
      );
    } catch (colErr) {
      orgResult = await executeQuery(
        `SELECT id, name, category, description, bio, is_approved, website, email, phone, whatsapp, address,
         facebook, instagram, twitter, linkedin, brand_color, logo_url, created_at, updated_at
         FROM organizations WHERE id = ?`,
        [orgId]
      );
    }
    if (!orgResult.rows?.length) {
      return res.status(404).json({
        error: 'Organisatie niet gevonden',
        message:
          'Je account verwijst naar een organisatie die niet (meer) bestaat. Controleer organization_id in de database of neem contact op met de beheerder.',
      });
    }
    let loginEmail = req.user.email || null;
    let role = req.user.role || null;
    try {
      const userRes = await executeQuery(
        'SELECT email, role FROM users WHERE id = ? LIMIT 1',
        [req.user.userId],
      );
      if (userRes.rows?.length) {
        loginEmail = userRes.rows[0].email || loginEmail;
        role = userRes.rows[0].role || role;
      }
    } catch (_) {
      /* JWT-velden als fallback */
    }
    res.json({
      user: { id: req.user.userId, email: loginEmail, role, organization_id: orgId },
      organization: orgResult.rows[0]
    });
  } catch (error) {
    console.error('GET /api/org/me error:', error);
    res.status(500).json({ error: 'Failed to load', message: error.message });
  }
});

app.get('/api/org/profile', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureOrgColumns();
    const orgId = req.organizationId;
    const result = await executeQuery(
      `SELECT id, name, category, description, bio, website, email, show_email, phone, whatsapp, address,
       facebook, instagram, twitter, linkedin, brand_color, logo_url, privacy_statement, rss_feed_url, rss_last_synced_at, is_approved, show_on_website, created_at, updated_at
       FROM organizations WHERE id = ?`,
      [orgId]
    );
    if (!result.rows?.length) return res.status(404).json({ error: 'Organisatie niet gevonden' });
    res.json({ organization: result.rows[0] });
  } catch (error) {
    console.error('GET /api/org/profile error:', error);
    res.status(500).json({ error: 'Failed to load profile', message: error.message });
  }
});

app.put('/api/org/profile', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureOrgColumns();
    const orgId = req.organizationId;
    const raw = req.body || {};
    /** Zelfde inhoudelijke velden als superadmin (`PUT /admin/organizations/:id`), behalve `is_approved` (alleen beheerder). */
    const allowed = [
      'name',
      'category',
      'description',
      'bio',
      'website',
      'email',
      'show_email',
      'phone',
      'whatsapp',
      'address',
      'facebook',
      'instagram',
      'twitter',
      'linkedin',
      'brand_color',
      'logo_url',
      'privacy_statement',
      'rss_feed_url',
      'show_on_website',
    ];
    if (raw.name !== undefined) {
      const nm = raw.name != null ? String(raw.name).trim() : '';
      if (!nm) {
        return res.status(400).json({ error: 'Naam mag niet leeg zijn' });
      }
    }
    const sets = [];
    const values = [];
    allowed.forEach((key) => {
      if (raw[key] !== undefined) {
        let v = raw[key];
        if (key === 'name') v = String(v).trim();
        if (key === 'category') v = normalizeOrgCategory(v);
        if (key === 'show_email') v = !!v; // zorg dat het altijd een boolean is
        if (key === 'show_on_website') v = parseBoolFlag(v) === false ? 0 : 1;
        if (key === 'rss_feed_url') {
          v = v == null || String(v).trim() === '' ? null : String(v).trim().slice(0, 2000);
        }
        sets.push(`${key} = ?`);
        values.push(v);
      }
    });
    if (sets.length === 0) return res.status(400).json({ error: 'Geen velden om bij te werken' });
    values.push(orgId);
    await executeQuery(`UPDATE organizations SET ${sets.join(', ')}, updated_at = NOW() WHERE id = ?`, values);
    const updated = await executeQuery(
      `SELECT id, name, category, description, bio, website, email, phone, whatsapp, address,
       facebook, instagram, twitter, linkedin, brand_color, logo_url, privacy_statement, rss_feed_url, rss_last_synced_at, is_approved, show_on_website, updated_at
       FROM organizations WHERE id = ?`,
      [orgId]
    );
    websiteSync.notifyWebsite({ type: 'organization', id: orgId, action: 'updated' });
    res.json({ organization: updated.rows[0] });
  } catch (error) {
    console.error('PUT /api/org/profile error:', error);
    res.status(500).json({ error: 'Failed to update profile', message: error.message });
  }
});

// ----- Organisatie-profielblokken (org-portal) -----
app.get('/api/org/profile-blocks/meta', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    const orgId = req.organizationId;
    const orgRow = await executeQuery('SELECT category FROM organizations WHERE id = ? LIMIT 1', [orgId]);
    const category = orgRow.rows?.[0]?.category || 'vereniging';
    res.json({
      block_types: orgProfileBlocks.ORG_PROFILE_BLOCK_TYPES.map((id) => ({
        id,
        label: orgProfileBlocks.BLOCK_TYPE_LABELS[id] || id,
      })),
      suggested_types: orgProfileBlocks.suggestedTypesForCategory(category),
      weekday_labels: orgProfileBlocks.WEEKDAY_LABELS,
      header_icons: orgProfileBlocks.HEADER_ICON_PRESETS,
      upcoming_holidays: orgProfileBlocks.upcomingPublicHolidays(120),
    });
  } catch (error) {
    console.error('GET /api/org/profile-blocks/meta error:', error);
    res.status(500).json({ error: 'Kon bloktypes niet laden', message: error.message });
  }
});

app.get('/api/org/profile-blocks', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureOrganizationProfileBlocksTable();
    const orgId = req.organizationId;
    const result = await executeQuery(
      `SELECT id, block_type, title, data_json, sort_order, is_visible, created_at, updated_at
       FROM organization_profile_blocks WHERE organization_id = ? ORDER BY sort_order ASC, id ASC`,
      [orgId]
    );
    const blocks = (result.rows || []).map((row) => orgProfileBlocks.mapBlockRow(row));
    res.json({ blocks });
  } catch (error) {
    console.error('GET /api/org/profile-blocks error:', error);
    res.status(500).json({ error: 'Kon profielblokken niet laden', message: error.message });
  }
});

app.post('/api/org/profile-blocks', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureOrganizationProfileBlocksTable();
    const orgId = req.organizationId;
    const { block_type, title, data, is_visible, sort_order } = req.body || {};
    if (!orgProfileBlocks.isAllowedBlockType(block_type)) {
      return res.status(400).json({ error: 'Ongeldig bloktype' });
    }
    const finalTitle = String(title || orgProfileBlocks.defaultTitleForType(block_type)).trim().slice(0, 255);
    if (!finalTitle) return res.status(400).json({ error: 'Titel is verplicht' });
    const normalized = orgProfileBlocks.normalizeBlockData(block_type, data ?? orgProfileBlocks.defaultDataForType(block_type));
    if (block_type === 'download') {
      const pdfError = orgProfileBlocks.downloadBlockError(normalized);
      if (pdfError) return res.status(400).json({ error: pdfError });
    }
    const countRes = await executeQuery(
      'SELECT COUNT(*) AS total FROM organization_profile_blocks WHERE organization_id = ?',
      [orgId]
    );
    const nextSort = sort_order != null ? parseInt(sort_order, 10) : (parseInt(countRes.rows?.[0]?.total, 10) || 0);
    const insert = await executeInsert(
      `INSERT INTO organization_profile_blocks (organization_id, block_type, title, data_json, sort_order, is_visible, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [orgId, block_type, finalTitle, JSON.stringify(normalized), nextSort, is_visible !== false]
    );
    const id = insert.insertId;
    const row = await executeQuery(
      'SELECT id, block_type, title, data_json, sort_order, is_visible, created_at, updated_at FROM organization_profile_blocks WHERE id = ? AND organization_id = ?',
      [id, orgId]
    );
    invalidateCache(`/api/organizations/${orgId}/profile-blocks`);
    res.status(201).json({ block: orgProfileBlocks.mapBlockRow(row.rows[0]) });
  } catch (error) {
    console.error('POST /api/org/profile-blocks error:', error);
    res.status(500).json({ error: 'Kon profielblok niet aanmaken', message: error.message });
  }
});

app.put('/api/org/profile-blocks/:id', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureOrganizationProfileBlocksTable();
    const orgId = req.organizationId;
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'Ongeldig id' });
    const existing = await executeQuery(
      'SELECT id, block_type FROM organization_profile_blocks WHERE id = ? AND organization_id = ? LIMIT 1',
      [id, orgId]
    );
    if (!existing.rows?.length) return res.status(404).json({ error: 'Blok niet gevonden' });
    const blockType = existing.rows[0].block_type;
    const { title, data, is_visible, sort_order } = req.body || {};
    const sets = [];
    const params = [];
    if (title !== undefined) {
      const finalTitle = String(title).trim().slice(0, 255);
      if (!finalTitle) return res.status(400).json({ error: 'Titel is verplicht' });
      sets.push('title = ?');
      params.push(finalTitle);
    }
    if (data !== undefined) {
      const normalized = orgProfileBlocks.normalizeBlockData(blockType, data);
      if (blockType === 'download') {
        const pdfError = orgProfileBlocks.downloadBlockError(normalized);
        if (pdfError) return res.status(400).json({ error: pdfError });
      }
      sets.push('data_json = ?');
      params.push(JSON.stringify(normalized));
    }
    if (is_visible !== undefined) {
      sets.push('is_visible = ?');
      params.push(!!is_visible);
    }
    if (sort_order !== undefined) {
      sets.push('sort_order = ?');
      params.push(parseInt(sort_order, 10) || 0);
    }
    if (!sets.length) return res.status(400).json({ error: 'Geen velden om bij te werken' });
    sets.push('updated_at = NOW()');
    params.push(id, orgId);
    await executeQuery(
      `UPDATE organization_profile_blocks SET ${sets.join(', ')} WHERE id = ? AND organization_id = ?`,
      params
    );
    const row = await executeQuery(
      'SELECT id, block_type, title, data_json, sort_order, is_visible, created_at, updated_at FROM organization_profile_blocks WHERE id = ? AND organization_id = ?',
      [id, orgId]
    );
    invalidateCache(`/api/organizations/${orgId}/profile-blocks`);
    res.json({ block: orgProfileBlocks.mapBlockRow(row.rows[0]) });
  } catch (error) {
    console.error('PUT /api/org/profile-blocks/:id error:', error);
    res.status(500).json({ error: 'Kon profielblok niet bijwerken', message: error.message });
  }
});

app.delete('/api/org/profile-blocks/:id', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureOrganizationProfileBlocksTable();
    const orgId = req.organizationId;
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'Ongeldig id' });
    const del = await executeQuery(
      'DELETE FROM organization_profile_blocks WHERE id = ? AND organization_id = ?',
      [id, orgId]
    );
    if (!(del.rowCount ?? del.rows?.length)) return res.status(404).json({ error: 'Blok niet gevonden' });
    invalidateCache(`/api/organizations/${orgId}/profile-blocks`);
    res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/org/profile-blocks/:id error:', error);
    res.status(500).json({ error: 'Kon profielblok niet verwijderen', message: error.message });
  }
});

// Eigen inlogwachtwoord wijzigen (organisatie-dashboard, niet het org.-contact e-mailveld)
app.put('/api/org/me/password', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    const userId = req.user && req.user.userId;
    if (userId == null) {
      return res.status(400).json({ error: 'Ongeldige sessie. Log opnieuw in.' });
    }
    const cur =
      req.body?.current_password != null ? String(req.body.current_password) : '';
    const neu = req.body?.new_password != null ? String(req.body.new_password) : '';
    if (!cur) {
      return res.status(400).json({ error: 'Vul je huidige wachtwoord in.' });
    }
    if (neu.length < 6) {
      return res.status(400).json({ error: 'Nieuw wachtwoord moet minimaal 6 tekens zijn.' });
    }
    const row = await executeQuery(
      'SELECT id, password_hash FROM users WHERE id = ? LIMIT 1',
      [userId],
    );
    if (!row.rows?.length) {
      return res.status(404).json({ error: 'Gebruiker niet gevonden' });
    }
    const hash = row.rows[0].password_hash;
    const ok = hash ? await bcrypt.compare(cur, hash) : false;
    if (!ok) {
      return res.status(401).json({ error: 'Huidig wachtwoord is onjuist.' });
    }
    const hashed = await bcrypt.hash(neu, 10);
    await executeQuery('UPDATE users SET password_hash = ?, updated_at = NOW() WHERE id = ?', [
      hashed,
      userId,
    ]);
    try {
      await executeQuery('DELETE FROM org_password_resets WHERE user_id = ?', [userId]);
    } catch (e) {
      /* org_password_resets kan ontbreken op oudere omgevingen */
    }
    try {
      await executeQuery('DELETE FROM app_password_resets WHERE user_id = ?', [userId]);
    } catch (e) {
      /* app_password_resets kan ontbreken op oudere omgevingen */
    }
    return res.json({
      message: 'Je wachtwoord is bijgewerkt. Gebruik bij de volgende keer inloggen je nieuwe wachtwoord.',
    });
  } catch (error) {
    console.error('PUT /api/org/me/password error:', error);
    res.status(500).json({ error: 'Wachtwoord wijzigen mislukt', message: error.message });
  }
});

async function sendOrgEmailChangeConfirmEmailViaHosting({ toEmail, confirmUrl, orgName, oldEmail }) {
  const esc = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const orgLabel = orgName ? String(orgName).trim() : 'jullie organisatie';
  const subject = `Holwert: bevestig nieuw inlog-e-mailadres (${orgLabel})`;
  const html = `<p>Er is een wijziging van het <strong>dashboard-inlogadres</strong> aangevraagd voor <strong>${esc(orgLabel)}</strong>.</p>
<p>Nieuw adres: <strong>${esc(toEmail)}</strong><br>Huidig adres: <strong>${esc(oldEmail)}</strong></p>
<p><a href="${esc(confirmUrl)}">Klik hier om het nieuwe e-mailadres te bevestigen</a></p>
<p>Of kopieer deze link:<br><span style="word-break:break-all">${esc(confirmUrl)}</span></p>
<p>Deze link is <strong>1 uur</strong> geldig. Heb je dit niet zelf aangevraagd, negeer deze e-mail.</p>`;
  const text = `Er is een wijziging van het dashboard-inlogadres aangevraagd voor ${orgLabel}.

Nieuw adres: ${toEmail}
Huidig adres: ${oldEmail}

Bevestig via deze link (1 uur geldig):
${confirmUrl}

Heb je dit niet zelf aangevraagd, negeer deze e-mail.`;
  return sendMailViaHosting({ toEmail, subject, html, text });
}

async function sendOrgEmailChangeNoticeOldEmailViaHosting({ toEmail, newEmail, orgName }) {
  const esc = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const orgLabel = orgName ? String(orgName).trim() : 'jullie organisatie';
  const subject = `Holwert: inlog-e-mail wijzigen aangevraagd (${orgLabel})`;
  const html = `<p>Er is een wijziging van het <strong>dashboard-inlogadres</strong> aangevraagd voor <strong>${esc(orgLabel)}</strong>.</p>
<p>Als dit klopt, moet het nieuwe adres (<strong>${esc(newEmail)}</strong>) de bevestigingsmail openen.</p>
<p>Heb je dit <strong>niet</strong> zelf gedaan? Wijzig dan meteen je wachtwoord in het dashboard, of neem contact op met de beheerder van Holwert.</p>`;
  const text = `Er is een wijziging van het dashboard-inlogadres aangevraagd voor ${orgLabel}.

Nieuw adres (nog te bevestigen): ${newEmail}

Heb je dit niet zelf gedaan? Wijzig je wachtwoord of neem contact op met de beheerder.`;
  return sendMailViaHosting({ toEmail, subject, html, text });
}

async function sendOrgEmailChangeCompletedEmailViaHosting({ toEmail, loginEmail, orgName, variant }) {
  const esc = (s) =>
    String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const orgLabel = orgName ? String(orgName).trim() : 'jullie organisatie';
  const dashUrl = getOrgDashboardPublicBaseUrl();
  const isNew = variant === 'new';
  const subject = isNew
    ? `Holwert: inloggen voortaan met dit adres (${orgLabel})`
    : `Holwert: inlog-e-mail is gewijzigd (${orgLabel})`;
  const bodyHtml = isNew
    ? `<p>Het inlogadres voor het organisatie-dashboard van <strong>${esc(orgLabel)}</strong> is bevestigd.</p>
<p>Voortaan log je in met: <strong>${esc(loginEmail)}</strong></p>
<p><a href="${esc(dashUrl)}">Open het dashboard</a></p>`
    : `<p>Het inlogadres voor het organisatie-dashboard van <strong>${esc(orgLabel)}</strong> is gewijzigd.</p>
<p>Nieuw inlogadres: <strong>${esc(loginEmail)}</strong></p>
<p>Dit adres (<strong>${esc(toEmail)}</strong>) werkt niet meer als inlognaam.</p>`;
  const bodyText = isNew
    ? `Het inlogadres voor ${orgLabel} is bevestigd. Voortaan: ${loginEmail}\n${dashUrl}`
    : `Het inlogadres voor ${orgLabel} is gewijzigd naar ${loginEmail}. Dit oude adres werkt niet meer als inlognaam.`;
  return sendMailViaHosting({ toEmail, subject, html: bodyHtml, text: bodyText });
}

app.post('/api/org/me/email-change', authenticateToken, requireOrgPortal, orgForgotPasswordRateLimiter, async (req, res) => {
  try {
    const userId = req.user && req.user.userId;
    const orgId = req.organizationId;
    if (userId == null) {
      return res.status(400).json({ error: 'Ongeldige sessie. Log opnieuw in.' });
    }
    const curPw = req.body?.current_password != null ? String(req.body.current_password) : '';
    const newEmailRaw = req.body?.new_email != null ? String(req.body.new_email).trim().toLowerCase() : '';
    if (!curPw) {
      return res.status(400).json({ error: 'Vul je huidige wachtwoord in.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(newEmailRaw) || newEmailRaw.length > 255) {
      return res.status(400).json({ error: 'Vul een geldig nieuw e-mailadres in.' });
    }
    const userRes = await executeQuery(
      'SELECT id, email, password_hash FROM users WHERE id = ? LIMIT 1',
      [userId],
    );
    if (!userRes.rows?.length) {
      return res.status(404).json({ error: 'Gebruiker niet gevonden' });
    }
    const user = userRes.rows[0];
    const oldEmail = String(user.email || '').trim().toLowerCase();
    if (!oldEmail) {
      return res.status(400).json({ error: 'Dit account heeft geen inlog-e-mailadres.' });
    }
    if (newEmailRaw === oldEmail) {
      return res.status(400).json({ error: 'Dit is al je huidige inlog-e-mailadres.' });
    }
    const ok = user.password_hash ? await bcrypt.compare(curPw, user.password_hash) : false;
    if (!ok) {
      return res.status(401).json({ error: 'Huidig wachtwoord is onjuist.' });
    }
    const dup = await executeQuery(
      'SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND id <> ? LIMIT 1',
      [newEmailRaw, userId],
    );
    if (dup.rows?.length) {
      return res.status(409).json({ error: 'Dit e-mailadres is al in gebruik bij een ander account.' });
    }
    await ensureOrgEmailChangesTable();
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashOrgPasswordResetToken(rawToken);
    try {
      await executeQuery('DELETE FROM org_email_changes WHERE user_id = ?', [userId]);
    } catch (delErr) {
      if (!isMysqlMissingTableError(delErr)) throw delErr;
      await ensureOrgEmailChangesTable();
    }
    await executeInsert(
      `INSERT INTO org_email_changes (user_id, organization_id, old_email, new_email, token_hash, expires_at)
       VALUES (?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 1 HOUR))`,
      [userId, orgId || null, oldEmail, newEmailRaw, tokenHash],
    );
    const orgInfo = orgId ? await lookupOrganizationNameForReset(orgId) : null;
    const confirmUrl = `${getOrgDashboardPublicBaseUrl()}?confirm-email=${encodeURIComponent(rawToken)}`;
    const sentNew = await sendOrgEmailChangeConfirmEmailViaHosting({
      toEmail: newEmailRaw,
      confirmUrl,
      orgName: orgInfo?.name || null,
      oldEmail,
    });
    if (!sentNew.ok) {
      await executeQuery('DELETE FROM org_email_changes WHERE user_id = ?', [userId]).catch(() => {});
      return res.status(503).json({
        error: 'Bevestigingsmail naar het nieuwe adres lukte niet. Probeer het later opnieuw.',
        message: sentNew.reason,
      });
    }
    const sentOld = await sendOrgEmailChangeNoticeOldEmailViaHosting({
      toEmail: oldEmail,
      newEmail: newEmailRaw,
      orgName: orgInfo?.name || null,
    });
    if (!sentOld.ok) {
      console.warn('[org-email-change] waarschuwing naar oud adres mislukt:', sentOld.reason, oldEmail);
    }
    return res.json({
      message:
        'Er is een bevestigingsmail gestuurd naar het nieuwe adres. Open die link binnen 1 uur. Het oude adres heeft een waarschuwing ontvangen.',
      pending_email: newEmailRaw,
    });
  } catch (error) {
    const msg = String(error?.message || '');
    if (/disallowed table/i.test(msg) && /org_email_changes/i.test(msg)) {
      console.error('org-email-change: org_email_changes niet op proxy-whitelist');
      return res.status(503).json({
        error: 'E-mail wijzigen is tijdelijk niet beschikbaar. De beheerder moet db-proxy.php bijwerken (tabel org_email_changes).',
        message: msg,
      });
    }
    console.error('POST /api/org/me/email-change error:', error);
    return res.status(500).json({ error: 'E-mail wijzigen mislukt', message: error.message });
  }
});

async function handleOrgConfirmEmailChangeRequest(req, res) {
  try {
    const token = req.body?.token != null ? String(req.body.token).trim() : '';
    if (!token || !/^[a-f0-9]{64}$/i.test(token)) {
      return res.status(400).json({ error: 'Ongeldige of verlopen bevestigingslink.' });
    }
    await ensureOrgEmailChangesTable();
    const tokenHash = hashOrgPasswordResetToken(token);
    const rowRes = await executeQuery(
      `SELECT id, user_id, organization_id, old_email, new_email FROM org_email_changes
       WHERE token_hash = ?
         AND expires_at > NOW()
         AND created_at > DATE_SUB(NOW(), INTERVAL 1 HOUR)
       LIMIT 1`,
      [tokenHash],
    );
    if (!rowRes.rows?.length) {
      return res.status(400).json({ error: 'Ongeldige of verlopen bevestigingslink.' });
    }
    const row = rowRes.rows[0];
    const userId = row.user_id;
    const newEmail = String(row.new_email || '').trim().toLowerCase();
    const oldEmail = String(row.old_email || '').trim().toLowerCase();
    const dup = await executeQuery(
      'SELECT id FROM users WHERE LOWER(TRIM(email)) = ? AND id <> ? LIMIT 1',
      [newEmail, userId],
    );
    if (dup.rows?.length) {
      await executeQuery('DELETE FROM org_email_changes WHERE id = ?', [row.id]).catch(() => {});
      return res.status(409).json({ error: 'Dit e-mailadres is inmiddels in gebruik bij een ander account.' });
    }
    const userCheck = await executeQuery(
      'SELECT id, email FROM users WHERE id = ? LIMIT 1',
      [userId],
    );
    if (!userCheck.rows?.length) {
      await executeQuery('DELETE FROM org_email_changes WHERE id = ?', [row.id]).catch(() => {});
      return res.status(404).json({ error: 'Account niet gevonden.' });
    }
    try {
      await executeQuery('UPDATE users SET email = ?, updated_at = NOW() WHERE id = ?', [newEmail, userId]);
    } catch (updErr) {
      if (updErr.code === '23505' || updErr.code === 'ER_DUP_ENTRY' || updErr.errno === 1062) {
        return res.status(409).json({ error: 'Dit e-mailadres is al in gebruik bij een ander account.' });
      }
      throw updErr;
    }
    await executeQuery('DELETE FROM org_email_changes WHERE user_id = ?', [userId]).catch(() => {});
    const orgInfo = row.organization_id
      ? await lookupOrganizationNameForReset(row.organization_id)
      : null;
    await sendOrgEmailChangeCompletedEmailViaHosting({
      toEmail: newEmail,
      loginEmail: newEmail,
      orgName: orgInfo?.name || null,
      variant: 'new',
    }).catch(() => {});
    if (oldEmail && oldEmail !== newEmail) {
      await sendOrgEmailChangeCompletedEmailViaHosting({
        toEmail: oldEmail,
        loginEmail: newEmail,
        orgName: orgInfo?.name || null,
        variant: 'old',
      }).catch(() => {});
    }
    return res.json({
      message: 'Je inlog-e-mailadres is bijgewerkt. Log opnieuw in met het nieuwe adres.',
      email: newEmail,
    });
  } catch (error) {
    const msg = String(error?.message || '');
    if (/disallowed table/i.test(msg) && /org_email_changes/i.test(msg)) {
      return res.status(503).json({
        error: 'Bevestigen is tijdelijk niet beschikbaar. De beheerder moet db-proxy.php bijwerken (tabel org_email_changes).',
        message: msg,
      });
    }
    console.error('org-confirm-email-change error:', error);
    return res.status(500).json({ error: 'Bevestigen mislukt', message: error.message });
  }
}

app.post('/api/auth/org-confirm-email-change', orgForgotPasswordRateLimiter, handleOrgConfirmEmailChangeRequest);
app.post('/auth/org-confirm-email-change', orgForgotPasswordRateLimiter, handleOrgConfirmEmailChangeRequest);

// Nieuws voor eigen organisatie
app.get('/api/org/news', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureNewsColumns();
    const { page = 1, limit = 20, status } = req.query;
    const offset = (page - 1) * limit;
    const orgId = req.organizationId;
    let query = `SELECT n.id, n.title, LEFT(COALESCE(n.content, ''), 500) as excerpt, n.category, n.custom_category, n.image_url, n.is_published, n.open_count, n.user_open_count, n.reactions_open, COALESCE(n.published_at, n.created_at) as published_at, n.organization_id, n.created_at, n.updated_at
      FROM news n WHERE n.organization_id = ?`;
    const params = [orgId];
    if (status === 'published') { query += ` AND n.is_published = true`; }
    else if (status === 'pending') { query += ` AND n.is_published = false`; }
    query += ` ORDER BY COALESCE(n.published_at, n.created_at) DESC, n.id DESC LIMIT ? OFFSET ?`;
    params.push(parseInt(limit), parseInt(offset));
    const result = await executeQuery(query, params);
    const countResult = await executeQuery(
      `SELECT COUNT(*) as total FROM news n WHERE n.organization_id = ?${status === 'published' ? ' AND n.is_published = true' : ''}${status === 'pending' ? ' AND n.is_published = false' : ''}`,
      [orgId]
    );
    res.json({
      news: (result.rows || []).map((row) => ({
        ...row,
        excerpt: stripHtmlForPreview(row.excerpt, 120),
      })),
      pagination: { page: parseInt(page), limit: parseInt(limit), total: parseInt(countResult.rows[0].total), pages: Math.ceil(countResult.rows[0].total / limit) }
    });
  } catch (error) {
    console.error('GET /api/org/news error:', error);
    res.status(500).json({ error: 'Failed to load news', message: error.message });
  }
});

app.get('/api/org/news/:id', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureNewsColumns();
    const orgId = req.organizationId;
    const result = await executeQuery(
      'SELECT id, title, content, excerpt, category, custom_category, image_url, youtube_url, source_name, source_url, pdf_url, linked_event_id, gallery_json, is_published, show_on_website, open_count, user_open_count, reactions_open, COALESCE(published_at, created_at) as published_at, organization_id, author_id, created_at, updated_at FROM news WHERE id = ? AND organization_id = ?',
      [req.params.id, orgId]
    );
    if (!result.rows?.length) return res.status(404).json({ error: 'Artikel niet gevonden' });
    const article = result.rows[0];
    const linked_event = await fetchPublicLinkedEvent(article.linked_event_id);
    res.json({
      article: {
        ...article,
        gallery: parseNewsGalleryFromRow(article.gallery_json),
        linked_event,
      },
    });
  } catch (error) {
    console.error('GET /api/org/news/:id error:', error);
    res.status(500).json({ error: 'Failed to load article', message: error.message });
  }
});

app.post('/api/org/news', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureNewsColumns();
    const orgId = req.organizationId;
    const userId = req.user.userId;
    const { title, content, category, custom_category, image_url, youtube_url, source_name, source_url, pdf_url, is_published, published_at, reactions_open, linked_event_id, gallery } = req.body || {};
    if (!String(title || '').trim() || !newsBodyHasContent(content)) {
      return res.status(400).json({ error: 'Titel en inhoud zijn verplicht' });
    }
    const finalCategory = category || 'dorpsnieuws';
    const finalCustomCategory = finalCategory === 'overig' && custom_category ? String(custom_category).trim() : null;
    const isPublished = is_published === true;
    const reactionsOpen = reactionsOpenFlag(reactions_open) ? 1 : 0;
    let linkedEventId = null;
    try {
      const checked = await assertOrgOwnsLinkedEvent(orgId, linked_event_id);
      linkedEventId = checked === undefined ? null : checked;
    } catch (linkErr) {
      return res.status(linkErr.statusCode || 400).json({ error: linkErr.message });
    }
    const gallerySer = serializeNewsGallery(gallery !== undefined ? gallery : []);
    const pubAt = (published_at != null && String(published_at).trim() !== '')
      ? toMysqlDateTime(published_at)
      : null;

    let insertSql;
    let insertParams;
    const baseCols = 'title, content, excerpt, author_id, organization_id, image_url, youtube_url, source_name, source_url, pdf_url, linked_event_id, gallery_json, category, custom_category, is_published, reactions_open';
    const baseVals = '?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?';
    const baseParams = [title || '', content || '', null, userId, orgId, image_url || null, youtube_url || null, source_name || null, source_url || null, pdf_url || null, linkedEventId, gallerySer, finalCategory, finalCustomCategory, isPublished, reactionsOpen];

    if (pubAt) {
      insertSql = `INSERT INTO news (${baseCols}, published_at, created_at, updated_at) VALUES (${baseVals}, ?, NOW(), NOW())`;
      insertParams = [...baseParams, pubAt];
    } else if (isPublished) {
      insertSql = `INSERT INTO news (${baseCols}, published_at, created_at, updated_at) VALUES (${baseVals}, NOW(), NOW(), NOW())`;
      insertParams = baseParams;
    } else {
      insertSql = `INSERT INTO news (${baseCols}, created_at, updated_at) VALUES (${baseVals}, NOW(), NOW())`;
      insertParams = baseParams;
    }

    const result = await executeInsert(insertSql, insertParams);
    let id = result.insertId || (result.rows && result.rows[0] && result.rows[0].id);
    if (result.insertId) bumpPublicContentTotal('news');
    if (!id) {
      const fallback = await executeQuery(
        'SELECT id FROM news WHERE organization_id = ? ORDER BY id DESC LIMIT 1',
        [orgId]
      );
      id = fallback.rows?.[0]?.id;
      if (id) console.warn('[POST /api/org/news] insertId ontbrak; fallback id=', id);
    }
    if (id && req.body.show_on_website !== undefined) {
      await executeQuery('UPDATE news SET show_on_website = ? WHERE id = ?', [
        parseBoolFlag(req.body.show_on_website) === false ? 0 : 1,
        id,
      ]).catch((e) => console.warn('[org news] show_on_website:', e.message));
    }
    invalidatePublicNewsCaches(id);
    const row = await executeQuery('SELECT id, title, excerpt, is_published, COALESCE(published_at, created_at) as published_at, organization_id, created_at FROM news WHERE id = ?', [id]);
    if (!row.rows?.length) {
      return res.status(500).json({ error: 'Artikel aangemaakt maar kon id niet ophalen' });
    }
    const created = row.rows[0];
    const scheduledForLater = isPublished && isNewsPublishAtInFuture(created.published_at);
    if (isPublished && orgId && id && !scheduledForLater) {
      await awaitPushSafe('org news create', () =>
        notifyFollowersOfNewsArticle(orgId, id, title || ''),
      );
    } else if (scheduledForLater) {
      console.log(`[news] push uitgesteld (gepland) newsId=${id} at=${created.published_at}`);
    }
    if (isPublished && !scheduledForLater) {
      websiteSync.notifyWebsite({ type: 'news', id, action: 'created', organization_id: orgId });
    }
    res.status(201).json({ article: created, scheduled: scheduledForLater });
  } catch (error) {
    console.error('POST /api/org/news error:', error);
    res.status(500).json({ error: 'Failed to create article', message: error.message });
  }
});

app.put('/api/org/news/:id', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureNewsColumns();
    const orgId = req.organizationId;
    const id = parseInt(req.params.id);
    const { title, content, category, custom_category, image_url, youtube_url, source_name, source_url, pdf_url, is_published, published_at, reactions_open, linked_event_id, gallery } = req.body || {};
    const existing = await executeQuery('SELECT id, pdf_url, is_published FROM news WHERE id = ? AND organization_id = ?', [id, orgId]);
    if (!existing.rows?.length) return res.status(404).json({ error: 'Artikel niet gevonden' });
    if (!String(title || '').trim() || !newsBodyHasContent(content)) {
      return res.status(400).json({ error: 'Titel en inhoud zijn verplicht' });
    }
    const wasPublished = !!existing.rows[0].is_published;
    const oldPdfUrl = existing.rows[0].pdf_url || null;
    const showOnWebsite = req.body.show_on_website;
    let linkedEventId;
    try {
      linkedEventId = await assertOrgOwnsLinkedEvent(orgId, linked_event_id);
    } catch (linkErr) {
      return res.status(linkErr.statusCode || 400).json({ error: linkErr.message });
    }
    const gallerySer = serializeNewsGallery(gallery);
    const pubAt = (published_at != null && String(published_at).trim() !== '')
      ? toMysqlDateTime(published_at)
      : null;
    const finalCategory = category ?? 'dorpsnieuws';
    const finalCustomCategory = finalCategory === 'overig' && custom_category ? String(custom_category).trim() : null;
    const nowPublished = is_published === true;
    const reactionsOpen = reactionsOpenFlag(reactions_open) ? 1 : 0;

    let publishedAtClause = 'published_at = published_at';
    if (pubAt) {
      publishedAtClause = 'published_at = ?';
    } else if (nowPublished && !wasPublished) {
      publishedAtClause = 'published_at = COALESCE(published_at, NOW())';
    }

    const updateParams = [
      title ?? '', content ?? '', null, finalCategory, finalCustomCategory,
      image_url ?? null, youtube_url ?? null, source_name ?? null, source_url ?? null, pdf_url ?? null,
      nowPublished, reactionsOpen,
    ];
    const linkedClause = linkedEventId !== undefined ? ', linked_event_id = ?' : '';
    if (linkedEventId !== undefined) updateParams.push(linkedEventId);
    const galleryClause = gallerySer !== undefined ? ', gallery_json = ?' : '';
    if (gallerySer !== undefined) updateParams.push(gallerySer);
    const websiteClause = showOnWebsite !== undefined ? ', show_on_website = ?' : '';
    if (showOnWebsite !== undefined) updateParams.push(parseBoolFlag(showOnWebsite) === false ? 0 : 1);
    if (pubAt) updateParams.push(pubAt);
    updateParams.push(id);

    const unpublishReset =
      wasPublished && !nowPublished ? ', followers_notified_at = NULL' : '';
    await executeQuery(
      `UPDATE news SET title = ?, content = ?, excerpt = ?, category = ?, custom_category = ?, image_url = ?, youtube_url = ?, source_name = ?, source_url = ?, pdf_url = ?, is_published = ?, reactions_open = ?${linkedClause}${galleryClause}${websiteClause}, ${publishedAtClause}, updated_at = NOW()${unpublishReset} WHERE id = ?`,
      updateParams
    );
    const newPdfUrl = pdf_url ?? null;
    if (oldPdfUrl && oldPdfUrl !== newPdfUrl) {
      cleanupHostedPdfIfUnreferenced(oldPdfUrl).catch(() => {});
    }
    const row = await executeQuery('SELECT id, title, excerpt, is_published, COALESCE(published_at, created_at) as published_at, updated_at FROM news WHERE id = ?', [id]);
    const updated = row.rows[0];
    const scheduledForLater =
      nowPublished && isNewsPublishAtInFuture(updated?.published_at);
    if (!wasPublished && nowPublished && orgId && !scheduledForLater) {
      await awaitPushSafe('org news update→publish', () =>
        notifyFollowersOfNewsArticle(orgId, id, title ?? updated?.title ?? ''),
      );
    } else if (scheduledForLater && !wasPublished) {
      console.log(`[news] push uitgesteld (gepland) newsId=${id} at=${updated?.published_at}`);
    }
    invalidatePublicNewsCaches(id);
    if (wasPublished && !nowPublished) {
      await websiteSync.recordDeletion('news', id);
    } else if (nowPublished) {
      websiteSync.notifyWebsite({
        type: 'news',
        id,
        action: wasPublished ? 'updated' : 'created',
        organization_id: orgId,
      });
    }
    res.json({ article: updated, scheduled: scheduledForLater });
  } catch (error) {
    console.error('PUT /api/org/news/:id error:', error);
    res.status(500).json({ error: 'Failed to update article', message: error.message });
  }
});

app.delete('/api/org/news/:id', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    const orgId = req.organizationId;
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'Ongeldig id' });
    const prev = await executeQuery(
      'SELECT pdf_url, source_url FROM news WHERE id = ? AND organization_id = ? LIMIT 1',
      [id, orgId],
    );
    const row = prev.rows?.[0];
    const oldPdfUrl = row?.pdf_url || null;
    if (row?.source_url) {
      try {
        const { suppressRssSourceUrl } = require('./rssNewsSync');
        await suppressRssSourceUrl(executeQuery, orgId, row.source_url);
      } catch (e) {
        console.warn('[rss-suppress] org delete:', e.message);
      }
    }
    const del = await executeQuery('DELETE FROM news WHERE id = ? AND organization_id = ?', [id, orgId]);
    const n = del.rowCount ?? del.rows?.length ?? 0;
    if (!n) return res.status(404).json({ error: 'Artikel niet gevonden' });
    await websiteSync.recordDeletion('news', id);
    await executeQuery('DELETE FROM bookmarks WHERE news_id = ?', [id]).catch(() => {});
    await executeQuery('DELETE FROM news_reactions WHERE news_id = ?', [id]).catch(() => {});
    await executeQuery('DELETE FROM news_user_opens WHERE news_id = ?', [id]).catch(() => {});
    if (oldPdfUrl) {
      cleanupHostedPdfIfUnreferenced(oldPdfUrl).catch(() => {});
    }
    invalidatePublicNewsCaches(id);
    res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/org/news/:id error:', error);
    res.status(500).json({ error: 'Verwijderen mislukt', message: error.message });
  }
});

app.post('/api/news/:id/reactions', authenticateToken, newsReactionRateLimiter, async (req, res) => {
  try {
    await ensureNewsColumns();
    await ensureNewsReactionsTable();
    const newsId = parseInt(req.params.id, 10);
    if (Number.isNaN(newsId)) return res.status(400).json({ error: 'Ongeldig bericht' });

    const rawText = String(req.body?.body || '');
    if (rawText.trim().length > 4000) return res.status(400).json({ error: 'Reactie is te lang' });
    const text = sanitizeUserPlainText(rawText, 4000);
    if (!text) return res.status(400).json({ error: 'Schrijf een reactie' });

    const articleResult = await executeQuery(
      'SELECT id, title, organization_id, is_published, reactions_open FROM news WHERE id = ? LIMIT 1',
      [newsId]
    );
    const article = articleResult.rows?.[0];
    if (!article || !article.is_published || !reactionsOpenFlag(article.reactions_open)) {
      return res.status(400).json({ error: 'Op dit bericht kun je niet reageren' });
    }
    if (!article.organization_id) {
      return res.status(400).json({ error: 'Op dit bericht kun je niet reageren' });
    }

    const userResult = await executeQuery(
      'SELECT id, email, first_name, last_name FROM users WHERE id = ? LIMIT 1',
      [req.user.userId]
    );
    const user = userResult.rows?.[0];
    if (!user?.email) return res.status(400).json({ error: 'Je account heeft geen e-mailadres' });
    const authorName = [user.first_name, user.last_name].filter(Boolean).join(' ').trim() || user.email;

    let imageUrl = null;
    if (req.body?.image_data) {
      const parsed = parseImageDataUrl(req.body.image_data);
      if (!parsed) return res.status(400).json({ error: 'Ongeldige foto' });
      const buffer = Buffer.from(parsed.base64Data, 'base64');
      if (!buffer.length || buffer.length > 3 * 1024 * 1024) {
        return res.status(400).json({ error: 'Foto is te groot', message: 'Maximaal 3 MB.' });
      }
      const filename = filenameWithImageMimeExt(`reaction-${Date.now()}`, parsed.mime);
      imageUrl = await uploadImageBufferToSharedHosting(
        buffer,
        filename,
        parsed.mime,
        folderSegmentForOrgUpload(article.organization_id),
      );
    }

    await executeInsert(
      `INSERT INTO news_reactions (news_id, organization_id, user_id, author_name, author_email, body, image_url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
      [newsId, article.organization_id, user.id, authorName, user.email, text, imageUrl]
    );

    const mailRows = await executeQuery(
      `SELECT DISTINCT email FROM users
       WHERE organization_id = ? AND (is_active = 1 OR is_active = true) AND email IS NOT NULL AND TRIM(email) <> ''`,
      [article.organization_id]
    );
    const orgMail = await executeQuery(
      'SELECT email FROM organizations WHERE id = ? LIMIT 1',
      [article.organization_id]
    );
    const emails = [
      ...(mailRows.rows || []).map((row) => row.email),
      orgMail.rows?.[0]?.email,
    ];
    sendNewsReactionEmails({
      emails,
      articleTitle: article.title,
      authorName,
      authorEmail: user.email,
      body: text,
      imageUrl,
    }).catch((error) => console.warn('[reaction-mail]', error.message));

    res.status(201).json({ ok: true });
  } catch (error) {
    console.error('POST /api/news/:id/reactions error:', error);
    res.status(500).json({ error: 'Reactie versturen mislukt', message: error.message });
  }
});

app.get('/api/org/reactions', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureNewsColumns();
    await ensureNewsReactionsTable();
    const orgId = req.organizationId;
    const result = await executeQuery(
      `SELECT r.id, r.news_id, r.body, r.image_url, r.author_name, r.author_email, r.created_at,
              n.title AS news_title, n.reactions_open
       FROM news_reactions r
       INNER JOIN news n ON n.id = r.news_id
       WHERE r.organization_id = ?
       ORDER BY r.created_at DESC
       LIMIT 300`,
      [orgId]
    );
    const reactions = (result.rows || []).map((row) => ({
      ...row,
      reactions_open: reactionsOpenFlag(row.reactions_open),
    }));
    res.json({ reactions });
  } catch (error) {
    console.error('GET /api/org/reactions error:', error);
    res.status(500).json({ error: 'Reacties laden mislukt', message: error.message });
  }
});

app.delete('/api/org/reactions/:id', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureNewsReactionsTable();
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'Ongeldige reactie' });
    const del = await executeQuery(
      'DELETE FROM news_reactions WHERE id = ? AND organization_id = ?',
      [id, req.organizationId]
    );
    const n = del.rowCount ?? 0;
    if (!n) return res.status(404).json({ error: 'Reactie niet gevonden' });
    res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/org/reactions/:id error:', error);
    res.status(500).json({ error: 'Verwijderen mislukt', message: error.message });
  }
});

// Agenda (events) voor eigen organisatie
app.get('/api/org/events', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureEventColumns();
    const { page = 1, limit = 20, status } = req.query;
    const offset = (page - 1) * limit;
    const orgId = req.organizationId;
    let query = `SELECT e.id, e.title, e.description, e.event_date, e.event_end_date, e.location, e.status, e.price, e.presale_price, e.image_url, e.pdf_url, e.ticket_url, e.ticket_label, e.more_info_url, e.more_info_label, e.organization_id, e.created_at, e.updated_at
      FROM events e WHERE e.organization_id = ?`;
    const params = [orgId];
    if (status === 'scheduled') { query += ` AND (e.status = 'scheduled' OR e.status IS NULL)`; }
    if (status === 'cancelled') { query += ` AND e.status = 'cancelled'`; }
    query += ` ORDER BY e.event_date DESC LIMIT ? OFFSET ?`;
    params.push(parseInt(limit), parseInt(offset));
    const result = await executeQuery(query, params);
    const countResult = await executeQuery(
      `SELECT COUNT(*) as total FROM events e WHERE e.organization_id = ?${status === 'scheduled' ? " AND (e.status = 'scheduled' OR e.status IS NULL)" : ''}${status === 'cancelled' ? " AND e.status = 'cancelled'" : ''}`,
      [orgId]
    );
    res.json({
      events: (result.rows || []).map(normalizePublicEventRow),
      pagination: { page: parseInt(page), limit: parseInt(limit), total: parseInt(countResult.rows[0].total), pages: Math.ceil(countResult.rows[0].total / limit) }
    });
  } catch (error) {
    console.error('GET /api/org/events error:', error);
    res.status(500).json({ error: 'Failed to load events', message: error.message });
  }
});

app.get('/api/org/events/:id', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureEventColumns();
    const orgId = req.organizationId;
    const result = await executeQuery(
      'SELECT id, title, description, event_date, event_end_date, location, status, price, presale_price, image_url, pdf_url, ticket_url, ticket_label, more_info_url, more_info_label, organization_id, created_at, updated_at FROM events WHERE id = ? AND organization_id = ?',
      [req.params.id, orgId]
    );
    if (!result.rows?.length) return res.status(404).json({ error: 'Evenement niet gevonden' });
    res.json({ event: normalizePublicEventRow(result.rows[0]) });
  } catch (error) {
    console.error('GET /api/org/events/:id error:', error);
    res.status(500).json({ error: 'Failed to load event', message: error.message });
  }
});

app.post('/api/org/events', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureEventColumns();
    const orgId = req.organizationId;
    const organizerId = req.user?.userId != null ? parseInt(req.user.userId, 10) : null;
    if (!organizerId || Number.isNaN(organizerId)) {
      return res.status(400).json({ error: 'Gebruiker ontbreekt in token', message: 'Log opnieuw in.' });
    }
    const { title, description, event_date, end_date, event_end_date, location, status, price, presale_price, image_url, pdf_url, ticket_url, ticket_label, more_info_url, more_info_label } = req.body || {};
    if (!title) return res.status(400).json({ error: 'title is required' });
    if (!event_date) return res.status(400).json({ error: 'event_date is required' });
    const eventDateSql = toMysqlDateTime(event_date);
    if (!eventDateSql) {
      return res.status(400).json({
        error: 'Ongeldige datum/tijd',
        message: 'Kies een geldige datum en tijd (het formulier stuurt soms een formaat dat de database niet direct accepteert).',
      });
    }
    const endRaw =
      event_end_date != null && String(event_end_date).trim() !== ''
        ? event_end_date
        : end_date != null && String(end_date).trim() !== ''
          ? end_date
          : null;
    const endDt = endRaw != null ? toMysqlDateTime(endRaw) : null;
    const priceVal = normalizeEventPrice(price);
    const presalePriceVal = normalizeEventPrice(presale_price);
    const imageUrlSafe = sanitizeEventImageUrlForDb(image_url);
    const pdfUrlSafe = pdf_url != null && String(pdf_url).trim() !== '' ? String(pdf_url).trim() : null;
    const ticketUrlSafe = normalizeTicketUrl(ticket_url) ?? null;
    const ticketLabelSafe = normalizeOptionalShortLabel(ticket_label) ?? null;
    const moreInfoUrlSafe = normalizeTicketUrl(more_info_url) ?? null;
    const moreInfoLabelSafe = normalizeOptionalShortLabel(more_info_label) ?? null;
    const orgCheck = await executeQuery('SELECT is_approved FROM organizations WHERE id = ?', [orgId]);
    const approved =
      orgCheck.rows?.[0] &&
      (orgCheck.rows[0].is_approved === 1 ||
        orgCheck.rows[0].is_approved === true);
    const publishFlag = approved ? 1 : 0;

    const baseInsertParams = [
      title || '',
      description || null,
      eventDateSql,
      endDt,
      location || null,
      orgId,
      status || 'scheduled',
      organizerId,
      priceVal,
      imageUrlSafe,
    ];
    let result;
    try {
      result = await executeInsert(
        `INSERT INTO events (title, description, event_date, event_end_date, location, organization_id, status, organizer_id, price, image_url, pdf_url, ticket_url, ticket_label, more_info_url, more_info_label, is_published, presale_price, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
        [...baseInsertParams, pdfUrlSafe, ticketUrlSafe, ticketLabelSafe, moreInfoUrlSafe, moreInfoLabelSafe, publishFlag, presalePriceVal]
      );
    } catch (insErr) {
      if (isMysqlMissingColumnError(insErr)) {
        try {
          result = await executeInsert(
            `INSERT INTO events (title, description, event_date, event_end_date, location, organization_id, status, organizer_id, price, image_url, pdf_url, ticket_url, ticket_label, is_published, presale_price, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
            [...baseInsertParams, pdfUrlSafe, ticketUrlSafe, ticketLabelSafe, publishFlag, presalePriceVal]
          );
        } catch (e2) {
          if (isMysqlMissingColumnError(e2)) {
            try {
              result = await executeInsert(
                `INSERT INTO events (title, description, event_date, event_end_date, location, organization_id, status, organizer_id, price, image_url, pdf_url, is_published, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
                [...baseInsertParams, pdfUrlSafe, publishFlag]
              );
            } catch (e3) {
              if (isMysqlMissingColumnError(e3)) {
                result = await executeInsert(
                  `INSERT INTO events (title, description, event_date, event_end_date, location, organization_id, status, organizer_id, price, image_url, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
                  baseInsertParams
                );
              } else {
                throw e3;
              }
            }
          } else {
            throw e2;
          }
        }
      } else if (isMysqlDataTooLongError(insErr)) {
        const baseNoImg = [...baseInsertParams];
        baseNoImg[9] = null;
        try {
          result = await executeInsert(
            `INSERT INTO events (title, description, event_date, event_end_date, location, organization_id, status, organizer_id, price, image_url, pdf_url, ticket_url, ticket_label, more_info_url, more_info_label, is_published, presale_price, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
            [...baseNoImg, pdfUrlSafe, ticketUrlSafe, ticketLabelSafe, moreInfoUrlSafe, moreInfoLabelSafe, publishFlag, presalePriceVal]
          );
        } catch (e2) {
          if (isMysqlMissingColumnError(e2)) {
            try {
              result = await executeInsert(
                `INSERT INTO events (title, description, event_date, event_end_date, location, organization_id, status, organizer_id, price, image_url, pdf_url, is_published, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
                [...baseNoImg, pdfUrlSafe, publishFlag]
              );
            } catch (e3) {
              if (isMysqlMissingColumnError(e3)) {
                result = await executeInsert(
                  `INSERT INTO events (title, description, event_date, event_end_date, location, organization_id, status, organizer_id, price, image_url, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
                  baseNoImg
                );
              } else {
                throw e3;
              }
            }
          } else {
            throw e2;
          }
        }
      } else {
        throw insErr;
      }
    }
    const id = result.insertId || (result.rows && result.rows[0] && result.rows[0].id);
    if (result.insertId) bumpPublicContentTotal('events');
    // Zelfde patroon als PUT: als de insert via legacy-fallback ging, zet prijsvelden expliciet.
    if (id && (price !== undefined || presale_price !== undefined)) {
      try {
        await executeQuery(
          'UPDATE events SET price = ?, presale_price = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
          [priceVal, presalePriceVal, id, orgId]
        );
      } catch (priceErr) {
        if (isMysqlMissingColumnError(priceErr)) {
          try {
            await executeQuery(
              'UPDATE events SET price = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
              [priceVal, id, orgId]
            );
          } catch (_) { /* kolom ontbreekt */ }
        } else {
          console.warn('POST /api/org/events price fields:', priceErr.message);
        }
      }
    }
    if (id && (ticket_url !== undefined || ticket_label !== undefined)) {
      try {
        await executeQuery(
          'UPDATE events SET ticket_url = ?, ticket_label = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
          [ticketUrlSafe, ticketLabelSafe, id, orgId]
        );
      } catch (ticketErr) {
        if (!isMysqlMissingColumnError(ticketErr)) {
          console.warn('POST /api/org/events ticket fields:', ticketErr.message);
        }
      }
    }
    if (id && (more_info_url !== undefined || more_info_label !== undefined)) {
      try {
        await executeQuery(
          'UPDATE events SET more_info_url = ?, more_info_label = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
          [moreInfoUrlSafe, moreInfoLabelSafe, id, orgId]
        );
      } catch (moreInfoErr) {
        if (!isMysqlMissingColumnError(moreInfoErr)) {
          console.warn('POST /api/org/events more_info fields:', moreInfoErr.message);
        }
      }
    }
    const finalStatus = status || 'scheduled';
    if (finalStatus === 'scheduled' && orgId && id && title) {
      await awaitPushSafe('org event create', () =>
        notifyFollowersOfEvent(orgId, id, title, event_date),
      );
    }
    const row = await executeQuery(
      'SELECT id, title, event_date, organization_id, price, presale_price, ticket_url, ticket_label, more_info_url, more_info_label, created_at FROM events WHERE id = ?',
      [id]
    );
    websiteSync.notifyWebsite({
      type: 'event',
      id: row.rows[0]?.id,
      action: 'created',
      organization_id: orgId,
    });
    res.status(201).json({ event: normalizePublicEventRow(row.rows[0]) });
  } catch (error) {
    console.error('POST /api/org/events error:', error);
    res.status(500).json({ error: 'Failed to create event', message: error.message });
  }
});

app.put('/api/org/events/:id', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await ensureEventColumns();
    const orgId = req.organizationId;
    const id = parseInt(req.params.id);
    const { title, description, event_date, end_date, event_end_date, location, status, price, presale_price, image_url, pdf_url, ticket_url, ticket_label, more_info_url, more_info_label } = req.body || {};
    const prev = await executeQuery(
      'SELECT id, event_date, event_end_date, pdf_url, ticket_url, ticket_label, more_info_url, more_info_label FROM events WHERE id = ? AND organization_id = ?',
      [id, orgId]
    );
    if (!prev.rows?.length) return res.status(404).json({ error: 'Evenement niet gevonden' });
    const p = prev.rows[0];
    const oldPdfUrl = p.pdf_url || null;

    let eventDateSql;
    if (event_date !== undefined) {
      if (event_date === null || String(event_date).trim() === '') {
        return res.status(400).json({ error: 'Datum/tijd is verplicht' });
      }
      eventDateSql = toMysqlDateTime(event_date);
      if (!eventDateSql) {
        return res.status(400).json({ error: 'Ongeldige datum/tijd', message: 'Controleer datum en tijd van het evenement.' });
      }
    } else {
      eventDateSql = toMysqlDateTime(p.event_date) ?? p.event_date;
    }

    let endDt;
    if (event_end_date !== undefined || end_date !== undefined) {
      const raw = event_end_date !== undefined ? event_end_date : end_date;
      if (raw == null || String(raw).trim() === '') {
        endDt = null;
      } else {
        endDt = toMysqlDateTime(raw);
        if (!endDt) return res.status(400).json({ error: 'Ongeldige einddatum/tijd' });
      }
    } else {
      endDt = p.event_end_date == null ? null : toMysqlDateTime(p.event_end_date) ?? p.event_end_date;
    }

    const priceVal = normalizeEventPrice(price);
    const presalePriceVal = normalizeEventPrice(presale_price);
    const imageUrlSafe = sanitizeEventImageUrlForDb(image_url ?? null);
    const pdfUrlSafe = pdf_url != null && String(pdf_url).trim() !== '' ? String(pdf_url).trim() : null;
    const ticketUrlSafe = normalizeTicketUrl(ticket_url) ?? null;
    const ticketLabelSafe = normalizeOptionalShortLabel(ticket_label) ?? null;
    const moreInfoUrlSafe = normalizeTicketUrl(more_info_url) ?? null;
    const moreInfoLabelSafe = normalizeOptionalShortLabel(more_info_label) ?? null;
    const orgAppr = await executeQuery('SELECT is_approved FROM organizations WHERE id = ?', [orgId]);
    const orgApproved =
      orgAppr.rows?.[0] &&
      (orgAppr.rows[0].is_approved === 1 || orgAppr.rows[0].is_approved === true);
    const publishVal = orgApproved ? 1 : 0;
    const updateParamsWithPub = [
      title ?? '',
      description ?? null,
      eventDateSql,
      endDt,
      location ?? null,
      status ?? 'scheduled',
      priceVal,
      imageUrlSafe,
      pdfUrlSafe,
      ticketUrlSafe,
      ticketLabelSafe,
      moreInfoUrlSafe,
      moreInfoLabelSafe,
      publishVal,
      presalePriceVal,
      id,
      orgId,
    ];
    const updateParamsLegacy = [
      title ?? '',
      description ?? null,
      eventDateSql,
      endDt,
      location ?? null,
      status ?? 'scheduled',
      priceVal,
      imageUrlSafe,
      id,
      orgId,
    ];
    try {
      await executeQuery(
        'UPDATE events SET title = ?, description = ?, event_date = ?, event_end_date = ?, location = ?, status = ?, price = ?, image_url = ?, pdf_url = ?, ticket_url = ?, ticket_label = ?, more_info_url = ?, more_info_label = ?, is_published = ?, presale_price = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
        updateParamsWithPub
      );
    } catch (updErr) {
      if (isMysqlMissingColumnError(updErr)) {
        try {
          await executeQuery(
            'UPDATE events SET title = ?, description = ?, event_date = ?, event_end_date = ?, location = ?, status = ?, price = ?, image_url = ?, pdf_url = ?, ticket_url = ?, ticket_label = ?, is_published = ?, presale_price = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
            [
              title ?? '',
              description ?? null,
              eventDateSql,
              endDt,
              location ?? null,
              status ?? 'scheduled',
              priceVal,
              imageUrlSafe,
              pdfUrlSafe,
              ticketUrlSafe,
              ticketLabelSafe,
              publishVal,
              presalePriceVal,
              id,
              orgId,
            ]
          );
        } catch (e2) {
          if (isMysqlMissingColumnError(e2)) {
            await executeQuery(
              'UPDATE events SET title = ?, description = ?, event_date = ?, event_end_date = ?, location = ?, status = ?, price = ?, image_url = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
              updateParamsLegacy
            );
          } else {
            throw e2;
          }
        }
      } else if (isMysqlDataTooLongError(updErr)) {
        const noImgPub = [...updateParamsWithPub];
        noImgPub[7] = null;
        const noImgLegacy = [...updateParamsLegacy];
        noImgLegacy[7] = null;
        try {
          await executeQuery(
            'UPDATE events SET title = ?, description = ?, event_date = ?, event_end_date = ?, location = ?, status = ?, price = ?, image_url = ?, pdf_url = ?, ticket_url = ?, ticket_label = ?, more_info_url = ?, more_info_label = ?, is_published = ?, presale_price = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
            noImgPub
          );
        } catch (e2) {
          if (isMysqlMissingColumnError(e2)) {
            await executeQuery(
              'UPDATE events SET title = ?, description = ?, event_date = ?, event_end_date = ?, location = ?, status = ?, price = ?, image_url = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
              noImgLegacy
            );
          } else {
            throw e2;
          }
        }
      } else {
        throw updErr;
      }
    }
    // Altijd apart zetten: legacy-fallback liet ticket-/prijsvelden anders stil wegvallen.
    if (ticket_url !== undefined || ticket_label !== undefined) {
      try {
        await executeQuery(
          'UPDATE events SET ticket_url = ?, ticket_label = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
          [ticketUrlSafe, ticketLabelSafe, id, orgId]
        );
      } catch (ticketErr) {
        console.warn('PUT /api/org/events ticket fields:', ticketErr.message);
        if (!isMysqlMissingColumnError(ticketErr)) throw ticketErr;
      }
    }
    if (more_info_url !== undefined || more_info_label !== undefined) {
      try {
        await executeQuery(
          'UPDATE events SET more_info_url = ?, more_info_label = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
          [moreInfoUrlSafe, moreInfoLabelSafe, id, orgId]
        );
      } catch (moreInfoErr) {
        console.warn('PUT /api/org/events more_info fields:', moreInfoErr.message);
        if (!isMysqlMissingColumnError(moreInfoErr)) throw moreInfoErr;
      }
    }
    if (price !== undefined || presale_price !== undefined) {
      try {
        await executeQuery(
          'UPDATE events SET price = ?, presale_price = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
          [priceVal, presalePriceVal, id, orgId]
        );
      } catch (priceErr) {
        console.warn('PUT /api/org/events price fields:', priceErr.message);
        if (isMysqlMissingColumnError(priceErr)) {
          try {
            await executeQuery(
              'UPDATE events SET price = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?',
              [priceVal, id, orgId]
            );
          } catch (priceErr2) {
            console.warn('PUT /api/org/events price only:', priceErr2.message);
            if (!isMysqlMissingColumnError(priceErr2)) throw priceErr2;
          }
        } else {
          throw priceErr;
        }
      }
    }
    if (oldPdfUrl && oldPdfUrl !== pdfUrlSafe) {
      cleanupHostedPdfIfUnreferenced(oldPdfUrl).catch(() => {});
    }
    const row = await executeQuery(
      'SELECT id, title, event_date, status, price, presale_price, ticket_url, ticket_label, more_info_url, more_info_label, updated_at FROM events WHERE id = ?',
      [id]
    );
    websiteSync.notifyWebsite({ type: 'event', id, action: 'updated', organization_id: orgId });
    res.json({ event: normalizePublicEventRow(row.rows[0]) });
  } catch (error) {
    console.error('PUT /api/org/events/:id error:', error);
    res.status(500).json({ error: 'Failed to update event', message: error.message });
  }
});

app.delete('/api/org/events/:id', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    const orgId = req.organizationId;
    const id = parseInt(req.params.id, 10);
    if (Number.isNaN(id)) return res.status(400).json({ error: 'Ongeldig id' });
    const prev = await executeQuery('SELECT pdf_url FROM events WHERE id = ? AND organization_id = ? LIMIT 1', [id, orgId]);
    const oldPdfUrl = prev.rows?.[0]?.pdf_url || null;
    const del = await executeQuery('DELETE FROM events WHERE id = ? AND organization_id = ?', [id, orgId]);
    const n = del.rowCount ?? del.rows?.length ?? 0;
    if (!n) return res.status(404).json({ error: 'Evenement niet gevonden' });
    await websiteSync.recordDeletion('event', id);
    if (oldPdfUrl) {
      cleanupHostedPdfIfUnreferenced(oldPdfUrl).catch(() => {});
    }
    res.json({ success: true });
  } catch (error) {
    console.error('DELETE /api/org/events/:id error:', error);
    res.status(500).json({ error: 'Verwijderen mislukt', message: error.message });
  }
});

/** Volgers van eigen organisatie (alleen voornaam + volgt sinds — geen e-mail). */
app.get('/api/org/followers', authenticateToken, requireOrgPortal, async (req, res) => {
  try {
    await pruneOrphanFollows();
    const orgId = req.organizationId;
    const limitRaw = parseInt(req.query.limit, 10);
    const limit = Number.isNaN(limitRaw) ? 500 : Math.min(Math.max(limitRaw, 1), 500);

    const result = await executeQuery(
      `SELECT u.first_name, f.created_at AS followed_at
       FROM follows f
       INNER JOIN users u ON u.id = f.user_id
       WHERE f.organization_id = ?
       ORDER BY f.created_at DESC
       LIMIT ?`,
      [orgId, limit],
    );

    const followers = (result.rows || []).map((row) => ({
      first_name: row.first_name != null ? String(row.first_name).trim() : '',
      followed_at: row.followed_at,
    }));

    const count = await getOrganizationFollowersCount(orgId);
    res.json({ followers, count });
  } catch (error) {
    console.error('GET /api/org/followers error:', error);
    res.status(500).json({ error: 'Kon volgers niet ophalen', message: error.message });
  }
});

// Privacy statement per organisatie
app.get('/api/organizations/:id/privacy', async (req, res) => {
  try {
    const { id } = req.params;
    const result = await executeQuery(
      'SELECT id, name, privacy_statement FROM organizations WHERE id = ? AND is_approved = true', [id]
    );
    if (!result.rows?.length) return res.status(404).json({ error: 'Organisatie niet gevonden' });
    res.json({ organization: result.rows[0] });
  } catch (error) {
    res.status(500).json({ error: 'Kon privacybeleid niet ophalen' });
  }
});

// Praktische info (publiek)
app.get('/api/app/practical-info', async (req, res) => {
  await publicFallback.sendPublicOrFallback(res, {
    key: 'practical-info',
    kind: 'practical-info',
    cacheControl: 'public, max-age=60',
    failBody: { items: [], error: 'Service temporarily unavailable' },
    live: async () => {
      const result = await executeQuery(
        'SELECT id, title, subtitle, icon, content, type, url, sort_order FROM practical_info WHERE is_active = true ORDER BY sort_order ASC, id ASC'
      );
      return { items: result.rows || [] };
    },
  });
});

// ----- Afvalkalender (aanpasbare datums: oud papier, containers + extra) -----
function getDefaultAfvalkalenderConfig() {
  const firstTuesday = new Date();
  firstTuesday.setDate(1);
  while (firstTuesday.getDay() !== 2) firstTuesday.setDate(firstTuesday.getDate() + 1);
  return {
    oudPapier: { type: 'recurring', weekday: 2, interval_weeks: 6, first_date: firstTuesday.toISOString().slice(0, 10) },
    // containers: standaard vrijdag, groen in even weken, grijs in oneven weken
    containers: { weekday: 5, extra_dates: [], skip_dates: [], even_label: 'groen', odd_label: 'grijs' },
  };
}

function addDays(d, n) {
  const out = new Date(d);
  out.setDate(out.getDate() + n);
  return out;
}

function toDateStr(d) {
  // Lokale Y-M-D zonder UTC-shift (Vercel draait in UTC).
  const yy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function parseDateOnlyLocal(dateStr) {
  const [y, m, d] = String(dateStr || '')
    .slice(0, 10)
    .split('-')
    .map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

function amsterdamTodayStr() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Amsterdam' }).format(new Date());
}

function amsterdamTomorrowStr() {
  const today = amsterdamTodayStr();
  const [y, m, d] = today.split('-').map(Number);
  const dt = new Date(y, m - 1, d + 1);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function amsterdamHour() {
  return parseInt(
    new Intl.DateTimeFormat('nl-NL', {
      timeZone: 'Europe/Amsterdam',
      hour: 'numeric',
      hour12: false,
    }).format(new Date()),
    10
  );
}

/** “Vandaag” als lokale kalenderdag in Amsterdam (niet server-UTC). */
function amsterdamTodayDate() {
  return parseDateOnlyLocal(amsterdamTodayStr());
}

function formatNlDateLong(dateStr) {
  const d = parseDateOnlyLocal(dateStr);
  if (!d) return String(dateStr || '');
  return d.toLocaleDateString('nl-NL', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

function computeNextOudPapierDates(config, count = 8) {
  const today = amsterdamTodayDate();
  const out = [];
  if (!today || !config || !config.oudPapier) return out;
  const c = config.oudPapier;
  if (c.type === 'dates' && Array.isArray(c.dates)) {
    const sorted = c.dates
      .map((x) => ({ d: parseDateOnlyLocal(x), s: String(x).slice(0, 10) }))
      .filter((x) => x.d && x.d >= today);
    sorted.sort((a, b) => a.d - b.d);
    sorted.slice(0, count).forEach((x) =>
      out.push({ date: x.s, dateStr: formatNlDateLong(x.s) })
    );
    return out;
  }
  if (c.type === 'recurring' && c.first_date && c.interval_weeks) {
    let d = parseDateOnlyLocal(c.first_date);
    if (!d) return out;
    const intervalDays = (c.interval_weeks || 6) * 7;
    while (d < today) d = addDays(d, intervalDays);
    for (let i = 0; i < count; i++) {
      const s = toDateStr(d);
      out.push({ date: s, dateStr: formatNlDateLong(s) });
      d = addDays(d, intervalDays);
    }
    return out;
  }
  return out;
}

function getWeekNumber(d) {
  const onejan = new Date(d.getFullYear(), 0, 1);
  return Math.ceil(((d - onejan) / 86400000 + onejan.getDay() + 1) / 7);
}

function normalizeAfvalDateOnly(value) {
  const s = String(value || '').trim();
  let year;
  let month;
  let day;
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const nl = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})/);
  if (iso) {
    year = iso[1];
    month = iso[2];
    day = iso[3];
  } else if (nl) {
    day = nl[1].padStart(2, '0');
    month = nl[2].padStart(2, '0');
    year = nl[3];
  } else {
    return '';
  }
  const normalized = `${year}-${month}-${day}`;
  const parsed = parseDateOnlyLocal(normalized);
  if (!parsed) return '';
  if (parsed.getFullYear() !== Number(year) || parsed.getMonth() + 1 !== Number(month) || parsed.getDate() !== Number(day)) return '';
  return normalized;
}

function normalizeContainerLabel(value) {
  const key = String(value || '').toLowerCase().trim();
  if (key === 'groen' || key === 'groene') return 'groen';
  if (key === 'grijs' || key === 'grijze') return 'grijs';
  if (key === 'extra') return 'extra';
  return '';
}

/** Extra dag: "DD-MM-YYYY", "DD-MM-YYYY grijs", ISO-datum of { date, label }. */
function parseExtraContainerDate(entry) {
  if (entry && typeof entry === 'object') {
    const date = normalizeAfvalDateOnly(entry.date);
    if (!date) return null;
    return { date, label: normalizeContainerLabel(entry.label) || 'extra' };
  }
  const raw = String(entry || '').trim();
  const match = raw.match(/^(\d{1,2}-\d{1,2}-\d{4}|\d{4}-\d{2}-\d{2})(?:\s+(groen|groene|grijs|grijze|extra))?$/i);
  if (!match) return null;
  const date = normalizeAfvalDateOnly(match[1]);
  if (!date) return null;
  return { date, label: normalizeContainerLabel(match[2]) || 'extra' };
}

function normalizeSkipDates(list) {
  const seen = new Set();
  const out = [];
  for (const entry of Array.isArray(list) ? list : []) {
    const date = normalizeAfvalDateOnly(entry && entry.date ? entry.date : entry);
    if (!date || seen.has(date)) continue;
    seen.add(date);
    out.push(date);
  }
  return out;
}

function normalizeExtraDates(list) {
  const byDate = new Map();
  for (const entry of Array.isArray(list) ? list : []) {
    const parsed = parseExtraContainerDate(entry);
    if (parsed) byDate.set(parsed.date, parsed);
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

function formatExtraContainerLine(entry) {
  const parsed = parseExtraContainerDate(entry);
  if (!parsed) return '';
  return parsed.label && parsed.label !== 'extra' ? `${parsed.date} ${parsed.label}` : parsed.date;
}

function computeNextContainerDates(config, count = 8) {
  const today = amsterdamTodayDate();
  if (!today) return [];
  const weekday = (config && config.containers && config.containers.weekday) ?? 5;
  const extra = normalizeExtraDates(config && config.containers && config.containers.extra_dates);
  const skip = new Set(normalizeSkipDates(config && config.containers && config.containers.skip_dates));
  const evenLabel = (config && config.containers && config.containers.even_label) === 'grijs' ? 'grijs' : 'groen';
  const oddLabel = (config && config.containers && config.containers.odd_label) === 'groen'
    ? 'groen'
    : (evenLabel === 'groen' ? 'grijs' : 'groen');
  const needed = count + skip.size + extra.length;
  const regular = [];
  let d = new Date(today);
  for (let i = 0; i < 120 && regular.length < needed; i++) {
    if (d.getDay() === weekday) {
      const s = toDateStr(d);
      if (!skip.has(s)) {
        const weekNum = getWeekNumber(d);
        const label = weekNum % 2 === 0 ? evenLabel : oddLabel;
        regular.push({ date: s, dateStr: formatNlDateLong(s), label });
      }
    }
    d.setDate(d.getDate() + 1);
  }
  const byDate = new Map(regular.map((item) => [item.date, item]));
  for (const item of extra) {
    const dx = parseDateOnlyLocal(item.date);
    if (!dx || dx < today) continue;
    byDate.set(item.date, { date: item.date, dateStr: formatNlDateLong(item.date), label: item.label });
  }
  return [...byDate.values()]
    .filter((x) => {
      const dx = parseDateOnlyLocal(x.date);
      return dx && dx >= today;
    })
    .sort((a, b) => String(a.date).localeCompare(String(b.date)))
    .slice(0, count);
}

function isTodayOudPapier(config) {
  const today = amsterdamTodayStr();
  const next = computeNextOudPapierDates(config, 1);
  if (next.length === 0) return false;
  return next[0].date === today;
}

function isTodayContainer(config) {
  const today = amsterdamTodayStr();
  const next = computeNextContainerDates(config, 2);
  return next.some((x) => x.date === today);
}

function isOudPapierOnDate(config, dateStr) {
  return computeNextOudPapierDates(config, 40).some((x) => x.date === dateStr);
}

function getContainerOnDate(config, dateStr) {
  return computeNextContainerDates(config, 40).find((x) => x.date === dateStr) || null;
}

function containerLabelNl(label) {
  const key = String(label || '').toLowerCase().trim();
  if (key === 'groen' || key === 'groene') return 'groene container';
  if (key === 'grijs' || key === 'grijze') return 'grijze container';
  if (key === 'extra') return 'extra container';
  return 'container';
}

function emptyAfvalWeatherFlags() {
  return {
    rain: false,
    thunderstorm: false,
    snowOrIce: false,
    strongWind: false,
    frost: false,
    rainMorning: false,
    rainEvening: false,
  };
}

function amsterdamHourFromUnix(ts) {
  return parseInt(
    new Intl.DateTimeFormat('nl-NL', {
      timeZone: 'Europe/Amsterdam',
      hour: 'numeric',
      hour12: false,
    }).format(new Date((ts || 0) * 1000)),
    10
  );
}

function afvalReminderWeatherNotes(parts, weatherFlags) {
  const flags = weatherFlags || emptyAfvalWeatherFlags();
  const text = (parts || []).join(' ');
  const hasContainer = /container/i.test(text);
  const hasOud = /oud papier/i.test(text);
  const notes = [];

  if (hasContainer && flags.strongWind) {
    notes.push('Let op: harde wind of windstoten verwacht — zet de container stevig vast');
  }

  if (hasOud) {
    if (flags.snowOrIce) {
      notes.push('Let op: sneeuw of gladheid — houd oud papier droog');
    } else if (flags.thunderstorm) {
      notes.push('Let op: onweer/regen verwacht — kijk goed wanneer je het oud papier buiten zet');
    } else if (flags.rain) {
      if (flags.rainMorning && !flags.rainEvening) {
        notes.push("Let op: vooral 's ochtends regen — zet oud papier liever later buiten");
      } else if (flags.rainEvening && !flags.rainMorning) {
        notes.push('Let op: later op de dag regen — zet oud papier eerder buiten');
      } else {
        notes.push('Let op: regen verwacht — kijk goed wanneer je het oud papier buiten zet');
      }
    } else if (flags.frost) {
      notes.push('Let op: vorst — nat papier kan vastvriezen');
    }
  }

  return notes.slice(0, 2);
}

function afvalReminderBody(parts, weatherFlags) {
  const text = (parts || []).join(' ');
  let body = 'Zet het op tijd klaar aan de straat.';
  if (/container/i.test(text) && /oud papier/i.test(text)) {
    body = 'Zet de container en het oud papier op tijd klaar aan de straat.';
  } else if (/container/i.test(text)) {
    body = 'Zet de container op tijd klaar aan de straat.';
  } else if (/oud papier/i.test(text)) {
    body = 'Zet het oud papier op tijd klaar aan de straat.';
  }

  const notes = afvalReminderWeatherNotes(parts, weatherFlags);
  if (notes.length) {
    body = `${body} ${notes.join('. ')}.`;
  }
  return body;
}

/** Weerflags voor een Amsterdam-kalenderdag (OpenWeather 3-uurs forecast). */
async function fetchAfvalWeatherFlagsForDate(dateStr) {
  const empty = emptyAfvalWeatherFlags();
  try {
    const apiKey = process.env.OPENWEATHER_API_KEY;
    if (!apiKey || !dateStr) return empty;

    const url = `https://api.openweathermap.org/data/2.5/forecast?lat=${HOLWERT_LAT}&lon=${HOLWERT_LON}&units=metric&lang=nl&appid=${apiKey}`;
    const response = await axios.get(url, { timeout: 10000 });
    const list = response.data?.list || [];

    const RAIN_ICON_PREFIXES = new Set(['09', '10']);
    const THUNDER_ICON = '11';
    const SNOW_ICON = '13';
    const RAIN_POP_THRESHOLD = 40;
    const STRONG_WIND_KMH = 50;
    const STRONG_GUST_KMH = 60;

    const flags = emptyAfvalWeatherFlags();

    for (const item of list) {
      const day = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Amsterdam',
      }).format(new Date((item.dt || 0) * 1000));
      if (day !== dateStr) continue;

      const icon = String(item.weather?.[0]?.icon || '').slice(0, 2);
      const desc = String(item.weather?.[0]?.description || '').toLowerCase();
      const popPct = item.pop != null ? Math.round(item.pop * 100) : 0;
      const temp = item.main?.temp ?? item.main?.temp_min ?? 0;
      const hour = amsterdamHourFromUnix(item.dt);
      const windKmh = (item.wind?.speed ?? 0) * 3.6;
      const gustKmh = item.wind?.gust != null ? item.wind.gust * 3.6 : 0;

      const isThunder = icon === THUNDER_ICON || /onweer|thunderstorm/.test(desc);
      const isSnowOrIce =
        icon === SNOW_ICON || /sneeuw|ijzel|hagel|snow|sleet|ice/.test(desc);
      const isRain =
        isThunder ||
        RAIN_ICON_PREFIXES.has(icon) ||
        popPct >= RAIN_POP_THRESHOLD ||
        /regen|drizzle|rain/.test(desc);

      if (isThunder) flags.thunderstorm = true;
      if (isSnowOrIce) flags.snowOrIce = true;
      if (isRain) {
        flags.rain = true;
        if (hour >= 6 && hour < 12) flags.rainMorning = true;
        if (hour >= 17 && hour <= 22) flags.rainEvening = true;
      }
      if (windKmh >= STRONG_WIND_KMH || gustKmh >= STRONG_GUST_KMH) {
        flags.strongWind = true;
      }
      if (temp <= 0) flags.frost = true;
    }

    return flags;
  } catch (e) {
    console.warn('[afval-reminders] weerflags ophalen mislukt:', e.message);
    return empty;
  }
}

async function loadAfvalkalenderConfig() {
  const row = await executeQuery(
    'SELECT config_json FROM afvalkalender_config WHERE id = 1 LIMIT 1'
  ).then((r) => r.rows && r.rows[0]);
  let config = row && row.config_json;
  if (typeof config === 'string') {
    try {
      config = JSON.parse(config);
    } catch {
      config = null;
    }
  }
  return config || getDefaultAfvalkalenderConfig();
}

async function buildTomorrowAfvalReminder(config, weatherFlags) {
  const tomorrowStr = amsterdamTomorrowStr();
  const hasOud = isOudPapierOnDate(config, tomorrowStr);
  const container = getContainerOnDate(config, tomorrowStr);
  if (!hasOud && !container) return null;

  const parts = [];
  if (hasOud) parts.push('oud papier');
  if (container) parts.push(containerLabelNl(container.label));

  const flags =
    weatherFlags ||
    (await fetchAfvalWeatherFlagsForDate(tomorrowStr).catch(() => emptyAfvalWeatherFlags()));

  const subject = parts.join(' en ');
  return {
    title: `Morgen ${subject}`,
    body: afvalReminderBody(parts, flags),
    data: {
      type: 'practical',
      screen: 'praktisch',
      target_date: tomorrowStr,
      weather_rain: !!flags.rain,
      weather_thunderstorm: !!flags.thunderstorm,
      weather_snow_or_ice: !!flags.snowOrIce,
      weather_strong_wind: !!flags.strongWind,
      weather_frost: !!flags.frost,
    },
  };
}

function pickLatestPushTokenPerUser(tokenRows) {
  const byUser = new Map();
  for (const row of tokenRows || []) {
    if (!byUser.has(row.user_id)) {
      byUser.set(row.user_id, row);
    }
  }
  return Array.from(byUser.values());
}

function chunkArray(items, size) {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function isOrganizationApprovedValue(value) {
  return value === true || value === 1 || value === '1';
}

async function wasOrganizationApproved(orgId) {
  const result = await executeQuery('SELECT is_approved FROM organizations WHERE id = ? LIMIT 1', [orgId]);
  return isOrganizationApprovedValue(result.rows?.[0]?.is_approved);
}

/**
 * Stuur push naar alle app-gebruikers wanneer een organisatie zichtbaar wordt in de app.
 * Respecteert voorkeur new_organizations (standaard aan).
 */
async function notifyAllUsersOfNewOrganization(organizationId) {
  const orgId = parseInt(organizationId, 10);
  if (!Number.isFinite(orgId) || orgId < 1) return { success: false, sent: 0 };

  const orgResult = await executeQuery(
    'SELECT id, name, logo_url FROM organizations WHERE id = ? AND is_approved = true LIMIT 1',
    [orgId],
  );
  if (!orgResult.rows?.length) {
    console.log(`[new org push] org ${orgId} niet gevonden of niet goedgekeurd`);
    return { success: false, sent: 0 };
  }
  const org = orgResult.rows[0];
  const orgName = String(org.name || 'Organisatie').trim();

  const result = await executeQuery(
    `SELECT pt.id, pt.user_id, pt.token, pt.notification_preferences
     FROM push_tokens pt
     WHERE pt.is_active = true
     ORDER BY pt.last_used_at DESC, pt.updated_at DESC, pt.id DESC`,
  );

  const eligibleRows = pickLatestPushTokenPerUser(result.rows || []).filter((row) => {
    const prefs = parseNotificationPreferences(row.notification_preferences);
    return prefs.new_organizations !== false;
  });

  if (!eligibleRows.length) {
    console.log('[new org push] geen actieve tokens met new_organizations aan');
    return { success: true, sent: 0 };
  }

  const imageUrl = pushRichImageUrl(org.logo_url, null);
  const notification = {
    title: 'Nieuwe organisatie',
    body: `${orgName} is toegevoegd aan Holwert`,
    data: {
      type: 'organization',
      organizationId: orgId,
    },
    ...(imageUrl ? { imageUrl } : {}),
  };

  let sent = 0;
  for (const batch of chunkArray(eligibleRows, 100)) {
    const tokens = batch.map((row) => row.token).filter(Boolean);
    if (!tokens.length) continue;
    const sendResult = await sendPushNotification(tokens, notification);
    if (!sendResult.success) continue;
    sent += sendResult.sent ?? tokens.length;

    for (const row of batch) {
      try {
        await executeQuery(
          `INSERT INTO notification_history
           (user_id, push_token_id, notification_type, title, body, data, status)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            row.user_id,
            row.id,
            'new_organizations',
            notification.title,
            notification.body,
            JSON.stringify(notification.data || {}),
            'sent',
          ],
        );
      } catch {
        /* history optioneel */
      }
    }
  }

  console.log(`📢 Nieuwe-organisatie push verstuurd voor org ${orgId} (${orgName}) naar ${sent} apparaat(en)`);
  return { success: true, sent };
}

async function queueNewOrganizationPush(organizationId, wasApprovedBefore = false) {
  if (wasApprovedBefore) return;
  await awaitPushSafe('new organization', () =>
    notifyAllUsersOfNewOrganization(organizationId),
  );
}

async function alreadySentPracticalReminderForTarget(tomorrowStr) {
  try {
    const result = await executeQuery(
      `SELECT id, data FROM notification_history
       WHERE notification_type = 'practical'
       AND sent_at >= DATE_SUB(NOW(), INTERVAL 48 HOUR)
       ORDER BY id DESC
       LIMIT 40`
    );
    const rows = result.rows || [];
    for (const row of rows) {
      let data = row.data;
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data);
        } catch {
          data = null;
        }
      }
      if (data && data.target_date && String(data.target_date) === String(tomorrowStr)) {
        return true;
      }
    }
    // Legacy rijen zonder target_date: blokkeer dubbele run dezelfde avond.
    const legacy = await executeQuery(
      `SELECT id FROM notification_history
       WHERE notification_type = 'practical'
       AND sent_at >= DATE_SUB(NOW(), INTERVAL 20 HOUR)
       AND (data IS NULL OR data NOT LIKE '%target_date%')
       LIMIT 1`
    );
    return (legacy.rows || []).length > 0;
  } catch {
    return false;
  }
}

async function userAlreadySentPracticalReminder(userId, tomorrowStr) {
  try {
    const result = await executeQuery(
      `SELECT id, data FROM notification_history
       WHERE user_id = ?
       AND notification_type = 'practical'
       AND sent_at >= DATE_SUB(NOW(), INTERVAL 36 HOUR)
       ORDER BY id DESC
       LIMIT 8`,
      [userId]
    );
    for (const row of result.rows || []) {
      let data = row.data;
      if (typeof data === 'string') {
        try { data = JSON.parse(data); } catch { data = null; }
      }
      if (data && String(data.target_date || '') === String(tomorrowStr)) return true;
    }
    return false;
  } catch {
    return false;
  }
}

async function sendPracticalReminderToSubscribers(config, options = {}) {
  const tomorrowStr = amsterdamTomorrowStr();
  const hasOud = isOudPapierOnDate(config, tomorrowStr);
  const container = getContainerOnDate(config, tomorrowStr);
  if (!hasOud && !container) {
    return { success: true, sent: 0 };
  }
  const hour = options.hour ?? amsterdamHour();
  const ignoreHour = !!options.ignoreHour;

  const weatherFlags = await fetchAfvalWeatherFlagsForDate(tomorrowStr);
  console.log(
    '[afval-reminders] weerflags voor',
    tomorrowStr,
    JSON.stringify(weatherFlags),
  );

  const result = await executeQuery(
    `SELECT pt.id, pt.user_id, pt.token, pt.notification_preferences
     FROM push_tokens pt
     WHERE pt.is_active = true
     ORDER BY pt.last_used_at DESC, pt.updated_at DESC, pt.id DESC`
  );

  const tokenRows = pickLatestPushTokenPerUser(result.rows || []);
  let sent = 0;
  for (const row of tokenRows) {
    const prefs = parseNotificationPreferences(row.notification_preferences);
    if (!ignoreHour && prefs.practical_reminder_hour !== hour) continue;
    if (await userAlreadySentPracticalReminder(row.user_id, tomorrowStr)) continue;
    const parts = [];
    if (hasOud && prefs.practical_oud_papier) parts.push('oud papier');
    if (container && prefs.practical_containers) parts.push(containerLabelNl(container.label));
    if (!parts.length) continue;

    const notification = {
      title: `Morgen ${parts.join(' en ')}`,
      body: afvalReminderBody(parts, weatherFlags),
      data: {
        type: 'practical',
        screen: 'praktisch',
        target_date: tomorrowStr,
        weather_rain: !!weatherFlags.rain,
        weather_thunderstorm: !!weatherFlags.thunderstorm,
        weather_snow_or_ice: !!weatherFlags.snowOrIce,
        weather_strong_wind: !!weatherFlags.strongWind,
        weather_frost: !!weatherFlags.frost,
      },
    };

    const sendResult = await sendPushNotification([row.token], notification);
    if (!sendResult.success) continue;
    sent += sendResult.sent ?? 1;

    try {
      await executeQuery(
        `INSERT INTO notification_history
         (user_id, push_token_id, notification_type, title, body, data, status)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          row.user_id,
          row.id,
          'practical',
          notification.title,
          notification.body,
          JSON.stringify(notification.data || {}),
          'sent',
        ]
      );
    } catch {
      /* history optioneel */
    }
  }

  if (!sent) {
    console.log('⚠️ Geen tokens met Praktisch-meldingen aan voor morgen');
  }

  return { success: true, sent };
}

async function runAfvalReminderJob(options = {}) {
  const force = !!options.force;
  const fromCron = !!options.fromCron;
  const hour = amsterdamHour();
  // Handmatige hits buiten de avond: overslaan. Vercel-dagcron: altijd doorlaten
  // (Hobby loopt uit; na wintertijd is 16:00 UTC = 17:00 AMS i.p.v. 18:00).
  if (!force && !fromCron && (hour < 16 || hour > 21)) {
    return { skipped: true, reason: 'outside_evening_window', hour };
  }
  const config = await loadAfvalkalenderConfig();
  const tomorrowStr = amsterdamTomorrowStr();
  const hasOud = isOudPapierOnDate(config, tomorrowStr);
  const hasContainer = !!getContainerOnDate(config, tomorrowStr);
  if (!hasOud && !hasContainer) {
    return {
      skipped: true,
      reason: 'nothing_tomorrow',
      tomorrow: tomorrowStr,
      hour,
      fromCron,
    };
  }
  const sampleNotification = await buildTomorrowAfvalReminder(config);
  if (!force && (hour < 17 || hour > 21)) {
    return {
      skipped: true,
      reason: 'outside_reminder_hours',
      tomorrow: tomorrowStr,
      hour,
      fromCron,
    };
  }
  const sendResult = await sendPracticalReminderToSubscribers(config, {
    hour,
    ignoreHour: force,
  });
  return {
    skipped: false,
    title: sampleNotification?.title ?? null,
    body: sampleNotification?.body ?? null,
    tomorrow: tomorrowStr,
    hour,
    fromCron,
    sent: sendResult.sent ?? 0,
    success: sendResult.success !== false,
  };
}

app.get('/api/app/afvalkalender', async (req, res) => {
  await publicFallback.sendPublicOrFallback(res, {
    key: 'afvalkalender',
    kind: 'afvalkalender',
    cacheControl: 'public, max-age=300',
    failBody: {
      config: null,
      oudPapierDates: [],
      containerDates: [],
      isTodayOudPapier: false,
      isTodayContainer: false,
      error: 'Service temporarily unavailable',
    },
    live: async () => {
      const row = await executeQuery('SELECT config_json FROM afvalkalender_config WHERE id = 1 LIMIT 1').then((r) => r.rows && r.rows[0]);
      let config = row && row.config_json;
      if (typeof config === 'string') {
        try {
          config = JSON.parse(config);
        } catch (e) {
          config = null;
        }
      }
      if (!config) config = getDefaultAfvalkalenderConfig();
      const oudPapierDates = computeNextOudPapierDates(config, 8);
      const containerDates = computeNextContainerDates(config, 8);
      return {
        config: { oudPapier: config.oudPapier, containers: config.containers },
        oudPapierDates,
        containerDates,
        isTodayOudPapier: isTodayOudPapier(config),
        isTodayContainer: isTodayContainer(config),
      };
    },
  });
});

app.get('/api/admin/afvalkalender', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const row = await executeQuery('SELECT config_json FROM afvalkalender_config WHERE id = 1 LIMIT 1').then((r) => r.rows && r.rows[0]);
    let config = row && row.config_json;
    if (typeof config === 'string') try { config = JSON.parse(config); } catch (e) { config = null; }
    if (!config) config = getDefaultAfvalkalenderConfig();
    res.json({ config });
  } catch (error) {
    res.json({ config: getDefaultAfvalkalenderConfig() });
  }
});

app.put('/api/admin/afvalkalender', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const oudPapier = body.oudPapier;
    const containers = body.containers;
    // Bepaal mapping voor groen/grijs op basis van even/oneven weken; default: even = groen, oneven = grijs
    const evenLabel = containers && containers.even_label === 'grijs' ? 'grijs' : 'groen';
    const oddLabel = evenLabel === 'groen' ? 'grijs' : 'groen';
    const existingRow = await executeQuery('SELECT config_json FROM afvalkalender_config WHERE id = 1 LIMIT 1').then((r) => r.rows && r.rows[0]);
    let existing = existingRow && existingRow.config_json;
    if (typeof existing === 'string') {
      try { existing = JSON.parse(existing); } catch (e) { existing = null; }
    }
    const existingContainers = (existing && existing.containers) || {};
    const skipDates = containers && containers.skip_dates !== undefined
      ? normalizeSkipDates(containers.skip_dates)
      : normalizeSkipDates(existingContainers.skip_dates);
    const extraDates = containers && containers.extra_dates !== undefined
      ? normalizeExtraDates(containers.extra_dates).map((item) => formatExtraContainerLine(item))
      : normalizeExtraDates(existingContainers.extra_dates).map((item) => formatExtraContainerLine(item));
    const config = {
      oudPapier: oudPapier && (oudPapier.type === 'dates'
        ? { type: 'dates', dates: (Array.isArray(oudPapier.dates) ? oudPapier.dates : []).map((d) => normalizeAfvalDateOnly(d)).filter(Boolean) }
        : { type: 'recurring', weekday: oudPapier.weekday ?? 2, interval_weeks: oudPapier.interval_weeks ?? 6, first_date: normalizeAfvalDateOnly(oudPapier.first_date) || new Date().toISOString().slice(0, 10) }),
      containers: containers
        ? {
            weekday: containers.weekday ?? 5,
            extra_dates: extraDates,
            skip_dates: skipDates,
            even_label: evenLabel,
            odd_label: oddLabel,
          }
        : { weekday: 5, extra_dates: [], skip_dates: [], even_label: 'groen', odd_label: 'grijs' },
    };
    const json = JSON.stringify(config);
    await executeQuery('INSERT INTO afvalkalender_config (id, config_json) VALUES (1, ?) ON DUPLICATE KEY UPDATE config_json = ?, updated_at = CURRENT_TIMESTAMP', [json, json]);
    res.json({ success: true, config });
  } catch (error) {
    console.error('afvalkalender put error:', error);
    res.status(500).json({ error: 'Kon afvalkalender niet opslaan', message: error.message });
  }
});

// Delete own account (AVG/GDPR)
app.delete('/api/auth/account', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId;
    const { password } = req.body || {};
    if (!password) {
      return res.status(400).json({ error: 'Wachtwoord is verplicht om je account te verwijderen' });
    }

    const userResult = await executeQuery('SELECT id, password_hash, profile_image_url FROM users WHERE id = ?', [userId]);
    const user = userResult.rows?.[0];
    if (!user) return res.status(404).json({ error: 'Account niet gevonden' });

    const bcrypt = require('bcryptjs');
    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      return res.status(401).json({ error: 'Onjuist wachtwoord' });
    }

    // Verwijder alle gerelateerde data
    await executeQuery('DELETE FROM bookmarks WHERE user_id = ?', [userId]).catch(() => {});
    await executeQuery('DELETE FROM follows WHERE user_id = ?', [userId]).catch(() => {});
    await executeQuery('DELETE FROM push_tokens WHERE user_id = ?', [userId]).catch(() => {});
    await executeQuery('DELETE FROM notification_history WHERE user_id = ?', [userId]).catch(() => {});

    // Verwijder profielfoto van server
    if (user.profile_image_url) {
      deleteOldProfileImage(user.profile_image_url).catch(() => {});
    }

    // Verwijder het account
    await executeQuery('DELETE FROM users WHERE id = ?', [userId]);

    res.json({ success: true, message: 'Account succesvol verwijderd' });
  } catch (error) {
    console.error('Delete account error:', error);
    res.status(500).json({ error: 'Kon account niet verwijderen', message: error.message });
  }
});

// ===== PUBLIC ORGANIZATIONS DETAIL ENDPOINT =====
app.get('/api/organizations/:id', async (req, res) => {
  const { id } = req.params;
  const orgId = parseInt(id, 10);
  if (!id || Number.isNaN(orgId)) {
    return res.status(400).json({ error: 'Invalid organization ID' });
  }

  await publicFallback.sendPublicOrFallback(res, {
    key: `organizations/${orgId}`,
    kind: 'organizations-detail',
    failBody: { error: 'Service temporarily unavailable', organization: null },
    isNotFound: (p) => p && p.__notFound === true,
    notFoundStatus: 404,
    live: async () => {
      await ensureOrgColumns();
      const result = await executeQuery(
        `SELECT 
        id, name, category, description, bio, is_ondernemer,
        website,
        CASE WHEN show_email = true OR show_email IS NULL THEN email ELSE NULL END AS email,
        phone, whatsapp, address,
        facebook, instagram, twitter, linkedin,
        brand_color, logo_url, is_approved,
        created_at, updated_at, show_on_website
       FROM organizations
       WHERE id = ? AND is_approved = true`,
        [orgId]
      );

      if (!result.rows || result.rows.length === 0) {
        return { __notFound: true, error: 'Organization not found' };
      }

      const organization = result.rows[0];
      if (typeof organization.logo_url === 'string' && organization.logo_url.startsWith('data:image')) {
        try {
          organization.logo_url = await migrateOneEmbeddedOrgLogo(organization);
          invalidateCache('/api/organizations');
          invalidateCache('/api/admin/organizations');
        } catch (migrateErr) {
          console.error('[organizations/:id] logo-migrate', organization.id, migrateErr);
        }
      }

      return { organization: withOrganizationWebsiteFields(organization) };
    },
  });
});

app.get('/api/organizations/:id/profile-blocks', async (req, res) => {
  const orgId = parseInt(req.params.id, 10);
  if (Number.isNaN(orgId)) return res.status(400).json({ error: 'Invalid organization ID' });

  await publicFallback.sendPublicOrFallback(res, {
    key: `organizations/${orgId}/profile-blocks`,
    kind: 'profile-blocks',
    cacheControl: 'public, max-age=60',
    failBody: { blocks: [], error: 'Service temporarily unavailable' },
    isNotFound: (p) => p && p.__notFound === true,
    notFoundStatus: 404,
    live: async () => {
      await ensureOrganizationProfileBlocksTable();
      const orgCheck = await executeQuery(
        'SELECT id FROM organizations WHERE id = ? AND is_approved = true LIMIT 1',
        [orgId]
      );
      if (!orgCheck.rows?.length) {
        return { __notFound: true, error: 'Organization not found' };
      }

      const cacheKey = getCacheKey(`/api/organizations/${orgId}/profile-blocks`, {});
      const cached = getCached(cacheKey);
      if (cached) return cached;

      const result = await executeQuery(
        `SELECT id, block_type, title, data_json, sort_order, is_visible
       FROM organization_profile_blocks
       WHERE organization_id = ? AND is_visible = true
       ORDER BY sort_order ASC, id ASC`,
        [orgId]
      );
      const blocks = orgProfileBlocks.enrichBlocksForPublic(result.rows || []).map((block) => {
        if (block.block_type !== 'download' || !block.data?.pdf_url) return block;
        return { ...block, data: { ...block.data, pdf_url: publicHostedPdfUrl(block.data.pdf_url) } };
      });
      const response = { blocks };
      setCache(cacheKey, response, 60 * 1000);
      return response;
    },
  });
});

const PUBLIC_STATS_SCRIPT = `(function () {
  var script = document.currentScript;
  var base = 'https://holwert-backend.vercel.app';
  if (script && script.src) {
    try { base = new URL(script.src).origin; } catch (e) {}
  }
  var labels = {
    profiles: 'Profielen',
    news: 'Nieuwsberichten',
    events: 'Agendapunten',
    organizations: 'Organisaties'
  };
  fetch(base + '/api/public/stats', { credentials: 'omit' })
    .then(function (response) { return response.json(); })
    .then(function (data) {
      document.querySelectorAll('[data-holwert-stat]').forEach(function (el) {
        var key = el.getAttribute('data-holwert-stat');
        if (data[key] == null) return;
        el.textContent = String(data[key]);
      });
      var root = document.querySelector('[data-holwert-stats]');
      if (!root || root.querySelector('[data-holwert-stat]')) return;
      Object.keys(labels).forEach(function (key) {
        var row = document.createElement('p');
        row.textContent = labels[key] + ': ' + (data[key] == null ? '—' : data[key]);
        root.appendChild(row);
      });
    })
    .catch(function () {});
})();`;

app.get('/api/public/stats.js', (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Content-Type', 'application/javascript; charset=utf-8');
  res.set('Cache-Control', 'public, max-age=3600');
  res.send(PUBLIC_STATS_SCRIPT);
});

app.get('/api/public/stats', async (req, res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Cache-Control', 'public, max-age=300');
  try {
    let newsTotal = null;
    let eventsTotal = null;
    try {
      await ensurePublicContentTotals();
      const totals = await executeQuery(
        'SELECT news_total, events_total FROM public_content_totals WHERE id = 1 LIMIT 1'
      );
      newsTotal = Number(totals.rows?.[0]?.news_total);
      eventsTotal = Number(totals.rows?.[0]?.events_total);
    } catch (error) {
      console.warn('[public stats] totalen:', error.message);
    }

    let row = {};
    try {
      const counts = await executeQuery(`
        SELECT
          (SELECT COUNT(*) FROM users
            WHERE LOWER(TRIM(COALESCE(role, ''))) = 'user'
              AND NOT (
                organization_id IS NOT NULL AND organization_id > 0
                AND (relationship_with_holwert IS NULL OR TRIM(relationship_with_holwert) = '')
              )
          ) AS profiles,
          (SELECT COUNT(*) FROM organizations WHERE is_approved = true OR is_approved = 1) AS organizations,
          (SELECT COUNT(*) FROM news) AS news_now,
          (SELECT COUNT(*) FROM events) AS events_now
      `);
      row = counts.rows?.[0] || {};
    } catch (error) {
      if (!isMysqlMissingColumnError(error)) throw error;
      const counts = await executeQuery(`
        SELECT
          (SELECT COUNT(*) FROM users WHERE LOWER(TRIM(COALESCE(role, ''))) = 'user') AS profiles,
          (SELECT COUNT(*) FROM organizations) AS organizations,
          (SELECT COUNT(*) FROM news) AS news_now,
          (SELECT COUNT(*) FROM events) AS events_now
      `);
      row = counts.rows?.[0] || {};
    }

    const newsNow = Number(row.news_now) || 0;
    const eventsNow = Number(row.events_now) || 0;
    res.json({
      profiles: Number(row.profiles) || 0,
      news: Math.max(Number.isFinite(newsTotal) ? newsTotal : 0, newsNow),
      events: Math.max(Number.isFinite(eventsTotal) ? eventsTotal : 0, eventsNow),
      organizations: Number(row.organizations) || 0,
    });
  } catch (error) {
    console.error('GET /api/public/stats error:', error);
    res.status(500).json({ error: 'Statistieken niet beschikbaar' });
  }
});

// Verwijderde of gedepubliceerde items voor incrementele sync van holwert.frl
app.get('/api/deleted', async (req, res) => {
  try {
    const since = parseUpdatedSince(req.query.since || req.query.updated_since);
    const deleted = await websiteSync.listDeletions(since);
    res.set('Cache-Control', 'public, max-age=30');
    res.json({ deleted, timezone: 'Europe/Amsterdam' });
  } catch (error) {
    console.error('GET /api/deleted error:', error);
    const missingTable = /public_content_deletions|niet toegestaan|doesn't exist|1146/i.test(String(error.message || ''));
    res.status(missingTable ? 503 : 500).json({
      error: 'Verwijderde items niet beschikbaar',
      reason: missingTable ? 'deletions_table_unavailable' : 'query_failed',
      deleted: [],
    });
  }
});

app.get('/api/docs', (req, res) => {
  res.set('Cache-Control', 'public, max-age=300');
  res.json({
    apiVersion: 'holwert-frl-sync-1',
    timezone: 'Europe/Amsterdam',
    note: 'Bestaande datumvelden blijven zonder zone, zoals de app ze leest. De velden *_iso zijn ISO 8601 met de Amsterdamse offset.',
    images: 'Afbeeldingen en logo\'s blijven op https://holwert.appenvloed.com staan.',
    endpoints: {
      'GET /api/news': {
        params: ['page', 'limit', 'organization_id (één id of komma-lijst, bv. 4,57)', 'updated_since (ISO 8601)', 'show_on_website=1|0', 'category', 'search'],
        extra_fields: ['slug', 'url', 'gallery', 'status', 'show_on_website', 'published_at_iso', 'created_at_iso', 'updated_at_iso'],
      },
      'GET /api/events': {
        params: ['page', 'limit', 'organization_id', 'updated_since', 'from=YYYY-MM-DD', 'to=YYYY-MM-DD', 'include_past=true', 'upcoming=false'],
        extra_fields: ['slug', 'url', 'status', 'event_date_iso', 'event_end_date_iso', 'updated_at_iso'],
      },
      'GET /api/organizations': {
        params: ['page', 'limit', 'is_ondernemer=1|0', 'type=vereniging|stichting|kerk|voorziening|overig', 'updated_since', 'show_on_website=1|0', 'category', 'search'],
        extra_fields: ['slug', 'type', 'status', 'show_on_website', 'updated_at', 'street', 'postcode', 'city', 'latitude', 'longitude', 'created_at_iso', 'updated_at_iso'],
      },
      'GET /api/deleted': {
        params: ['since (ISO 8601)'],
        fields: ['type (news|event|organization)', 'id', 'status=deleted', 'deleted_at'],
      },
      'GET /api/health': { fields: ['status', 'apiVersion', 'timezone'] },
    },
    webhook: {
      method: 'POST',
      url: 'WORDPRESS_WEBHOOK_URL of https://holwert.frl/wp-json/dorpsapp/v1/webhook',
      header: 'X-Dorpsapp-Signature: sha256=<hmac van de ruwe body met WORDPRESS_WEBHOOK_SECRET>',
      body: { type: 'news|event|organization', id: 'number', action: 'created|updated|deleted', updated_at: 'ISO 8601' },
      note: 'De webhook gaat alleen uit als WORDPRESS_WEBHOOK_SECRET in Vercel staat. Zonder geheim blijft de uurlijkse sync werken.',
    },
  });
});

// ===== PUBLIC ORGANIZATIONS ENDPOINT =====
app.get('/api/organizations', async (req, res) => {
  const { page = 1, limit = 20, category, search, minimal = false } = req.query;
  const pageValue = Math.max(parseInt(page, 10) || 1, 1);
  const limitValue = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 200);
  const offset = (pageValue - 1) * limitValue;
  const minimalMode = minimal === 'true';
  const isOndernemer = parseBoolFlag(req.query.is_ondernemer);
  const updatedSince = parseUpdatedSince(req.query.updated_since || req.query.updated_after);
  const showOnWebsite = parseBoolFlag(req.query.show_on_website);
  const orgType = req.query.type ? String(req.query.type).trim().toLowerCase() : '';

  const liveOrgs = async () => {
    await ensureOrgColumns();
    await websiteSync.ensureTables().catch((e) => console.warn('[websiteSync]', e.message));
    const fields = minimalMode ? `
      id,
      name,
      description,
      logo_url,
      brand_color,
      category,
      is_ondernemer,
      show_on_website,
      updated_at,
      CASE WHEN logo_url IS NOT NULL AND logo_url <> '' THEN true ELSE false END as has_logo
    ` : `
        id,
        name,
        description,
        bio,
        CASE WHEN show_email = true OR show_email IS NULL THEN email ELSE NULL END AS email,
        phone,
        whatsapp,
        address,
        facebook,
        instagram,
        twitter,
        linkedin,
        website,
        logo_url,
        brand_color,
        category,
        is_ondernemer,
        show_on_website,
        created_at,
        updated_at
    `;

    let query = `
      SELECT ${fields}
      FROM organizations
      WHERE is_approved = true
    `;
    const params = [];
    let paramCount = 0;

    if (category) {
      paramCount++;
      params.push(category);
      query += ` AND category = $${paramCount}`;
    }

    if (search) {
      paramCount++;
      params.push(`%${search}%`);
      query += ` AND (name ILIKE $${paramCount} OR description ILIKE $${paramCount})`;
    }

    if (isOndernemer === true) {
      query += ` AND (is_ondernemer = true OR is_ondernemer = 1)`;
    } else if (isOndernemer === false) {
      query += ` AND (is_ondernemer = false OR is_ondernemer = 0 OR is_ondernemer IS NULL)`;
    }

    if (updatedSince) {
      paramCount++;
      params.push(mysqlAmsterdam(updatedSince));
      query += ` AND updated_at >= $${paramCount}`;
    }

    if (showOnWebsite === true) {
      query += ` AND (show_on_website = 1 OR show_on_website IS NULL)`;
    } else if (showOnWebsite === false) {
      query += ` AND show_on_website = 0`;
    }

    if (orgType) {
      const typeCategories = {
        vereniging: ['vereniging'],
        stichting: ['stichting'],
        kerk: ['kerk'],
        voorziening: ['gemeente', 'zorg', 'onderwijs', 'dorpsbelang', 'welzijn'],
        overig: ['overig', 'ondernemer', 'horeca', 'sport', 'cultuur', 'activiteiten'],
      }[orgType];
      if (typeCategories) {
        query += ` AND LOWER(TRIM(category)) IN (${typeCategories.map(() => {
          paramCount++;
          return `$${paramCount}`;
        }).join(',')})`;
        params.push(...typeCategories);
      }
    }

    paramCount++;
    query += ` ORDER BY name ASC LIMIT $${paramCount}`;
    params.push(limitValue);

    paramCount++;
    query += ` OFFSET $${paramCount}`;
    params.push(offset);

    const result = await executeQuery(query, params);
    let rows = result.rows || [];

    if (minimalMode) {
      rows = rows.map((o) =>
        withOrganizationWebsiteFields(sanitizeListOrganization({
          ...o,
          description: typeof o.description === 'string' ? o.description.slice(0, 200) : o.description,
        })),
      );
    } else {
      rows = rows.map((o) => withOrganizationWebsiteFields(sanitizeListOrganization(o)));
    }

    let total = rows.length;
    if (!minimalMode) {
      let countQuery = 'SELECT COUNT(*) as total FROM organizations WHERE is_approved = true';
      const countParams = [];
      if (category) {
        countParams.push(category);
        countQuery += ` AND category = $${countParams.length}`;
      }
      if (search) {
        countParams.push(`%${search}%`);
        countQuery += ` AND (name ILIKE $${countParams.length} OR description ILIKE $${countParams.length})`;
      }
      if (isOndernemer === true) {
        countQuery += ` AND (is_ondernemer = true OR is_ondernemer = 1)`;
      } else if (isOndernemer === false) {
        countQuery += ` AND (is_ondernemer = false OR is_ondernemer = 0 OR is_ondernemer IS NULL)`;
      }
      if (updatedSince) {
        countParams.push(mysqlAmsterdam(updatedSince));
        countQuery += ` AND updated_at >= $${countParams.length}`;
      }
      if (showOnWebsite === true) {
        countQuery += ` AND (show_on_website = 1 OR show_on_website IS NULL)`;
      } else if (showOnWebsite === false) {
        countQuery += ` AND show_on_website = 0`;
      }
      if (orgType) {
        const typeCategories = {
          vereniging: ['vereniging'],
          stichting: ['stichting'],
          kerk: ['kerk'],
          voorziening: ['gemeente', 'zorg', 'onderwijs', 'dorpsbelang', 'welzijn'],
          overig: ['overig', 'ondernemer', 'horeca', 'sport', 'cultuur', 'activiteiten'],
        }[orgType];
        if (typeCategories) {
          countQuery += ` AND LOWER(TRIM(category)) IN (${typeCategories.map((cat) => {
            countParams.push(cat);
            return `$${countParams.length}`;
          }).join(',')})`;
        }
      }
      const countResult = await executeQuery(countQuery, countParams);
      total = parseInt(countResult.rows[0].total);
    }

    return {
      organizations: rows,
      pagination: {
        page: pageValue,
        limit: limitValue,
        total: total,
        pages: Math.ceil(total / limitValue)
      }
    };
  };

  const isDefaultSnapshot = pageValue === 1 && !category && !search && isOndernemer == null && !updatedSince && showOnWebsite == null && !orgType;

  if (isDefaultSnapshot) {
    await publicFallback.sendPublicOrFallback(res, {
      key: minimalMode ? 'organizations-list-minimal' : 'organizations-list',
      kind: 'organizations-list',
      cacheControl: 'public, max-age=60',
      failBody: {
        organizations: [],
        pagination: { page: 1, limit: limitValue, total: 0, pages: 0 },
      },
      live: liveOrgs,
    });
    return;
  }

  try {
    const payload = await publicFallback.withTimeout(liveOrgs(), publicFallback.READ_TIMEOUT_MS);
    if (!publicFallback.isStructurallyValid(payload)) throw new Error('invalid_orgs_payload');
    res.set('Cache-Control', 'public, max-age=60');
    res.json(publicFallback.attachMeta(payload, { fallback: false }));
  } catch (error) {
    console.error('Get organizations error:', error);
    try {
      await publicFallback.recordFallbackHit({
        key: 'organizations-list-filtered',
        reason: 'live_unavailable_no_snapshot',
      });
    } catch {
      /* ignore */
    }
    res.status(503).json(
      publicFallback.attachMeta(
        {
          organizations: [],
          pagination: { page: pageValue, limit: limitValue, total: 0, pages: 0 },
        },
        { fallback: true, error: 'Service temporarily unavailable' }
      )
    );
  }
});

// Publieke organisatie-registratie (bv. formulier op holwert.appenvloed.com)
// Maakt een organisatie aan met is_approved = false; verschijnt in admin voor moderatie.
/**
 * Stuur een notificatie-e-mail naar de beheerder wanneer een nieuwe organisatie
 * zich heeft aangemeld. Gebruikt de PHP mail-proxy op de hosting (zelfde als overige mails).
 * Doeladres: admin-panel → Moderatie, of env MODERATION_NOTIFICATION_EMAIL als fallback.
 */
async function sendNewOrgNotificationEmail({ orgName, orgEmail, orgId }) {
  const toEmail = await getModerationNotificationEmail();
  if (!toEmail) {
    console.log('[register] Notificatie-mail overgeslagen (geen moderation_notification_email ingesteld).');
    return { ok: false, reason: 'no_recipient' };
  }

  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const adminUrl = 'https://holwert.appenvloed.com/admin/#organizations';
  const subject = `Nieuwe aanmelding: ${orgName}`;
  const html = `<h2 style="color:#1a1a2e">Nieuwe organisatie aangemeld</h2>
<p>Er heeft zich zojuist een nieuwe organisatie aangemeld voor de <strong>Holwert Dorpsapp</strong>.</p>
<table style="border-collapse:collapse;margin:1rem 0">
  <tr><td style="padding:4px 12px 4px 0;color:#555">Naam</td><td><strong>${esc(orgName)}</strong></td></tr>
  <tr><td style="padding:4px 12px 4px 0;color:#555">E-mail</td><td>${esc(orgEmail || '—')}</td></tr>
  <tr><td style="padding:4px 12px 4px 0;color:#555">ID</td><td>${esc(orgId)}</td></tr>
</table>
<p><a href="${esc(adminUrl)}" style="background:#1a1a2e;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block">Bekijk in admin-panel</a></p>
<p style="color:#999;font-size:0.85em">Holwert Dorpsapp · automatische melding</p>`;
  const text = `Nieuwe organisatie aangemeld voor de Holwert Dorpsapp.

Naam: ${orgName}
E-mail: ${orgEmail || '—'}
ID: ${orgId}

Admin-panel: ${adminUrl}`;

  return sendMailViaHosting({ toEmail, subject, html, text });
}

async function sendNewsReactionEmails({ emails, articleTitle, authorName, authorEmail, body, imageUrl }) {
  const list = [...new Set((emails || []).map((e) => String(e || '').trim()).filter(Boolean))];
  if (!list.length) return { ok: false, reason: 'no_recipient' };
  const esc = (s) =>
    String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  const dashboardUrl = 'https://holwert.appenvloed.com/dashboard/#reactions';
  const snippet = sanitizeUserPlainText(body, 800);
  const safeTitle = sanitizeUserPlainText(articleTitle || 'nieuwsbericht', 80).replace(/[\r\n]+/g, ' ');
  const subject = `Nieuwe reactie: ${safeTitle}`;
  const html = `<h2 style="color:#1a1a2e">Nieuwe reactie op je nieuwsbericht</h2>
<p>Iemand heeft gereageerd op <strong>${esc(safeTitle)}</strong>.</p>
<table style="border-collapse:collapse;margin:1rem 0">
  <tr><td style="padding:4px 12px 4px 0;color:#555">Naam</td><td><strong>${esc(authorName)}</strong></td></tr>
  <tr><td style="padding:4px 12px 4px 0;color:#555">E-mail</td><td>${esc(authorEmail)}</td></tr>
</table>
<p style="white-space:pre-wrap">${esc(snippet)}</p>
${imageUrl ? `<p><a href="${esc(imageUrl)}">Foto bekijken</a></p>` : ''}
<p><a href="${esc(dashboardUrl)}" style="background:#1a1a2e;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;display:inline-block">Open in het dashboard</a></p>
<p style="color:#999;font-size:0.85em">Holwert Dorpsapp · automatische melding</p>`;
  const text = `Nieuwe reactie op: ${articleTitle}

Naam: ${authorName}
E-mail: ${authorEmail}

${snippet}
${imageUrl ? `\nFoto: ${imageUrl}\n` : ''}
Dashboard: ${dashboardUrl}`;
  const results = [];
  for (const toEmail of list) {
    try {
      results.push(await sendMailViaHosting({ toEmail, subject, html, text }));
    } catch (error) {
      console.warn('[reaction-mail]', toEmail, error.message);
    }
  }
  return { ok: true, sent: results.length };
}

app.post('/api/organizations/register', orgRegisterRateLimiter, async (req, res) => {
  try {
    await ensureOrgColumns();
    await ensurePrivacyStatementColumn();

    const {
      name, category, description, bio, is_ondernemer = false,
      website, email, phone, whatsapp, address,
      brand_color, logo_url,
      facebook, instagram, twitter, linkedin,
      privacy_statement,
    } = req.body || {};

    const norm = (v) => ((v != null && typeof v === 'string') ? v.trim() : null);
    const normOptUrl = (v) => {
      const s = norm(v);
      if (!s) return null;
      if (!/^https?:\/\//i.test(s)) {
        return null;
      }
      return s.length > 2000 ? s.slice(0, 2000) : s;
    };

    if (!name || typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'Naam van de organisatie is verplicht' });
    }

    const bc = norm(brand_color);
    if (bc && !/^#[0-9A-Fa-f]{6}$/.test(bc)) {
      return res.status(400).json({
        error: 'Ongeldige brandkleur',
        message: 'Gebruik een hex-kleur zoals #0f46ae (6 tekens na #).',
      });
    }

    const result = await executeInsert(
      `INSERT INTO organizations (
        name, category, description, bio, is_approved, is_ondernemer,
        website, email, phone, whatsapp, address,
        facebook, instagram, twitter, linkedin,
        brand_color, logo_url, privacy_statement
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name.trim(),
        normalizeOrgCategory(category),
        norm(description),
        norm(bio),
        false, // is_approved = false: wacht op goedkeuring in admin
        resolveIsOndernemer(category, is_ondernemer),
        norm(website),
        norm(email),
        norm(phone),
        norm(whatsapp),
        norm(address),
        normOptUrl(facebook),
        normOptUrl(instagram),
        normOptUrl(twitter),
        normOptUrl(linkedin),
        bc || null,
        normOptUrl(logo_url),
        norm(privacy_statement),
      ]
    );

    const id = result.insertId || (result.rows && result.rows[0] && result.rows[0].id);
    if (!id) {
      return res.status(500).json({ error: 'Registratie mislukt', message: 'Kon organisatie niet aanmaken' });
    }

    invalidateCache('/api/admin/organizations');
    invalidateCache('/api/admin/stats');
    invalidateCache('/api/admin/moderation/count');
    invalidateCache('/api/admin/pending');
    invalidateCache('/api/organizations');

    console.log('[POST /api/organizations/register] New organization registered:', { id, name: name.trim() });

    // Mail moet vóór de response klaar zijn — op Vercel stopt fire-and-forget na res.json()
    let mailStatus = 'skipped';
    try {
      const mailResult = await sendNewOrgNotificationEmail({
        orgName: name.trim(),
        orgEmail: email?.trim() ?? '',
        orgId: id,
      });
      if (mailResult?.ok) {
        mailStatus = 'sent';
        console.log('[register] Notificatie-mail verstuurd via mail-proxy naar', await getModerationNotificationEmail());
      } else if (mailResult?.reason === 'no_recipient') {
        mailStatus = 'no_recipient';
        console.log('[register] Notificatie-mail overgeslagen (geen adres ingesteld)');
      } else {
        mailStatus = 'failed';
        console.warn('[register] Notificatie-mail mislukt:', mailResult?.reason || 'onbekend');
      }
    } catch (mailErr) {
      mailStatus = 'failed';
      console.error('[register] notificatie-mail mislukt:', mailErr.message);
    }

    res.status(201).json({
      success: true,
      message: 'Organisatie aangemeld. Deze wordt zichtbaar in de app na goedkeuring door de beheerder.',
      id,
      notification_mail: mailStatus,
    });
  } catch (error) {
    console.error('Organization register error:', error);
    res.status(500).json({
      error: 'Registratie mislukt',
      message: error.message
    });
  }
});

// Migration endpoint (temporary - remove after use)
app.post('/api/migrate-organizations', async (req, res) => {
  try {
    console.log('Starting organizations table migration...');
    
    const client = await pool.connect();
    
    // Check if columns already exist
    const checkColumns = await client.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'organizations' 
      AND column_name IN ('bio', 'email', 'phone', 'whatsapp', 'address', 'facebook', 'instagram', 'twitter', 'linkedin', 'brand_color')
    `);
    
    const existingColumns = checkColumns.rows.map(row => row.column_name);
    console.log('Existing columns:', existingColumns);
    
    // Add missing columns
    const columnsToAdd = [
      { name: 'bio', type: 'TEXT' },
      { name: 'email', type: 'VARCHAR(255)' },
      { name: 'phone', type: 'VARCHAR(20)' },
      { name: 'whatsapp', type: 'VARCHAR(20)' },
      { name: 'address', type: 'TEXT' },
      { name: 'facebook', type: 'VARCHAR(255)' },
      { name: 'instagram', type: 'VARCHAR(255)' },
      { name: 'twitter', type: 'VARCHAR(255)' },
      { name: 'linkedin', type: 'VARCHAR(255)' },
      { name: 'brand_color', type: 'VARCHAR(7)' }
    ];
    
    for (const column of columnsToAdd) {
      if (!existingColumns.includes(column.name)) {
        console.log(`Adding column: ${column.name}`);
        await client.query(`ALTER TABLE organizations ADD COLUMN ${column.name} ${column.type}`);
      } else {
        console.log(`Column ${column.name} already exists`);
      }
    }
    
    client.release();
    console.log('Migration completed successfully!');
    res.json({ message: 'Migration completed successfully', addedColumns: columnsToAdd.filter(col => !existingColumns.includes(col.name)) });

  } catch (error) {
    console.error('Migration failed:', error);
    res.status(500).json({ error: 'Migration failed', message: error.message });
  }
});

// Convenience: allow triggering migration via GET (for browser)
app.get('/api/migrate-organizations', async (req, res) => {
  try {
    console.log('Starting organizations table migration (GET)...');

    const client = await pool.connect();

    const checkColumns = await client.query(`
      SELECT column_name 
      FROM information_schema.columns 
      WHERE table_name = 'organizations' 
      AND column_name IN ('bio', 'email', 'phone', 'whatsapp', 'address', 'facebook', 'instagram', 'twitter', 'linkedin', 'brand_color')
    `);

    const existingColumns = checkColumns.rows.map(row => row.column_name);
    const columnsToAdd = [
      { name: 'bio', type: 'TEXT' },
      { name: 'email', type: 'VARCHAR(255)' },
      { name: 'phone', type: 'VARCHAR(20)' },
      { name: 'whatsapp', type: 'VARCHAR(20)' },
      { name: 'address', type: 'TEXT' },
      { name: 'facebook', type: 'VARCHAR(255)' },
      { name: 'instagram', type: 'VARCHAR(255)' },
      { name: 'twitter', type: 'VARCHAR(255)' },
      { name: 'linkedin', type: 'VARCHAR(255)' },
      { name: 'brand_color', type: 'VARCHAR(7)' }
    ];

    const added = [];
    for (const column of columnsToAdd) {
      if (!existingColumns.includes(column.name)) {
        await client.query(`ALTER TABLE organizations ADD COLUMN ${column.name} ${column.type}`);
        added.push(column.name);
      }
    }

    client.release();
    res.json({ message: 'Migration (GET) completed', addedColumns: added, existingColumns });
  } catch (error) {
    console.error('Migration (GET) failed:', error);
    res.status(500).json({ error: 'Migration failed', message: error.message });
  }
});

// MySQL Database Setup Endpoint (voor server-side setup)
// Handmatige kolom-migratie (open URL in browser om direct te triggeren)
app.get('/api/migrate-columns', async (req, res) => {
  const results = [];
  const migrations = [
    { table: 'news',          column: 'youtube_url',  sql: `ALTER TABLE news ADD COLUMN youtube_url VARCHAR(500)` },
    { table: 'news',          column: 'source_name',  sql: `ALTER TABLE news ADD COLUMN source_name VARCHAR(255)` },
    { table: 'news',          column: 'source_url',   sql: `ALTER TABLE news ADD COLUMN source_url VARCHAR(500)` },
    { table: 'organizations', column: 'show_email',   sql: `ALTER TABLE organizations ADD COLUMN show_email BOOLEAN DEFAULT true` },
    { table: 'news',          column: 'pdf_url',      sql: `ALTER TABLE news ADD COLUMN pdf_url VARCHAR(500)` },
    { table: 'news',          column: 'linked_event_id', sql: `ALTER TABLE news ADD COLUMN linked_event_id INT NULL` },
    { table: 'news',          column: 'gallery_json', sql: `ALTER TABLE news ADD COLUMN gallery_json TEXT NULL` },
    { table: 'events',        column: 'pdf_url',      sql: `ALTER TABLE events ADD COLUMN pdf_url VARCHAR(500)` },
    { table: 'events',        column: 'ticket_url',   sql: `ALTER TABLE events ADD COLUMN ticket_url VARCHAR(500)` },
    { table: 'events',        column: 'ticket_label', sql: `ALTER TABLE events ADD COLUMN ticket_label VARCHAR(255)` },
    { table: 'events',        column: 'ticket_url_widen', sql: `ALTER TABLE events MODIFY COLUMN ticket_url VARCHAR(2000)` },
    { table: 'events',        column: 'more_info_url', sql: `ALTER TABLE events ADD COLUMN more_info_url VARCHAR(2000)` },
    { table: 'events',        column: 'more_info_label', sql: `ALTER TABLE events ADD COLUMN more_info_label VARCHAR(255)` },
    { table: 'organizations', column: 'is_ondernemer', sql: `ALTER TABLE organizations ADD COLUMN is_ondernemer BOOLEAN DEFAULT false` },
  ];
  for (const m of migrations) {
    try {
      await executeQuery(m.sql);
      results.push({ ...m, status: 'toegevoegd' });
      console.log(`[migrate-columns] ${m.table}.${m.column} toegevoegd`);
    } catch (e) {
      const alreadyExists = String(e.message).includes('Duplicate column') || String(e.message).includes('1060');
      results.push({ ...m, status: alreadyExists ? 'bestaat_al' : 'fout', error: alreadyExists ? undefined : e.message });
    }
  }
  res.json({ ok: true, results });
});

app.post('/api/setup-mysql-database', async (req, res) => {
  try {
    const mysql = require('mysql2/promise');
    
    // Database credentials (van environment variables of request body)
    const dbConfig = {
      host: req.body.host || process.env.DB_HOST || process.env.MYSQL_HOST || 'localhost',
      port: req.body.port || process.env.DB_PORT || process.env.MYSQL_PORT || 3306,
      user: req.body.user || process.env.DB_USER || process.env.MYSQL_USER || 'db_holwert',
      password: req.body.password || process.env.DB_PASSWORD || process.env.MYSQL_PASSWORD || '',
      database: req.body.database || process.env.DB_NAME || process.env.MYSQL_DATABASE || 'appenvlo_holwert',
      multipleStatements: true,
      charset: 'utf8mb4'
    };

    console.log('[MySQL Setup] Starting database setup...');
    console.log('[MySQL Setup] Database:', dbConfig.database);
    console.log('[MySQL Setup] Host:', `${dbConfig.host}:${dbConfig.port}`);

    const connection = await mysql.createConnection(dbConfig);
    console.log('[MySQL Setup] Connected to database');

    const results = {
      created: [],
      skipped: [],
      errors: []
    };

    // Helper functies
    const executeQuery = async (query, params = []) => {
      try {
        const [result] = await connection.execute(query, params);
        return result;
      } catch (error) {
        throw error;
      }
    };

    const tableExists = async (tableName) => {
      try {
        const [result] = await connection.execute(
          `SELECT COUNT(*) as count FROM information_schema.tables 
           WHERE table_schema = ? AND table_name = ?`,
          [dbConfig.database, tableName]
        );
        return result[0].count > 0;
      } catch (error) {
        return false;
      }
    };

    // Users tabel
    if (!(await tableExists('users'))) {
      await executeQuery(`
        CREATE TABLE users (
          id INT AUTO_INCREMENT PRIMARY KEY,
          email VARCHAR(255) UNIQUE NOT NULL,
          password_hash VARCHAR(255) NOT NULL,
          first_name VARCHAR(100),
          last_name VARCHAR(100),
          role VARCHAR(20) DEFAULT 'user',
          is_active BOOLEAN DEFAULT true,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          INDEX idx_users_email (email),
          INDEX idx_users_role (role),
          INDEX idx_users_active (is_active)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      results.created.push('users');
    } else {
      results.skipped.push('users');
    }

    // Organizations tabel
    if (!(await tableExists('organizations'))) {
      await executeQuery(`
        CREATE TABLE organizations (
          id INT AUTO_INCREMENT PRIMARY KEY,
          name VARCHAR(255) NOT NULL,
          category VARCHAR(50),
          description TEXT,
          bio TEXT,
          website VARCHAR(255),
          email VARCHAR(255),
          show_email BOOLEAN DEFAULT true,
          phone VARCHAR(20),
          whatsapp VARCHAR(20),
          address TEXT,
          facebook VARCHAR(255),
          instagram VARCHAR(255),
          twitter VARCHAR(255),
          linkedin VARCHAR(255),
          brand_color VARCHAR(7),
          logo_url TEXT,
          is_approved BOOLEAN DEFAULT false,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          INDEX idx_organizations_name (name),
          INDEX idx_organizations_category (category),
          INDEX idx_organizations_approved (is_approved)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      results.created.push('organizations');
    } else {
      // Voeg show_email toe aan bestaande tabel als die kolom er nog niet is
      try {
        await executeQuery(`ALTER TABLE organizations ADD COLUMN show_email BOOLEAN DEFAULT true`);
        console.log('[migrate] organizations.show_email kolom toegevoegd');
      } catch (e) {
        // Foutcode 1060 = kolom bestaat al → geen probleem
        if (!String(e.message).includes('Duplicate column') && !String(e.message).includes('1060')) {
          console.warn('[migrate] show_email migration error:', e.message);
        }
      }
      results.skipped.push('organizations');
    }

    // News tabel
    if (!(await tableExists('news'))) {
      await executeQuery(`
        CREATE TABLE news (
          id INT AUTO_INCREMENT PRIMARY KEY,
          title VARCHAR(255) NOT NULL,
          content TEXT NOT NULL,
          excerpt TEXT,
          image_url TEXT,
          youtube_url VARCHAR(500),
          source_name VARCHAR(255),
          source_url VARCHAR(500),
          category VARCHAR(50),
          custom_category VARCHAR(100),
          author_id INT NOT NULL,
          organization_id INT,
          is_published BOOLEAN DEFAULT false,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          FOREIGN KEY (author_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL,
          INDEX idx_news_author (author_id),
          INDEX idx_news_organization (organization_id),
          INDEX idx_news_published (is_published),
          INDEX idx_news_created (created_at DESC),
          INDEX idx_news_category (category)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      results.created.push('news');
    } else {
      // Voeg nieuwe kolommen toe aan bestaande tabel (try/catch: 1060 = bestaat al)
      for (const [col, def] of [
        ['youtube_url', 'VARCHAR(500)'],
        ['source_name', 'VARCHAR(255)'],
        ['source_url',  'VARCHAR(500)'],
      ]) {
        try {
          await executeQuery(`ALTER TABLE news ADD COLUMN ${col} ${def}`);
          console.log(`[migrate] news.${col} kolom toegevoegd`);
        } catch (e) {
          if (!String(e.message).includes('Duplicate column') && !String(e.message).includes('1060')) {
            console.warn(`[migrate] news.${col} error:`, e.message);
          }
        }
      }
      results.skipped.push('news');
    }

    // Events tabel
    if (!(await tableExists('events'))) {
      await executeQuery(`
        CREATE TABLE events (
          id INT AUTO_INCREMENT PRIMARY KEY,
          title VARCHAR(255) NOT NULL,
          description TEXT,
          event_date DATETIME NOT NULL,
          event_end_date DATETIME,
          location VARCHAR(255),
          location_details TEXT,
          organizer_id INT NOT NULL,
          organization_id INT,
          category VARCHAR(50) DEFAULT 'evenement',
          price DECIMAL(10,2) DEFAULT 0.00,
          max_attendees INT,
          image_url TEXT,
          status VARCHAR(20) DEFAULT 'scheduled',
          published_at DATETIME,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          FOREIGN KEY (organizer_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE SET NULL,
          INDEX idx_events_organizer (organizer_id),
          INDEX idx_events_organization (organization_id),
          INDEX idx_events_date (event_date),
          INDEX idx_events_status (status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      results.created.push('events');
    } else {
      results.skipped.push('events');
    }

    // Bookmarks tabel
    if (!(await tableExists('bookmarks'))) {
      await executeQuery(`
        CREATE TABLE bookmarks (
          user_id INT NOT NULL,
          news_id INT NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (user_id, news_id),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (news_id) REFERENCES news(id) ON DELETE CASCADE,
          INDEX idx_bookmarks_user (user_id),
          INDEX idx_bookmarks_news (news_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      results.created.push('bookmarks');
    } else {
      results.skipped.push('bookmarks');
    }

    // Follows tabel
    if (!(await tableExists('follows'))) {
      await executeQuery(`
        CREATE TABLE follows (
          user_id INT NOT NULL,
          organization_id INT NOT NULL,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (user_id, organization_id),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
          INDEX idx_follows_user (user_id),
          INDEX idx_follows_organization (organization_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      results.created.push('follows');
    } else {
      results.skipped.push('follows');
    }

    // Push tokens tabel
    if (!(await tableExists('push_tokens'))) {
      await executeQuery(`
        CREATE TABLE push_tokens (
          id INT AUTO_INCREMENT PRIMARY KEY,
          user_id INT,
          token VARCHAR(255) UNIQUE NOT NULL,
          device_type VARCHAR(50),
          device_name VARCHAR(255),
          notification_preferences JSON DEFAULT ('{"news":true,"agenda":true,"organizations":true,"practical":true}'),
          is_active BOOLEAN DEFAULT true,
          last_used_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          INDEX idx_push_tokens_user_id (user_id),
          INDEX idx_push_tokens_token (token),
          INDEX idx_push_tokens_active (is_active)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      results.created.push('push_tokens');
    } else {
      results.skipped.push('push_tokens');
    }

    // Notification history tabel
    if (!(await tableExists('notification_history'))) {
      await executeQuery(`
        CREATE TABLE notification_history (
          id INT AUTO_INCREMENT PRIMARY KEY,
          user_id INT,
          push_token_id INT,
          notification_type VARCHAR(50),
          title VARCHAR(255),
          body TEXT,
          data JSON,
          status VARCHAR(50),
          error_message TEXT,
          sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          delivered_at TIMESTAMP,
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (push_token_id) REFERENCES push_tokens(id) ON DELETE SET NULL,
          INDEX idx_notification_history_user_id (user_id),
          INDEX idx_notification_history_type (notification_type),
          INDEX idx_notification_history_sent_at (sent_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);
      results.created.push('notification_history');
    } else {
      results.skipped.push('notification_history');
    }

    await connection.end();
    console.log('[MySQL Setup] Database setup completed');

    res.json({
      success: true,
      message: 'Database setup completed successfully',
      results: results
    });

  } catch (error) {
    console.error('[MySQL Setup] Error:', error);
    res.status(500).json({
      success: false,
      error: 'Database setup failed',
      message: error.message,
      code: error.code
    });
  }
});

const APP_USAGE_EVENTS = {
  screen: {
    nieuws: 'Nieuws',
    agenda: 'Agenda',
    organisaties: 'Organisaties',
    praktisch: 'Praktisch (afvalkalender)',
    weer: 'Weer',
    profiel: 'Profiel',
    instellingen: 'Instellingen',
    bewaard: 'Bewaarde berichten',
    nieuwsbericht: 'Nieuwsbericht',
    agendapunt: 'Agendapunt',
    organisatie: 'Organisatiepagina',
    peiling: 'Peiling',
    pagina: 'Informatiepagina',
  },
  action: {
    zoeken_nieuws: 'Zoeken in nieuws',
    filter_nieuws: 'Filter op nieuwsonderwerp',
    filter_organisatie: 'Filter op organisatie in nieuws',
    bewaren: 'Bericht bewaren',
    bewaring_weg: 'Bewaren ongedaan',
    delen_nieuws: 'Nieuws delen',
    delen_agenda: 'Agenda delen',
    voorlezen: 'Voorlezen',
    reactie: 'Reactie op nieuws',
    volgen: 'Organisatie volgen',
    ontvolgen: 'Organisatie niet meer volgen',
    stemmen: 'Stemmen op peiling',
    pdf: 'PDF openen',
    agenda_kalender: 'Agendapunt in kalender',
    agenda_route: 'Route naar agendapunt',
    afval_containers: 'Containers openklappen',
    afval_oudpapier: 'Oud papier openklappen',
    praktisch_bellen: 'Bellen vanuit Praktisch',
    praktisch_website: 'Website vanuit Praktisch',
    org_bellen: 'Organisatie bellen',
    org_website: 'Organisatiewebsite',
    org_whatsapp: 'Organisatie WhatsApp',
    inloggen: 'Inloggen',
    account: 'Account aanmaken',
    push_nieuws: 'Push: nieuws',
    push_agenda: 'Push: agenda',
    push_peiling: 'Push: peiling',
    push_praktisch: 'Push: praktisch',
    push_organisatie: 'Push: organisatie',
  },
};

let _appUsageReady = false;
const appUsageRecent = new Map();

function usageEventKind(name) {
  if (Object.prototype.hasOwnProperty.call(APP_USAGE_EVENTS.screen, name)) return 'screen';
  if (Object.prototype.hasOwnProperty.call(APP_USAGE_EVENTS.action, name)) return 'action';
  return null;
}

function usagePlatform(req) {
  const raw = String(req.headers['x-app-platform'] || '').trim().toLowerCase();
  return raw === 'ios' || raw === 'android' ? raw : null;
}

function usageVersion(req) {
  const raw = String(req.headers['x-app-version'] || '').trim().slice(0, 32);
  return /^[\w.+-]{1,32}$/.test(raw) ? raw : null;
}

async function ensureAppUsageTable() {
  if (_appUsageReady) return;
  await executeQuery(`
    CREATE TABLE IF NOT EXISTS app_screen_views (
      id INT AUTO_INCREMENT PRIMARY KEY,
      screen VARCHAR(40) NOT NULL,
      kind VARCHAR(16) NOT NULL DEFAULT 'screen',
      user_id INT NULL,
      install_id VARCHAR(64) NULL,
      platform VARCHAR(16) NULL,
      app_version VARCHAR(32) NULL,
      viewed_on DATE NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_app_usage_day (viewed_on, screen),
      INDEX idx_app_usage_install (install_id, screen, viewed_on)
    )
  `);
  const alters = [
    "ALTER TABLE app_screen_views ADD COLUMN kind VARCHAR(16) NOT NULL DEFAULT 'screen'",
    'ALTER TABLE app_screen_views ADD COLUMN platform VARCHAR(16) NULL',
    'ALTER TABLE app_screen_views ADD COLUMN app_version VARCHAR(32) NULL',
    'ALTER TABLE app_screen_views ADD COLUMN audience VARCHAR(32) NULL',
  ];
  for (const sql of alters) {
    try {
      await executeQuery(sql);
    } catch (error) {
      const msg = String(error.message || '');
      if (!/duplicate column/i.test(msg) && !msg.includes('1060')) {
        console.warn('[app usage]', msg);
      }
    }
  }
  _appUsageReady = true;
}

const USAGE_AUDIENCE_LABELS = {
  resident: 'Inwoner',
  former_resident: 'Oud-inwoner',
  entrepreneur: 'Ondernemer',
  association: 'Vereniging',
  visitor: 'Bezoeker',
  vacation_home: 'Vakantiewoning',
  interested: 'Geïnteresseerde',
  tourist: 'Toerist',
  ingelogd: 'Ingelogd, relatie onbekend',
  anoniem: 'Zonder account',
};

function usagePeriod(period) {
  if (period === 'previous') {
    return {
      key: 'previous',
      label: 'Vorige maand',
      where: `viewed_on >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 1 MONTH), '%Y-%m-01') AND viewed_on < DATE_FORMAT(CURDATE(), '%Y-%m-01')`,
      previousWhere: `viewed_on >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 2 MONTH), '%Y-%m-01') AND viewed_on < DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 1 MONTH), '%Y-%m-01')`,
    };
  }
  if (period === 'quarter') {
    return {
      key: 'quarter',
      label: 'Laatste 3 maanden',
      where: `viewed_on >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 2 MONTH), '%Y-%m-01')`,
      previousWhere: `viewed_on >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 5 MONTH), '%Y-%m-01') AND viewed_on < DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 2 MONTH), '%Y-%m-01')`,
    };
  }
  return {
    key: 'month',
    label: 'Deze maand',
    where: `viewed_on >= DATE_FORMAT(CURDATE(), '%Y-%m-01')`,
    previousWhere: `viewed_on >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 1 MONTH), '%Y-%m-01') AND viewed_on < DATE_FORMAT(CURDATE(), '%Y-%m-01')`,
  };
}

function usageRows(result, catalog, weekly) {
  const byKey = new Map();
  for (const row of result.rows || []) {
    byKey.set(row.screen, {
      views: Number(row.views) || 0,
      devices: Number(row.devices) || 0,
    });
  }
  return Object.entries(catalog).map(([key, label]) => {
    const stat = weekly.get(key) || { sum: 0, weeks: 0 };
    return {
      key,
      label,
      views: byKey.get(key)?.views || 0,
      devices: byKey.get(key)?.devices || 0,
      weekly: stat.weeks ? Math.round(stat.sum / stat.weeks) : 0,
    };
  }).sort((a, b) => b.devices - a.devices || b.views - a.views || a.label.localeCompare(b.label, 'nl'));
}

function usageWeeklyMap(rows, kind) {
  const map = new Map();
  for (const row of rows || []) {
    if (row.kind !== kind) continue;
    const current = map.get(row.screen) || { sum: 0, weeks: 0 };
    current.sum += Number(row.devices) || 0;
    current.weeks += 1;
    map.set(row.screen, current);
  }
  return map;
}

app.post('/api/app/usage', async (req, res) => {
  try {
    const name = String(req.body?.screen || req.body?.name || '').trim();
    const kind = usageEventKind(name);
    if (!kind) return res.status(400).json({ error: 'Onbekend gebruik' });
    const requested = String(req.body?.kind || '').trim();
    if (requested && requested !== kind) return res.status(400).json({ error: 'Onbekend gebruik' });
    const installId = String(req.body?.install_id || '').trim().slice(0, 64);
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(installId)) {
      return res.status(400).json({ error: 'Ongeldig apparaat' });
    }
    const key = `${installId}:${kind}:${name}`;
    const now = Date.now();
    const wait = kind === 'action' ? 8000 : 20000;
    if (now - (appUsageRecent.get(key) || 0) < wait) {
      return res.json({ counted: false });
    }
    appUsageRecent.set(key, now);
    if (appUsageRecent.size > 5000) {
      const cutoff = now - 60000;
      for (const [seenKey, seenAt] of appUsageRecent) {
        if (seenAt < cutoff) appUsageRecent.delete(seenKey);
      }
    }
    await ensureAppUsageTable();
    const userId = readOptionalUserId(req);
    let audience = 'anoniem';
    if (userId) {
      try {
        const relRow = await executeQuery(
          'SELECT relationship_with_holwert FROM users WHERE id = ? LIMIT 1',
          [userId]
        );
        const rel = String(relRow.rows?.[0]?.relationship_with_holwert || '').trim();
        audience = rel || 'ingelogd';
      } catch (_) {
        audience = 'ingelogd';
      }
    }
    await executeQuery(
      `INSERT INTO app_screen_views (screen, kind, user_id, install_id, platform, app_version, audience, viewed_on)
       VALUES (?, ?, NULL, ?, ?, ?, ?, CURDATE())`,
      [name, kind, installId, usagePlatform(req), usageVersion(req), audience]
    );
    res.json({ counted: true });
  } catch (error) {
    console.error('POST /api/app/usage error:', error);
    res.status(500).json({ error: 'Gebruik niet geteld' });
  }
});

app.get('/api/admin/usage', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await ensureAppUsageTable();
    const period = usagePeriod(String(req.query.period || 'month'));
    const where = period.where;
    const [totals, previous, screens, actions, weekly, platforms, versions, hours, weekdays, pushRow, groups] = await Promise.all([
      executeQuery(
        `SELECT COUNT(*) AS views,
                COUNT(DISTINCT install_id) AS devices,
                SUM(audience IS NOT NULL AND audience <> 'anoniem') AS logged_in,
                SUM(audience IS NULL OR audience = 'anoniem') AS anonymous
         FROM app_screen_views WHERE ${where}`
      ),
      executeQuery(`SELECT COUNT(*) AS views FROM app_screen_views WHERE ${period.previousWhere}`),
      executeQuery(
        `SELECT screen, COUNT(*) AS views, COUNT(DISTINCT install_id) AS devices
         FROM app_screen_views WHERE ${where} AND kind = 'screen' GROUP BY screen`
      ),
      executeQuery(
        `SELECT screen, COUNT(*) AS views, COUNT(DISTINCT install_id) AS devices
         FROM app_screen_views WHERE ${where} AND kind = 'action' GROUP BY screen`
      ),
      executeQuery(
        `SELECT screen, kind, COUNT(DISTINCT install_id) AS devices
         FROM app_screen_views WHERE ${where}
         GROUP BY screen, kind, YEARWEEK(viewed_on, 3)`
      ),
      executeQuery(
        `SELECT COALESCE(platform, 'onbekend') AS platform, COUNT(*) AS views, COUNT(DISTINCT install_id) AS devices
         FROM app_screen_views WHERE ${where} GROUP BY platform ORDER BY views DESC`
      ),
      executeQuery(
        `SELECT COALESCE(app_version, 'onbekend') AS version, COUNT(*) AS views, COUNT(DISTINCT install_id) AS devices
         FROM app_screen_views WHERE ${where} GROUP BY app_version ORDER BY views DESC LIMIT 8`
      ),
      executeQuery(
        `SELECT HOUR(created_at) AS hour, COUNT(*) AS views
         FROM app_screen_views WHERE ${where} AND kind = 'screen' GROUP BY HOUR(created_at)`
      ),
      executeQuery(
        `SELECT DAYOFWEEK(created_at) AS weekday, COUNT(*) AS views
         FROM app_screen_views WHERE ${where} AND kind = 'screen' GROUP BY DAYOFWEEK(created_at)`
      ),
      executeQuery(
        `SELECT COUNT(*) AS views, COUNT(DISTINCT install_id) AS devices
         FROM app_screen_views WHERE ${where} AND screen LIKE 'push_%'`
      ),
      executeQuery(
        `SELECT COALESCE(audience, 'anoniem') AS audience, screen, COUNT(*) AS views, COUNT(DISTINCT install_id) AS devices
         FROM app_screen_views WHERE ${where} AND kind = 'screen'
         GROUP BY audience, screen`
      ),
    ]);
    const totalRow = totals.rows?.[0] || {};
    const hourMap = new Map((hours.rows || []).map((row) => [Number(row.hour), Number(row.views) || 0]));
    const weekdayMap = new Map((weekdays.rows || []).map((row) => [Number(row.weekday), Number(row.views) || 0]));
    const weekdayLabels = ['', 'zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];
    const screenRows = usageRows(screens, APP_USAGE_EVENTS.screen, usageWeeklyMap(weekly.rows, 'screen'));
    const actionRows = usageRows(actions, APP_USAGE_EVENTS.action, usageWeeklyMap(weekly.rows, 'action'));
    const byKey = (rows, key) => rows.find((row) => row.key === key)?.views || 0;
    const funnel = (title, steps) => ({
      title,
      steps: steps.map(([source, key, label]) => ({
        label,
        views: byKey(source === 'screen' ? screenRows : actionRows, key),
      })),
    });
    const grouped = new Map();
    for (const row of groups.rows || []) {
      const key = String(row.audience || 'anoniem');
      const list = grouped.get(key) || [];
      list.push({
        label: APP_USAGE_EVENTS.screen[row.screen] || row.screen,
        views: Number(row.views) || 0,
        devices: Number(row.devices) || 0,
      });
      grouped.set(key, list);
    }
    const audienceOrder = ['resident', 'former_resident', 'entrepreneur', 'association', 'visitor', 'vacation_home', 'interested', 'tourist', 'ingelogd', 'anoniem'];
    res.json({
      period: period.key,
      label: period.label,
      total: Number(totalRow.views) || 0,
      devices: Number(totalRow.devices) || 0,
      logged_in: Number(totalRow.logged_in) || 0,
      anonymous: Number(totalRow.anonymous) || 0,
      previous_total: Number(previous.rows?.[0]?.views) || 0,
      screens: screenRows,
      actions: actionRows,
      push: {
        views: Number(pushRow.rows?.[0]?.views) || 0,
        devices: Number(pushRow.rows?.[0]?.devices) || 0,
      },
      funnels: [
        funnel('Nieuws', [['screen', 'nieuws', 'Nieuws geopend'], ['screen', 'nieuwsbericht', 'Bericht bekeken'], ['action', 'bewaren', 'Bewaard'], ['action', 'delen_nieuws', 'Gedeeld']]),
        funnel('Agenda', [['screen', 'agenda', 'Agenda geopend'], ['screen', 'agendapunt', 'Activiteit bekeken'], ['action', 'agenda_kalender', 'In de kalender'], ['action', 'agenda_route', 'Route geopend']]),
        funnel('Peiling', [['screen', 'peiling', 'Peiling geopend'], ['action', 'stemmen', 'Gestemd']]),
        funnel('Praktisch', [['screen', 'praktisch', 'Pagina geopend'], ['action', 'afval_containers', 'Containers bekeken'], ['action', 'afval_oudpapier', 'Oud papier bekeken']]),
      ],
      groups: audienceOrder
        .filter((key) => grouped.has(key))
        .map((key) => ({
          label: USAGE_AUDIENCE_LABELS[key] || key,
          items: grouped.get(key).sort((a, b) => b.devices - a.devices || b.views - a.views).slice(0, 4),
        })),
      platforms: (platforms.rows || []).map((row) => ({
        platform: row.platform === 'ios' ? 'iOS' : row.platform === 'android' ? 'Android' : 'Onbekend',
        views: Number(row.views) || 0,
        devices: Number(row.devices) || 0,
      })),
      versions: (versions.rows || []).map((row) => ({
        version: row.version,
        views: Number(row.views) || 0,
        devices: Number(row.devices) || 0,
      })),
      hours: Array.from({ length: 24 }, (_, hour) => ({ hour, views: hourMap.get(hour) || 0 })),
      weekdays: [2, 3, 4, 5, 6, 7, 1].map((day) => ({
        label: weekdayLabels[day],
        views: weekdayMap.get(day) || 0,
      })),
    });
  } catch (error) {
    console.error('GET /api/admin/usage error:', error);
    res.status(500).json({ error: 'Gebruik laden mislukt', message: error.message });
  }
});

const { registerPollRoutes } = require('./polls');
registerPollRoutes(app, {
  executeQuery,
  executeInsert,
  authenticateToken,
  requireOrgPortal,
  requireAdmin,
  toMysqlDateTime,
  invalidateCache,
  sendNotificationToFollowers,
  pushRichImageUrl,
});

// 404 handler
app.use('*', (req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// ==================== PUSH NOTIFICATION HELPER FUNCTIONS ====================

const PUSH_IMAGE_BASE = 'https://holwert.appenvloed.com';

/** Publieke https-URL voor richContent.image; geen base64. Fallback = org-logo. */
function pushRichImageUrl(primaryUrl, fallbackUrl) {
  const normalize = (url) => {
    if (url == null || url === '') return null;
    const s = String(url).trim();
    if (!s || s.startsWith('data:')) return null;
    if (/^https:\/\/.+/i.test(s)) return s;
    if (s.startsWith('//')) return `https:${s}`;
    if (s.startsWith('/')) return `${PUSH_IMAGE_BASE}${s}`;
    if (/^http:\/\/.+/i.test(s)) {
      try {
        const u = new URL(s);
        u.protocol = 'https:';
        return u.href;
      } catch {
        return null;
      }
    }
    return null;
  };
  return normalize(primaryUrl) || normalize(fallbackUrl) || null;
}

/**
 * Send push notification via Expo Push API
 * @param {Array} pushTokens - Array of Expo push tokens
 * @param {Object} notification - Notification object { title, body, data, imageUrl? }
 * @returns {Promise<Object>} Result with success/failure info
 */
async function sendPushNotification(pushTokens, notification) {
  try {
    // Filter valid Expo push tokens
    const validTokens = pushTokens.filter(token => 
      token && token.startsWith('ExponentPushToken[')
    );
    
    if (validTokens.length === 0) {
      console.log('⚠️ No valid Expo push tokens to send to');
      return { success: false, message: 'No valid tokens' };
    }

    const imageUrl = pushRichImageUrl(notification.imageUrl, null);
    
    // Prepare messages for Expo Push API
    const messages = validTokens.map(token => {
      const msg = {
        to: token,
        sound: 'default',
        title: notification.title,
        body: notification.body,
        data: notification.data || {},
        priority: 'high',
        channelId: 'default',
      };
      if (imageUrl) {
        msg.richContent = { image: imageUrl };
      }
      return msg;
    });
    
    const pushHeaders = {
      Accept: 'application/json',
      'Accept-Encoding': 'gzip, deflate',
      'Content-Type': 'application/json',
    };
    if (EXPO_PUSH_ACCESS_TOKEN) {
      pushHeaders.Authorization = `Bearer ${EXPO_PUSH_ACCESS_TOKEN}`;
    }

    // Send to Expo Push API (https://docs.expo.dev/push-notifications/sending-notifications/)
    const response = await axios.post(
      'https://exp.host/--/api/v2/push/send',
      messages,
      { headers: pushHeaders }
    );
    
    console.log(`✅ Sent ${validTokens.length} push notification(s)`);
    
    // Log results
    let successCount = validTokens.length;
    if (response.data && response.data.data) {
      const rawTickets = response.data.data;
      const tickets = Array.isArray(rawTickets) ? rawTickets : [rawTickets];
      successCount = tickets.filter(t => t.status === 'ok').length;
      const errorCount = tickets.filter(t => t.status === 'error').length;
      
      console.log(`   Success: ${successCount}, Errors: ${errorCount}`);
      
      if (errorCount > 0) {
        const errors = tickets.filter(t => t.status === 'error');
        errors.forEach(err => {
          console.error(`   Error: ${err.message || err.details?.error}`);
        });
      }
    }
    
    return {
      success: successCount > 0,
      sent: successCount,
      response: response.data
    };
  } catch (error) {
    console.error('❌ Push notification error:', error.message);
    if (error.response) {
      console.error('   Response:', error.response.data);
    }
    return {
      success: false,
      error: error.message
    };
  }
}

/**
 * Stuur push naar volgers wanneer een nieuwsartikel (nieuw) gepubliceerd is.
 * Dedup: claimt atomisch followers_notified_at zodat parallelle requests
 * (app-opens / meerdere opslagen) geen dubbele push sturen.
 * @returns {Promise<boolean>} true als er daadwerkelijk een push is gezet
 */
async function notifyFollowersOfNewsArticle(organizationId, newsId, title) {
  if (!organizationId || !newsId || !title) return false;

  try {
    await ensureNewsColumns();
    const claim = await executeQuery(
      'UPDATE news SET followers_notified_at = NOW() WHERE id = ? AND followers_notified_at IS NULL',
      [newsId]
    );
    if (!claim.rowCount) {
      console.log(`[news] push overgeslagen (al genotificeerd) newsId=${newsId}`);
      return false;
    }
  } catch (e) {
    console.warn('[news] push-claim mislukt, stuur toch (legacy):', e.message);
  }

  const [orgResult, newsResult] = await Promise.all([
    executeQuery('SELECT name, logo_url FROM organizations WHERE id = ?', [organizationId]),
    executeQuery('SELECT image_url FROM news WHERE id = ? LIMIT 1', [newsId]),
  ]);
  if (!orgResult.rows.length) {
    try {
      await executeQuery(
        'UPDATE news SET followers_notified_at = NULL WHERE id = ?',
        [newsId]
      );
    } catch {
      /* ignore */
    }
    return false;
  }
  const orgName = orgResult.rows[0].name;
  const imageUrl = pushRichImageUrl(
    newsResult.rows?.[0]?.image_url,
    orgResult.rows[0].logo_url
  );
  const payload = {
    title: `📣 ${orgName}`,
    body: title,
    data: {
      type: 'news',
      newsId: Number(newsId),
      organizationId: Number(organizationId),
    },
  };
  if (imageUrl) payload.imageUrl = imageUrl;
  try {
    await sendNotificationToFollowers(organizationId, payload, 'news');
  } catch (e) {
    try {
      await executeQuery(
        'UPDATE news SET followers_notified_at = NULL WHERE id = ?',
        [newsId]
      );
    } catch {
      /* ignore */
    }
    throw e;
  }
  console.log(`📢 Queued push notification for news article ${newsId}`);
  return true;
}

/**
 * Stuur push naar volgers wanneer een evenement (nieuw) gepubliceerd is.
 */
async function notifyFollowersOfEvent(organizationId, eventId, title, eventDateRaw) {
  if (!organizationId || !eventId || !title) return;
  const [orgResult, eventResult] = await Promise.all([
    executeQuery('SELECT name, logo_url FROM organizations WHERE id = ?', [organizationId]),
    executeQuery('SELECT image_url, event_date FROM events WHERE id = ? LIMIT 1', [eventId]),
  ]);
  if (!orgResult.rows.length) return;
  const orgName = orgResult.rows[0].name;
  const dateSource = eventDateRaw ?? eventResult.rows?.[0]?.event_date;
  const eventDate = dateSource
    ? new Date(dateSource).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long' })
    : '';
  const imageUrl = pushRichImageUrl(
    eventResult.rows?.[0]?.image_url,
    orgResult.rows[0].logo_url
  );
  const payload = {
    title: `📅 ${orgName}`,
    body: eventDate ? `${title} · ${eventDate}` : title,
    data: {
      type: 'event',
      eventId: Number(eventId),
      organizationId: Number(organizationId),
    },
  };
  if (imageUrl) payload.imageUrl = imageUrl;
  await sendNotificationToFollowers(organizationId, payload, 'agenda');
  console.log(`📢 Queued push notification for event ${eventId}`);
}

/**
 * Send notification to specific users
 * @param {Array} userIds - Array of user IDs
 * @param {Object} notification - Notification object
 * @param {String} notificationType - Type of notification (news, agenda, etc)
 */
async function sendNotificationToUsers(userIds, notification, notificationType) {
  try {
    if (!userIds || userIds.length === 0) {
      console.log('⚠️ No users to send notification to');
      return;
    }
    
    // Get active push tokens for these users with matching notification preferences
    // MySQL: Use IN clause instead of ANY, and JSON_EXTRACT for JSON fields
    const placeholders = userIds.map(() => '?').join(',');
    const result = await executeQuery(
      `SELECT pt.id, pt.user_id, pt.token, pt.notification_preferences
       FROM push_tokens pt
       WHERE pt.user_id IN (${placeholders})
       AND pt.is_active = true
       AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(pt.notification_preferences, CONCAT('$.', ?))), 'true') = 'true'
       ORDER BY pt.last_used_at DESC, pt.updated_at DESC, pt.id DESC`,
      [...userIds, notificationType]
    );
    
    const uniqueRows = pickLatestPushTokenPerUser(result.rows || []);
    if (uniqueRows.length === 0) {
      console.log(`⚠️ No active tokens found for users with ${notificationType} notifications enabled`);
      return;
    }
    
    console.log(`📤 Sending ${notificationType} notification to ${uniqueRows.length} device(s)`);
    
    const tokens = uniqueRows.map(row => row.token);
    const sendResult = await sendPushNotification(tokens, notification);
    
    // Log to notification history
    if (sendResult.success) {
      for (const row of uniqueRows) {
        await executeQuery(
          `INSERT INTO notification_history 
           (user_id, push_token_id, notification_type, title, body, data, status)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            row.user_id,
            row.id,
            notificationType,
            notification.title,
            notification.body,
            JSON.stringify(notification.data || {}),
            'sent'
          ]
        );
      }
    }
    
    return sendResult;
  } catch (error) {
    console.error('❌ Error sending notification to users:', error.message);
    return { success: false, error: error.message };
  }
}

/**
 * Send notification to followers of an organization
 * @param {Number} organizationId - Organization ID
 * @param {Object} notification - Notification object
 * @param {String} notificationType - Type of notification
 */
async function sendNotificationToFollowers(organizationId, notification, notificationType) {
  try {
    await ensureFollowsTable();
    const followersResult = await executeQuery(
      'SELECT user_id FROM follows WHERE organization_id = ?',
      [organizationId]
    );
    
    if (followersResult.rows.length === 0) {
      console.log(`⚠️ No followers found for organization ${organizationId}`);
      return;
    }
    
    let userIds = followersResult.rows.map(row => row.user_id);
    try {
      const mutedSet = await getMutedUserIdsForOrganization(organizationId, userIds);
      if (mutedSet.size) {
        userIds = userIds.filter((id) => !mutedSet.has(id));
        console.log(`📢 Excluding ${mutedSet.size} user(s) who muted org ${organizationId}`);
      }
    } catch (muteErr) {
      console.warn('Push followers: kon mutes niet ophalen – stuur naar alle volgers:', muteErr.message);
    }
    if (userIds.length === 0) {
      console.log(`⚠️ No users to notify after applying mutes for organization ${organizationId}`);
      return;
    }
    console.log(`📢 Notifying ${userIds.length} follower(s) of organization ${organizationId}`);
    return await sendNotificationToUsers(userIds, notification, notificationType);
  } catch (error) {
    console.error('❌ Error sending notification to followers:', error.message);
    return { success: false, error: error.message };
  }
}

// Ensure profile_image_url column exists in users table
async function ensurePrivacyStatementColumn() {
  try {
    const result = await executeQuery(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'organizations' AND COLUMN_NAME = 'privacy_statement'"
    );
    if (result.rows && result.rows.length > 0) return;
    await executeQuery('ALTER TABLE organizations ADD COLUMN privacy_statement TEXT NULL');
    console.log('privacy_statement kolom toegevoegd aan organizations');
  } catch (e) {
    if (e.code === 'ER_DUP_FIELDNAME' || (e.message && e.message.includes('Duplicate'))) return;
    console.error('ensurePrivacyStatementColumn error:', e.message);
  }
}

async function ensurePracticalInfoTable() {
  try {
    await executeQuery(`CREATE TABLE IF NOT EXISTS practical_info (
      id INT AUTO_INCREMENT PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      subtitle VARCHAR(255),
      icon VARCHAR(500) DEFAULT 'information-circle-outline',
      content TEXT,
      type ENUM('info','schedule','link','phone') DEFAULT 'info',
      url VARCHAR(500),
      sort_order INT DEFAULT 0,
      is_active BOOLEAN DEFAULT true,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
    // Vergroot de icon-kolom als die nog VARCHAR(50) is (legacy).
    await executeQuery(
      `ALTER TABLE practical_info MODIFY COLUMN icon VARCHAR(500) DEFAULT 'information-circle-outline'`
    );
  } catch (e) {
    console.error('ensurePracticalInfoTable error:', e.message);
  }
}

async function ensureAfvalkalenderTable() {
  try {
    await executeQuery(`CREATE TABLE IF NOT EXISTS afvalkalender_config (
      id INT PRIMARY KEY DEFAULT 1,
      config_json JSON NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
  } catch (e) {
    console.error('ensureAfvalkalenderTable error:', e.message);
  }
}

async function ensureOrganizationProfileBlocksTable() {
  try {
    await executeQuery(`CREATE TABLE IF NOT EXISTS organization_profile_blocks (
      id INT AUTO_INCREMENT PRIMARY KEY,
      organization_id INT NOT NULL,
      block_type VARCHAR(50) NOT NULL,
      title VARCHAR(255) NOT NULL,
      data_json LONGTEXT NOT NULL,
      sort_order INT DEFAULT 0,
      is_visible TINYINT(1) DEFAULT 1,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_org_profile_blocks (organization_id, is_visible, sort_order)
    )`);
  } catch (e) {
    console.error('ensureOrganizationProfileBlocksTable error:', e.message);
  }
}

async function ensureContentPagesTable() {
  try {
    await executeQuery(`CREATE TABLE IF NOT EXISTS content_pages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      slug VARCHAR(100) NOT NULL UNIQUE,
      title VARCHAR(255) NOT NULL,
      content LONGTEXT,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
    // Seed default pages if they don't exist
    const existing = await executeQuery('SELECT slug FROM content_pages');
    const slugs = (existing.rows || []).map(r => r.slug);
    if (!slugs.includes('privacy')) {
      await executeInsert(
        "INSERT INTO content_pages (slug, title, content) VALUES (?, ?, ?)",
        ['privacy', 'Privacybeleid', '<h2>Privacybeleid Dorpsbelang Holwert</h2><p>Dit privacybeleid wordt binnenkort aangevuld.</p>']
      );
    }
    if (!slugs.includes('terms')) {
      await executeInsert(
        "INSERT INTO content_pages (slug, title, content) VALUES (?, ?, ?)",
        ['terms', 'Gebruiksvoorwaarden', '<h2>Gebruiksvoorwaarden Dorpsapp Holwert</h2><p>Deze voorwaarden worden binnenkort aangevuld.</p>']
      );
    }
  } catch (e) {
    console.error('ensureContentPagesTable error:', e.message);
  }
}

async function ensureProfileImageUrlColumn() {
  try {
    const result = await executeQuery(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'profile_image_url'"
    );
    if (result.rows && result.rows.length > 0) {
      return;
    }
    await executeQuery('ALTER TABLE users ADD COLUMN profile_image_url TEXT NULL AFTER last_name');
    console.log('✅ profile_image_url kolom toegevoegd aan users');
  } catch (e) {
    if (e.code === 'ER_DUP_FIELDNAME' || (e.message && e.message.includes('Duplicate'))) return;
    console.error('ensureProfileImageUrlColumn error:', e.message);
  }
}

async function ensureProfileNumberColumn() {
  try {
    const result = await executeQuery(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'profile_number'"
    );
    if (result.rows && result.rows.length > 0) {
      return;
    }
    await executeQuery('ALTER TABLE users ADD COLUMN profile_number VARCHAR(10) NULL AFTER profile_image_url');
    await executeQuery("UPDATE users SET profile_number = LPAD(id, 4, '0') WHERE profile_number IS NULL");
    console.log('✅ profile_number kolom toegevoegd en backfill voltooid');
  } catch (e) {
    if (e.code === 'ER_DUP_FIELDNAME' || (e.message && e.message.includes('Duplicate'))) return;
    console.error('ensureProfileNumberColumn error:', e.message);
  }
}

async function ensureHolwertRelationshipColumn() {
  try {
    const result = await executeQuery(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'relationship_with_holwert'"
    );
    if (result.rows && result.rows.length > 0) {
      return;
    }
    await executeQuery("ALTER TABLE users ADD COLUMN relationship_with_holwert VARCHAR(50) NULL");
    console.log('✅ relationship_with_holwert kolom toegevoegd aan users');
  } catch (e) {
    if (e.code === 'ER_DUP_FIELDNAME' || (e.message && e.message.includes('Duplicate'))) return;
    console.error('ensureHolwertRelationshipColumn error:', e.message);
  }
}

async function ensureUsersPhoneColumn() {
  try {
    await executeQuery('SELECT phone FROM users LIMIT 1');
    return;
  } catch (probeErr) {
    const msg = String(probeErr.message || probeErr.sqlMessage || '').toLowerCase();
    if (!msg.includes('unknown column') || !msg.includes('phone')) {
      console.warn('ensureUsersPhoneColumn probe:', probeErr.message || probeErr);
      return;
    }
  }
  try {
    await executeQuery('ALTER TABLE users ADD COLUMN phone VARCHAR(20) NULL');
    console.log('✅ phone kolom toegevoegd aan users');
  } catch (e) {
    if (e.code === 'ER_DUP_FIELDNAME' || String(e.message || '').includes('Duplicate')) return;
    console.error('ensureUsersPhoneColumn alter:', e.message);
  }
}

async function ensureUsersOrganizationIdColumn() {
  try {
    await executeQuery('SELECT organization_id FROM users LIMIT 1');
    return;
  } catch (probeErr) {
    const msg = String(probeErr.message || '').toLowerCase();
    if (!msg.includes('unknown column') || !msg.includes('organization_id')) {
      console.warn('ensureUsersOrganizationIdColumn probe:', probeErr.message);
      return;
    }
  }
  try {
    await executeQuery('ALTER TABLE users ADD COLUMN organization_id INT NULL');
    console.log('✅ organization_id kolom toegevoegd aan users');
  } catch (e) {
    if (e.code === 'ER_DUP_FIELDNAME' || String(e.message || '').includes('Duplicate')) return;
    console.error('ensureUsersOrganizationIdColumn alter:', e.message);
  }
}

// Initialize push notifications tables
async function initializePushNotificationsTables() {
  try {
    console.log('📦 Initializing push notifications tables...');
    
    // Create push_tokens table (MySQL syntax)
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS push_tokens (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT,
        token VARCHAR(255) UNIQUE NOT NULL,
        device_type VARCHAR(50),
        device_name VARCHAR(255),
        notification_preferences JSON DEFAULT ('{
          "news": true,
          "agenda": true,
          "organizations": true,
          "practical": true
        }'),
        is_active BOOLEAN DEFAULT true,
        last_used_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_push_tokens_user_id (user_id),
        INDEX idx_push_tokens_token (token),
        INDEX idx_push_tokens_active (is_active)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    
    // Create notification_history table (MySQL syntax)
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS notification_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT,
        push_token_id INT,
        notification_type VARCHAR(50),
        title VARCHAR(255),
        body TEXT,
        data JSON,
        status VARCHAR(50),
        error_message TEXT,
        sent_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        delivered_at TIMESTAMP NULL,
        INDEX idx_notification_history_user_id (user_id),
        INDEX idx_notification_history_type (notification_type),
        INDEX idx_notification_history_sent_at (sent_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS push_notification_mutes (
        user_id INT NOT NULL,
        organization_id INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (user_id, organization_id),
        INDEX idx_mutes_org (organization_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    
    console.log('✅ Push notifications tables initialized');
  } catch (error) {
    console.error('❌ Error initializing push notifications tables:', error.message);
  }
}

async function ensureOrgPasswordResetsOrganizationIdColumn() {
  try {
    await executeQuery('SELECT organization_id FROM org_password_resets LIMIT 1');
    return;
  } catch (probeErr) {
    const msg = String(probeErr?.message || probeErr?.sqlMessage || '').toLowerCase();
    if (!msg.includes('unknown column') || !msg.includes('organization_id')) {
      if (!isMysqlMissingTableError(probeErr)) {
        console.warn('ensureOrgPasswordResetsOrganizationIdColumn probe:', probeErr.message);
      }
      return;
    }
  }
  try {
    await executeQuery(
      'ALTER TABLE org_password_resets ADD COLUMN organization_id INT NULL AFTER user_id',
    );
    console.log('✅ org_password_resets.organization_id toegevoegd');
  } catch (e) {
    if (e.code === 'ER_DUP_FIELDNAME' || String(e.message || '').includes('Duplicate')) return;
    console.warn('ensureOrgPasswordResetsOrganizationIdColumn alter:', e.message);
    return;
  }
  try {
    await executeQuery(
      `UPDATE org_password_resets r
       INNER JOIN users u ON u.id = r.user_id
       SET r.organization_id = u.organization_id
       WHERE r.organization_id IS NULL
         AND u.organization_id IS NOT NULL`,
    );
  } catch (backfillErr) {
    console.warn('ensureOrgPasswordResetsOrganizationIdColumn backfill:', backfillErr.message);
  }
  try {
    await executeQuery(
      'ALTER TABLE org_password_resets ADD KEY idx_org_password_resets_org (organization_id)',
    );
  } catch (idxErr) {
    const msg = String(idxErr.message || '');
    if (!msg.includes('Duplicate') && !/1061|already exists/i.test(msg)) {
      console.warn('ensureOrgPasswordResetsOrganizationIdColumn index:', idxErr.message);
    }
  }
}

async function ensureOrgPasswordResetsTable() {
  try {
    await executeQuery('SELECT 1 FROM org_password_resets LIMIT 1');
    await ensureOrgPasswordResetsOrganizationIdColumn();
    return;
  } catch (probeErr) {
    if (!isMysqlMissingTableError(probeErr)) {
      console.warn('ensureOrgPasswordResetsTable probe:', probeErr.message);
      return;
    }
  }
  try {
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS org_password_resets (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        organization_id INT NULL,
        token_hash CHAR(64) NOT NULL,
        expires_at DATETIME NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_org_password_resets_user (user_id),
        KEY idx_org_password_resets_token (token_hash),
        KEY idx_org_password_resets_org (organization_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('✅ org_password_resets tabel aangemaakt');
  } catch (e) {
    console.error('ensureOrgPasswordResetsTable create:', e.message);
    throw e;
  }
  await ensureOrgPasswordResetsOrganizationIdColumn();
}

async function ensureOrgEmailChangesTable() {
  try {
    await executeQuery('SELECT 1 FROM org_email_changes LIMIT 1');
    return;
  } catch (probeErr) {
    if (!isMysqlMissingTableError(probeErr)) {
      console.warn('ensureOrgEmailChangesTable probe:', probeErr.message);
      return;
    }
  }
  try {
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS org_email_changes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        organization_id INT NULL,
        old_email VARCHAR(255) NOT NULL,
        new_email VARCHAR(255) NOT NULL,
        token_hash CHAR(64) NOT NULL,
        expires_at DATETIME NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_org_email_changes_user (user_id),
        UNIQUE KEY uq_org_email_changes_token (token_hash),
        KEY idx_org_email_changes_new (new_email)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('✅ org_email_changes tabel aangemaakt');
  } catch (e) {
    console.error('ensureOrgEmailChangesTable create:', e.message);
    throw e;
  }
}

async function ensureAppPasswordResetsTable() {
  try {
    await executeQuery('SELECT 1 FROM app_password_resets LIMIT 1');
    return;
  } catch (probeErr) {
    if (!isMysqlMissingTableError(probeErr)) {
      console.warn('ensureAppPasswordResetsTable probe:', probeErr.message);
      return;
    }
  }
  try {
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS app_password_resets (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        token_hash CHAR(64) NOT NULL,
        expires_at DATETIME NOT NULL,
        created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_app_password_resets_user (user_id),
        KEY idx_app_password_resets_token (token_hash)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('✅ app_password_resets tabel aangemaakt');
  } catch (e) {
    console.error('ensureAppPasswordResetsTable create:', e.message);
    throw e;
  }
}




// Lokale dev: listen
if (process.env.NODE_ENV !== 'production' || !process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`Environment: ${process.env.NODE_ENV || 'development'}`);
  });
}

module.exports = app;
