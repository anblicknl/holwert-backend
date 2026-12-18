/**
 * Organisatie-profielblokken: gedeelde types, validatie en openingstijden-status.
 */

const ORG_PROFILE_BLOCK_TYPES = [
  'opening_hours',
  'service_schedule',
  'match_schedule',
  'membership',
  'facilities',
  'team',
  'links',
  'notice',
  'download',
];

const BLOCK_TYPE_LABELS = {
  opening_hours: 'Openingstijden',
  service_schedule: 'Diensten / vieringen',
  match_schedule: 'Speelschema',
  membership: 'Lidmaatschap',
  facilities: 'Voorzieningen',
  team: 'Team / bestuur',
  links: 'Handige links',
  notice: 'Mededeling',
  download: 'Download',
};

/**
 * Uitbreidbare presets voor blok-headericonen in de app.
 * `block_types` beperkt waar de keuze getoond wordt; later meer sporten toevoegen.
 */
const HEADER_ICON_PRESETS = [
  {
    id: 'football',
    label: 'Voetbal',
    fa: 'fa-futbol',
    block_types: ['match_schedule'],
  },
  {
    id: 'volleyball',
    label: 'Volleybal',
    fa: 'fa-volleyball',
    block_types: ['match_schedule'],
  },
];

function headerIconPresetsForType(blockType) {
  const type = String(blockType || '').trim();
  return HEADER_ICON_PRESETS.filter(
    (p) => !Array.isArray(p.block_types) || p.block_types.includes(type)
  );
}

function normalizeHeaderIcon(value, blockType = 'match_schedule') {
  const allowed = headerIconPresetsForType(blockType);
  const id = String(value || '').trim();
  if (allowed.some((p) => p.id === id)) return id;
  return allowed[0]?.id || 'football';
}

const WEEKDAY_LABELS = ['Zondag', 'Maandag', 'Dinsdag', 'Woensdag', 'Donderdag', 'Vrijdag', 'Zaterdag'];
/** Weergavevolgorde: maandag t/m zondag (day-index 0 = zondag blijft in data). */
const WEEKDAY_ORDER_MONDAY_FIRST = [1, 2, 3, 4, 5, 6, 0];

const CATEGORY_BLOCK_SUGGESTIONS = {
  horeca: ['opening_hours', 'notice', 'links', 'download', 'facilities'],
  ondernemer: ['opening_hours', 'notice', 'links', 'download', 'facilities'],
  sport: ['match_schedule', 'membership', 'facilities', 'team', 'links', 'download'],
  kerk: ['service_schedule', 'notice', 'links', 'download'],
  muziek: ['service_schedule', 'membership', 'links', 'download', 'notice'],
  vereniging: ['service_schedule', 'membership', 'team', 'links', 'download', 'notice'],
  stichting: ['facilities', 'team', 'links', 'download', 'notice'],
  default: ['notice', 'links', 'download', 'facilities'],
};

function isAllowedBlockType(type) {
  return ORG_PROFILE_BLOCK_TYPES.includes(String(type || '').trim());
}

function defaultTitleForType(type) {
  return BLOCK_TYPE_LABELS[type] || 'Profielblok';
}

function defaultDataForType(type) {
  switch (type) {
    case 'opening_hours':
      return {
        note: '',
        always_open: false,
        days: WEEKDAY_ORDER_MONDAY_FIRST.map((day) => ({
          day,
          closed: day === 0,
          open: '09:00',
          close: '17:00',
        })),
        exceptions: [],
      };
    case 'service_schedule':
      return { items: [{ weekday: 0, time: '10:00', title: '', location: '', note: '' }] };
    case 'match_schedule':
      return {
        header_icon: 'football',
        items: [{ date: '', time: '', opponent: '', location: '', is_home: true, competition: '' }],
      };
    case 'membership':
      return { intro: '', fee: '', contact: '', signup_url: '', items: [] };
    case 'facilities':
      return { items: [{ label: '', text: '' }] };
    case 'team':
      return { items: [{ name: '', role: '', note: '' }] };
    case 'links':
      return { items: [{ label: '', url: '', icon: 'link' }] };
    case 'notice':
      return { text: '', until: '' };
    case 'download':
      return { pdf_url: '' };
    default:
      return {};
  }
}

