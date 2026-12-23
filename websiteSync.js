/**
 * Publieke sync voor holwert.frl.
 * Bestaande datumvelden blijven ongewijzigd voor de app.
 * ISO-velden staan ernaast, in Europe/Amsterdam.
 */

const crypto = require('crypto');
const axios = require('axios');

const WEBSITE_NEWS_BASE = 'https://holwert.appenvloed.com/nieuws/';
const DEFAULT_WEBHOOK_URL = 'https://holwert.frl/wp-json/dorpsapp/v1/webhook';

function slugify(value, id) {
  const base = String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return `${base || 'item'}-${id}`;
}

function amsterdamOffset(date) {
  const name = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Amsterdam',
    timeZoneName: 'shortOffset',
  }).formatToParts(date).find((part) => part.type === 'timeZoneName')?.value || 'GMT+1';
  const match = name.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/);
  if (!match) return '+01:00';
  return `${match[1]}${String(match[2]).padStart(2, '0')}:${match[3] || '00'}`;
}

/** MySQL-datetime zonder zone is Amsterdamse kloktijd. */
function toAmsterdamIso(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const local = new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Europe/Amsterdam',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(value).replace(' ', 'T');
    return `${local}${amsterdamOffset(value)}`;
  }
  const raw = String(value).trim();
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2})(?::(\d{2}))?)?/);
  if (!match) {
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? null : toAmsterdamIso(parsed);
  }
  const time = `${match[2] || '00:00'}:${match[3] || '00'}`;
  const guess = new Date(`${match[1]}T${time}Z`);
  return `${match[1]}T${time}${amsterdamOffset(guess)}`;
}

function parseUpdatedSince(value) {
  if (value == null || String(value).trim() === '') return null;
  const parsed = new Date(String(value).trim());
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed;
}