function isPdfUrl(value) {
  const url = String(value || '').trim();
  if (!url || url.length > 500) return false;
  if (/[\s<>]/.test(url)) return false;
  return /\.pdf(?:$|[?#])/i.test(url);
}

function parseJsonData(raw) {
  if (raw == null) return {};
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(String(raw));
  } catch {
    return {};
  }
}

function timeToMinutes(value) {
  if (!value || typeof value !== 'string') return null;
  const m = value.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function getAmsterdamNowParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Amsterdam',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, p.value])
  );
  const weekdayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hour = parseInt(parts.hour, 10);
  const minute = parseInt(parts.minute, 10);
  return {
    weekday: weekdayMap[parts.weekday] ?? 0,
    minutes: hour * 60 + minute,
    dateKey: `${parts.year}-${parts.month}-${parts.day}`,
  };
}

function computeOpeningHoursStatus(data) {
  const parsed = parseJsonData(data);
  if (parsed.always_open) {
    return {
      is_open: true,
      label: 'Altijd open',
      detail: '24 uur per dag',
      closes_at: null,
      opens_at: null,
    };
  }
  const now = getAmsterdamNowParts();
  const exceptions = Array.isArray(parsed.exceptions) ? parsed.exceptions : [];
  const todayException = exceptions.find((ex) => ex && ex.date === now.dateKey);
  if (todayException) {
    if (todayException.closed) {
      return {
        is_open: false,
        label: 'Vandaag gesloten',
        detail: todayException.label || null,
        closes_at: null,
        opens_at: null,
      };
    }
    const openM = timeToMinutes(todayException.open);
    const closeM = timeToMinutes(todayException.close);
    if (openM != null && closeM != null) {
      const isOpen = now.minutes >= openM && now.minutes < closeM;
      return {
        is_open: isOpen,
        label: isOpen ? 'Nu open' : 'Gesloten',
        detail: todayException.label || null,
        closes_at: isOpen ? todayException.close : null,
        opens_at: !isOpen && now.minutes < openM ? todayException.open : null,
      };
    }
  }

  const days = Array.isArray(parsed.days) ? parsed.days : [];
  const today = days.find((d) => d && Number(d.day) === now.weekday);
  if (!today || today.closed) {
    return { is_open: false, label: 'Gesloten', detail: null, closes_at: null, opens_at: null };
  }
  const openM = timeToMinutes(today.open);
  const closeM = timeToMinutes(today.close);
  if (openM == null || closeM == null) {
    return { is_open: false, label: 'Gesloten', detail: null, closes_at: null, opens_at: null };
  }
  const breakStart = timeToMinutes(today.break_start);
  const breakEnd = timeToMinutes(today.break_end);
  let isOpen = now.minutes >= openM && now.minutes < closeM;
  if (isOpen && breakStart != null && breakEnd != null && now.minutes >= breakStart && now.minutes < breakEnd) {
    isOpen = false;
  }
  return {
    is_open: isOpen,
    label: isOpen ? 'Nu open' : 'Gesloten',
    detail: null,
    closes_at: isOpen ? today.close : null,
    opens_at: !isOpen && now.minutes < openM ? today.open : null,
  };
}

function formatMembershipFee(value) {
  const s = String(value || '').trim();
  if (!s) return '';
  if (s.includes('€')) return s;
  if (/^(gratis|free)\b/i.test(s)) return s;
  if (/^\d/.test(s)) return `€ ${s}`;
  return s;
}

function normalizeBlockData(type, data) {
  const base = defaultDataForType(type);
  const raw = parseJsonData(data);
  switch (type) {
    case 'opening_hours': {
      const daysIn = Array.isArray(raw.days) ? raw.days : [];
      const days = [];
      for (const day of WEEKDAY_ORDER_MONDAY_FIRST) {
        const found = daysIn.find((d) => Number(d?.day) === day);
        if (found) {
          days.push({
            day,
            closed: !!found.closed,
            open: found.open ? String(found.open).slice(0, 5) : '09:00',
            close: found.close ? String(found.close).slice(0, 5) : '17:00',
            break_start: found.break_start ? String(found.break_start).slice(0, 5) : null,
            break_end: found.break_end ? String(found.break_end).slice(0, 5) : null,
          });
        } else {
          days.push({ day, closed: true });
        }
      }
      return {
        note: raw.note ? String(raw.note).trim().slice(0, 500) : '',
        always_open: !!raw.always_open,
        days,
        exceptions: (Array.isArray(raw.exceptions) ? raw.exceptions : []).slice(0, 30).map((ex) => ({
          date: ex?.date ? String(ex.date).slice(0, 10) : '',
          closed: !!ex?.closed,
          open: ex?.open ? String(ex.open).slice(0, 5) : null,
          close: ex?.close ? String(ex.close).slice(0, 5) : null,
          label: ex?.label ? String(ex.label).trim().slice(0, 120) : '',
        })).filter((ex) => ex.date),
      };
    }
    case 'service_schedule':
      return {
        items: (Array.isArray(raw.items) ? raw.items : []).slice(0, 40).map((it) => ({
          weekday: Math.min(6, Math.max(0, parseInt(it?.weekday, 10) || 0)),
          time: it?.time ? String(it.time).slice(0, 5) : '',
          title: it?.title ? String(it.title).trim().slice(0, 120) : '',
          location: it?.location ? String(it.location).trim().slice(0, 200) : '',
          note: it?.note ? String(it.note).trim().slice(0, 300) : '',
        })).filter((it) => it.title || it.time),
      };
    case 'match_schedule':
      return {
        header_icon: normalizeHeaderIcon(raw.header_icon, 'match_schedule'),
        items: (Array.isArray(raw.items) ? raw.items : []).slice(0, 60).map((it) => ({
          date: it?.date ? String(it.date).slice(0, 10) : '',
          time: it?.time ? String(it.time).slice(0, 5) : '',
          opponent: it?.opponent ? String(it.opponent).trim().slice(0, 120) : '',
          location: it?.location ? String(it.location).trim().slice(0, 200) : '',
          is_home: it?.is_home !== false,
          competition: it?.competition ? String(it.competition).trim().slice(0, 80) : '',
        })).filter((it) => it.date && (it.opponent || it.time)),
      };
    case 'membership':
      return {
        intro: raw.intro ? String(raw.intro).trim().slice(0, 1000) : '',
        fee: raw.fee ? formatMembershipFee(String(raw.fee).trim().slice(0, 200)) : '',
        contact: raw.contact ? String(raw.contact).trim().slice(0, 200) : '',
        signup_url: raw.signup_url ? String(raw.signup_url).trim().slice(0, 500) : '',
        items: (Array.isArray(raw.items) ? raw.items : []).slice(0, 20).map((it) => ({
          label: it?.label ? String(it.label).trim().slice(0, 80) : '',
          value: it?.value ? String(it.value).trim().slice(0, 200) : '',
        })).filter((it) => it.label),
      };
    case 'facilities':
      return {
        items: (Array.isArray(raw.items) ? raw.items : []).slice(0, 25).map((it) => ({
          label: it?.label ? String(it.label).trim().slice(0, 80) : '',
          text: it?.text ? String(it.text).trim().slice(0, 300) : '',
        })).filter((it) => it.label),
      };
    case 'team':
      return {
        items: (Array.isArray(raw.items) ? raw.items : []).slice(0, 40).map((it) => ({
          name: it?.name ? String(it.name).trim().slice(0, 80) : '',
          role: it?.role ? String(it.role).trim().slice(0, 80) : '',
          note: it?.note ? String(it.note).trim().slice(0, 200) : '',
        })).filter((it) => it.name),
      };
    case 'links':
      return {
        items: (Array.isArray(raw.items) ? raw.items : []).slice(0, 15).map((it) => ({
          label: it?.label ? String(it.label).trim().slice(0, 80) : '',
          url: it?.url ? String(it.url).trim().slice(0, 500) : '',
          icon: it?.icon ? String(it.icon).trim().slice(0, 40) : 'link',
        })).filter((it) => it.label && it.url),
      };
    case 'notice':
      return {
        text: raw.text ? String(raw.text).trim().slice(0, 500) : '',
        until: raw.until ? String(raw.until).slice(0, 10) : '',
      };
    case 'download': {
      const pdfUrl = raw.pdf_url ? String(raw.pdf_url).trim().slice(0, 500) : '';
      return { pdf_url: isPdfUrl(pdfUrl) ? pdfUrl : '' };
    }
    default:
      return base;
  }
}