function mysqlUtc(date) {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

/** Zet een ISO-tijdstip om naar de Amsterdamse kloktijd die MySQL in updated_at bewaart. */
function mysqlAmsterdam(date) {
  return new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Europe/Amsterdam',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

function splitAddress(address) {
  const raw = String(address || '').trim();
  if (!raw) return { street: null, postcode: null, city: null };
  const match = raw.match(/^(.*?)[,\n]\s*(\d{4}\s?[A-Za-z]{2})\s+(.+)$/)
    || raw.match(/^(.*?)\s+(\d{4}\s?[A-Za-z]{2})\s+(.+)$/);
  if (!match) return { street: raw, postcode: null, city: null };
  return {
    street: match[1].trim() || null,
    postcode: match[2].replace(/\s+/g, ' ').toUpperCase(),
    city: match[3].trim() || null,
  };
}

function parseIdList(value) {
  if (value == null || String(value).trim() === '') return [];
  return String(value)
    .split(',')
    .map((part) => parseInt(part.trim(), 10))
    .filter((id) => Number.isFinite(id) && id > 0);
}

function parseBoolFlag(value) {
  if (value == null || value === '') return null;
  const key = String(value).trim().toLowerCase();
  if (['1', 'true', 'ja', 'yes'].includes(key)) return true;
  if (['0', 'false', 'nee', 'no'].includes(key)) return false;
  return null;
}

function organizationType(category) {
  const key = String(category || '').toLowerCase().trim();
  if (key === 'vereniging') return 'vereniging';
  if (key === 'stichting') return 'stichting';
  if (key === 'kerk') return 'kerk';
  if (['gemeente', 'zorg', 'onderwijs', 'dorpsbelang', 'welzijn'].includes(key)) return 'voorziening';
  return 'overig';
}

function withNewsWebsiteFields(item) {
  if (!item || typeof item !== 'object') return item;
  const id = item.id;
  return {
    ...item,
    slug: slugify(item.title, id),
    url: `${WEBSITE_NEWS_BASE}${id}`,
    status: 'published',
    show_on_website: item.show_on_website === false || item.show_on_website === 0 ? false : true,
    published_at_iso: toAmsterdamIso(item.published_at),
    created_at_iso: toAmsterdamIso(item.created_at),
    updated_at_iso: toAmsterdamIso(item.updated_at),
  };
}

function withEventWebsiteFields(item) {
  if (!item || typeof item !== 'object') return item;
  const cancelled = String(item.status || '').toLowerCase() === 'cancelled' || String(item.status || '').toLowerCase() === 'geannuleerd';
  return {
    ...item,
    slug: slugify(item.title, item.id),
    url: `https://holwert.appenvloed.com/app-link/?t=event&id=${item.id}`,
    status: cancelled ? 'cancelled' : (item.status || 'published'),
    event_date_iso: toAmsterdamIso(item.event_date),
    event_end_date_iso: toAmsterdamIso(item.event_end_date),
    updated_at_iso: toAmsterdamIso(item.updated_at),
  };
}

function withOrganizationWebsiteFields(item) {
  if (!item || typeof item !== 'object') return item;
  const parts = splitAddress(item.address);
  return {
    ...item,
    slug: slugify(item.name, item.id),
    type: organizationType(item.category),
    status: 'published',
    show_on_website: item.show_on_website === false || item.show_on_website === 0 ? false : true,
    is_ondernemer: item.is_ondernemer === true || item.is_ondernemer === 1 || item.is_ondernemer === '1',
    street: parts.street,
    postcode: parts.postcode,
    city: parts.city,
    latitude: item.latitude ?? null,
    longitude: item.longitude ?? null,
    created_at_iso: toAmsterdamIso(item.created_at),
    updated_at_iso: toAmsterdamIso(item.updated_at),
  };
}

function createWebsiteSync({ executeQuery }) {
  let ready = false;

  async function ensureTables() {
    if (ready) return;
    await executeQuery(`CREATE TABLE IF NOT EXISTS public_content_deletions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      content_type VARCHAR(32) NOT NULL,
      content_id INT NOT NULL,
      deleted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_public_deletions_since (deleted_at),
      INDEX idx_public_deletions_item (content_type, content_id)
    )`);
    for (const sql of [
      'ALTER TABLE news ADD COLUMN show_on_website TINYINT(1) NOT NULL DEFAULT 1',
      'ALTER TABLE organizations ADD COLUMN show_on_website TINYINT(1) NOT NULL DEFAULT 1',
    ]) {
      try {
        await executeQuery(sql);
      } catch (e) {
        if (!String(e.message).includes('Duplicate column') && !String(e.message).includes('1060')) {
          console.warn('[websiteSync]', e.message);
        }
      }
    }
    ready = true;
  }

  async function recordDeletion(contentType, contentId) {
    const id = parseInt(contentId, 10);
    if (!contentType || !Number.isFinite(id) || id <= 0) return;
    try {
      await ensureTables();
      await executeQuery(
        'INSERT INTO public_content_deletions (content_type, content_id, deleted_at) VALUES (?, ?, NOW())',
        [contentType, id]
      );
    } catch (e) {
      console.warn('[websiteSync] deletion log:', e.message);
    }
    notifyWebsite({ type: contentType, id, action: 'deleted' });
  }

  function notifyWebsite(payload) {
    const secret = process.env.WORDPRESS_WEBHOOK_SECRET || '';
    const url = process.env.WORDPRESS_WEBHOOK_URL || DEFAULT_WEBHOOK_URL;
    if (!secret) return;
    const body = JSON.stringify({
      type: payload.type,
      id: payload.id,
      action: payload.action,
      updated_at: new Date().toISOString(),
      organization_id: payload.organization_id || undefined,
    });
    const signature = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
    setImmediate(() => {
      postWithRetry(url, body, signature, 0);
    });
  }

  async function postWithRetry(url, body, signature, attempt) {
    try {
      const response = await axios.post(url, body, {
        headers: {
          'Content-Type': 'application/json',
          'X-Dorpsapp-Signature': signature,
        },
        timeout: 8000,
        transformRequest: [(data) => data],
        validateStatus: () => true,
      });
      if (response.status >= 200 && response.status < 300) return;
      throw new Error(`webhook ${response.status}`);
    } catch (e) {
      const delays = [1000, 5000, 30000];
      if (attempt >= delays.length) {
        console.warn('[websiteSync] webhook failed:', e.message);
        return;
      }
      setTimeout(() => postWithRetry(url, body, signature, attempt + 1), delays[attempt]);
    }
  }

  async function listDeletions(since) {
    await ensureTables();
    const params = [];
    let sql = 'SELECT content_type AS type, content_id AS id, deleted_at FROM public_content_deletions';
    if (since) {
      sql += ' WHERE deleted_at >= ?';
      params.push(mysqlAmsterdam(since));
    }
    sql += ' ORDER BY deleted_at ASC, id ASC LIMIT 500';
    const result = await executeQuery(sql, params);
    return (result.rows || []).map((row) => ({
      type: row.type,
      id: row.id,
      status: 'deleted',
      deleted_at: toAmsterdamIso(row.deleted_at),
    }));
  }

  return {
    ensureTables,
    recordDeletion,
    notifyWebsite,
    listDeletions,
  };
}

module.exports = {
  slugify,
  toAmsterdamIso,
  parseUpdatedSince,
  mysqlUtc,
  mysqlAmsterdam,
  parseIdList,
  parseBoolFlag,
  organizationType,
  withNewsWebsiteFields,
  withEventWebsiteFields,
  withOrganizationWebsiteFields,
  createWebsiteSync,
};