function downloadBlockError(data) {
  if (!isPdfUrl(parseJsonData(data)?.pdf_url)) {
    return 'Kies een PDF-bestand';
  }
  return null;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function dateKeyFromUtc(date) {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

function addDaysToDateKey(dateKey, days) {
  const [year, month, day] = String(dateKey).split('-').map((part) => parseInt(part, 10));
  if (!year || !month || !day) return dateKey;
  return dateKeyFromUtc(new Date(Date.UTC(year, month - 1, day + days)));
}

/** Paaszondag, anonieme gregoriaanse berekening. */
function easterSundayKey(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return dateKeyFromUtc(new Date(Date.UTC(year, month - 1, day)));
}

function koningsdagKey(year) {
  const date = new Date(Date.UTC(year, 3, 27));
  if (date.getUTCDay() === 0) return `${year}-04-26`;
  return `${year}-04-27`;
}

function publicHolidaysForYear(year) {
  const easter = easterSundayKey(year);
  return [
    { date: `${year}-01-01`, label: 'Nieuwjaarsdag' },
    { date: addDaysToDateKey(easter, -2), label: 'Goede Vrijdag' },
    { date: easter, label: 'Eerste paasdag' },
    { date: addDaysToDateKey(easter, 1), label: 'Tweede paasdag' },
    { date: koningsdagKey(year), label: 'Koningsdag' },
    { date: `${year}-05-05`, label: 'Bevrijdingsdag' },
    { date: addDaysToDateKey(easter, 39), label: 'Hemelvaart' },
    { date: addDaysToDateKey(easter, 49), label: 'Eerste pinksterdag' },
    { date: addDaysToDateKey(easter, 50), label: 'Tweede pinksterdag' },
    { date: `${year}-12-25`, label: 'Eerste kerstdag' },
    { date: `${year}-12-26`, label: 'Tweede kerstdag' },
  ];
}

/** Feestdagen van vandaag t/m withinDays. prompt = binnen 21 dagen, dan vragen we de organisatie. */
function upcomingPublicHolidays(withinDays = 120) {
  const today = getAmsterdamNowParts().dateKey;
  const until = addDaysToDateKey(today, withinDays);
  const promptUntil = addDaysToDateKey(today, 21);
  const year = parseInt(today.slice(0, 4), 10);
  return [...publicHolidaysForYear(year), ...publicHolidaysForYear(year + 1)]
    .filter((holiday) => holiday.date >= today && holiday.date <= until)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((holiday) => ({
      date: holiday.date,
      label: holiday.label,
      prompt: holiday.date <= promptUntil,
    }));
}

function holidayNoticeForOpeningHours(data) {
  const parsed = parseJsonData(data);
  if (parsed.always_open) return null;
  const soon = upcomingPublicHolidays(14);
  const covered = new Set(
    (Array.isArray(parsed.exceptions) ? parsed.exceptions : [])
      .map((ex) => (ex && ex.date ? String(ex.date).slice(0, 10) : ''))
      .filter(Boolean)
  );
  const missing = soon.find((holiday) => !covered.has(holiday.date));
  if (!missing) return null;
  return {
    date: missing.date,
    label: missing.label,
    message: `Let op: openingstijden kunnen met ${missing.label} afwijken.`,
  };
}

function mapBlockRow(row, { includeStatus = false } = {}) {
  const blockType = row.block_type;
  const data = parseJsonData(row.data_json);
  const out = {
    id: row.id,
    block_type: blockType,
    title: row.title,
    data,
    sort_order: row.sort_order ?? 0,
    is_visible: row.is_visible !== false && row.is_visible !== 0,
  };
  if (includeStatus && blockType === 'opening_hours') {
    out.opening_status = computeOpeningHoursStatus(data);
    out.holiday_notice = holidayNoticeForOpeningHours(data);
  }
  return out;
}

function isNoticeExpired(data) {
  const until = parseJsonData(data)?.until;
  if (!until || typeof until !== 'string') return false;
  const today = getAmsterdamNowParts().dateKey;
  return until.slice(0, 10) < today;
}

function enrichBlocksForPublic(rows) {
  return (rows || [])
    .filter((row) => {
      if (row?.block_type !== 'notice') return true;
      const data = parseJsonData(row.data_json);
      return !isNoticeExpired(data);
    })
    .map((row) => mapBlockRow(row, { includeStatus: true }));
}

function suggestedTypesForCategory(category) {
  const key = String(category || '').trim().toLowerCase();
  return CATEGORY_BLOCK_SUGGESTIONS[key] || CATEGORY_BLOCK_SUGGESTIONS.default;
}

module.exports = {
  ORG_PROFILE_BLOCK_TYPES,
  BLOCK_TYPE_LABELS,
  HEADER_ICON_PRESETS,
  WEEKDAY_LABELS,
  WEEKDAY_ORDER_MONDAY_FIRST,
  CATEGORY_BLOCK_SUGGESTIONS,
  isAllowedBlockType,
  defaultTitleForType,
  defaultDataForType,
  normalizeBlockData,
  downloadBlockError,
  isPdfUrl,
  normalizeHeaderIcon,
  headerIconPresetsForType,
  parseJsonData,
  computeOpeningHoursStatus,
  upcomingPublicHolidays,
  holidayNoticeForOpeningHours,
  enrichBlocksForPublic,
  mapBlockRow,
  suggestedTypesForCategory,
};
