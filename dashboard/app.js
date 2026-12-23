/**
 * Dashboard (organisaties) – zelfde inlog als admin, alleen eigen Nieuws / Agenda / Profiel.
 * API: /api/auth/login, /api/org/me, /api/org/me/password, /api/org/me/email-change, /api/org/news, /api/org/events, /api/org/profile, /api/upload
 */
(function () {
    const _host = window.location.hostname;
    const apiBase = _host === 'localhost' || _host === '127.0.0.1'
        ? 'http://localhost:3000/api'
        : 'https://holwert-backend.vercel.app/api';

    const TOKEN_KEY = 'holwertDashboardToken';
    const TOKEN_KEY_LEGACY = 'orgPortalToken';

    const NEWS_CATEGORIES = [
        { id: 'dorpsnieuws', label: 'Dorpsnieuws' },
        { id: 'sport', label: 'Sport' },
        { id: 'cultuur', label: 'Cultuur' },
        { id: 'onderwijs', label: 'Onderwijs' },
        { id: 'zorg', label: 'Zorg' },
        { id: 'overig', label: 'Overig' },
    ];

    /**
     * Fotogalerij-UI (onder nieuws-tekst). Aan sinds store-versie 1.0.26 de galerie-strip toont.
     */
    const NEWS_GALLERY_UI_ENABLED = true;

    const ORG_CATEGORIES = [
        { id: 'vereniging', label: 'Vereniging' },
        { id: 'stichting', label: 'Stichting' },
        { id: 'gemeente', label: 'Gemeente' },
        { id: 'dorpsbelang', label: 'Dorpsbelang' },
        { id: 'activiteiten', label: 'Activiteiten' },
        { id: 'sport', label: 'Sport' },
        { id: 'cultuur', label: 'Cultuur' },
        { id: 'muziek', label: 'Muziek' },
        { id: 'onderwijs', label: 'Onderwijs' },
        { id: 'zorg', label: 'Zorg' },
        { id: 'welzijn', label: 'Welzijn' },
        { id: 'natuur', label: 'Natuur' },
        { id: 'kerk', label: 'Kerk' },
        { id: 'ondernemer', label: 'Onderneming' },
        { id: 'horeca', label: 'Horeca' },
        { id: 'overig', label: 'Overig' },
    ].sort((a, b) => a.label.localeCompare(b.label, 'nl'));

    function showToast(message, type = 'success') {
        if (!document.getElementById('dash-notification-styles')) {
            const style = document.createElement('style');
            style.id = 'dash-notification-styles';
            style.textContent = `
                .notification {
                    position: fixed;
                    top: 20px;
                    right: 20px;
                    z-index: 100000;
                    min-width: 280px;
                    max-width: min(420px, calc(100vw - 2rem));
                    padding: 16px;
                    border-radius: 8px;
                    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
                    animation: dashNotifIn 0.3s ease-out;
                    font-size: 0.95rem;
                    line-height: 1.4;
                }
                .notification-success { background: #d4edda; border: 1px solid #c3e6cb; color: #155724; }
                .notification-error { background: #f8d7da; border: 1px solid #f5c6cb; color: #721c24; }
                .notification-info { background: #d1ecf1; border: 1px solid #bee5eb; color: #0c5460; }
                .notification-content { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
                .notification-close { background: none; border: none; font-size: 18px; cursor: pointer; padding: 0; color: inherit; opacity: 0.7; }
                .notification-close:hover { opacity: 1; }
                @keyframes dashNotifIn {
                    from { transform: translateX(120%); opacity: 0; }
                    to { transform: translateX(0); opacity: 1; }
                }
            `;
            document.head.appendChild(style);
        }
        const safe = String(message || '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
        const kind = ['success', 'error', 'info'].includes(type) ? type : 'info';
        const notification = document.createElement('div');
        notification.className = `notification notification-${kind}`;
        notification.innerHTML = `
            <div class="notification-content">
                <span class="notification-message">${safe}</span>
                <button type="button" class="notification-close" aria-label="Sluiten">×</button>
            </div>
        `;
        document.body.appendChild(notification);
        const close = () => notification.remove();
        notification.querySelector('.notification-close')?.addEventListener('click', close);
        setTimeout(close, 4500);
    }

    const NEWS_SHARE_BASE_URL = 'https://holwert.appenvloed.com/app-link/';
    /** Publieke pagina met Open Graph op eigen domein — voor Facebook-deelvenster */
    const NEWS_PUBLIC_SHARE_BASE_URL = 'https://holwert.appenvloed.com/nieuws/';

    function getNewsShareUrl(newsId) {
        return `${NEWS_SHARE_BASE_URL}?t=news&id=${Number(newsId)}`;
    }

    function getNewsPublicShareUrl(newsId) {
        return `${NEWS_PUBLIC_SHARE_BASE_URL}${Number(newsId)}`;
    }

    function checkboxFieldHtml(id, labelText, { checked = false, hint = '', disabled = false } = {}) {
        const dis = disabled ? ' disabled' : '';
        const hintHtml = hint ? `<span class="form-hint">${hint}</span>` : '';
        return `<div class="form-group checkbox-field">
            <label class="checkbox-label" for="${id}">
                <input type="checkbox" id="${id}"${checked ? ' checked' : ''}${dis}>
                <span>${labelText}</span>
            </label>
            ${hintHtml}
        </div>`;
    }

    function previewThumbHtml(url, alt = '') {
        return url ? `<div class="preview-thumb"><img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}"></div>` : '';
    }

    function newsPreviewBrandColor(ev) {
        const raw = String(ev?.organization_brand_color || organization?.brand_color || '').trim();
        return /^#[0-9A-Fa-f]{6}$/.test(raw) ? raw : '#1E3A8A';
    }

    function newsPreviewBrandText(hex) {
        const h = String(hex || '').replace('#', '');
        if (h.length !== 6) return '#FFFFFF';
        const lin = (c) => {
            c /= 255;
            return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
        };
        const r = parseInt(h.slice(0, 2), 16);
        const g = parseInt(h.slice(2, 4), 16);
        const b = parseInt(h.slice(4, 6), 16);
        const lum = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
        return lum >= 0.65 ? '#000000' : '#FFFFFF';
    }

    function newsPreviewLinkedEventHtml(article, eventsForLink) {
        const linkedId = article?.linked_event?.id || article?.linked_event_id;
        if (!linkedId) return '';
        const ev = article?.linked_event
            || (eventsForLink || []).find((e) => String(e.id) === String(linkedId))
            || null;
        const title = ev?.title || ('Agendapunt #' + linkedId);
        let day = '—';
        let month = '';
        let year = '';
        let time = '';
        if (ev?.event_date) {
            const d = new Date(String(ev.event_date).replace(' ', 'T'));
            if (!Number.isNaN(d.getTime())) {
                day = String(d.getDate());
                month = d.toLocaleDateString('nl-NL', { month: 'short' }).replace('.', '').toUpperCase();
                year = String(d.getFullYear());
                if (!(d.getHours() === 0 && d.getMinutes() === 0)) {
                    time = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                }
            }
        }
        const img = ev?.image_url
            ? `<img src="${escapeHtml(ev.image_url)}" alt="">`
            : '<span class="news-preview-agenda-placeholder"><i class="fas fa-calendar-alt"></i></span>';
        const meta = ev?.location || 'Bekijk in agenda';
        const brand = newsPreviewBrandColor(ev);
        const dateText = newsPreviewBrandText(brand);
        return `
            <div class="news-preview-agenda-block">
                <div class="news-preview-agenda-label">Agenda</div>
                <div class="news-preview-agenda" aria-label="Gekoppeld agendapunt">
                    <div class="news-preview-agenda-date" style="background:${escapeHtml(brand)};color:${escapeHtml(dateText)}">
                        <strong>${escapeHtml(day)}</strong>
                        ${month ? `<span>${escapeHtml(month)}</span>` : ''}
                        ${year ? `<span>${escapeHtml(year)}</span>` : ''}
                        ${time ? `<span class="news-preview-agenda-time">${escapeHtml(time)}</span>` : ''}
                    </div>
                    <div class="news-preview-agenda-image">${img}</div>
                    <div class="news-preview-agenda-body">
                        <strong>${escapeHtml(title)}</strong>
                        <span>${escapeHtml(meta)}</span>
                    </div>
                </div>
            </div>`;
    }

    function sanitizePreviewHtml(html) {
        const wrap = document.createElement('div');
        wrap.innerHTML = String(html || '');
        wrap.querySelectorAll('script, iframe, object, embed, form').forEach((el) => el.remove());
        wrap.querySelectorAll('*').forEach((el) => {
            [...el.attributes].forEach((attr) => {
                const name = attr.name.toLowerCase();
                if (name.startsWith('on') || name === 'srcdoc') el.removeAttribute(attr.name);
            });
        });
        return wrap.innerHTML;
    }

    function preparePreviewHtml(raw) {
        let s = String(raw || '').replace(/\r\n/g, '\n');
        const block = /<\/?(?:p|div|h[1-6]|ul|ol|li|blockquote|section|article|table|tr|td|th)\b/i;
        if (!block.test(s)) s = s.replace(/\n/g, '<br />');
        return sanitizePreviewHtml(s);
    }

    function stripHtmlForShareText(html, maxLen = 300) {
        if (!html) return '';
        let text = String(html)
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/p>/gi, '\n\n')
            .replace(/<[^>]+>/g, '')
            .replace(/&nbsp;/gi, ' ')
            .replace(/&amp;/g, '&')
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/\n{3,}/g, '\n\n')
            .trim();
        if (maxLen > 0 && text.length > maxLen) {
            text = text.slice(0, maxLen).replace(/\s+\S*$/, '').trim();
            if (text) text += '…';
        }
        return text;
    }

    function buildFacebookShareMessage(title, content, shareUrl) {
        const parts = [];
        const heading = (title || '').trim();
        const preview = stripHtmlForShareText(content, 300);
        if (heading) parts.push(heading);
        if (preview) parts.push(preview);
        if (shareUrl) parts.push(`Lees meer: ${shareUrl}`);
        return parts.join('\n\n');
    }

    async function openFacebookShareForNews(newsId, title, content) {
        const id = Number(newsId);
        if (!Number.isFinite(id) || id <= 0) {
            alert('Kon geen geldige link voor dit bericht maken. Probeer opnieuw of deel later via de app.');
            return;
        }
        const shareUrl = getNewsPublicShareUrl(id);
        const message = buildFacebookShareMessage(title, content, shareUrl);
        if (message) {
            try {
                if (navigator.clipboard?.writeText) {
                    await navigator.clipboard.writeText(message);
                }
            } catch (_) { /* klembord optioneel */ }
        }
        const fbUrl = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`;
        window.open(fbUrl, 'holwert-facebook-share', 'width=580,height=460,noopener,noreferrer');
        alert(message
            ? 'Facebook is geopend.\n\nTitel en inhoud staan op je klembord — plak die in het berichtveld (Ctrl+V / ⌘V). De link preview verschijnt eronder vanzelf.'
            : 'Facebook is geopend met de link preview van dit bericht.');
    }

    function syncNewsFacebookShareField(root) {
        const scope = root || document;
        const pub = scope.querySelector('#newsPublished');
        const fb = scope.querySelector('#newsShareFacebook');
        if (!pub || !fb) return;
        const enabled = pub.checked;
        fb.disabled = !enabled;
        if (!enabled) fb.checked = false;
    }

    function populateOrgRegistrationCategorySelect() {
        const sel = document.getElementById('org_reg_category');
        if (!sel) return;
        const prev = sel.value;
        sel.innerHTML = ORG_CATEGORIES.map((c) =>
            `<option value="${c.id}">${c.label}</option>`
        ).join('');
        sel.value = prev && ORG_CATEGORIES.some((c) => c.id === prev) ? prev : 'vereniging';
    }

    function resolveOrgCategoryId(raw) {
        const s = (raw || '').trim();
        if (!s) return 'vereniging';
        const lower = s.toLowerCase();
        const byId = ORG_CATEGORIES.find((c) => c.id === lower);
        if (byId) return byId.id;
        const byLabel = ORG_CATEGORIES.find((c) => c.label.toLowerCase() === lower);
        if (byLabel) return byLabel.id;
        for (const c of ORG_CATEGORIES) {
            if (lower.includes(c.id) || lower.includes(c.label.toLowerCase())) return c.id;
        }
        return 'overig';
    }

    function orgCategoryLabel(raw) {
        const id = resolveOrgCategoryId(raw);
        const found = ORG_CATEGORIES.find((c) => c.id === id);
        return found ? found.label : 'Overig';
    }

    function orgCategorySelectHtml(selectId, rawSelected) {
        const selected = resolveOrgCategoryId(rawSelected);
        return `<select id="${selectId}">${ORG_CATEGORIES.map((c) =>
            `<option value="${c.id}"${selected === c.id ? ' selected' : ''}>${c.label}</option>`
        ).join('')}</select>`;
    }

    function syncNewsCustomCategoryField() {
        const select = document.getElementById('newsCategory');
        const group = document.getElementById('newsCustomCategoryGroup');
        if (!select || !group) return;
        group.classList.toggle('form-group--hidden', select.value !== 'overig');
    }

    function newsCategoryLabel(category, customCategory) {
        const cat = (category || '').trim();
        const custom = (customCategory || '').trim();
        if (cat === 'overig' && custom) return custom;
        const found = NEWS_CATEGORIES.find((c) => c.id === cat);
        if (found) return found.label;
        if (custom) return custom;
        return 'Dorpsnieuws';
    }

    /** Eerste woorden uit artikel-inhoud (geen aparte samenvatting meer). */
    function newsContentPreview(content, maxLen = 100) {
        if (!content) return '';
        const text = String(content)
            .replace(/<[^>]*>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (!text) return '';
        return text.length > maxLen ? `${text.slice(0, maxLen)}...` : text;
    }

    function getStoredToken() {
        return localStorage.getItem(TOKEN_KEY) || localStorage.getItem(TOKEN_KEY_LEGACY);
    }
    function setStoredToken(t) {
        localStorage.setItem(TOKEN_KEY, t);
        localStorage.removeItem(TOKEN_KEY_LEGACY);
    }
    function clearStoredToken() {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(TOKEN_KEY_LEGACY);
    }

    function getPasswordResetTokenFromUrl() {
        try {
            const rt = (new URLSearchParams(window.location.search).get('reset') || '').trim();
            if (rt && /^[a-f0-9]{64}$/i.test(rt)) return rt;
        } catch (_) { /* ignore */ }
        return '';
    }

    function getEmailConfirmTokenFromUrl() {
        try {
            const t = (new URLSearchParams(window.location.search).get('confirm-email') || '').trim();
            if (t && /^[a-f0-9]{64}$/i.test(t)) return t;
        } catch (_) { /* ignore */ }
        return '';
    }

    function getOrgHintFromUrl() {
        try {
            return (new URLSearchParams(window.location.search).get('org') || '').trim();
        } catch (_) {
            return '';
        }
    }

    /** Bij ?reset= of ?confirm-email= nooit auto-login: oude JWT wissen/negeren. */
    const passwordResetTokenFromUrl = getPasswordResetTokenFromUrl();
    const emailConfirmTokenFromUrl = getEmailConfirmTokenFromUrl();
    const passwordResetMode = Boolean(passwordResetTokenFromUrl);
    const emailConfirmMode = Boolean(emailConfirmTokenFromUrl);
    if (passwordResetMode || emailConfirmMode) {
        clearStoredToken();
    }

    let token = (passwordResetMode || emailConfirmMode) ? null : getStoredToken();
    let currentUser = null;
    let organization = null;

    const loginScreen = document.getElementById('loginScreen');
    const loginPanel = document.getElementById('loginPanel');
    const registerOrgPanel = document.getElementById('registerOrgPanel');
    const mainScreen = document.getElementById('mainScreen');
    const loginForm = document.getElementById('loginForm');
    const loginError = document.getElementById('loginError');
    const orgRegisterForm = document.getElementById('orgRegisterForm');
    const orgRegisterError = document.getElementById('orgRegisterError');
    const userInfo = document.getElementById('userInfo');

    function safeOrgLogoUrl(url) {
        const s = String(url || '').trim();
        if (/^https?:\/\//i.test(s)) return s;
        if (s.startsWith('/') && !s.startsWith('//')) return s;
        return '';
    }

    function safeBrandColor(color) {
        const s = String(color || '').trim();
        return /^#[0-9A-Fa-f]{6}$/.test(s) ? s : '#0f46ae';
    }

    function orgInitial(name) {
        const text = String(name || '').trim();
        return text ? text.charAt(0).toUpperCase() : 'O';
    }

    function orgLogoMarkHtml(sizeClass) {
        const name = organization?.name || currentUser?.email || 'Organisatie';
        const logo = safeOrgLogoUrl(organization?.logo_url);
        const brand = safeBrandColor(organization?.brand_color);
        const fallback = `<span class="org-logo-fallback" style="background:${brand}">${escapeHtml(orgInitial(name))}</span>`;
        const image = logo
            ? `<img src="${escapeHtml(logo)}" alt="" onerror="this.hidden=true; this.nextElementSibling.hidden=false"><span class="org-logo-fallback" hidden style="background:${brand}">${escapeHtml(orgInitial(name))}</span>`
            : fallback;
        return `<span class="org-logo-mark ${sizeClass}" style="--org-brand:${brand}">${image}</span>`;
    }

    function paintOrgIdentity() {
        if (!userInfo) return;
        const name = organization?.name || currentUser?.email || '';
        if (!name) {
            userInfo.innerHTML = '';
            return;
        }
        userInfo.innerHTML = `<span class="org-chip">${orgLogoMarkHtml('org-logo-mark--sm')}<span class="org-chip-name">${escapeHtml(name)}</span></span>`;
    }
    const logoutBtn = document.getElementById('logoutBtn');
    const forgotPasswordPanel = document.getElementById('forgotPasswordPanel');
    const resetPasswordPanel = document.getElementById('resetPasswordPanel');
    const confirmEmailPanel = document.getElementById('confirmEmailPanel');
    const forgotPasswordForm = document.getElementById('forgotPasswordForm');
    const forgotPasswordMsg = document.getElementById('forgotPasswordMsg');
    const resetPasswordForm = document.getElementById('resetPasswordForm');
    const resetPasswordMsg = document.getElementById('resetPasswordMsg');

    if (passwordResetMode || emailConfirmMode) {
        if (mainScreen) mainScreen.classList.remove('active');
        if (loginScreen) loginScreen.classList.add('active');
    }

    function showAuthPanel(which) {
        const map = {
            login: () => {
                if (loginPanel) loginPanel.style.display = 'block';
                if (registerOrgPanel) registerOrgPanel.style.display = 'none';
                if (forgotPasswordPanel) forgotPasswordPanel.style.display = 'none';
                if (resetPasswordPanel) resetPasswordPanel.style.display = 'none';
                if (confirmEmailPanel) confirmEmailPanel.style.display = 'none';
            },
            register: () => {
                if (loginPanel) loginPanel.style.display = 'none';
                if (registerOrgPanel) registerOrgPanel.style.display = 'block';
                if (forgotPasswordPanel) forgotPasswordPanel.style.display = 'none';
                if (resetPasswordPanel) resetPasswordPanel.style.display = 'none';
                if (confirmEmailPanel) confirmEmailPanel.style.display = 'none';
            },
            forgot: () => {
                if (loginPanel) loginPanel.style.display = 'none';
                if (registerOrgPanel) registerOrgPanel.style.display = 'none';
                if (forgotPasswordPanel) forgotPasswordPanel.style.display = 'block';
                if (resetPasswordPanel) resetPasswordPanel.style.display = 'none';
                if (confirmEmailPanel) confirmEmailPanel.style.display = 'none';
            },
            reset: () => {
                if (loginPanel) loginPanel.style.display = 'none';
                if (registerOrgPanel) registerOrgPanel.style.display = 'none';
                if (forgotPasswordPanel) forgotPasswordPanel.style.display = 'none';
                if (resetPasswordPanel) resetPasswordPanel.style.display = 'block';
                if (confirmEmailPanel) confirmEmailPanel.style.display = 'none';
            },
            confirmEmail: () => {
                if (loginPanel) loginPanel.style.display = 'none';
                if (registerOrgPanel) registerOrgPanel.style.display = 'none';
                if (forgotPasswordPanel) forgotPasswordPanel.style.display = 'none';
                if (resetPasswordPanel) resetPasswordPanel.style.display = 'none';
                if (confirmEmailPanel) confirmEmailPanel.style.display = 'block';
            },
        };
        const fn = map[which];
        if (fn) fn();
    }

    function clearForgotResetMessages() {
        if (forgotPasswordMsg) {
            forgotPasswordMsg.textContent = '';
            forgotPasswordMsg.classList.remove('show', 'login-feedback--success', 'login-feedback--error');
        }
        if (resetPasswordMsg) {
            resetPasswordMsg.textContent = '';
            resetPasswordMsg.classList.remove('show', 'login-feedback--success', 'login-feedback--error');
        }
    }

    function clearResetQueryFromUrl() {
        try {
            const u = new URL(window.location.href);
            u.searchParams.delete('reset');
            u.searchParams.delete('org');
            u.searchParams.delete('confirm-email');
            const q = u.searchParams.toString();
            window.history.replaceState({}, '', u.pathname + (q ? `?${q}` : '') + u.hash);
        } catch (_) {
            /* ignore */
        }
    }

    function clearConfirmEmailQueryFromUrl() {
        clearResetQueryFromUrl();
    }

    (async function initEmailConfirmFromUrl() {
        const ct = emailConfirmTokenFromUrl || getEmailConfirmTokenFromUrl();
        if (!ct) return;
        clearStoredToken();
        token = null;
        currentUser = null;
        organization = null;
        if (mainScreen) mainScreen.classList.remove('active');
        if (loginScreen) loginScreen.classList.add('active');
        showAuthPanel('confirmEmail');
        const lead = document.getElementById('confirmEmailLead');
        const msg = document.getElementById('confirmEmailMsg');
        if (lead) lead.textContent = 'Even geduld: we bevestigen je nieuwe inlogadres…';
        if (msg) {
            msg.textContent = '';
            msg.classList.remove('show', 'login-feedback--success', 'login-feedback--error');
        }
        try {
            const res = await fetch(`${apiBase}/auth/org-confirm-email-change`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: ct }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.error || data.message || 'Bevestigen mislukt');
            }
            clearConfirmEmailQueryFromUrl();
            const newEmail = (data.email || '').trim();
            if (lead) lead.textContent = 'Gelukt — log opnieuw in met je nieuwe e-mailadres.';
            if (msg) {
                msg.textContent = data.message || 'Je inlog-e-mailadres is bijgewerkt.';
                msg.classList.add('show', 'login-feedback--success');
                msg.classList.remove('login-feedback--error');
            }
            const emailInput = document.getElementById('email');
            if (emailInput && newEmail) emailInput.value = newEmail;
        } catch (err) {
            clearConfirmEmailQueryFromUrl();
            if (lead) lead.textContent = 'Bevestigen mislukt';
            if (msg) {
                msg.textContent = err.message || 'Ongeldige of verlopen link.';
                msg.classList.add('show', 'login-feedback--error');
                msg.classList.remove('login-feedback--success');
            }
        }
    })();

    document.getElementById('backFromConfirmEmailBtn')?.addEventListener('click', () => {
        showAuthPanel('login');
        clearForgotResetMessages();
    });

    function setResetPasswordOrgLabel(orgName, orgId) {
        const lead = document.getElementById('resetPasswordLead');
        if (!lead) return;
        const name = (orgName || '').trim();
        if (name) {
            lead.textContent = `Nieuw wachtwoord voor ${name} (minimaal 6 tekens).`;
        } else if (orgId) {
            lead.textContent = 'Kies een nieuw wachtwoord voor je organisatie-dashboard (minimaal 6 tekens).';
        } else {
            lead.textContent = 'Kies een nieuw wachtwoord voor je organisatie-dashboard (minimaal 6 tekens).';
        }
    }

    function forcePasswordResetUi() {
        clearStoredToken();
        token = null;
        currentUser = null;
        organization = null;
        if (mainScreen) mainScreen.classList.remove('active');
        if (loginScreen) loginScreen.classList.add('active');
        showAuthPanel('reset');
    }

    (async function initPasswordResetFromUrl() {
        const rt = passwordResetTokenFromUrl || getPasswordResetTokenFromUrl();
        if (!rt) return;

        // Sessie/JWT van andere vereniging mag reset-UI nooit overschrijven.
        forcePasswordResetUi();

        const orgHint = getOrgHintFromUrl();
        const hid = document.getElementById('resetPwToken');
        const orgHid = document.getElementById('resetPwOrgId');
        if (hid) hid.value = rt;
        if (orgHid) orgHid.value = orgHint || '';
        const rp1 = document.getElementById('resetPw1');
        const rp2 = document.getElementById('resetPw2');
        if (rp1) rp1.value = '';
        if (rp2) rp2.value = '';
        setResetPasswordOrgLabel('', orgHint);

        const btn = document.getElementById('resetPasswordSubmitBtn');
        if (btn) btn.disabled = true;
        if (resetPasswordMsg) {
            resetPasswordMsg.textContent = 'Link controleren…';
            resetPasswordMsg.style.color = '';
            resetPasswordMsg.classList.remove('login-feedback--success', 'login-feedback--error');
            resetPasswordMsg.classList.add('show');
        }

        try {
            const body = { token: rt };
            if (orgHint) body.org = orgHint;
            const res = await fetch(`${apiBase}/auth/org-validate-reset-token`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || data.valid !== true) {
                throw new Error(
                    data.error ||
                        'Deze resetlink is verlopen of al gebruikt. Vraag een nieuwe aan via «Wachtwoord vergeten».',
                );
            }
            // Nogmaals forceren: race met eventuele late session-restore.
            forcePasswordResetUi();
            if (hid) hid.value = rt;
            const resolvedOrgId =
                data.organizationId != null && data.organizationId !== ''
                    ? String(data.organizationId)
                    : orgHint || '';
            if (orgHid) orgHid.value = resolvedOrgId;
            setResetPasswordOrgLabel(data.organizationName || '', resolvedOrgId);
            if (resetPasswordMsg) {
                resetPasswordMsg.textContent = '';
                resetPasswordMsg.classList.remove('show', 'login-feedback--error');
            }
            if (btn) btn.disabled = false;
        } catch (err) {
            if (hid) hid.value = '';
            if (orgHid) orgHid.value = '';
            clearResetQueryFromUrl();
            forcePasswordResetUi();
            if (resetPasswordMsg) {
                resetPasswordMsg.textContent =
                    err.message ||
                    'Deze resetlink is verlopen of al gebruikt. Vraag een nieuwe aan via «Wachtwoord vergeten».';
                resetPasswordMsg.style.color = '';
                resetPasswordMsg.classList.remove('login-feedback--success');
                resetPasswordMsg.classList.add('login-feedback--error', 'show');
            }
            if (btn) btn.disabled = true;
        }
    })();

    let orgLogoPreviewObjectUrl = null;
    function clearOrgLogoPreview() {
        if (orgLogoPreviewObjectUrl) {
            URL.revokeObjectURL(orgLogoPreviewObjectUrl);
            orgLogoPreviewObjectUrl = null;
        }
        const prev = document.getElementById('org_reg_logo_preview');
        if (prev) prev.innerHTML = '';
    }

    document.getElementById('org_reg_logo_file')?.addEventListener('change', () => {
        clearOrgLogoPreview();
        const input = document.getElementById('org_reg_logo_file');
        const prev = document.getElementById('org_reg_logo_preview');
        const f = input?.files?.[0];
        if (!f || !f.type.startsWith('image/') || !prev) return;
        orgLogoPreviewObjectUrl = URL.createObjectURL(f);
        prev.innerHTML = `<div class="org-logo-preview"><img src="${orgLogoPreviewObjectUrl}" alt=""></div>`;
    });

    function trimOrUndef(id) {
        const el = document.getElementById(id);
        const s = (el && el.value) ? String(el.value).trim() : '';
        return s || undefined;
    }

    function showOrgRegisterError(msg, isError = true) {
        if (!orgRegisterError) return;
        orgRegisterError.textContent = msg;
        orgRegisterError.style.color = isError ? '#c00' : '#080';
        orgRegisterError.classList.add('show');
    }

    const orgTermsModal = document.getElementById('orgTermsModal');

    function openOrgTermsModal(e) {
        if (typeof window.openHolwertOrgTerms === 'function') {
            window.openHolwertOrgTerms(e);
            return;
        }
        if (!orgTermsModal) return;
        orgTermsModal.classList.add('show');
        document.body.style.overflow = 'hidden';
    }

    function closeOrgTermsModal() {
        if (typeof window.closeHolwertOrgTerms === 'function') {
            window.closeHolwertOrgTerms();
            return;
        }
        if (!orgTermsModal) return;
        orgTermsModal.classList.remove('show');
        document.body.style.overflow = '';
    }

    // Modal open/close zit ook inline in index.html (werkt zonder nieuwe app.js-upload).
    // Hier alleen als fallback als inline script ontbreekt.
    if (typeof window.openHolwertOrgTerms !== 'function') {
        document.querySelectorAll('[data-open-org-terms]').forEach((el) => {
            el.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                openOrgTermsModal(e);
            });
        });
        document.getElementById('closeOrgTermsModal')?.addEventListener('click', closeOrgTermsModal);
        document.getElementById('closeOrgTermsModalBtn')?.addEventListener('click', closeOrgTermsModal);
        orgTermsModal?.addEventListener('click', (e) => {
            if (e.target === orgTermsModal) closeOrgTermsModal();
        });
    }

    document.getElementById('showOrgRegisterBtn')?.addEventListener('click', () => {
        showAuthPanel('register');
        if (loginError) loginError.classList.remove('show', 'login-feedback--success', 'login-feedback--error');
        if (orgRegisterError) orgRegisterError.classList.remove('show');
    });

    document.getElementById('backToLoginBtn')?.addEventListener('click', () => {
        clearOrgLogoPreview();
        showAuthPanel('login');
        if (orgRegisterError) {
            orgRegisterError.textContent = '';
            orgRegisterError.classList.remove('show');
        }
    });

    document.getElementById('showForgotPasswordBtn')?.addEventListener('click', () => {
        showAuthPanel('forgot');
        clearForgotResetMessages();
        if (loginError) loginError.classList.remove('show', 'login-feedback--success', 'login-feedback--error');
        const fe = document.getElementById('forgotEmail');
        const loginEmail = document.getElementById('email');
        if (fe && loginEmail) fe.value = (loginEmail.value || '').trim();
    });

    document.getElementById('backFromForgotBtn')?.addEventListener('click', () => {
        showAuthPanel('login');
        clearForgotResetMessages();
    });

    document.getElementById('backFromResetBtn')?.addEventListener('click', () => {
        clearResetQueryFromUrl();
        showAuthPanel('login');
        clearForgotResetMessages();
    });

    forgotPasswordForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearForgotResetMessages();
        const email = (document.getElementById('forgotEmail')?.value || '').trim().toLowerCase();
        if (!email) return;
        const btn = document.getElementById('forgotPasswordSubmitBtn');
        const span = btn?.querySelector('span');
        if (span) span.textContent = 'Verzenden…';
        if (btn) btn.disabled = true;
        try {
            const res = await fetch(`${apiBase}/auth/org-forgot-password`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || data.message || 'Mislukt');
            if (forgotPasswordMsg) {
                forgotPasswordMsg.textContent =
                    data.message ||
                    'Als dit adres bekend is, ontvang je een e-mail. Het kan enkele minuten duren — controleer ook je spam-map.';
                forgotPasswordMsg.style.color = '';
                forgotPasswordMsg.classList.remove('login-feedback--error');
                forgotPasswordMsg.classList.add('login-feedback--success', 'show');
            }
        } catch (err) {
            if (forgotPasswordMsg) {
                forgotPasswordMsg.textContent = err.message || 'Netwerkfout';
                forgotPasswordMsg.style.color = '';
                forgotPasswordMsg.classList.remove('login-feedback--success');
                forgotPasswordMsg.classList.add('login-feedback--error', 'show');
            }
        } finally {
            if (span) span.textContent = 'Verstuur link';
            if (btn) btn.disabled = false;
        }
    });

    resetPasswordForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        clearForgotResetMessages();
        // Tijdens submit mag geen oude JWT terugkomen of mainScreen tonen.
        forcePasswordResetUi();
        const t = (document.getElementById('resetPwToken')?.value || '').trim();
        const orgId = (
            document.getElementById('resetPwOrgId')?.value ||
            getOrgHintFromUrl() ||
            ''
        ).trim();
        const p1 = document.getElementById('resetPw1')?.value || '';
        const p2 = document.getElementById('resetPw2')?.value || '';
        if (!/^[a-f0-9]{64}$/i.test(t)) {
            if (resetPasswordMsg) {
                resetPasswordMsg.textContent = 'Ongeldige link. Vraag opnieuw een reset aan.';
                resetPasswordMsg.style.color = '';
                resetPasswordMsg.classList.remove('login-feedback--success');
                resetPasswordMsg.classList.add('login-feedback--error', 'show');
            }
            return;
        }
        if (p1.length < 6) {
            if (resetPasswordMsg) {
                resetPasswordMsg.textContent = 'Minimaal 6 tekens.';
                resetPasswordMsg.style.color = '';
                resetPasswordMsg.classList.remove('login-feedback--success');
                resetPasswordMsg.classList.add('login-feedback--error', 'show');
            }
            return;
        }
        if (p1 !== p2) {
            if (resetPasswordMsg) {
                resetPasswordMsg.textContent = 'Wachtwoorden komen niet overeen.';
                resetPasswordMsg.style.color = '';
                resetPasswordMsg.classList.remove('login-feedback--success');
                resetPasswordMsg.classList.add('login-feedback--error', 'show');
            }
            return;
        }
        const btn = document.getElementById('resetPasswordSubmitBtn');
        const span = btn?.querySelector('span');
        if (span) span.textContent = 'Opslaan…';
        if (btn) btn.disabled = true;
        try {
            const payload = { token: t, password: p1 };
            if (orgId) payload.org = orgId;
            const res = await fetch(`${apiBase}/auth/org-reset-password`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || data.message || 'Mislukt');
            clearStoredToken();
            token = null;
            currentUser = null;
            organization = null;
            if (mainScreen) mainScreen.classList.remove('active');
            if (loginScreen) loginScreen.classList.add('active');
            clearResetQueryFromUrl();
            showAuthPanel('login');
            showError(data.message || 'Je wachtwoord is bijgewerkt. Log opnieuw in.', false);
        } catch (err) {
            forcePasswordResetUi();
            if (document.getElementById('resetPwToken')) {
                document.getElementById('resetPwToken').value = t;
            }
            if (document.getElementById('resetPwOrgId') && orgId) {
                document.getElementById('resetPwOrgId').value = orgId;
            }
            if (resetPasswordMsg) {
                resetPasswordMsg.textContent = err.message || 'Netwerkfout';
                resetPasswordMsg.style.color = '';
                resetPasswordMsg.classList.remove('login-feedback--success');
                resetPasswordMsg.classList.add('login-feedback--error', 'show');
            }
        } finally {
            if (span) span.textContent = 'Opslaan';
            if (btn) btn.disabled = false;
        }
    });

    orgRegisterForm?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!orgRegisterError) return;
        orgRegisterError.classList.remove('show');
        const name = (document.getElementById('org_reg_name')?.value || '').trim();
        if (!name) {
            showOrgRegisterError('Vul de organisatienaam in.');
            return;
        }
        const termsOk = document.getElementById('org_reg_terms')?.checked;
        if (!termsOk) {
            showOrgRegisterError('Je moet akkoord gaan met de Voorwaarden voor organisaties om je aan te melden.');
            document.getElementById('org_reg_terms')?.focus();
            return;
        }
        const bcRaw = (document.getElementById('org_reg_brand_color')?.value || '').trim();
        if (bcRaw && !/^#[0-9A-Fa-f]{6}$/.test(bcRaw)) {
            showOrgRegisterError('Brandkleur: gebruik hex zoals #0f46ae (6 tekens na #).');
            return;
        }
        const logoFile = document.getElementById('org_reg_logo_file')?.files?.[0];
        if (logoFile) {
            if (!logoFile.type.startsWith('image/')) {
                showOrgRegisterError('Logo: kies een afbeeldingsbestand (JPG, PNG, …).');
                return;
            }
            if (logoFile.size > 9 * 1024 * 1024) {
                showOrgRegisterError('Logo: bestand te groot (max. 9 MB).');
                return;
            }
        }

        const btn = document.getElementById('orgRegisterSubmitBtn');
        const span = btn?.querySelector('span');
        if (span) span.textContent = 'Versturen…';
        if (btn) btn.disabled = true;
        try {
            let logoUrl = trimOrUndef('org_reg_logo_url');
            if (logoFile) {
                if (span) span.textContent = 'Logo uploaden…';
                const fd = new FormData();
                fd.append('image', logoFile);
                const upRes = await fetch(`${apiBase}/organizations/register-logo`, {
                    method: 'POST',
                    body: fd,
                });
                const upData = await upRes.json().catch(() => ({}));
                if (!upRes.ok) {
                    showOrgRegisterError(upData.message || upData.error || `Logo-upload mislukt (${upRes.status})`);
                    if (span) span.textContent = 'Aanmelding versturen';
                    if (btn) btn.disabled = false;
                    return;
                }
                logoUrl = upData.url || upData.imageUrl || logoUrl;
            }
            if (span) span.textContent = 'Aanmelding versturen…';
            const payload = {
                name,
                category: trimOrUndef('org_reg_category'),
                description: trimOrUndef('org_reg_description'),
                bio: trimOrUndef('org_reg_bio'),
                website: trimOrUndef('org_reg_website'),
                email: trimOrUndef('org_reg_email'),
                phone: trimOrUndef('org_reg_phone'),
                whatsapp: trimOrUndef('org_reg_whatsapp'),
                address: trimOrUndef('org_reg_address'),
                brand_color: bcRaw || undefined,
                logo_url: logoUrl,
                facebook: trimOrUndef('org_reg_facebook'),
                instagram: trimOrUndef('org_reg_instagram'),
                twitter: trimOrUndef('org_reg_twitter'),
                linkedin: trimOrUndef('org_reg_linkedin'),
                privacy_statement: trimOrUndef('org_reg_privacy'),
            };
            const res = await fetch(`${apiBase}/organizations/register`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                showOrgRegisterError(data.message || data.error || `Mislukt (${res.status})`);
                if (span) span.textContent = 'Aanmelding versturen';
                if (btn) btn.disabled = false;
                return;
            }
            showOrgRegisterError(data.message || 'Aanmelding ontvangen. Na goedkeuring neemt de beheerder contact op.', false);
            clearOrgLogoPreview();
            orgRegisterForm.reset();
            setTimeout(() => {
                if (registerOrgPanel) registerOrgPanel.style.display = 'none';
                if (loginPanel) loginPanel.style.display = 'block';
                if (orgRegisterError) {
                    orgRegisterError.textContent = '';
                    orgRegisterError.classList.remove('show');
                }
                if (span) span.textContent = 'Aanmelding versturen';
                if (btn) btn.disabled = false;
            }, 2800);
        } catch (err) {
            showOrgRegisterError(err.message || 'Netwerkfout');
            if (span) span.textContent = 'Aanmelding versturen';
            if (btn) btn.disabled = false;
        }
    });

    function showError(msg, isError = true) {
        if (!loginError) return;
        loginError.textContent = msg;
        loginError.style.color = '';
        loginError.classList.remove('login-feedback--success', 'login-feedback--error');
        loginError.classList.add(isError ? 'login-feedback--error' : 'login-feedback--success');
        loginError.classList.add('show');
    }

    function authHeaders() {
        return { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` };
    }

    function canvasSupportsWebp() {
        try {
            const c = document.createElement('canvas');
            c.width = 1;
            c.height = 1;
            return c.toDataURL('image/webp').indexOf('data:image/webp') === 0;
        } catch (e) {
            return false;
        }
    }

    function dataUrlToBlob(dataUrl) {
        const m = String(dataUrl).match(/^data:([^;]+);base64,(.+)$/);
        if (!m) throw new Error('Ongeldige afbeelding');
        const mime = m[1];
        const bin = atob(m[2]);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return { blob: new Blob([arr], { type: mime }), mime };
    }

    /** Foto voor nieuws/agenda: WebP als de browser het kan, anders JPEG. Max ~1600px langste zijde. */
    function compressPhotoImage(file, { maxSize = 1600, quality = 0.72 } = {}) {
        return new Promise((resolve, reject) => {
            const img = new Image();
            const objectUrl = URL.createObjectURL(file);
            img.onload = () => {
                URL.revokeObjectURL(objectUrl);
                let { width, height } = img;
                if (width > height && width > maxSize) {
                    height = (height / width) * maxSize;
                    width = maxSize;
                } else if (height > maxSize) {
                    width = (width / height) * maxSize;
                    height = maxSize;
                }
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                canvas.getContext('2d').drawImage(img, 0, 0, width, height);
                let mime = canvasSupportsWebp() ? 'image/webp' : 'image/jpeg';
                let q = quality;
                let dataUrl = canvas.toDataURL(mime, q);
                if (!dataUrl.startsWith(`data:${mime}`)) {
                    mime = 'image/jpeg';
                    dataUrl = canvas.toDataURL(mime, q);
                }
                const maxBytes = 3 * 1024 * 1024;
                while (dataUrl.length > maxBytes && q > 0.3) {
                    q -= 0.1;
                    dataUrl = canvas.toDataURL(mime, q);
                }
                try {
                    resolve(dataUrlToBlob(dataUrl));
                } catch (err) {
                    reject(err);
                }
            };
            img.onerror = () => {
                URL.revokeObjectURL(objectUrl);
                reject(new Error('Afbeelding kon niet worden geladen'));
            };
            img.src = objectUrl;
        });
    }

    async function uploadNewsOrEventImage(file, prefix) {
        if (!file || !file.type.startsWith('image/')) {
            throw new Error('Kies een afbeeldingsbestand (JPG, PNG of WebP).');
        }
        if (file.size > 9 * 1024 * 1024) {
            throw new Error('Bestand te groot (max. 9 MB).');
        }
        const compressed = await compressPhotoImage(file);
        const ext = compressed.mime === 'image/webp' ? 'webp' : 'jpg';
        const filename = `${prefix}-${Date.now()}.${ext}`;
        const fd = new FormData();
        fd.append('image', compressed.blob, filename);
        const r = await fetch(`${apiBase}/upload`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: fd
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
            throw new Error(j.message || j.error || `Upload mislukt (${r.status})`);
        }
        const url = j.imageUrl || j.url;
        if (!url) throw new Error('Geen afbeeldings-URL van server');
        return url;
    }

    function getNewsGalleryFromDom(el) {
        if (!el) return [];
        try {
            const parsed = JSON.parse(el.getAttribute('data-gallery') || '[]');
            return Array.isArray(parsed) ? parsed.filter((x) => x && x.url) : [];
        } catch {
            return [];
        }
    }

    function setNewsGalleryDom(el, items) {
        if (!el) return;
        const list = Array.isArray(items) ? items.slice(0, 8) : [];
        el.setAttribute('data-gallery', JSON.stringify(list));
        renderNewsGalleryPreview(el);
    }

    function renderNewsGalleryPreview(el) {
        if (!el) return;
        const items = getNewsGalleryFromDom(el);
        if (!items.length) {
            el.innerHTML = '<p class="form-hint" style="margin:0.5rem 0 0;">Nog geen galeriefoto’s.</p>';
            return;
        }
        el.innerHTML = items.map((item, idx) => {
            const src = String(item.url || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
            return `<div class="news-gallery-thumb" data-idx="${idx}">
                <img src="${src}" alt="">
                <div class="news-gallery-thumb-actions">
                    <button type="button" class="btn btn-secondary btn-sm" data-gal-up ${idx === 0 ? 'disabled' : ''}>↑</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-gal-down ${idx === items.length - 1 ? 'disabled' : ''}>↓</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-gal-remove>×</button>
                </div>
            </div>`;
        }).join('');
        el.querySelectorAll('.news-gallery-thumb').forEach((thumb) => {
            const idx = parseInt(thumb.getAttribute('data-idx'), 10);
            thumb.querySelector('[data-gal-remove]')?.addEventListener('click', () => {
                setNewsGalleryDom(el, getNewsGalleryFromDom(el).filter((_, i) => i !== idx));
            });
            thumb.querySelector('[data-gal-up]')?.addEventListener('click', () => {
                const list = getNewsGalleryFromDom(el);
                if (idx <= 0) return;
                [list[idx - 1], list[idx]] = [list[idx], list[idx - 1]];
                setNewsGalleryDom(el, list);
            });
            thumb.querySelector('[data-gal-down]')?.addEventListener('click', () => {
                const list = getNewsGalleryFromDom(el);
                if (idx >= list.length - 1) return;
                [list[idx], list[idx + 1]] = [list[idx + 1], list[idx]];
                setNewsGalleryDom(el, list);
            });
        });
    }

    function initNewsGalleryEditor(overlay) {
        const preview = overlay?.querySelector('#newsGalleryPreview');
        const fileInput = overlay?.querySelector('#newsGalleryFiles');
        if (!preview) return;
        renderNewsGalleryPreview(preview);
        if (!fileInput) return;
        fileInput.addEventListener('change', async () => {
            const files = Array.from(fileInput.files || []);
            fileInput.value = '';
            if (!files.length) return;
            const current = getNewsGalleryFromDom(preview);
            const room = Math.max(0, 8 - current.length);
            if (!room) {
                alert('Maximaal 8 galeriefoto’s');
                return;
            }
            for (const file of files.slice(0, room)) {
                try {
                    const url = await uploadNewsOrEventImage(file, 'news-gallery');
                    current.push({ url, alt: '' });
                    setNewsGalleryDom(preview, current);
                } catch (err) {
                    alert(err.message || 'Galerie-upload mislukt');
                    break;
                }
            }
        });
    }

    function wireNewsInlineImage(overlay) {
        const btn = overlay?.querySelector('#newsInlineImageBtn');
        const fileInput = overlay?.querySelector('#newsInlineImageFile');
        if (!btn || !fileInput) return;
        btn.addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', async () => {
            const file = fileInput.files?.[0];
            fileInput.value = '';
            if (!file) return;
            btn.disabled = true;
            try {
                const url = await uploadNewsOrEventImage(file, 'news-inline');
                insertHtmlAtCursor('newsContent', `<img src="${String(url).replace(/"/g, '&quot;')}" alt="">`);
            } catch (err) {
                alert(err.message || 'Foto uploaden mislukt');
            } finally {
                btn.disabled = false;
            }
        });
    }

    /** Multipart naar backend; organisatiemap komt uit JWT (client kan die niet overschrijven). */
    async function uploadImageFile(file) {
        if (!file || !file.type.startsWith('image/')) {
            throw new Error('Kies een afbeeldingsbestand (JPG, PNG, …).');
        }
        if (file.size > 9 * 1024 * 1024) {
            throw new Error('Bestand te groot (max. 9 MB).');
        }
        const fd = new FormData();
        fd.append('image', file, file.name);
        const r = await fetch(`${apiBase}/upload`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${token}` },
            body: fd
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
            throw new Error(j.message || j.error || `Upload mislukt (${r.status})`);
        }
        const url = j.imageUrl || j.url;
        if (!url) throw new Error('Geen afbeeldings-URL van server');
        return url;
    }

    /** PDF via backend (organisatiemap uit JWT). */
    async function uploadPdfFile(file) {
        if (!file) return null;
        if (file.type && file.type !== 'application/pdf') {
            throw new Error('Alleen PDF-bestanden zijn toegestaan.');
        }
        if (file.size > 15 * 1024 * 1024) {
            throw new Error('PDF is te groot (max 15 MB).');
        }
        const base64 = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result);
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
        const r = await fetch(`${apiBase}/upload/file`, {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({
                fileData: base64,
                filename: file.name || `document-${Date.now()}.pdf`,
                mimeType: 'application/pdf',
            }),
        });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) {
            throw new Error(j.message || j.error || 'PDF upload mislukt');
        }
        if (!j.fileUrl) throw new Error('Geen PDF-URL van server');
        return j.fileUrl;
    }

    function pdfAttachmentControlsHtml(pdfUrl, flagId) {
        if (!pdfUrl) return '';
        return `
            <input type="hidden" id="${flagId}" class="js-pdf-remove-flag" value="0">
            <div class="js-pdf-current">
                <small>Huidige PDF: <a href="${escapeHtml(pdfUrl)}" target="_blank" rel="noopener">bekijken</a></small>
                <button type="button" class="btn btn-sm btn-danger js-pdf-remove-btn">Verwijder PDF</button>
            </div>
            <p class="form-hint js-pdf-marked" hidden>
                PDF wordt verwijderd bij opslaan.
                <button type="button" class="btn btn-sm btn-secondary js-pdf-undo-btn">Ongedaan maken</button>
            </p>
        `;
    }

    function wirePdfRemoveControl(scope) {
        const root = scope?.querySelector ? scope : document;
        root.querySelectorAll('.form-group').forEach((group) => {
            const flag = group.querySelector('.js-pdf-remove-flag');
            const btn = group.querySelector('.js-pdf-remove-btn');
            if (!flag || !btn || btn.dataset.wired) return;
            btn.dataset.wired = '1';
            const current = group.querySelector('.js-pdf-current');
            const marked = group.querySelector('.js-pdf-marked');
            const undo = group.querySelector('.js-pdf-undo-btn');
            const fileInput = group.querySelector('input[type="file"][accept*="pdf"]');
            btn.addEventListener('click', () => {
                flag.value = '1';
                if (current) current.hidden = true;
                if (marked) marked.hidden = false;
                if (fileInput) fileInput.value = '';
            });
            undo?.addEventListener('click', () => {
                flag.value = '0';
                if (current) current.hidden = false;
                if (marked) marked.hidden = true;
            });
            fileInput?.addEventListener('change', () => {
                if (fileInput.files?.[0]) {
                    flag.value = '0';
                    if (current) current.hidden = false;
                    if (marked) marked.hidden = true;
                }
            });
        });
    }

    async function login(email, password) {
        const res = await fetch(`${apiBase}/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email, password })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || data.message || 'Inloggen mislukt');
        return data;
    }

    loginForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = document.getElementById('email').value.trim();
        const password = document.getElementById('password').value;
        loginError.classList.remove('show', 'login-feedback--success', 'login-feedback--error');
        const btn = loginForm.querySelector('button[type="submit"]');
        const span = btn?.querySelector('span');
        if (span) span.textContent = 'Inloggen...';
        try {
            const data = await login(email, password);
            token = data.token;
            currentUser = data.user;
            setStoredToken(token);
            const elevated = new Set(['admin', 'superadmin', 'editor']);
            if (elevated.has(String(currentUser.role || '').toLowerCase())) {
                clearStoredToken();
                token = null;
                showError('Dit account hoort in het beheerderspaneel (/admin), niet in het dashboard.');
                if (span) span.textContent = 'Inloggen';
                return;
            }
            if (!currentUser.organization_id) {
                clearStoredToken();
                token = null;
                showError('Dit account is niet gekoppeld aan een organisatie. Neem contact op met de beheerder.');
                if (span) span.textContent = 'Inloggen';
                return;
            }
            const meRes = await fetch(`${apiBase}/org/me`, { headers: authHeaders() });
            if (!meRes.ok) {
                const err = await meRes.json().catch(() => ({}));
                throw new Error(err.message || err.error || 'Geen toegang tot dashboard');
            }
            const meData = await meRes.json();
            organization = meData.organization;
            currentUser = meData.user;
            if (span) span.textContent = 'Succesvol!';
            showError('Je bent ingelogd.', false);
            await new Promise((r) => setTimeout(r, 450));
            loginError.classList.remove('show', 'login-feedback--success', 'login-feedback--error');
            loginScreen.classList.remove('active');
            mainScreen.classList.add('active');
            paintOrgIdentity();
            loadNews();
            openSectionFromHash();
            loadEvents();
            loadProfile();
            loadOverview();
            loadDashboardBanner();
            if (span) span.textContent = 'Inloggen';
        } catch (err) {
            showError(err.message || 'Inloggen mislukt');
            if (span) span.textContent = 'Inloggen';
        }
    });

    logoutBtn?.addEventListener('click', () => {
        token = null;
        currentUser = null;
        organization = null;
        clearStoredToken();
        mainScreen.classList.remove('active');
        loginScreen.classList.add('active');
        showAuthPanel('login');
        clearForgotResetMessages();
        document.getElementById('email').value = '';
        document.getElementById('password').value = '';
        const loginSubmitSpan = loginForm?.querySelector('button[type="submit"] span');
        if (loginSubmitSpan) loginSubmitSpan.textContent = 'Inloggen';
        loginError.classList.remove('show', 'login-feedback--success', 'login-feedback--error');
        if (userInfo) userInfo.innerHTML = '';
        if (orgRegisterError) {
            orgRegisterError.textContent = '';
            orgRegisterError.classList.remove('show');
        }
    });

    document.querySelectorAll('.nav-item[data-section]').forEach(el => {
        el.addEventListener('click', () => {
            navigateToSection(el.getAttribute('data-section'));
        });
    });

    function initSidebarToggle() {
        const toggle = document.getElementById('sidebarToggle');
        const backdrop = document.getElementById('sidebarBackdrop');
        if (!mainScreen || !toggle) return;

        const mq = window.matchMedia('(max-width: 768px)');

        const setOpen = (open) => {
            mainScreen.classList.toggle('sidebar-open', open);
            toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
            toggle.setAttribute('aria-label', open ? 'Menu sluiten' : 'Menu openen');
            if (backdrop) backdrop.setAttribute('aria-hidden', open ? 'false' : 'true');
            document.body.style.overflow = open && mq.matches ? 'hidden' : '';
        };

        const close = () => setOpen(false);

        toggle.addEventListener('click', (e) => {
            e.stopPropagation();
            setOpen(!mainScreen.classList.contains('sidebar-open'));
        });

        if (backdrop) backdrop.addEventListener('click', close);

        document.querySelectorAll('.nav-item[data-section]').forEach((el) => {
            el.addEventListener('click', () => {
                if (mq.matches) close();
            });
        });

        window.addEventListener('resize', () => {
            if (!mq.matches) close();
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && mainScreen.classList.contains('sidebar-open')) close();
        });
    }

    initSidebarToggle();

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        refreshReactionsNavDot();
    });
    setInterval(() => refreshReactionsNavDot(), 20000);

    function followersSeenStorageKey(orgId) {
        return `holwert_followers_seen_${orgId}`;
    }

    function getSeenFollowersCount(orgId) {
        if (!orgId) return null;
        const stored = localStorage.getItem(followersSeenStorageKey(orgId));
        if (stored != null) return parseInt(stored, 10) || 0;
        const legacy = localStorage.getItem(`holwert_followers_${orgId}`);
        if (legacy != null) return parseInt(legacy, 10) || 0;
        return null;
    }

    function setSeenFollowersCount(orgId, count) {
        if (!orgId) return;
        localStorage.setItem(followersSeenStorageKey(orgId), String(count));
    }

    function updateFollowersNavDot(currentCount) {
        const orgId = organization?.id;
        const dot = document.getElementById('followersNavDot');
        const navItem = document.querySelector('.nav-item[data-section="followers"]');
        if (!orgId || !dot) return;

        let seen = getSeenFollowersCount(orgId);
        if (seen === null) {
            setSeenFollowersCount(orgId, currentCount);
            seen = currentCount;
        }

        const hasNew = currentCount > seen;
        dot.hidden = !hasNew;
        if (navItem) {
            navItem.setAttribute('title', hasNew ? 'Nieuwe volgers' : '');
        }
    }

    function markFollowersAsSeen(currentCount) {
        const orgId = organization?.id;
        if (!orgId) return;
        setSeenFollowersCount(orgId, currentCount);
        updateFollowersNavDot(currentCount);
    }

    function reactionsSeenStorageKey(orgId) {
        return `holwert_reactions_seen_id_${orgId}`;
    }

    function getSeenReactionId(orgId) {
        if (!orgId) return null;
        const stored = localStorage.getItem(reactionsSeenStorageKey(orgId));
        if (stored == null) return null;
        const n = parseInt(stored, 10);
        return Number.isNaN(n) ? null : n;
    }

    function setSeenReactionId(orgId, id) {
        if (!orgId) return;
        localStorage.setItem(reactionsSeenStorageKey(orgId), String(id || 0));
    }

    function latestReactionId(list) {
        return (list || []).reduce((max, item) => Math.max(max, Number(item.id) || 0), 0);
    }

    function applyReactionsNavDot(latestId) {
        const orgId = organization?.id;
        const dot = document.getElementById('reactionsNavDot');
        const navItem = document.querySelector('.nav-item[data-section="reactions"]');
        if (!orgId || !dot) return;
        const seen = getSeenReactionId(orgId);
        const hasNew = latestId > 0 && (seen === null || latestId > seen);
        dot.hidden = !hasNew;
        dot.setAttribute('aria-hidden', hasNew ? 'false' : 'true');
        if (navItem) navItem.setAttribute('title', hasNew ? 'Nieuwe reacties' : '');
    }

    function markReactionsAsSeen(latestId) {
        const orgId = organization?.id;
        if (!orgId) return;
        const seen = getSeenReactionId(orgId) || 0;
        setSeenReactionId(orgId, Math.max(seen, latestId || 0));
        applyReactionsNavDot(latestId || 0);
    }

    async function refreshReactionsNavDot() {
        if (!token || !organization?.id) return;
        if (document.getElementById('reactions')?.classList.contains('active')) return;
        try {
            const res = await fetch(`${apiBase}/org/reactions`, { headers: authHeaders() });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) return;
            const list = Array.isArray(data.reactions) ? data.reactions : [];
            applyReactionsNavDot(latestReactionId(list));
        } catch (_) { /* bolletje is extra, de lijst blijft leidend */ }
    }

    function navigateToSection(sectionId) {
        if (!sectionId) return;
        document.querySelectorAll('.nav-item').forEach(n => {
            n.classList.toggle('active', n.getAttribute('data-section') === sectionId);
        });
        document.querySelectorAll('.content-section').forEach(s => s.classList.remove('active'));
        const section = document.getElementById(sectionId);
        if (section) section.classList.add('active');
        if (sectionId === 'followers') loadFollowers();
        if (sectionId === 'overview') loadOverview();
        if (sectionId === 'profile-blocks') loadProfileBlocks();
        if (sectionId === 'reactions') loadReactions();
        if (window.history && window.history.replaceState) {
            const base = window.location.pathname + window.location.search;
            window.history.replaceState(null, '', base + '#' + sectionId);
        }
    }

    function openSectionFromHash() {
        const id = (window.location.hash || '').replace(/^#/, '');
        if (!id || !document.getElementById(id)?.classList.contains('content-section')) return;
        navigateToSection(id);
    }

    async function loadReactions() {
        const container = document.getElementById('reactionsContent');
        if (!container) return;
        container.innerHTML = '<p class="form-hint state-message">Reacties laden…</p>';
        try {
            const res = await fetch(`${apiBase}/org/reactions`, { headers: authHeaders() });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || data.error || 'Laden mislukt');
            const list = Array.isArray(data.reactions) ? data.reactions : [];
            markReactionsAsSeen(latestReactionId(list));
            if (!list.length) {
                const orgName = organization?.name ? escapeHtml(organization.name) : 'deze organisatie';
                container.innerHTML = `<p class="empty-message">Nog geen reacties voor ${orgName}. Zet bij een nieuwsbericht “Reageren open” aan. Reacties van een ander bericht verschijnen alleen in het dashboard van die organisatie.</p>`;
                return;
            }
            const groups = new Map();
            list.forEach((item) => {
                const key = String(item.news_id);
                if (!groups.has(key)) {
                groups.set(key, {
                    newsId: item.news_id,
                    title: item.news_title || 'Nieuwsbericht',
                    open: !!item.reactions_open,
                    items: [],
                });
                }
                groups.get(key).items.push(item);
            });
            container.innerHTML = [...groups.values()].map((group) => `
                <article class="reaction-group">
                    <div class="reaction-group__head">
                        <h3>${escapeHtml(group.title)}</h3>
                        <div class="action-buttons">
                            <button type="button" class="btn-icon btn-view" data-preview-news-from-reaction="${group.newsId}" title="Bekijken" aria-label="Bekijken"><i class="fas fa-eye"></i></button>
                            <button type="button" class="btn-icon btn-edit" data-edit-news-from-reaction="${group.newsId}" title="Bewerken" aria-label="Bewerken"><i class="fas fa-edit"></i></button>
                        </div>
                    </div>
                    <p class="form-hint">${group.open ? 'Reageren staat open' : 'Reageren staat dicht'} · ${group.items.length} reactie${group.items.length === 1 ? '' : 's'}</p>
                    <ul class="reaction-list">
                        ${group.items.map((item) => {
                            const when = item.created_at ? new Date(item.created_at).toLocaleString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
                            const photo = item.image_url
                                ? `<p><a href="${escapeHtml(item.image_url)}" target="_blank" rel="noopener">Foto bekijken</a></p>`
                                : '';
                            return `<li class="reaction-item">
                                <div class="reaction-item__head">
                                    <strong>${escapeHtml(item.author_name || 'Inwoner')}</strong>
                                    <span>${escapeHtml(item.author_email || '')}</span>
                                    <time>${escapeHtml(when)}</time>
                                </div>
                                <p class="reaction-item__body">${escapeHtml(item.body || '')}</p>
                                ${photo}
                                <button type="button" class="btn btn-secondary" data-delete-reaction="${item.id}">Verwijderen</button>
                            </li>`;
                        }).join('')}
                    </ul>
                </article>
            `).join('');
            container.querySelectorAll('[data-preview-news-from-reaction]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const newsId = parseInt(btn.getAttribute('data-preview-news-from-reaction'), 10);
                    if (newsId) openNewsModal(newsId, true);
                });
            });
            container.querySelectorAll('[data-edit-news-from-reaction]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const newsId = parseInt(btn.getAttribute('data-edit-news-from-reaction'), 10);
                    if (newsId) openNewsModal(newsId, false);
                });
            });
            container.querySelectorAll('[data-delete-reaction]').forEach((btn) => {
                btn.addEventListener('click', () => deleteReaction(btn.getAttribute('data-delete-reaction')));
            });
        } catch (err) {
            container.innerHTML = `<p class="empty-message">${escapeHtml(err.message || 'Laden mislukt')}</p>`;
        }
    }

    async function deleteReaction(id) {
        if (!id || !confirm('Deze reactie verwijderen?')) return;
        try {
            const res = await fetch(`${apiBase}/org/reactions/${id}`, { method: 'DELETE', headers: authHeaders() });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || data.error || 'Verwijderen mislukt');
            loadReactions();
        } catch (err) {
            alert(err.message || 'Verwijderen mislukt');
        }
    }

    async function loadFollowers() {
        const container = document.getElementById('followersContent');
        if (!container) return;
        container.innerHTML = '<p class="form-hint state-message">Volgers laden…</p>';
        try {
            const res = await fetch(`${apiBase}/org/followers?limit=500`, { headers: authHeaders() });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.message || data.error || 'Laden mislukt');

            const list = Array.isArray(data.followers) ? data.followers : [];
            const count = data.count ?? list.length;

            markFollowersAsSeen(count);

            if (!list.length) {
                container.innerHTML = `
                    <p class="form-hint followers-privacy-hint">Nog niemand volgt jullie organisatie in de app. Zodra inwoners op «volgen» tikken, verschijnen ze hier (alleen voornaam).</p>
                    <p class="empty-message">0 volgers</p>`;
                return;
            }

            container.innerHTML = `
                <p class="form-hint followers-privacy-hint">${count} volger${count === 1 ? '' : 's'} in de app. We tonen alleen voornaam en sinds wanneer iemand volgt — geen e-mailadressen.</p>
                <ul class="followers-list">
                    ${list.map((f) => {
                        const name = (f.first_name && String(f.first_name).trim()) || 'App-gebruiker';
                        const since = f.followed_at
                            ? new Date(f.followed_at).toLocaleDateString('nl-NL', { day: 'numeric', month: 'long', year: 'numeric' })
                            : '—';
                        return `<li class="followers-list-item">
                            <span class="followers-list-name"><i class="fas fa-user" aria-hidden="true"></i> ${escapeHtml(name)}</span>
                            <span class="followers-list-since">Volgt sinds ${escapeHtml(since)}</span>
                        </li>`;
                    }).join('')}
                </ul>`;
        } catch (err) {
            container.innerHTML = `<p class="form-hint state-message state-message--error">Kon volgers niet laden: ${escapeHtml(err.message || 'onbekende fout')}</p>`;
        }
    }

    async function loadNews() {
        const container = document.getElementById('newsList');
        if (!container) return;
        try {
            const res = await fetch(`${apiBase}/org/news?limit=50&_=${Date.now()}`, {
                headers: authHeaders(),
                cache: 'no-store',
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Laden mislukt');
            const list = data.news || [];
            container.innerHTML = list.length
                ? `<div class="desktop-view">
                    <table class="data-table"><thead><tr><th>Titel</th><th>Onderwerp</th><th>Status</th><th title="Aantal keer geopend">Geopend</th><th title="Unieke ingelogde accounts">Gebruiker</th><th>Datum</th><th class="cell-actions">Acties</th></tr></thead><tbody>${
                    list.map(n => `<tr>
                        <td>${escapeHtml(n.title || '')}</td>
                        <td>${escapeHtml(newsCategoryLabel(n.category, n.custom_category))}</td>
                        <td><span class="list-card-status ${newsPublishStatus(n).className}">${newsPublishStatus(n).label}</span></td>
                        <td>${Number(n.open_count) || 0}</td>
                        <td>${Number(n.user_open_count) || 0}</td>
                        <td>${n.published_at ? new Date(n.published_at).toLocaleDateString('nl-NL') : '-'}</td>
                        <td class="cell-actions">
                            <div class="action-buttons">
                                <button type="button" class="btn-icon btn-view" data-preview-news="${n.id}" title="Preview" aria-label="Preview"><i class="fas fa-eye"></i></button>
                                <button type="button" class="btn-icon btn-edit" data-edit-news="${n.id}" title="Bewerken" aria-label="Bewerken"><i class="fas fa-edit"></i></button>
                                <button type="button" class="btn-icon btn-delete" data-delete-news="${n.id}" data-news-title="${encodeURIComponent(n.title || '')}" title="Verwijderen" aria-label="Verwijderen"><i class="fas fa-trash"></i></button>
                            </div>
                        </td>
                    </tr>`).join('')
                }</tbody></table>
                </div>
                <div class="mobile-cards-container mobile-view">${
                    list.map(n => {
                        const dateStr = n.published_at
                            ? new Date(n.published_at).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' })
                            : 'Geen datum';
                        const st = newsPublishStatus(n);
                        const category = escapeHtml(newsCategoryLabel(n.category, n.custom_category));
                        return `<div class="list-card">
                            <div class="list-card-title">${escapeHtml(n.title || '')}</div>
                            <div class="list-card-meta">
                                <span>${dateStr}</span>
                                <span class="list-card-meta-sep" aria-hidden="true">·</span>
                                <span>${category}</span>
                                <span class="list-card-meta-sep" aria-hidden="true">·</span>
                                <span class="list-card-status ${st.className}">${st.label}</span>
                                <span class="list-card-meta-sep" aria-hidden="true">·</span>
                                <span title="Aantal keer geopend">Geopend ${Number(n.open_count) || 0}</span>
                                <span class="list-card-meta-sep" aria-hidden="true">·</span>
                                <span title="Unieke ingelogde accounts">Gebruiker ${Number(n.user_open_count) || 0}</span>
                            </div>
                            <div class="list-card-actions">
                                <button type="button" class="btn-icon btn-view" data-preview-news="${n.id}" title="Preview" aria-label="Preview"><i class="fas fa-eye"></i></button>
                                <button type="button" class="btn-icon btn-edit" data-edit-news="${n.id}" title="Bewerken" aria-label="Bewerken"><i class="fas fa-edit"></i></button>
                                <button type="button" class="btn-icon btn-delete" data-delete-news="${n.id}" data-news-title="${encodeURIComponent(n.title || '')}" title="Verwijderen" aria-label="Verwijderen"><i class="fas fa-trash"></i></button>
                            </div>
                        </div>`;
                    }).join('')
                }</div>`
                : '<p class="empty-message">Nog geen nieuwsartikelen.</p>';
            container.querySelectorAll('[data-preview-news]').forEach(b => {
                b.addEventListener('click', () => openNewsModal(parseInt(b.getAttribute('data-preview-news'), 10), true));
            });
            container.querySelectorAll('[data-edit-news]').forEach(b => {
                b.addEventListener('click', () => openNewsModal(parseInt(b.getAttribute('data-edit-news'), 10), false));
            });
            container.querySelectorAll('[data-delete-news]').forEach(b => {
                b.addEventListener('click', () => {
                    const id = parseInt(b.getAttribute('data-delete-news'), 10);
                    const t = b.getAttribute('data-news-title') || '';
                    deleteOrgNews(id, t);
                });
            });
        } catch (e) {
            container.innerHTML = `<p class="empty-message">Fout: ${e.message}</p>`;
        }
    }

    async function deleteOrgNews(newsId, encodedTitle) {
        const title = encodedTitle ? decodeURIComponent(encodedTitle) : 'dit artikel';
        if (!confirm(`Weet je zeker dat je "${title}" wilt verwijderen? Dit kan niet ongedaan worden gemaakt.`)) return;
        try {
            const r = await fetch(`${apiBase}/org/news/${newsId}`, { method: 'DELETE', headers: authHeaders() });
            const j = await r.json().catch(() => ({}));
            if (!r.ok) { alert(j.message || j.error || 'Verwijderen mislukt'); return; }
            document.querySelector(`[data-delete-news="${newsId}"]`)?.closest('tr')?.remove();
            await loadNews();
        } catch (err) {
            alert(err.message || 'Verwijderen mislukt');
        }
    }

    document.getElementById('addNewsBtn')?.addEventListener('click', () => openNewsModal(null, false));

    function openNewsModal(id, isPreview = false) {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay show';
        const ro = isPreview ? 'readonly' : '';
        const dis = isPreview ? 'disabled' : '';
        const load = async () => {
            let article = null;
            if (id) {
                const r = await fetch(`${apiBase}/org/news/${id}`, { headers: authHeaders() });
                const d = await r.json();
                if (r.ok) article = d.article;
            }
            let eventsForLink = [];
            try {
                const er = await fetch(`${apiBase}/org/events?limit=200`, { headers: authHeaders() });
                const ed = await er.json().catch(() => ({}));
                if (er.ok) {
                    eventsForLink = (ed.events || []).map((ev) => {
                        let when = '';
                        try {
                            when = ev.event_date
                                ? new Date(ev.event_date).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' })
                                : '';
                        } catch (_) {}
                        return {
                            ...ev,
                            _label: `${when ? when + ' · ' : ''}${ev.title || ('#' + ev.id)}`,
                        };
                    });
                }
            } catch (_) {}
            if (article?.linked_event_id && !article.linked_event) {
                const fromList = eventsForLink.find((e) => String(e.id) === String(article.linked_event_id));
                if (fromList) {
                    article.linked_event = fromList;
                } else {
                    try {
                        const evOne = await fetch(`${apiBase}/org/events/${article.linked_event_id}`, { headers: authHeaders() });
                        const evOneData = await evOne.json().catch(() => ({}));
                        if (evOne.ok && evOneData.event) article.linked_event = evOneData.event;
                    } catch (_) {}
                }
            }
            if (isPreview) {
                const when = article?.published_at
                    ? new Date(article.published_at).toLocaleString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
                    : 'Geen datum';
                const status = newsPublishStatus(article).label;
                const reactions = article?.reactions_open ? 'Reageren staat open' : 'Reageren staat dicht';
                const source = article?.source_name
                    ? `<p class="news-preview-meta">Bron: ${article.source_url ? `<a href="${escapeHtml(article.source_url)}" target="_blank" rel="noopener">${escapeHtml(article.source_name)}</a>` : escapeHtml(article.source_name)}</p>`
                    : '';
                const video = article?.youtube_url
                    ? `<p class="news-preview-meta"><a href="${escapeHtml(article.youtube_url)}" target="_blank" rel="noopener">Video bekijken</a></p>`
                    : '';
                const pdf = article?.pdf_url
                    ? `<p class="news-preview-meta"><a href="${escapeHtml(article.pdf_url)}" target="_blank" rel="noopener">PDF openen</a></p>`
                    : '';
                const agenda = newsPreviewLinkedEventHtml(article, eventsForLink);
                overlay.innerHTML = `
                    <div class="modal-content">
                        <div class="modal-header">
                            <h3>Artikel bekijken</h3>
                            <button type="button" class="modal-close">&times;</button>
                        </div>
                        <div class="modal-body">
                            <p class="news-preview-kicker">${escapeHtml(newsCategoryLabel(article?.category, article?.custom_category))} · ${escapeHtml(when)} · ${status} · ${reactions} · Geopend ${Number(article?.open_count) || 0} · Gebruiker ${Number(article?.user_open_count) || 0}</p>
                            <h4 class="news-preview-title">${escapeHtml(article?.title || 'Artikel')}</h4>
                            ${previewThumbHtml(article?.image_url, article?.title || '')}
                            <div class="news-preview-body"></div>
                            ${agenda}${source}${video}${pdf}
                        </div>
                        <div class="modal-footer">
                            <button type="button" class="btn btn-secondary modal-close-btn">Sluiten</button>
                        </div>
                    </div>`;
                const body = overlay.querySelector('.news-preview-body');
                const safeHtml = preparePreviewHtml(article?.content || '');
                if (body) body.innerHTML = safeHtml || '<p class="form-hint">Geen inhoud</p>';
                overlay.querySelector('.modal-close')?.addEventListener('click', () => overlay.remove());
                overlay.querySelector('.modal-close-btn')?.addEventListener('click', () => overlay.remove());
                return;
            }
            const imgPreview = previewThumbHtml(article?.image_url);
            const titleHtml = isPreview ? 'Artikel bekijken' : (article ? 'Artikel bewerken' : 'Nieuw artikel');
            const galleryInitial = Array.isArray(article?.gallery) ? article.gallery : [];
            const editorToolbar = isPreview ? '' : `<div class="editor-toolbar">
                <button type="button" class="editor-btn" onclick="adminFormatText('newsContent','bold')" title="Vet"><b>B</b></button>
                <button type="button" class="editor-btn" onclick="adminFormatText('newsContent','italic')" title="Cursief"><i>I</i></button>
                <button type="button" class="editor-btn" onclick="adminFormatText('newsContent','link')" title="Link">&#128279;</button>
                <button type="button" class="editor-btn" id="newsInlineImageBtn" title="Foto in tekst"><i class="fas fa-image"></i></button>
                <input type="file" id="newsInlineImageFile" accept="image/*" style="display:none">
            </div>
            <small class="form-hint">Selecteer tekst en klik een knop om op te maken. Foto-icoon plaatst een afbeelding in de tekst.</small>`;
            const galleryEditorHtml = !NEWS_GALLERY_UI_ENABLED
                ? ''
                : (!isPreview
                    ? `<div class="form-group">
                        <label>Fotogalerij (onder de tekst)</label>
                        <input type="file" id="newsGalleryFiles" accept="image/*" multiple>
                        <p class="form-hint">Max. 8 foto’s. Worden onder het artikel in de app getoond (los van de hero-afbeelding).</p>
                        <div id="newsGalleryPreview" class="news-gallery-preview" data-gallery="${escapeHtml(JSON.stringify(galleryInitial))}"></div>
                   </div>`
                    : (galleryInitial.length
                        ? `<p class="form-hint">Galerie: ${galleryInitial.length} foto’s</p>`
                        : '<p class="form-hint">Geen galerie</p>'));
            const publishedAtValue = article?.published_at
                ? toDatetimeInputValue(article.published_at)
                : '';
            const selectedCategory = article?.category || 'dorpsnieuws';
            const categoryFieldsHtml = !isPreview
                ? `<div class="form-group">
                        <label for="newsCategory">Onderwerp / categorie</label>
                        <select id="newsCategory">
                            ${NEWS_CATEGORIES.map((cat) => `<option value="${cat.id}" ${selectedCategory === cat.id ? 'selected' : ''}>${cat.label}</option>`).join('')}
                        </select>
                   </div>
                   <div class="form-group${selectedCategory === 'overig' ? '' : ' form-group--hidden'}" id="newsCustomCategoryGroup">
                        <label for="newsCustomCategory">Eigen onderwerp</label>
                        <input type="text" id="newsCustomCategory" maxlength="100" placeholder="bijv. Jaarverslag, Weersverwachting" value="${escapeHtml(article?.custom_category || '')}">
                        <p class="form-hint">Wordt boven het artikel in de app getoond (alleen bij Overig).</p>
                   </div>`
                : `<div class="form-group">
                        <label>Onderwerp</label>
                        <p class="readonly-value">${escapeHtml(newsCategoryLabel(article?.category, article?.custom_category))}</p>
                   </div>`;
            const imageEditable = !isPreview
                ? `${imgPreview}
                            <input type="file" id="newsImageFile" accept="image/*">
                            <p class="form-hint">Optioneel: JPG, PNG of WebP, max. 9 MB. Wordt als WebP opgeslagen (JPEG als fallback).</p>
                            <div class="form-group__sub">
                                <label for="newsImageUrlInput">Of afbeeldings-URL (https)</label>
                                <input type="url" id="newsImageUrlInput" placeholder="https://..." value="${escapeHtml(article?.image_url || '')}">
                            </div>`
                : (imgPreview || '<p class="form-hint">Geen afbeelding</p>');
            overlay.innerHTML = `
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>${titleHtml}</h3>
                        <button type="button" class="modal-close">&times;</button>
                    </div>
                    <div class="modal-body">
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-newspaper" aria-hidden="true"></i> Basis</h4>
                                <p class="form-block__intro">Titel en onderwerp van het bericht.</p>
                            </div>
                            <div class="form-group">
                                <label for="newsTitle">Titel *</label>
                                <input type="text" id="newsTitle" value="${escapeHtml(article?.title || '')}" required ${ro}>
                            </div>
                            ${categoryFieldsHtml}
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-align-left" aria-hidden="true"></i> Inhoud</h4>
                                <p class="form-block__intro">De tekst van het artikel zoals die in de app verschijnt.</p>
                            </div>
                            <div class="form-group">
                                <label for="newsContent">Inhoud *</label>
                                ${editorToolbar}
                                <textarea id="newsContent" rows="6" required ${ro}>${escapeHtml(article?.content || '')}</textarea>
                            </div>
                            ${galleryEditorHtml}
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-image" aria-hidden="true"></i> Media</h4>
                                <p class="form-block__intro">Afbeelding, optionele video en PDF-bijlage.</p>
                            </div>
                            <div class="form-group">
                                <label>Afbeelding</label>
                                ${imageEditable}
                            </div>
                            <div class="form-group">
                                <label>Video (optioneel)</label>
                                ${!isPreview
                                    ? `<input type="url" id="newsYoutubeUrl" placeholder="YouTube, Shorts of Instagram-reel/post" value="${escapeHtml(article?.youtube_url || '')}">
                                       <p class="form-hint">Plak een YouTube-, Shorts- of Instagram-link. Die video wordt als Hero getoond in de app (vervangt de afbeelding).</p>`
                                    : (article?.youtube_url
                                        ? `<a href="${escapeHtml(article.youtube_url)}" target="_blank" rel="noopener">${escapeHtml(article.youtube_url)}</a>`
                                        : '<p class="form-hint">Geen video</p>')
                                }
                            </div>
                            <div class="form-group">
                                <label>PDF-bijlage (optioneel)</label>
                                ${!isPreview
                                    ? `<input type="file" id="newsPdfFile" accept="application/pdf,.pdf">
                                       <p class="form-hint">Wordt in de app als downloadlink onder het artikel getoond (max 15 MB).</p>
                                       ${pdfAttachmentControlsHtml(article?.pdf_url, 'newsPdfRemove')}`
                                    : (article?.pdf_url
                                        ? `<a href="${escapeHtml(article.pdf_url)}" target="_blank" rel="noopener">PDF openen</a>`
                                        : '<p class="form-hint">Geen PDF</p>')
                                }
                            </div>
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-calendar-alt" aria-hidden="true"></i> Agenda</h4>
                                <p class="form-block__intro">Optioneel. Toont onder het artikel in de app een aanklikbaar agenda-blok (datum, foto, titel).</p>
                            </div>
                            <div class="form-group">
                                <label for="newsLinkedEvent">Gekoppeld agendapunt</label>
                                ${!isPreview
                                    ? `<select id="newsLinkedEvent">
                                           <option value="">Geen</option>
                                           ${eventsForLink.map((ev) => `
                                               <option value="${ev.id}" ${String(article?.linked_event_id || '') === String(ev.id) ? 'selected' : ''}>
                                                   ${escapeHtml(ev._label || ev.title || ('#' + ev.id))}
                                               </option>
                                           `).join('')}
                                       </select>
                                       <p class="form-hint">Kies een agendapunt uit jullie agenda. Onder het nieuwsbericht verschijnt een agenda-kaart zoals in het overzicht.</p>`
                                    : (article?.linked_event_id
                                        ? `<p class="readonly-value">Gekoppeld agendapunt #${escapeHtml(String(article.linked_event_id))}</p>`
                                        : '<p class="form-hint">Geen agendapunt gekoppeld</p>')
                                }
                            </div>
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-link" aria-hidden="true"></i> Bronvermelding</h4>
                                <p class="form-block__intro">Optioneel. Wordt onder het artikel in de app getoond als &quot;Bron: …&quot;.</p>
                            </div>
                            <div class="form-group">
                                ${!isPreview
                                    ? `<div class="form-subfields">
                                           <div class="form-subfield">
                                               <label for="newsSourceName">Naam bron</label>
                                               <input type="text" id="newsSourceName" placeholder="bijv. NOS, Leeuwarder Courant…" value="${escapeHtml(article?.source_name || '')}">
                                           </div>
                                           <div class="form-subfield form-subfield--wide">
                                               <label for="newsSourceUrl">URL (link naar bron)</label>
                                               <input type="url" id="newsSourceUrl" placeholder="https://…" value="${escapeHtml(article?.source_url || '')}">
                                           </div>
                                       </div>`
                                    : (article?.source_name
                                        ? `<p class="readonly-value">Bron: <a href="${escapeHtml(article.source_url || '#')}" target="_blank" rel="noopener">${escapeHtml(article.source_name)}</a></p>`
                                        : '<p class="form-hint">Geen bronvermelding ingesteld. Klik op <strong>Bewerken</strong> (potlood) om naam en URL toe te voegen.</p>')
                                }
                            </div>
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-clock" aria-hidden="true"></i> Publicatie</h4>
                                <p class="form-block__intro">Wanneer het bericht live gaat, reacties en delen.</p>
                            </div>
                            <div class="form-group">
                                <label>Publicatiedatum</label>
                                <input type="datetime-local" id="newsPublishedAt" value="${publishedAtValue}" ${ro}>
                                <p class="form-hint">Leeg laten = nu. Toekomstige datum + “Gepubliceerd” = automatisch live vanaf dat moment (push ook pas dan).</p>
                            </div>
                            ${checkboxFieldHtml('newsReactionsOpen', 'Reageren open', {
                                checked: !!article?.reactions_open,
                                disabled: isPreview,
                                hint: 'Inwoners met een account kunnen in de app een reactie sturen, eventueel met een foto. Anderen zien die reacties niet.',
                            })}
                            ${checkboxFieldHtml('newsPublished', 'Gepubliceerd (of inplannen met datum hierboven)', {
                                checked: !!article?.is_published,
                                disabled: isPreview,
                                hint: 'Met een toekomstige publicatiedatum blijft het bericht verborgen tot die tijd.',
                            })}
                            ${checkboxFieldHtml('newsShowOnWebsite', 'Tonen op holwert.frl', {
                                checked: article?.show_on_website !== false && article?.show_on_website !== 0,
                                disabled: isPreview,
                                hint: 'Uit = het bericht blijft in de app, maar de website slaat het over.',
                            })}
                            ${!isPreview ? checkboxFieldHtml('newsShareFacebook', 'Na opslaan delen op Facebook', {
                                hint: 'Opent Facebook met linkpreview van dit bericht. Titel en begin van de inhoud staan op je klembord om te plakken.',
                            }) : ''}
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary modal-close-btn">${isPreview ? 'Sluiten' : 'Annuleren'}</button>
                        ${!isPreview ? '<button type="button" class="btn btn-primary" id="newsSaveBtn">Opslaan</button>' : ''}
                    </div>
                </div>`;
            overlay.querySelector('.modal-close').addEventListener('click', () => overlay.remove());
            overlay.querySelector('.modal-close-btn').addEventListener('click', () => overlay.remove());
            wirePdfRemoveControl(overlay);
            if (NEWS_GALLERY_UI_ENABLED) initNewsGalleryEditor(overlay);
            wireNewsInlineImage(overlay);
            const catSelect = overlay.querySelector('#newsCategory');
            if (catSelect) catSelect.addEventListener('change', syncNewsCustomCategoryField);
            syncNewsCustomCategoryField();
            const pubCheckbox = overlay.querySelector('#newsPublished');
            if (pubCheckbox) {
                pubCheckbox.addEventListener('change', () => syncNewsFacebookShareField(overlay));
                syncNewsFacebookShareField(overlay);
            }
            if (!isPreview) {
                overlay.querySelector('#newsSaveBtn').addEventListener('click', async () => {
                    const titleValue = document.getElementById('newsTitle').value.trim();
                    const contentValue = document.getElementById('newsContent').value.trim();
                    const contentText = contentValue.replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').trim();
                    const missingFields = [];
                    if (!titleValue) missingFields.push('Titel');
                    if (!contentText && !/<img\b/i.test(contentValue)) missingFields.push('Inhoud');
                    if (missingFields.length) {
                        alert(`Vul de volgende verplichte velden in: ${missingFields.join(', ')}`);
                        return;
                    }
                    const btn = overlay.querySelector('#newsSaveBtn');
                    const file = document.getElementById('newsImageFile')?.files?.[0];
                    let imageUrl = (document.getElementById('newsImageUrlInput')?.value || '').trim();
                    if (!imageUrl && article?.image_url) imageUrl = article.image_url;
                    let pdfUrl = article?.pdf_url || null;
                    const pdfFile = document.getElementById('newsPdfFile')?.files?.[0];
                    const removePdf = document.getElementById('newsPdfRemove')?.value === '1';
                    if (file || pdfFile) {
                        btn.disabled = true;
                        btn.textContent = 'Uploaden…';
                        try {
                            if (file) imageUrl = await uploadNewsOrEventImage(file, 'news-image');
                            if (pdfFile) pdfUrl = await uploadPdfFile(pdfFile);
                        } catch (err) {
                            alert(err.message || 'Upload mislukt');
                            btn.disabled = false;
                            btn.textContent = 'Opslaan';
                            return;
                        }
                        btn.disabled = false;
                        btn.textContent = 'Opslaan';
                    } else if (removePdf) {
                        pdfUrl = null;
                    }
                    const publishedAtInput = (document.getElementById('newsPublishedAt')?.value || '').trim();
                    const category = document.getElementById('newsCategory')?.value || 'dorpsnieuws';
                    const custom_category = category === 'overig'
                        ? ((document.getElementById('newsCustomCategory')?.value || '').trim() || null)
                        : null;
                    const linkedEvRaw = (document.getElementById('newsLinkedEvent')?.value || '').trim();
                    const payload = {
                        title: document.getElementById('newsTitle').value.trim(),
                        content: document.getElementById('newsContent').value.trim(),
                        category,
                        custom_category,
                        is_published: document.getElementById('newsPublished').checked,
                        show_on_website: document.getElementById('newsShowOnWebsite')?.checked !== false,
                        reactions_open: document.getElementById('newsReactionsOpen')?.checked === true,
                        image_url: imageUrl || null,
                        youtube_url:  (document.getElementById('newsYoutubeUrl')?.value  || '').trim() || null,
                        linked_event_id: linkedEvRaw ? parseInt(linkedEvRaw, 10) : null,
                        ...(NEWS_GALLERY_UI_ENABLED
                            ? { gallery: getNewsGalleryFromDom(document.getElementById('newsGalleryPreview')) }
                            : {}),
                        source_name: (document.getElementById('newsSourceName')?.value || '').trim() || null,
                        source_url:  (document.getElementById('newsSourceUrl')?.value  || '').trim() || null,
                        pdf_url: pdfUrl,
                        published_at: publishedAtInput || null,
                    };
                    const url = id ? `${apiBase}/org/news/${id}` : `${apiBase}/org/news`;
                    const method = id ? 'PUT' : 'POST';
                    const r = await fetch(url, { method, headers: authHeaders(), body: JSON.stringify(payload) });
                    const newsSaveJson = await r.json().catch(() => ({}));
                    if (!r.ok) { alert(newsSaveJson.message || newsSaveJson.error || 'Opslaan mislukt'); return; }
                    const shareOnFacebook = document.getElementById('newsShareFacebook')?.checked;
                    const isPublished = payload.is_published;
                    const savedId = newsSaveJson.article?.id || id;
                    overlay.remove();
                    loadNews();
                    if (document.getElementById('reactions')?.classList.contains('active')) loadReactions();
                    if (isPublished && shareOnFacebook && savedId) {
                        openFacebookShareForNews(savedId, payload.title, payload.content);
                    }
                });
            }
        };
        load();
        document.body.appendChild(overlay);
    }

    async function deleteOrgEvent(evId, encodedTitle) {
        const title = encodedTitle ? decodeURIComponent(encodedTitle) : 'dit evenement';
        if (!confirm(`Weet je zeker dat je "${title}" wilt verwijderen? Dit kan niet ongedaan worden gemaakt.`)) return;
        try {
            const r = await fetch(`${apiBase}/org/events/${evId}`, { method: 'DELETE', headers: authHeaders() });
            const j = await r.json().catch(() => ({}));
            if (!r.ok) {
                alert(j.message || j.error || 'Verwijderen mislukt');
                return;
            }
            loadEvents();
        } catch (err) {
            alert(err.message || 'Verwijderen mislukt');
        }
    }

    async function loadEvents() {
        const container = document.getElementById('eventsList');
        if (!container) return;
        try {
            const res = await fetch(`${apiBase}/org/events?limit=50`, { headers: authHeaders() });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Laden mislukt');
            const list = data.events || [];
            container.innerHTML = list.length
                ? `<div class="desktop-view">
                    <table class="data-table"><thead><tr><th>Titel</th><th>Datum</th><th>Locatie</th><th class="cell-actions">Acties</th></tr></thead><tbody>${
                    list.map(e => `<tr>
                        <td>${escapeHtml(e.title || '')}</td>
                        <td>${e.event_date ? new Date(e.event_date).toLocaleDateString('nl-NL') : '-'}</td>
                        <td>${escapeHtml(e.location || '-')}</td>
                        <td class="cell-actions">
                            <div class="action-buttons">
                                <button type="button" class="btn-icon btn-view" data-view-event="${e.id}" title="Bekijken" aria-label="Bekijken"><i class="fas fa-eye"></i></button>
                                <button type="button" class="btn-icon btn-edit" data-edit-event="${e.id}" title="Bewerken" aria-label="Bewerken"><i class="fas fa-edit"></i></button>
                                <button type="button" class="btn-icon btn-secondary" data-duplicate-event="${e.id}" title="Dupliceren" aria-label="Dupliceren"><i class="fas fa-copy"></i></button>
                                <button type="button" class="btn-icon btn-delete" data-delete-event="${e.id}" data-event-title="${encodeURIComponent(e.title || '')}" title="Verwijderen" aria-label="Verwijderen"><i class="fas fa-trash"></i></button>
                            </div>
                        </td>
                    </tr>`).join('')
                }</tbody></table>
                </div>
                <div class="mobile-cards-container mobile-view">${
                    list.map(e => {
                        const dateStr = e.event_date
                            ? new Date(e.event_date).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' })
                            : 'Geen datum';
                        const location = escapeHtml(e.location || 'Geen locatie');
                        return `<div class="list-card">
                            <div class="list-card-title">${escapeHtml(e.title || '')}</div>
                            <div class="list-card-meta">
                                <span>${dateStr}</span>
                                <span class="list-card-meta-sep" aria-hidden="true">·</span>
                                <span>${location}</span>
                            </div>
                            <div class="list-card-actions">
                                <button type="button" class="btn-icon btn-view" data-view-event="${e.id}" title="Bekijken" aria-label="Bekijken"><i class="fas fa-eye"></i></button>
                                <button type="button" class="btn-icon btn-edit" data-edit-event="${e.id}" title="Bewerken" aria-label="Bewerken"><i class="fas fa-edit"></i></button>
                                <button type="button" class="btn-icon btn-secondary" data-duplicate-event="${e.id}" title="Dupliceren" aria-label="Dupliceren"><i class="fas fa-copy"></i></button>
                                <button type="button" class="btn-icon btn-delete" data-delete-event="${e.id}" data-event-title="${encodeURIComponent(e.title || '')}" title="Verwijderen" aria-label="Verwijderen"><i class="fas fa-trash"></i></button>
                            </div>
                        </div>`;
                    }).join('')
                }</div>`
                : '<p class="empty-message">Nog geen evenementen.</p>';
            container.querySelectorAll('[data-view-event]').forEach(b => {
                b.addEventListener('click', () => openEventModal(parseInt(b.getAttribute('data-view-event'), 10), 'view'));
            });
            container.querySelectorAll('[data-edit-event]').forEach(b => {
                b.addEventListener('click', () => openEventModal(parseInt(b.getAttribute('data-edit-event'), 10), 'edit'));
            });
            container.querySelectorAll('[data-duplicate-event]').forEach(b => {
                b.addEventListener('click', () => openEventModal(parseInt(b.getAttribute('data-duplicate-event'), 10), 'duplicate'));
            });
            container.querySelectorAll('[data-delete-event]').forEach(b => {
                b.addEventListener('click', () => {
                    const id = parseInt(b.getAttribute('data-delete-event'), 10);
                    const t = b.getAttribute('data-event-title') || '';
                    deleteOrgEvent(id, t);
                });
            });
        } catch (e) {
            container.innerHTML = `<p class="empty-message">Fout: ${e.message}</p>`;
        }
    }

    document.getElementById('addEventBtn')?.addEventListener('click', () => openEventModal(null, 'edit'));

    /**
     * Zet een datum-string (MySQL "YYYY-MM-DD HH:MM:SS" of ISO met Z) om naar
     * een waarde voor <input type="datetime-local"> ZONDER UTC-conversie.
     * Evenementtijden worden als naïeve lokale Amsterdam-tijd behandeld.
     */
    function toDatetimeInputValue(val) {
        if (!val) return '';
        return String(val).replace(' ', 'T').replace(/Z$/, '').replace(/\+\d{2}:\d{2}$/, '').slice(0, 16);
    }

    /** Concept / Gepland / Gepubliceerd op basis van is_published + published_at. */
    function newsPublishStatus(article) {
        if (!article?.is_published) {
            return { label: 'Concept', className: 'status-draft' };
        }
        const at = article.published_at || article.created_at;
        const t = at ? new Date(at).getTime() : NaN;
        if (Number.isFinite(t) && t > Date.now() + 45 * 1000) {
            return { label: 'Gepland', className: 'status-scheduled' };
        }
        return { label: 'Gepubliceerd', className: 'status-published' };
    }

    /**
     * Kalenderdag als YYYY-MM-DD (zelfde logica voor datetime-local en API-datums).
     * Begint de string met een datum, dan die eerste 10 tekens (voorkomt timezone-shift).
     */
    function calendarDayKey(val) {
        if (val == null || val === '') return null;
        const s = String(val).trim();
        if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
        const d = new Date(s);
        if (Number.isNaN(d.getTime())) return null;
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    function otherEventsOnSameCalendarDay(allEvents, dayKey, excludeId) {
        if (!dayKey || !Array.isArray(allEvents) || !allEvents.length) return [];
        return allEvents.filter((ev) => {
            if (excludeId != null && Number(ev.id) === Number(excludeId)) return false;
            const k = calendarDayKey(ev.event_date);
            return k === dayKey;
        });
    }

    function refreshEventSameDayWarning(allEvents, excludeId) {
        const box = document.getElementById('eventSameDayWarning');
        const dateInput = document.getElementById('eventDate');
        if (!box || !dateInput) return;
        // Gebruik ook de einddatuminput als datetime-local nog geen volledige waarde heeft
        const rawVal = dateInput.value || document.getElementById('eventEndDate')?.value || '';
        const dayKey = calendarDayKey(rawVal);
        const others = otherEventsOnSameCalendarDay(allEvents, dayKey, excludeId);
        if (!others.length) {
            box.hidden = true;
            box.style.display = '';
            box.textContent = '';
            return;
        }
        const nameList = others.map((e) => {
            const org = e.organization_name ? ` (${escapeHtml(e.organization_name)})` : '';
            return '<em>' + escapeHtml(e.title || 'Zonder titel') + '</em>' + org;
        }).join(', ');
        box.hidden = false;
        box.style.display = 'block';
        box.innerHTML =
            '⚠️ <strong>LET OP:</strong> er staat op <strong>deze dag</strong> al een evenement in de agenda: ' +
            nameList +
            '. Je kunt dit evenement gewoon opslaan — kies bewust of je liever een andere dag pakt om meer bezoekers te trekken.';
    }

    function applyEventDuplicateDefaults(event) {
        if (!event) return event;
        const baseTitle = String(event.title || '').trim();
        return {
            ...event,
            title:
                baseTitle && !/\(kopie\)\s*$/i.test(baseTitle)
                    ? `${baseTitle} (kopie)`
                    : baseTitle || 'Evenement (kopie)',
            event_date: null,
            event_end_date: null,
        };
    }

    function openEventModal(id, mode = 'edit') {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay show';
        const isView = mode === 'view';
        const isDuplicate = mode === 'duplicate';
        const saveId = isDuplicate ? null : id;
        const load = async () => {
            let event = null;
            if (id) {
                const r = await fetch(`${apiBase}/org/events/${id}`, { headers: authHeaders() });
                const d = await r.json();
                if (r.ok) event = d.event;
            }
            if (isDuplicate && event) {
                event = applyEventDuplicateDefaults(event);
            }
            const evImg = previewThumbHtml(event?.image_url);
            const titleHtml = isView
                ? 'Evenement bekijken'
                : isDuplicate
                  ? 'Evenement dupliceren'
                  : event
                    ? 'Evenement bewerken'
                    : 'Nieuw evenement';
            const ro = isView ? 'readonly' : '';
            const dis = isView ? 'disabled' : '';
            const formatPriceInput = (v) => {
                if (v == null || v === '') return '';
                const n = typeof v === 'number' ? v : parseFloat(String(v).replace(',', '.'));
                return Number.isFinite(n) ? String(n) : '';
            };
            const imageEditable = !isView
                ? `${evImg}
                            <input type="file" id="eventImageFile" accept="image/*">
                            <p class="form-hint">Optioneel: JPG, PNG of WebP, max. 9 MB. Wordt als WebP opgeslagen (JPEG als fallback).</p>
                            <div class="form-group__sub">
                                <label for="eventImageUrlInput">Of URL</label>
                                <input type="url" id="eventImageUrlInput" placeholder="https://..." value="${escapeHtml(event?.image_url || '')}">
                            </div>`
                : (evImg || '<p class="form-hint">Geen afbeelding</p>');
            overlay.innerHTML = `
                <div class="modal-content">
                    <div class="modal-header">
                        <h3>${titleHtml}</h3>
                        <button type="button" class="modal-close">&times;</button>
                    </div>
                    <div class="modal-body">
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-align-left" aria-hidden="true"></i> Basis</h4>
                                <p class="form-block__intro">Titel en omschrijving zoals die in de app verschijnen.</p>
                            </div>
                            <div class="form-group">
                                <label>Titel</label>
                                <input type="text" id="eventTitle" value="${escapeHtml(event?.title || '')}" ${ro}>
                            </div>
                            <div class="form-group">
                                <label>Beschrijving</label>
                                <textarea id="eventDescription" rows="3" ${ro}>${escapeHtml(event?.description || '')}</textarea>
                            </div>
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-calendar-alt" aria-hidden="true"></i> Wanneer &amp; waar</h4>
                                <p class="form-block__intro">Datum, tijd en locatie van het evenement.</p>
                            </div>
                            <div class="form-row">
                                <div class="form-group">
                                    <label>Begindatum &amp; -tijd *</label>
                                    <input type="datetime-local" id="eventDate" value="${event?.event_date ? toDatetimeInputValue(event.event_date) : ''}" ${dis}>
                                    <div id="eventSameDayWarning" class="event-same-day-warning" hidden role="status" aria-live="polite"></div>
                                    ${isDuplicate ? '<p class="form-hint">Vul een nieuwe begindatum in.</p>' : ''}
                                </div>
                                <div class="form-group">
                                    <label>Einddatum &amp; -tijd</label>
                                    <input type="datetime-local" id="eventEndDate" value="${event?.event_end_date ? toDatetimeInputValue(event.event_end_date) : ''}" ${dis}>
                                    <p class="form-hint">Leeg laten voor eendaags evenement.</p>
                                </div>
                            </div>
                            <div class="form-group">
                                <label>Locatie</label>
                                <input type="text" id="eventLocation" value="${escapeHtml(event?.location || '')}" ${ro}>
                            </div>
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-image" aria-hidden="true"></i> Media</h4>
                                <p class="form-block__intro">Afbeelding en optionele PDF-bijlage voor in de app.</p>
                            </div>
                            <div class="form-group">
                                <label>Afbeelding</label>
                                ${imageEditable}
                            </div>
                            <div class="form-group">
                                <label>PDF-bijlage (optioneel)</label>
                                ${!isView
                                    ? `<input type="file" id="eventPdfFile" accept="application/pdf,.pdf">
                                       <p class="form-hint">Downloadlink onder het evenement in de app (max 15 MB).</p>
                                       ${pdfAttachmentControlsHtml(event?.pdf_url, 'eventPdfRemove')}`
                                    : (event?.pdf_url
                                        ? `<a href="${escapeHtml(event.pdf_url)}" target="_blank" rel="noopener">PDF openen</a>`
                                        : '<p class="form-hint">Geen PDF</p>')
                                }
                            </div>
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-euro-sign" aria-hidden="true"></i> Prijzen</h4>
                                <p class="form-block__intro">Optioneel. Leeg laten als het evenement gratis is of geen prijs toont.</p>
                            </div>
                            <div class="form-row">
                                <div class="form-group">
                                    <label>Prijs</label>
                                    <input type="number" id="eventPrice" min="0" step="0.01" placeholder="bijv. 12.50" value="${formatPriceInput(event?.price)}" ${ro}>
                                </div>
                                <div class="form-group">
                                    <label>Voorverkoop</label>
                                    <input type="number" id="eventPresalePrice" min="0" step="0.01" placeholder="bijv. 10.00" value="${formatPriceInput(event?.presale_price)}" ${ro}>
                                    <p class="form-hint">Alleen zichtbaar in de app als ingevuld.</p>
                                </div>
                            </div>
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-ticket-alt" aria-hidden="true"></i> Tickets</h4>
                                <p class="form-block__intro">Optionele knop in de app voor ticketverkoop.</p>
                            </div>
                            <div class="form-group">
                                <label>Link</label>
                                ${!isView
                                    ? `<input type="text" inputmode="url" autocomplete="url" id="eventTicketUrl" placeholder="https://…" value="${escapeHtml(event?.ticket_url || '')}">
                                       <p class="form-hint">Mag met of zonder https://.</p>`
                                    : (event?.ticket_url
                                        ? `<a href="${escapeHtml(event.ticket_url)}" target="_blank" rel="noopener">${escapeHtml(event.ticket_url)}</a>`
                                        : '<p class="form-hint">Geen ticketlink</p>')
                                }
                            </div>
                            <div class="form-group">
                                <label>Tekst op de knop</label>
                                ${!isView
                                    ? `<input type="text" id="eventTicketLabel" placeholder="Koop hier de tickets" value="${escapeHtml(event?.ticket_label || '')}">`
                                    : `<p>${escapeHtml(event?.ticket_label || 'Koop hier de tickets')}</p>`
                                }
                            </div>
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-external-link-alt" aria-hidden="true"></i> Meer informatie</h4>
                                <p class="form-block__intro">Apart van tickets: grijze knop in de app, zoals bronvermelding bij nieuws.</p>
                            </div>
                            <div class="form-group">
                                <label>Link</label>
                                ${!isView
                                    ? `<input type="text" inputmode="url" autocomplete="url" id="eventMoreInfoUrl" placeholder="https://…" value="${escapeHtml(event?.more_info_url || '')}">
                                       <p class="form-hint">Mag met of zonder https://.</p>`
                                    : (event?.more_info_url
                                        ? `<a href="${escapeHtml(event.more_info_url)}" target="_blank" rel="noopener">${escapeHtml(event.more_info_url)}</a>`
                                        : '<p class="form-hint">Geen meer-informatielink</p>')
                                }
                            </div>
                            <div class="form-group">
                                <label>Tekst op de knop</label>
                                ${!isView
                                    ? `<input type="text" id="eventMoreInfoLabel" placeholder="Meer informatie" value="${escapeHtml(event?.more_info_label || '')}">`
                                    : `<p>${escapeHtml(event?.more_info_label || 'Meer informatie')}</p>`
                                }
                            </div>
                        </div>
                    </div>
                    <div class="modal-footer">
                        ${isView
                            ? '<button type="button" class="btn btn-primary modal-close-btn">Sluiten</button>'
                            : '<button type="button" class="btn btn-secondary modal-close-btn">Annuleren</button>\n                        <button type="button" class="btn btn-primary" id="eventSaveBtn">Opslaan</button>'}
                    </div>
                </div>`;
            overlay.querySelector('.modal-close').addEventListener('click', () => overlay.remove());
            overlay.querySelector('.modal-close-btn').addEventListener('click', () => overlay.remove());
            wirePdfRemoveControl(overlay);

            // Haal ALLE events van ALLE organisaties op voor de overlap-check.
            // Gebruik de publieke /api/events route (geen auth vereist, max 500 items).
            let allOrgEvents = [];
            try {
                const allRes = await fetch(`${apiBase}/events?limit=500`);
                if (allRes.ok) allOrgEvents = (await allRes.json()).events || [];
            } catch (e) { /* geen melding; waarschuwing werkt dan niet */ }

            const dateInputEl = document.getElementById('eventDate');
            const endDateInputEl = document.getElementById('eventEndDate');
            const runSameDayCheck = () => refreshEventSameDayWarning(allOrgEvents, saveId);
            if (!isView && dateInputEl) {
                dateInputEl.addEventListener('input', runSameDayCheck);
                dateInputEl.addEventListener('change', runSameDayCheck);
                if (endDateInputEl) {
                    endDateInputEl.addEventListener('input', runSameDayCheck);
                    endDateInputEl.addEventListener('change', runSameDayCheck);
                }
                runSameDayCheck();
                if (isDuplicate && dateInputEl) {
                    setTimeout(() => dateInputEl.focus(), 150);
                }
            }

            if (!isView) {
                overlay.querySelector('#eventSaveBtn').addEventListener('click', async () => {
                    const btn = overlay.querySelector('#eventSaveBtn');
                    const originalBtnText = btn?.textContent || 'Opslaan';
                    try {
                        if (btn) {
                            btn.disabled = true;
                            btn.textContent = 'Opslaan…';
                        }
                        const file = document.getElementById('eventImageFile')?.files?.[0];
                        let imageUrl = (document.getElementById('eventImageUrlInput')?.value || '').trim();
                        if (!imageUrl && event?.image_url) imageUrl = event.image_url;
                        let pdfUrl = event?.pdf_url || null;
                        const pdfFile = document.getElementById('eventPdfFile')?.files?.[0];
                        const removePdf = document.getElementById('eventPdfRemove')?.value === '1';
                        if (file || pdfFile) {
                            if (btn) btn.textContent = 'Uploaden…';
                            try {
                                if (file) imageUrl = await uploadNewsOrEventImage(file, 'event-image');
                                if (pdfFile) pdfUrl = await uploadPdfFile(pdfFile);
                            } catch (err) {
                                showToast(err.message || 'Upload mislukt', 'error');
                                return;
                            }
                        } else if (removePdf) {
                            pdfUrl = null;
                        }
                        const rawEndDate = overlay.querySelector('#eventEndDate')?.value || '';
                        const rawPrice = overlay.querySelector('#eventPrice')?.value ?? '';
                        const rawPresale = overlay.querySelector('#eventPresalePrice')?.value ?? '';
                        const titleVal = (overlay.querySelector('#eventTitle')?.value || '').trim();
                        const dateVal = overlay.querySelector('#eventDate')?.value || null;
                        if (!titleVal || !dateVal) {
                            showToast('Titel en begindatum zijn verplicht.', 'error');
                            return;
                        }
                        let ticketUrl = (overlay.querySelector('#eventTicketUrl')?.value || '').trim();
                        if (ticketUrl && !/^https?:\/\//i.test(ticketUrl)) ticketUrl = `https://${ticketUrl}`;
                        let moreInfoUrl = (overlay.querySelector('#eventMoreInfoUrl')?.value || '').trim();
                        if (moreInfoUrl && !/^https?:\/\//i.test(moreInfoUrl)) moreInfoUrl = `https://${moreInfoUrl}`;
                        const parsePrice = (raw) => {
                            const s = String(raw ?? '').trim();
                            if (!s) return null;
                            const n = parseFloat(s.replace(',', '.'));
                            return Number.isFinite(n) ? n : null;
                        };
                        const payload = {
                            title: titleVal,
                            description: (overlay.querySelector('#eventDescription')?.value || '').trim(),
                            event_date: dateVal,
                            event_end_date: rawEndDate || null,
                            location: (overlay.querySelector('#eventLocation')?.value || '').trim() || null,
                            price: parsePrice(rawPrice),
                            presale_price: parsePrice(rawPresale),
                            image_url: imageUrl || null,
                            pdf_url: pdfUrl,
                            ticket_url: ticketUrl || null,
                            ticket_label: (overlay.querySelector('#eventTicketLabel')?.value || '').trim() || null,
                            more_info_url: moreInfoUrl || null,
                            more_info_label: (overlay.querySelector('#eventMoreInfoLabel')?.value || '').trim() || null,
                        };
                        const url = saveId ? `${apiBase}/org/events/${saveId}` : `${apiBase}/org/events`;
                        const method = saveId ? 'PUT' : 'POST';
                        if (btn) btn.textContent = 'Opslaan…';
                        const r = await fetch(url, { method, headers: authHeaders(), body: JSON.stringify(payload) });
                        const evSaveJson = await r.json().catch(() => ({}));
                        if (!r.ok) {
                            showToast(evSaveJson.message || evSaveJson.error || 'Opslaan mislukt', 'error');
                            return;
                        }
                        showToast('Evenement opgeslagen.', 'success');
                        overlay.remove();
                        loadEvents();
                    } catch (err) {
                        console.error('Event opslaan mislukt:', err);
                        showToast(err.message || 'Opslaan mislukt (netwerk- of serverfout).', 'error');
                    } finally {
                        if (btn && document.body.contains(btn)) {
                            btn.disabled = false;
                            btn.textContent = originalBtnText;
                        }
                    }
                });
            }
        };
        load();
        document.body.appendChild(overlay);
    }

    function profileBrandPickerDefault(brandColor) {
        const s = (brandColor && String(brandColor).trim()) || '';
        return /^#[0-9A-Fa-f]{6}$/i.test(s) ? s : '#0f46ae';
    }

    async function loadProfile() {
        const root = document.getElementById('profileForm');
        if (!root) return;
        try {
            const res = await fetch(`${apiBase}/org/profile`, { headers: authHeaders() });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Profiel laden mislukt');
            const org = data.organization || {};
            const brandVal = profileBrandPickerDefault(org.brand_color);
            const logoBlock = org.logo_url
                ? previewThumbHtml(org.logo_url, 'Logo')
                : '<p class="form-hint">Nog geen logo.</p>';
            root.innerHTML = `
                <p class="section-description">Dezelfde gegevens als in het beheerderspaneel (behalve <strong>goedkeuring</strong> — dat blijft bij de beheerder).</p>

                <div class="form-block">
                    <div class="form-block__head">
                        <h4 class="form-block__title"><i class="fas fa-building" aria-hidden="true"></i> Basis</h4>
                        <p class="form-block__intro">Naam, categorie en korte teksten zoals die in de app verschijnen.</p>
                    </div>
                    <div class="form-group">
                        <label for="profile_name">Naam *</label>
                        <input type="text" id="profile_name" required maxlength="255" value="${escapeHtml(org.name || '')}">
                    </div>
                    <div class="form-group">
                        <label for="profile_category">Categorie</label>
                        ${orgCategorySelectHtml('profile_category', org.category || 'vereniging')}
                    </div>
                    <div class="form-group">
                        <label for="profile_description">Beschrijving</label>
                        <textarea id="profile_description" rows="3" placeholder="Korte beschrijving">${escapeHtml(org.description || '')}</textarea>
                    </div>
                    <div class="form-group">
                        <label for="profile_bio">Bio</label>
                        <textarea id="profile_bio" rows="2" placeholder="Optionele bio">${escapeHtml(org.bio || '')}</textarea>
                    </div>
                </div>

                <div class="form-block">
                    <div class="form-block__head">
                        <h4 class="form-block__title"><i class="fas fa-address-card" aria-hidden="true"></i> Contact &amp; website</h4>
                        <p class="form-block__intro">Hoe bezoekers jullie kunnen bereiken.</p>
                    </div>
                    <div class="form-group">
                        <label for="profile_website">Website</label>
                        <input type="url" id="profile_website" placeholder="https://…" value="${escapeHtml(org.website || '')}">
                    </div>
                    <div class="form-group">
                        <label for="profile_email">E-mail (contact)</label>
                        <input type="email" id="profile_email" value="${escapeHtml(org.email || '')}" placeholder="Optioneel">
                        ${checkboxFieldHtml('profile_show_email', 'Toon e-mailadres publiek in de app', {
                            checked: org.show_email !== false,
                            hint: 'Als je dit uitschakelt, sla je het e-mailadres intern op maar is het niet zichtbaar voor bezoekers.',
                        })}
                        ${checkboxFieldHtml('profile_show_on_website', 'Tonen op holwert.frl', {
                            checked: org.show_on_website !== false && org.show_on_website !== 0,
                            hint: 'Uit = de organisatie blijft in de app, maar de website slaat haar over.',
                        })}
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label for="profile_phone">Telefoon</label>
                            <input type="text" id="profile_phone" value="${escapeHtml(org.phone || '')}">
                        </div>
                        <div class="form-group">
                            <label for="profile_whatsapp">WhatsApp</label>
                            <input type="text" id="profile_whatsapp" placeholder="Nummer of link" value="${escapeHtml(org.whatsapp || '')}">
                        </div>
                    </div>
                    <div class="form-group">
                        <label for="profile_address">Adres</label>
                        <input type="text" id="profile_address" value="${escapeHtml(org.address || '')}">
                    </div>
                </div>

                <div class="form-block">
                    <div class="form-block__head">
                        <h4 class="form-block__title"><i class="fas fa-share-alt" aria-hidden="true"></i> Social media</h4>
                        <p class="form-block__intro">Optionele links naar jullie kanalen.</p>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label for="profile_facebook">Facebook</label>
                            <input type="url" id="profile_facebook" placeholder="https://…" value="${escapeHtml(org.facebook || '')}">
                        </div>
                        <div class="form-group">
                            <label for="profile_instagram">Instagram</label>
                            <input type="url" id="profile_instagram" placeholder="https://…" value="${escapeHtml(org.instagram || '')}">
                        </div>
                    </div>
                    <div class="form-row">
                        <div class="form-group">
                            <label for="profile_twitter">X / Twitter</label>
                            <input type="url" id="profile_twitter" placeholder="https://…" value="${escapeHtml(org.twitter || '')}">
                        </div>
                        <div class="form-group">
                            <label for="profile_linkedin">LinkedIn</label>
                            <input type="url" id="profile_linkedin" placeholder="https://…" value="${escapeHtml(org.linkedin || '')}">
                        </div>
                    </div>
                </div>

                <div class="form-block">
                    <div class="form-block__head">
                        <h4 class="form-block__title"><i class="fas fa-palette" aria-hidden="true"></i> Huisstijl</h4>
                        <p class="form-block__intro">Kleur en logo zoals die bij jullie organisatie in de app horen.</p>
                    </div>
                    <div class="form-group">
                        <label for="profile_brand_color_hex">Brandkleur (hex)</label>
                        <div class="color-input-row">
                            <input type="color" id="profile_brand_color_picker" value="${escapeHtml(brandVal)}" title="Kies kleur">
                            <input type="text" id="profile_brand_color_hex" placeholder="#RRGGBB" value="${escapeHtml((org.brand_color && String(org.brand_color).trim()) || '')}">
                        </div>
                        <p class="form-hint">Wordt o.a. in de app gebruikt bij jullie organisatie.</p>
                    </div>
                    <div class="form-group">
                        <label>Logo</label>
                        ${logoBlock}
                        <input type="file" id="profileLogoFile" accept="image/*">
                        <p class="form-hint">Nieuw bestand uploaden: kies afbeelding (max. 9 MB) en klik bovenaan op Opslaan.</p>
                        <div class="form-group__sub">
                            <label for="profile_logo_url">Of logo-URL</label>
                            <input type="url" id="profile_logo_url" placeholder="https://…" value="${escapeHtml(org.logo_url || '')}">
                        </div>
                    </div>
                </div>

                <div class="form-block">
                    <div class="form-block__head">
                        <h4 class="form-block__title"><i class="fas fa-shield-alt" aria-hidden="true"></i> Privacy statement</h4>
                        <p class="form-block__intro">Optionele tekst voor in de app.</p>
                    </div>
                    <div class="form-group">
                        <label for="profile_privacy_statement">Tekst voor in de app</label>
                        <textarea id="profile_privacy_statement" rows="6" placeholder="Optioneel">${escapeHtml(org.privacy_statement || '')}</textarea>
                    </div>
                </div>

                <div class="form-block">
                    <div class="form-block__head">
                        <h4 class="form-block__title"><i class="fas fa-rss" aria-hidden="true"></i> RSS-nieuws</h4>
                        <p class="form-block__intro">Optioneel: automatisch nieuws importeren uit een feed.</p>
                    </div>
                    <div class="form-group">
                        <label for="profile_rss_feed_url">RSS-feed-URL</label>
                        <input type="url" id="profile_rss_feed_url" placeholder="https://…/feed/rss/nieuws" value="${escapeHtml(org.rss_feed_url || '')}">
                        <p class="form-hint">Berichten uit deze feed worden automatisch geïmporteerd en gepubliceerd (dagelijks). Je kunt daarnaast zelf nieuws blijven plaatsen.</p>
                        ${org.rss_last_synced_at ? `<p class="form-hint">Laatst gesynchroniseerd: ${escapeHtml(new Date(org.rss_last_synced_at).toLocaleString('nl-NL'))}</p>` : ''}
                    </div>
                </div>

                <div class="form-block">
                    <div class="form-block__head">
                        <h4 class="form-block__title"><i class="fas fa-key" aria-hidden="true"></i> Account</h4>
                        <p class="form-block__intro">Inlog voor <strong>dit dashboard</strong>, los van het contact-e-mailadres hierboven.</p>
                    </div>
                    <div class="form-group">
                        <label>Huidig inlog-e-mailadres</label>
                        <p class="readonly-value" id="accountLoginEmail">${escapeHtml(currentUser?.email || '')}</p>
                    </div>
                    <div class="form-group">
                        <label for="accountNewLoginEmail">Nieuw inlog-e-mailadres</label>
                        <input type="email" id="accountNewLoginEmail" autocomplete="email" placeholder="bijv. organisatie@outlook.com">
                    </div>
                    <div class="form-group">
                        <label for="accountNewLoginEmail2">Nieuw inlog-e-mailadres (herhalen)</label>
                        <input type="email" id="accountNewLoginEmail2" autocomplete="email" placeholder="Nogmaals het nieuwe adres">
                    </div>
                    <div class="form-group">
                        <label for="accountEmailPassword">Huidig wachtwoord (voor e-mailwijziging)</label>
                        <input type="password" id="accountEmailPassword" autocomplete="current-password">
                        <p class="form-hint">Er gaat een bevestigingslink naar het nieuwe adres en een waarschuwing naar het oude. Pas na bevestigen kun je inloggen met het nieuwe adres.</p>
                    </div>
                    <button type="button" class="btn btn-secondary" id="changeAccountEmailBtn"><i class="fas fa-envelope"></i> Inlog-e-mail wijzigen</button>
                    <p id="accountEmailMsg" class="form-hint" aria-live="polite"></p>
                    <hr class="form-block-divider">
                    <div class="form-group">
                        <label for="accountCurrentPassword">Huidig wachtwoord</label>
                        <input type="password" id="accountCurrentPassword" autocomplete="current-password">
                    </div>
                    <div class="form-group">
                        <label for="accountNewPassword">Nieuw wachtwoord</label>
                        <input type="password" id="accountNewPassword" autocomplete="new-password" minlength="6" placeholder="Minimaal 6 tekens">
                    </div>
                    <div class="form-group">
                        <label for="accountNewPassword2">Nieuw wachtwoord (herhalen)</label>
                        <input type="password" id="accountNewPassword2" autocomplete="new-password" minlength="6">
                    </div>
                    <button type="button" class="btn btn-secondary" id="changeAccountPasswordBtn"><i class="fas fa-key"></i> Alleen wachtwoord wijzigen</button>
                    <p id="accountPasswordMsg" class="form-hint" aria-live="polite"></p>
                </div>`;

            const picker = document.getElementById('profile_brand_color_picker');
            const hexEl = document.getElementById('profile_brand_color_hex');
            if (picker && hexEl) {
                picker.addEventListener('input', () => {
                    hexEl.value = picker.value.toUpperCase();
                });
                hexEl.addEventListener('change', () => {
                    const v = hexEl.value.trim();
                    if (/^#[0-9A-Fa-f]{6}$/i.test(v)) picker.value = v;
                });
            }
        } catch (e) {
            root.innerHTML = `<p class="empty-message">Fout: ${escapeHtml(e.message)}</p>`;
        }
        document.getElementById('changeAccountPasswordBtn')?.addEventListener('click', onChangeAccountPasswordClick);
        document.getElementById('changeAccountEmailBtn')?.addEventListener('click', onChangeAccountEmailClick);
    }

    function setAccountFieldMsg(msgEl, text, isError) {
        if (!msgEl) return;
        msgEl.textContent = text;
        msgEl.classList.toggle('is-visible', !!text);
        msgEl.classList.toggle('is-error', !!text && isError);
        msgEl.classList.toggle('is-success', !!text && !isError);
    }

    async function onChangeAccountEmailClick() {
        const msgEl = document.getElementById('accountEmailMsg');
        setAccountFieldMsg(msgEl, '', false);
        const n1 = (document.getElementById('accountNewLoginEmail')?.value || '').trim().toLowerCase();
        const n2 = (document.getElementById('accountNewLoginEmail2')?.value || '').trim().toLowerCase();
        const pw = document.getElementById('accountEmailPassword')?.value || '';
        if (!n1 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(n1)) {
            setAccountFieldMsg(msgEl, 'Vul een geldig nieuw e-mailadres in.', true);
            return;
        }
        if (n1 !== n2) {
            setAccountFieldMsg(msgEl, 'De twee nieuwe e-mailadressen komen niet overeen.', true);
            return;
        }
        if (!pw) {
            setAccountFieldMsg(msgEl, 'Vul je huidige wachtwoord in om de wijziging te bevestigen.', true);
            return;
        }
        const btn = document.getElementById('changeAccountEmailBtn');
        if (btn) btn.disabled = true;
        try {
            const res = await fetch(`${apiBase}/org/me/email-change`, {
                method: 'POST',
                headers: authHeaders(),
                body: JSON.stringify({ new_email: n1, current_password: pw }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.error || data.message || 'Wijzigen mislukt');
            }
            setAccountFieldMsg(msgEl, data.message || 'Bevestigingsmail verstuurd.', false);
            const a = document.getElementById('accountNewLoginEmail');
            const b = document.getElementById('accountNewLoginEmail2');
            const c = document.getElementById('accountEmailPassword');
            if (a) a.value = '';
            if (b) b.value = '';
            if (c) c.value = '';
        } catch (err) {
            setAccountFieldMsg(msgEl, err.message || 'Netwerkfout', true);
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async function onChangeAccountPasswordClick() {
        const msgEl = document.getElementById('accountPasswordMsg');
        setAccountFieldMsg(msgEl, '', false);
        const cur = document.getElementById('accountCurrentPassword')?.value || '';
        const n1 = document.getElementById('accountNewPassword')?.value || '';
        const n2 = document.getElementById('accountNewPassword2')?.value || '';
        if (!cur) {
            setAccountFieldMsg(msgEl, 'Vul je huidige wachtwoord in.', true);
            return;
        }
        if (n1.length < 6) {
            setAccountFieldMsg(msgEl, 'Nieuw wachtwoord: minimaal 6 tekens.', true);
            return;
        }
        if (n1 !== n2) {
            setAccountFieldMsg(msgEl, 'De twee nieuwe wachtwoorden komen niet overeen.', true);
            return;
        }
        const btn = document.getElementById('changeAccountPasswordBtn');
        if (btn) btn.disabled = true;
        try {
            const res = await fetch(`${apiBase}/org/me/password`, {
                method: 'PUT',
                headers: authHeaders(),
                body: JSON.stringify({ current_password: cur, new_password: n1 }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                throw new Error(data.error || data.message || 'Wijzigen mislukt');
            }
            setAccountFieldMsg(msgEl, data.message || 'Wachtwoord bijgewerkt.', false);
            const c = document.getElementById('accountCurrentPassword');
            const a = document.getElementById('accountNewPassword');
            const b = document.getElementById('accountNewPassword2');
            if (c) c.value = '';
            if (a) a.value = '';
            if (b) b.value = '';
        } catch (err) {
            setAccountFieldMsg(msgEl, err.message || 'Netwerkfout', true);
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    document.getElementById('saveProfileBtn')?.addEventListener('click', async () => {
        const btn = document.getElementById('saveProfileBtn');
        const name = document.getElementById('profile_name')?.value?.trim() || '';
        if (!name) {
            alert('Vul een organisatienaam in.');
            return;
        }
        const hexRaw = document.getElementById('profile_brand_color_hex')?.value?.trim() || '';
        const brand_color = /^#[0-9A-Fa-f]{6}$/i.test(hexRaw) ? hexRaw : undefined;

        let logo_url = (document.getElementById('profile_logo_url')?.value || '').trim();
        const logoFile = document.getElementById('profileLogoFile')?.files?.[0];
        if (logoFile) {
            if (btn) { btn.disabled = true; btn.textContent = 'Logo uploaden…'; }
            try {
                logo_url = await uploadImageFile(logoFile);
            } catch (err) {
                alert(err.message || 'Logo-upload mislukt');
                if (btn) { btn.disabled = false; btn.textContent = 'Opslaan'; }
                return;
            }
            if (btn) { btn.disabled = false; btn.textContent = 'Opslaan'; }
        } else if (logo_url === '') {
            logo_url = null;
        }

        const norm = (id) => {
            const el = document.getElementById(id);
            if (!el) return undefined;
            const t = el.value != null ? String(el.value).trim() : '';
            return t === '' ? null : t;
        };

        const payload = {
            name,
            category: norm('profile_category'),
            description: norm('profile_description'),
            bio: norm('profile_bio'),
            website: norm('profile_website'),
            email: norm('profile_email'),
            show_email: document.getElementById('profile_show_email')?.checked !== false,
            show_on_website: document.getElementById('profile_show_on_website')?.checked !== false,
            phone: norm('profile_phone'),
            whatsapp: norm('profile_whatsapp'),
            address: norm('profile_address'),
            facebook: norm('profile_facebook'),
            instagram: norm('profile_instagram'),
            twitter: norm('profile_twitter'),
            linkedin: norm('profile_linkedin'),
            privacy_statement: norm('profile_privacy_statement'),
            rss_feed_url: norm('profile_rss_feed_url'),
        };
        if (brand_color !== undefined) payload.brand_color = brand_color;
        if (logo_url !== undefined) payload.logo_url = logo_url;

        if (btn) { btn.disabled = true; btn.textContent = 'Opslaan…'; }
        try {
            const r = await fetch(`${apiBase}/org/profile`, { method: 'PUT', headers: authHeaders(), body: JSON.stringify(payload) });
            const data = await r.json().catch(() => ({}));
            if (!r.ok) {
                alert(data.message || data.error || 'Opslaan mislukt');
                return;
            }
            alert('Opgeslagen.');
            organization = data.organization;
            paintOrgIdentity();
            loadProfile();
            loadOverview();
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = 'Opslaan'; }
        }
    });

    function escapeHtml(s) {
        if (s == null) return '';
        const div = document.createElement('div');
        div.textContent = s;
        return div.innerHTML;
    }

    const DASHBOARD_BANNER_SEEN_KEY = 'holwert_dashboard_banner_dismissed';

    function hideDashboardBanner() {
        const bar = document.getElementById('dashboardBanner');
        if (bar) bar.hidden = true;
    }

    async function loadDashboardBanner() {
        const bar = document.getElementById('dashboardBanner');
        const textEl = document.getElementById('dashboardBannerText');
        if (!bar || !textEl || !token) return;
        try {
            const res = await fetch(`${apiBase}/org/dashboard-banner`, {
                cache: 'no-store',
                headers: authHeaders(),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.active || !data.text || !data.bannerId) {
                hideDashboardBanner();
                return;
            }
            if (localStorage.getItem(DASHBOARD_BANNER_SEEN_KEY) === data.bannerId) {
                hideDashboardBanner();
                return;
            }
            textEl.textContent = data.text;
            bar.dataset.bannerId = data.bannerId;
            bar.hidden = false;
        } catch (_) {
            hideDashboardBanner();
        }
    }

    document.getElementById('dashboardBannerClose')?.addEventListener('click', () => {
        const bar = document.getElementById('dashboardBanner');
        const id = bar?.dataset.bannerId;
        if (id) localStorage.setItem(DASHBOARD_BANNER_SEEN_KEY, id);
        hideDashboardBanner();
    });

    // Nooit session-restore tijdens wachtwoord-reset / e-mailbevestiging.
    if (token && !passwordResetMode && !emailConfirmMode) {
        fetch(`${apiBase}/org/me`, { headers: authHeaders() })
            .then(r => {
                if (!r.ok) throw new Error();
                return r.json();
            })
            .then(data => {
                if (passwordResetMode || getPasswordResetTokenFromUrl()) {
                    clearStoredToken();
                    token = null;
                    forcePasswordResetUi();
                    return;
                }
                if (emailConfirmMode || getEmailConfirmTokenFromUrl()) {
                    clearStoredToken();
                    token = null;
                    return;
                }
                currentUser = data.user;
                organization = data.organization;
                loginScreen.classList.remove('active');
                mainScreen.classList.add('active');
                paintOrgIdentity();
                loadNews();
                openSectionFromHash();
                loadEvents();
                loadProfile();
                loadOverview();
                loadDashboardBanner();
            })
            .catch(() => {
                clearStoredToken();
                token = null;
            });
    }

    async function loadOverview() {
        const container = document.getElementById('overviewContent');
        const sidebar   = document.getElementById('sidebarStats');
        if (!container) return;

        container.innerHTML = '<p class="form-hint state-message">Statistieken laden…</p>';

        try {
            const orgId = organization?.id;
            const headers = authHeaders();

            const [newsRes, eventsRes, followersRes] = await Promise.all([
                fetch(`${apiBase}/org/news?limit=200`, { headers }),
                fetch(`${apiBase}/org/events?limit=200`, { headers }),
                orgId ? fetch(`${apiBase}/organizations/${orgId}/followers/count`) : Promise.resolve(null),
            ]);

            const newsData     = newsRes.ok     ? await newsRes.json()     : {};
            const eventsData   = eventsRes.ok   ? await eventsRes.json()   : {};
            const followersData = (followersRes && followersRes.ok) ? await followersRes.json() : { count: 0 };

            const allNews    = newsData.news   || [];
            const allEvents  = eventsData.events || [];
            const followers  = followersData.count ?? 0;

            const published  = allNews.filter(n => n.is_published !== false).length;
            const drafts     = allNews.length - published;
            const now        = new Date();
            // API levert event_date / event_end_date (niet start_date/date)
            const eventMoment = (e) => {
                const raw = e?.event_end_date || e?.event_date || e?.start_date || e?.date;
                if (!raw) return null;
                const d = new Date(raw);
                return Number.isNaN(d.getTime()) ? null : d;
            };
            const upcoming   = allEvents.filter(e => {
                const d = eventMoment(e);
                return d && d >= now;
            }).length;
            const past       = allEvents.length - upcoming;

            updateFollowersNavDot(followers);
            refreshReactionsNavDot();

            // Meest recente berichten (max 5)
            const recent = allNews
                .filter(n => n.is_published !== false)
                .sort((a, b) => new Date(b.published_at || b.created_at) - new Date(a.published_at || a.created_at))
                .slice(0, 5);

            // Eerstvolgende evenementen (max 5, vroegste eerst)
            const nextEvents = allEvents
                .filter(e => {
                    const d = eventMoment(e);
                    return d && d >= now;
                })
                .sort((a, b) => (eventMoment(a) - eventMoment(b)))
                .slice(0, 5);

            // Voorbije evenementen (max 5, meest recent eerst)
            const pastEvents = allEvents
                .filter(e => {
                    const d = eventMoment(e);
                    return !d || d < now;
                })
                .sort((a, b) => (eventMoment(b) || 0) - (eventMoment(a) || 0))
                .slice(0, 5);

            const formatEventDay = (e) => {
                const raw = e?.event_date || e?.start_date || e?.date;
                if (!raw) return '';
                const d = new Date(raw);
                if (Number.isNaN(d.getTime())) return '';
                return d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' });
            };

            const orgName = escapeHtml(organization?.name || 'Jouw organisatie');
            const brand = safeBrandColor(organization?.brand_color);
            paintOrgIdentity();

            container.innerHTML = `
                <div class="overview-welcome" style="--org-brand:${brand}">
                    <div class="overview-org">
                        ${orgLogoMarkHtml('org-logo-mark--lg')}
                        <div class="overview-org-text">
                            <h3>${orgName}</h3>
                            <p class="form-hint">Hier zie je een snel overzicht van jouw activiteit in de Holwert Dorpsapp.</p>
                        </div>
                    </div>
                </div>
                <div class="overview-stats">
                    <div class="stat-card stat-followers stat-card-clickable" role="button" tabindex="0" title="Bekijk wie jullie volgt" data-goto-followers="1">
                        <div class="stat-icon"><i class="fas fa-heart"></i></div>
                        <div class="stat-body">
                            <div class="stat-value">${followers}</div>
                            <div class="stat-label">Volger${followers === 1 ? '' : 's'}</div>
                        </div>
                    </div>
                    <div class="stat-card stat-news">
                        <div class="stat-icon"><i class="fas fa-newspaper"></i></div>
                        <div class="stat-body">
                            <div class="stat-value">${published}</div>
                            <div class="stat-label">Gepubliceerd${drafts > 0 ? ` <span class="stat-sub">(${drafts} concept${drafts === 1 ? '' : 'en'})</span>` : ''}</div>
                        </div>
                    </div>
                    <div class="stat-card stat-events">
                        <div class="stat-icon"><i class="fas fa-calendar-check"></i></div>
                        <div class="stat-body">
                            <div class="stat-value">${upcoming}</div>
                            <div class="stat-label">Komend${upcoming === 1 ? '' : 'e evenement' + (upcoming === 1 ? '' : 'en')}</div>
                        </div>
                    </div>
                    <div class="stat-card stat-past">
                        <div class="stat-icon"><i class="fas fa-calendar-alt"></i></div>
                        <div class="stat-body">
                            <div class="stat-value">${past}</div>
                            <div class="stat-label">Evenement${past === 1 ? '' : 'en'} geweest</div>
                        </div>
                    </div>
                </div>
                ${recent.length > 0 ? `
                <div class="overview-section">
                    <h4><i class="fas fa-newspaper"></i> Laatste berichten</h4>
                    <ul class="overview-list">
                        ${recent.map(n => `<li>
                            <span class="overview-list-title">${escapeHtml(n.title || '')}</span>
                            <span class="overview-list-date">${n.published_at ? new Date(n.published_at).toLocaleDateString('nl-NL', {day:'numeric',month:'short',year:'numeric'}) : ''}</span>
                        </li>`).join('')}
                    </ul>
                </div>` : ''}
                <div class="overview-events-grid">
                    ${nextEvents.length > 0 ? `
                    <div class="overview-section">
                        <h4><i class="fas fa-calendar-check icon-upcoming"></i> Komende evenementen</h4>
                        <ul class="overview-list">
                            ${nextEvents.map(e => `<li>
                                <span class="overview-list-title">${escapeHtml(e.title || '')}</span>
                                <span class="overview-list-date">${formatEventDay(e)}</span>
                            </li>`).join('')}
                        </ul>
                    </div>` : '<div class="overview-section"><p class="form-hint">Geen komende evenementen.</p></div>'}
                    ${pastEvents.length > 0 ? `
                    <div class="overview-section">
                        <h4><i class="fas fa-calendar-alt icon-past"></i> Evenementen geweest</h4>
                        <ul class="overview-list overview-list-past">
                            ${pastEvents.map(e => `<li>
                                <span class="overview-list-title">${escapeHtml(e.title || '')}</span>
                                <span class="overview-list-date">${formatEventDay(e)}</span>
                            </li>`).join('')}
                        </ul>
                    </div>` : ''}
                </div>
            `;

            // Sidebar-stats
            if (sidebar) {
                sidebar.innerHTML = `
                    <button type="button" class="sidebar-stat sidebar-stat-btn" data-goto-followers="1" title="Bekijk volgers">
                        <i class="fas fa-heart"></i> <span>${followers} volger${followers === 1 ? '' : 's'}</span>
                    </button>
                    <div class="sidebar-stat"><i class="fas fa-newspaper"></i> <span>${published} bericht${published === 1 ? '' : 'en'}</span></div>
                    <div class="sidebar-stat"><i class="fas fa-calendar-check"></i> <span>${upcoming} komend</span></div>
                    <div class="sidebar-stat"><i class="fas fa-calendar-alt"></i> <span>${past} geweest</span></div>
                `;
            }

            container.querySelectorAll('[data-goto-followers]').forEach((el) => {
                const go = () => navigateToSection('followers');
                el.addEventListener('click', go);
                el.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        go();
                    }
                });
            });
            document.getElementById('sidebarStats')?.querySelectorAll('[data-goto-followers]').forEach((el) => {
                const go = () => navigateToSection('followers');
                el.addEventListener('click', go);
            });
        } catch (err) {
            container.innerHTML = '<p class="form-hint state-message state-message--error">Kon statistieken niet laden.</p>';
        }
    }

    populateOrgRegistrationCategorySelect();

    let profileBlocksMeta = { block_types: [], weekday_labels: [], suggested_types: [] };
    let profileBlocksCache = [];

    const DEFAULT_PROFILE_BLOCKS_META = {
        block_types: [
            { id: 'opening_hours', label: 'Openingstijden' },
            { id: 'service_schedule', label: 'Diensten / vieringen' },
            { id: 'match_schedule', label: 'Speelschema' },
            { id: 'membership', label: 'Lidmaatschap' },
            { id: 'facilities', label: 'Voorzieningen' },
            { id: 'team', label: 'Team / bestuur' },
            { id: 'links', label: 'Handige links' },
            { id: 'notice', label: 'Mededeling' },
            { id: 'download', label: 'Download' },
        ],
        weekday_labels: ['Zondag', 'Maandag', 'Dinsdag', 'Woensdag', 'Donderdag', 'Vrijdag', 'Zaterdag'],
        suggested_types: ['notice', 'links', 'facilities'],
    };

    function normalizeProfileBlocksMeta(raw) {
        const base = raw && typeof raw === 'object' ? raw : {};
        return {
            block_types: Array.isArray(base.block_types) && base.block_types.length
                ? base.block_types
                : DEFAULT_PROFILE_BLOCKS_META.block_types,
            weekday_labels: Array.isArray(base.weekday_labels) && base.weekday_labels.length
                ? base.weekday_labels
                : DEFAULT_PROFILE_BLOCKS_META.weekday_labels,
            suggested_types: Array.isArray(base.suggested_types) && base.suggested_types.length
                ? base.suggested_types
                : DEFAULT_PROFILE_BLOCKS_META.suggested_types,
            header_icons: Array.isArray(base.header_icons) ? base.header_icons : [],
            upcoming_holidays: Array.isArray(base.upcoming_holidays) ? base.upcoming_holidays : [],
        };
    }

    async function ensureProfileBlocksMetaLoaded() {
        if (profileBlocksMeta.block_types?.length) return profileBlocksMeta;
        try {
            const metaRes = await fetch(`${apiBase}/org/profile-blocks/meta`, { headers: authHeaders() });
            const meta = await metaRes.json().catch(() => ({}));
            if (metaRes.ok) {
                profileBlocksMeta = normalizeProfileBlocksMeta(meta);
                return profileBlocksMeta;
            }
        } catch {
            /* fallback hieronder */
        }
        profileBlocksMeta = normalizeProfileBlocksMeta(null);
        return profileBlocksMeta;
    }

    function profileBlockHeaderIconPickerHtml(blockType, data, headerIcons) {
        const fallback = [
            { id: 'football', label: 'Voetbal', fa: 'fa-futbol', block_types: ['match_schedule'] },
            { id: 'volleyball', label: 'Volleybal', fa: 'fa-volleyball', block_types: ['match_schedule'] },
        ];
        const presets = (Array.isArray(headerIcons) && headerIcons.length ? headerIcons : fallback)
            .filter((p) => !Array.isArray(p.block_types) || p.block_types.includes(blockType));
        if (!presets.length) return '';
        const selected = presets.some((p) => p.id === data?.header_icon) ? data.header_icon : presets[0].id;
        return `
            <div class="form-group">
                <label>Icoon in de app</label>
                <div class="pb-header-icon-picker" role="radiogroup" aria-label="Icoon">
                    ${presets.map((p) => `
                        <label class="pb-header-icon-option">
                            <input type="radio" name="pb_header_icon" value="${escapeHtml(p.id)}" ${p.id === selected ? 'checked' : ''}>
                            <span class="pb-header-icon-chip"><i class="fas ${escapeHtml(p.fa || 'fa-circle')}" aria-hidden="true"></i> ${escapeHtml(p.label)}</span>
                        </label>
                    `).join('')}
                </div>
                <p class="form-hint">Kies welk symbool bij dit blok in de app komt. Later uitbreidbaar met meer sporten.</p>
            </div>`;
    }

    document.getElementById('addProfileBlockBtn')?.addEventListener('click', () => {
        void openProfileBlockModal(null);
    });

    async function loadProfileBlocks() {
        const container = document.getElementById('profileBlocksList');
        if (!container) return;
        container.innerHTML = '<p class="form-hint">Profielblokken laden…</p>';
        let blocksError = null;
        try {
            const [metaRes, blocksRes] = await Promise.all([
                fetch(`${apiBase}/org/profile-blocks/meta`, { headers: authHeaders() }),
                fetch(`${apiBase}/org/profile-blocks`, { headers: authHeaders() }),
            ]);
            const meta = await metaRes.json().catch(() => ({}));
            const blocksData = await blocksRes.json().catch(() => ({}));
            if (metaRes.ok) {
                profileBlocksMeta = normalizeProfileBlocksMeta(meta);
            } else {
                profileBlocksMeta = normalizeProfileBlocksMeta(null);
            }
            if (!blocksRes.ok) {
                blocksError = blocksData.message || blocksData.error || 'Blokken laden mislukt';
                profileBlocksCache = [];
            } else {
                profileBlocksCache = Array.isArray(blocksData.blocks) ? blocksData.blocks : [];
            }
            if (!metaRes.ok && !blocksRes.ok) {
                throw new Error(blocksError || meta.error || meta.message || 'Laden mislukt');
            }
            renderProfileBlocksList(container, blocksError);
        } catch (err) {
            profileBlocksMeta = normalizeProfileBlocksMeta(profileBlocksMeta);
            container.innerHTML = `<p class="empty-message">Fout: ${escapeHtml(err.message || 'onbekende fout')}</p>`;
        }
    }

    function joinNl(labels) {
        if (labels.length <= 1) return labels[0] || '';
        return `${labels.slice(0, -1).join(', ')} en ${labels[labels.length - 1]}`;
    }

    function holidayPromptHtml() {
        const prompts = (profileBlocksMeta.upcoming_holidays || []).filter((holiday) => holiday.prompt);
        if (!prompts.length) return { html: '', blockId: null };
        const blocks = profileBlocksCache.filter((block) =>
            block.block_type === 'opening_hours' && block.is_visible !== false && !block.data?.always_open
        );
        if (!blocks.length) return { html: '', blockId: null };
        const missing = prompts.filter((holiday) => blocks.some((block) => {
            const exceptions = Array.isArray(block.data?.exceptions) ? block.data.exceptions : [];
            return !exceptions.some((ex) => String(ex?.date || '').slice(0, 10) === holiday.date);
        }));
        if (!missing.length) return { html: '', blockId: null };
        const target = blocks.find((block) => missing.some((holiday) => {
            const exceptions = Array.isArray(block.data?.exceptions) ? block.data.exceptions : [];
            return !exceptions.some((ex) => String(ex?.date || '').slice(0, 10) === holiday.date);
        })) || blocks[0];
        return {
            blockId: target.id,
            html: `<div class="holiday-prompt">
                <p><strong>Zijn jullie open met ${escapeHtml(joinNl(missing.map((holiday) => holiday.label)))}?</strong> Vul het in bij de openingstijden. Doen jullie dat niet, dan ziet de app dat de tijden kunnen afwijken.</p>
                <button type="button" class="btn btn-secondary btn-sm" id="pbHolidayPromptBtn">Openingstijden invullen</button>
            </div>`,
        };
    }

    function renderProfileBlocksList(container, blocksError = null) {
        const warn = blocksError
            ? `<p class="form-hint form-hint--warning">${escapeHtml(blocksError)}</p>`
            : '';
        if (!profileBlocksCache.length) {
            const suggested = (profileBlocksMeta.suggested_types || [])
                .map((t) => profileBlocksMeta.block_types?.find((b) => b.id === t)?.label || t)
                .filter(Boolean);
            container.innerHTML = `
                ${warn}
                <p class="empty-message">Nog geen profielblokken.</p>
                ${suggested.length ? `<p class="form-hint">Suggesties voor jullie categorie: ${suggested.map((s) => escapeHtml(s)).join(', ')}.</p>` : ''}`;
            return;
        }
        const typeLabel = (id) => profileBlocksMeta.block_types?.find((b) => b.id === id)?.label || id;
        const prompt = holidayPromptHtml();
        container.innerHTML = `
            ${warn}
            ${prompt.html}
            <div class="profile-blocks-list">
                ${profileBlocksCache.map((block, idx) => `
                    <div class="profile-block-row" data-block-id="${block.id}">
                        <div class="profile-block-row-main">
                            <strong>${escapeHtml(block.title || '')}</strong>
                            <span class="form-hint">${escapeHtml(typeLabel(block.block_type))}${block.is_visible === false ? ' · verborgen' : ''}</span>
                        </div>
                        <div class="action-buttons">
                            <button type="button" class="btn-icon" data-block-move-up="${block.id}" title="Omhoog" ${idx === 0 ? 'disabled' : ''}><i class="fas fa-arrow-up"></i></button>
                            <button type="button" class="btn-icon" data-block-move-down="${block.id}" title="Omlaag" ${idx === profileBlocksCache.length - 1 ? 'disabled' : ''}><i class="fas fa-arrow-down"></i></button>
                            <button type="button" class="btn-icon btn-edit" data-block-edit="${block.id}" title="Bewerken"><i class="fas fa-edit"></i></button>
                            <button type="button" class="btn-icon btn-delete" data-block-delete="${block.id}" title="Verwijderen"><i class="fas fa-trash"></i></button>
                        </div>
                    </div>`).join('')}
            </div>`;
        container.querySelector('#pbHolidayPromptBtn')?.addEventListener('click', () => {
            if (prompt.blockId) void openProfileBlockModal(prompt.blockId);
        });
        container.querySelectorAll('[data-block-edit]').forEach((btn) => {
            btn.addEventListener('click', () => {
                void openProfileBlockModal(parseInt(btn.getAttribute('data-block-edit'), 10));
            });
        });
        container.querySelectorAll('[data-block-delete]').forEach((btn) => {
            btn.addEventListener('click', () => deleteProfileBlock(parseInt(btn.getAttribute('data-block-delete'), 10)));
        });
        container.querySelectorAll('[data-block-move-up]').forEach((btn) => {
            btn.addEventListener('click', () => moveProfileBlock(parseInt(btn.getAttribute('data-block-move-up'), 10), -1));
        });
        container.querySelectorAll('[data-block-move-down]').forEach((btn) => {
            btn.addEventListener('click', () => moveProfileBlock(parseInt(btn.getAttribute('data-block-move-down'), 10), 1));
        });
    }

    async function moveProfileBlock(id, direction) {
        const idx = profileBlocksCache.findIndex((b) => b.id === id);
        const swapIdx = idx + direction;
        if (idx < 0 || swapIdx < 0 || swapIdx >= profileBlocksCache.length) return;
        const a = profileBlocksCache[idx];
        const b = profileBlocksCache[swapIdx];
        try {
            await Promise.all([
                fetch(`${apiBase}/org/profile-blocks/${a.id}`, {
                    method: 'PUT',
                    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sort_order: swapIdx }),
                }),
                fetch(`${apiBase}/org/profile-blocks/${b.id}`, {
                    method: 'PUT',
                    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sort_order: idx }),
                }),
            ]);
            await loadProfileBlocks();
        } catch (err) {
            alert(err.message || 'Volgorde wijzigen mislukt');
        }
    }

    async function deleteProfileBlock(id) {
        const block = profileBlocksCache.find((b) => b.id === id);
        if (!block) return;
        if (!confirm(`Weet je zeker dat je "${block.title}" wilt verwijderen?`)) return;
        try {
            const res = await fetch(`${apiBase}/org/profile-blocks/${id}`, { method: 'DELETE', headers: authHeaders() });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || data.message || 'Verwijderen mislukt');
            await loadProfileBlocks();
        } catch (err) {
            alert(err.message || 'Verwijderen mislukt');
        }
    }

    function profileBlockContentShell(icon, title, intro, bodyHtml) {
        return `<div class="form-block">
            <div class="form-block__head">
                <h4 class="form-block__title"><i class="fas ${icon}" aria-hidden="true"></i> ${title}</h4>
                <p class="form-block__intro">${intro}</p>
            </div>
            ${bodyHtml}
        </div>`;
    }

    function profileBlockHolidayHtml(data, holidays) {
        const list = Array.isArray(holidays) ? holidays : [];
        const exceptions = Array.isArray(data?.exceptions) ? data.exceptions : [];
        const dates = new Set(list.map((holiday) => holiday.date));
        const kept = exceptions.filter((ex) => ex?.date && !dates.has(String(ex.date).slice(0, 10)));
        const rows = list.map((holiday) => {
            const ex = exceptions.find((item) => String(item?.date || '').slice(0, 10) === holiday.date);
            const mode = !ex ? 'normal' : ex.closed ? 'closed' : 'custom';
            const [year, month, day] = String(holiday.date).split('-');
            const shown = `${Number(day)}-${Number(month)}-${year}`;
            return `<div class="holiday-row pb-holiday" data-date="${escapeHtml(holiday.date)}" data-label="${escapeHtml(holiday.label)}">
                <span class="holiday-row__name">${escapeHtml(holiday.label)} <span class="form-hint">${escapeHtml(shown)}</span></span>
                <select class="pb-holiday-mode">
                    <option value="normal" ${mode === 'normal' ? 'selected' : ''}>Zoals gewoonlijk</option>
                    <option value="closed" ${mode === 'closed' ? 'selected' : ''}>Gesloten</option>
                    <option value="custom" ${mode === 'custom' ? 'selected' : ''}>Andere tijden</option>
                </select>
                <input type="time" class="pb-holiday-open" value="${escapeHtml(ex?.open || '09:00')}" ${mode === 'custom' ? '' : 'disabled'}>
                <span>–</span>
                <input type="time" class="pb-holiday-close" value="${escapeHtml(ex?.close || '17:00')}" ${mode === 'custom' ? '' : 'disabled'}>
            </div>`;
        }).join('');
        const hidden = kept.map((ex) =>
            `<input type="hidden" class="pb-holiday-keep" data-date="${escapeHtml(String(ex.date).slice(0, 10))}" data-label="${escapeHtml(ex.label || '')}" data-closed="${ex.closed ? '1' : '0'}" data-open="${escapeHtml(ex.open || '')}" data-close="${escapeHtml(ex.close || '')}">`
        ).join('');
        return `<div id="pb_holidays" class="form-group${data?.always_open ? ' form-group--hidden' : ''}">
            <label>Bijzondere dagen</label>
            <p class="form-hint">Zijn jullie met feestdagen open? Kies per dag of de gewone tijden gelden. Zonder keuze waarschuwt de app dat de tijden kunnen afwijken.</p>
            ${rows || '<p class="form-hint">De komende maanden staan er geen feestdagen op de kalender.</p>'}
            ${hidden}
        </div>`;
    }

    function collectHolidayExceptions(overlay) {
        const fromRows = [...overlay.querySelectorAll('.pb-holiday')].map((el) => {
            const mode = el.querySelector('.pb-holiday-mode')?.value;
            if (mode !== 'closed' && mode !== 'custom') return null;
            return {
                date: el.getAttribute('data-date') || '',
                label: el.getAttribute('data-label') || '',
                closed: mode === 'closed',
                open: mode === 'custom' ? (el.querySelector('.pb-holiday-open')?.value || null) : null,
                close: mode === 'custom' ? (el.querySelector('.pb-holiday-close')?.value || null) : null,
            };
        });
        const kept = [...overlay.querySelectorAll('.pb-holiday-keep')].map((el) => ({
            date: el.getAttribute('data-date') || '',
            label: el.getAttribute('data-label') || '',
            closed: el.getAttribute('data-closed') === '1',
            open: el.getAttribute('data-open') || null,
            close: el.getAttribute('data-close') || null,
        }));
        return [...fromRows, ...kept].filter((ex) => ex && ex.date);
    }

    function profileBlockFormHtml(blockType, data, weekdayLabels, headerIcons, holidays) {
        const days = Array.isArray(data?.days) ? data.days : [];
        const items = Array.isArray(data?.items) ? data.items : [];
        switch (blockType) {
            case 'opening_hours':
                return profileBlockContentShell('fa-clock', 'Openingstijden', 'Wanneer jullie open zijn, plus een optionele notitie.', `
                    <div class="form-group">
                        <label>Notitie (optioneel)</label>
                        <input type="text" id="pb_note" value="${escapeHtml(data?.note || '')}" maxlength="500" placeholder="Bijv. alleen op afspraak">
                    </div>
                    ${checkboxFieldHtml('pb_always_open', 'Altijd open (24/7)', {
                        checked: !!data?.always_open,
                        hint: 'Handig voor een mini-bieb, automaat of andere locatie die altijd toegankelijk is.',
                    })}
                    <div id="pb_week_schedule" class="form-group${data?.always_open ? ' form-group--hidden' : ''}">
                        <label>Weekschema</label>
                        ${[1, 2, 3, 4, 5, 6, 0].map((day) => {
                            const label = (weekdayLabels || [])[day] || `Dag ${day}`;
                            const d = days.find((x) => Number(x.day) === day) || { day, closed: true };
                            const isOpen = !d.closed;
                            return `<div class="week-schedule-row">
                                <span class="week-schedule-row__day">${escapeHtml(label)}</span>
                                <label class="checkbox-label">
                                    <input type="checkbox" class="pb-day-open" data-day="${day}" ${isOpen ? 'checked' : ''}>
                                    <span>Open</span>
                                </label>
                                <input type="time" class="pb-day-start" data-day="${day}" value="${escapeHtml(d.open || '09:00')}" ${isOpen ? '' : 'disabled'}>
                                <span class="week-schedule-row__sep">–</span>
                                <input type="time" class="pb-day-end" data-day="${day}" value="${escapeHtml(d.close || '17:00')}" ${isOpen ? '' : 'disabled'}>
                            </div>`;
                        }).join('')}
                    </div>
                    ${profileBlockHolidayHtml(data, holidays)}`);
            case 'service_schedule':
                return profileBlockContentShell('fa-calendar-week', 'Diensten', 'Vaste diensten of momenten in de week.', `
                    <div id="pb_items_wrap">${items.map((it, i) => profileBlockServiceItemHtml(it, i, weekdayLabels)).join('')}</div>
                    <button type="button" class="btn btn-secondary" id="pb_add_item"><i class="fas fa-plus"></i> Dienst toevoegen</button>`);
            case 'match_schedule':
                return profileBlockContentShell('fa-futbol', 'Wedstrijden', 'Komende wedstrijden en het icoon in de app.', `
                    ${profileBlockHeaderIconPickerHtml(blockType, data, headerIcons)}
                    <div id="pb_items_wrap">${items.map((it, i) => profileBlockMatchItemHtml(it, i)).join('')}</div>
                    <button type="button" class="btn btn-secondary" id="pb_add_item"><i class="fas fa-plus"></i> Wedstrijd toevoegen</button>`);
            case 'membership':
                return profileBlockContentShell('fa-id-card', 'Lidmaatschap', 'Tarief, aanmelden en eventuele extra regels.', `
                    <div class="form-group"><label>Intro</label><textarea id="pb_intro" rows="3">${escapeHtml(data?.intro || '')}</textarea></div>
                    <div class="form-row">
                        <div class="form-group"><label>Contributie / tarief</label><input type="text" id="pb_fee" value="${escapeHtml(data?.fee || '')}" placeholder="Bijv. 25 per jaar"></div>
                        <div class="form-group"><label>Contact</label><input type="text" id="pb_contact" value="${escapeHtml(data?.contact || '')}"></div>
                    </div>
                    <div class="form-group"><label>Aanmeld-URL</label><input type="url" id="pb_signup_url" value="${escapeHtml(data?.signup_url || '')}" placeholder="https://…"></div>
                    <div id="pb_items_wrap">${(data?.items || []).map((it, i) => profileBlockKvItemHtml(it, i)).join('')}</div>
                    <button type="button" class="btn btn-secondary" id="pb_add_item"><i class="fas fa-plus"></i> Regel toevoegen</button>`);
            case 'facilities':
                return profileBlockContentShell('fa-door-open', 'Voorzieningen', 'Wat jullie te bieden hebben.', `
                    <div id="pb_items_wrap">${items.map((it, i) => profileBlockFacilityItemHtml(it, i)).join('')}</div>
                    <button type="button" class="btn btn-secondary" id="pb_add_item"><i class="fas fa-plus"></i> Voorziening toevoegen</button>`);
            case 'team':
                return profileBlockContentShell('fa-users', 'Team', 'Personen en rollen die in de app zichtbaar zijn.', `
                    <div id="pb_items_wrap">${items.map((it, i) => profileBlockTeamItemHtml(it, i)).join('')}</div>
                    <button type="button" class="btn btn-secondary" id="pb_add_item"><i class="fas fa-plus"></i> Persoon toevoegen</button>`);
            case 'links':
                return profileBlockContentShell('fa-link', 'Links', 'Handige knoppen naar externe pagina’s.', `
                    <div id="pb_items_wrap">${items.map((it, i) => profileBlockLinkItemHtml(it, i)).join('')}</div>
                    <button type="button" class="btn btn-secondary" id="pb_add_item"><i class="fas fa-plus"></i> Link toevoegen</button>`);
            case 'notice':
                return profileBlockContentShell('fa-bullhorn', 'Mededeling', 'Korte melding, optioneel met einddatum.', `
                    <div class="form-group"><label>Mededeling</label><textarea id="pb_text" rows="4" maxlength="500">${escapeHtml(data?.text || '')}</textarea></div>
                    <div class="form-group"><label>Tot en met (optioneel)</label><input type="date" id="pb_until" value="${escapeHtml(data?.until || '')}"><p class="form-hint">Na deze datum verdwijnt de mededeling automatisch uit de app.</p></div>`);
            case 'download':
                return profileBlockContentShell('fa-file-pdf', 'Download', 'Een PDF die bezoekers in de app kunnen openen, bijvoorbeeld een programmaboekje of folder.', `
                    <div class="form-group">
                        <label for="pb_pdf">PDF-bestand</label>
                        <input type="file" id="pb_pdf" accept="application/pdf,.pdf">
                        <p class="form-hint">Alleen PDF, maximaal 15 MB. De titel hierboven is de naam van het blok in de app.</p>
                        ${data?.pdf_url ? `<p class="form-hint">Huidige PDF: <a href="${escapeHtml(data.pdf_url)}" target="_blank" rel="noopener">bekijken</a></p>` : ''}
                        <input type="hidden" id="pb_pdf_url" value="${escapeHtml(data?.pdf_url || '')}">
                    </div>`);
            default:
                return '<p class="form-hint">Onbekend bloktype.</p>';
        }
    }

    function profileBlockItemActionsHtml() {
        return `<div class="profile-block-item-actions">
            <button type="button" class="btn-icon pb-item-up" title="Omhoog" aria-label="Omhoog"><i class="fas fa-arrow-up"></i></button>
            <button type="button" class="btn-icon pb-item-down" title="Omlaag" aria-label="Omlaag"><i class="fas fa-arrow-down"></i></button>
            <button type="button" class="btn btn-secondary btn-sm pb-remove-item">Verwijderen</button>
        </div>`;
    }

    function wireProfileBlockItemActions(overlay) {
        const updateButtons = () => {
            const items = [...overlay.querySelectorAll('#pb_items_wrap .profile-block-item')];
            items.forEach((item, idx) => {
                const up = item.querySelector('.pb-item-up');
                const down = item.querySelector('.pb-item-down');
                if (up) up.disabled = idx === 0;
                if (down) down.disabled = idx === items.length - 1;
            });
        };
        if (overlay.dataset.itemsOrderWired !== '1') {
            overlay.dataset.itemsOrderWired = '1';
            overlay.addEventListener('click', (e) => {
                const item = e.target.closest('.profile-block-item');
                const wrap = item?.closest('#pb_items_wrap');
                if (!item || !wrap) return;
                if (e.target.closest('.pb-item-up')) {
                    const prev = item.previousElementSibling;
                    if (prev) wrap.insertBefore(item, prev);
                    updateButtons();
                } else if (e.target.closest('.pb-item-down')) {
                    const next = item.nextElementSibling;
                    if (next) wrap.insertBefore(next, item);
                    updateButtons();
                } else if (e.target.closest('.pb-remove-item')) {
                    item.remove();
                    updateButtons();
                }
            });
        }
        updateButtons();
        overlay._updateProfileBlockItemButtons = updateButtons;
    }

    function profileBlockServiceItemHtml(it, i, weekdayLabels) {
        const opts = [1, 2, 3, 4, 5, 6, 0].map((w) => {
            const label = (weekdayLabels || [])[w] || `Dag ${w}`;
            return `<option value="${w}" ${Number(it?.weekday) === w ? 'selected' : ''}>${escapeHtml(label)}</option>`;
        }).join('');
        return `<div class="profile-block-item" data-item-idx="${i}">
            <div class="form-row">
                <div class="form-group"><label>Dag</label><select class="pb-weekday">${opts}</select></div>
                <div class="form-group"><label>Tijd</label><input type="time" class="pb-time" value="${escapeHtml(it?.time || '')}"></div>
            </div>
            <div class="form-group"><label>Titel</label><input type="text" class="pb-title" value="${escapeHtml(it?.title || '')}"></div>
            <div class="form-row">
                <div class="form-group"><label>Locatie</label><input type="text" class="pb-location" value="${escapeHtml(it?.location || '')}"></div>
                <div class="form-group"><label>Notitie</label><input type="text" class="pb-note" value="${escapeHtml(it?.note || '')}"></div>
            </div>
            ${profileBlockItemActionsHtml()}
        </div>`;
    }

    function profileBlockMatchItemHtml(it, i) {
        return `<div class="profile-block-item" data-item-idx="${i}">
            <div class="form-row">
                <div class="form-group"><label>Datum</label><input type="date" class="pb-date" value="${escapeHtml(it?.date || '')}"></div>
                <div class="form-group"><label>Tijd</label><input type="time" class="pb-time" value="${escapeHtml(it?.time || '')}"></div>
            </div>
            <div class="form-group"><label>Tegenstander</label><input type="text" class="pb-opponent" value="${escapeHtml(it?.opponent || '')}"></div>
            <div class="form-row">
                <div class="form-group"><label>Locatie</label><input type="text" class="pb-location" value="${escapeHtml(it?.location || '')}"></div>
                <div class="form-group"><label>Competitie</label><input type="text" class="pb-competition" value="${escapeHtml(it?.competition || '')}"></div>
            </div>
            <div class="form-group checkbox-field">
                <label class="checkbox-label"><input type="checkbox" class="pb-is-home" ${it?.is_home !== false ? 'checked' : ''}><span>Thuiswedstrijd</span></label>
            </div>
            ${profileBlockItemActionsHtml()}
        </div>`;
    }

    function profileBlockKvItemHtml(it, i) {
        return `<div class="profile-block-item" data-item-idx="${i}">
            <div class="form-row">
                <div class="form-group"><label>Label</label><input type="text" class="pb-label" value="${escapeHtml(it?.label || '')}"></div>
                <div class="form-group"><label>Waarde</label><input type="text" class="pb-value" value="${escapeHtml(it?.value || '')}"></div>
            </div>
            ${profileBlockItemActionsHtml()}
        </div>`;
    }

    function profileBlockFacilityItemHtml(it, i) {
        return `<div class="profile-block-item" data-item-idx="${i}">
            <div class="form-group"><label>Naam</label><input type="text" class="pb-label" value="${escapeHtml(it?.label || '')}"></div>
            <div class="form-group"><label>Toelichting</label><input type="text" class="pb-text" value="${escapeHtml(it?.text || '')}"></div>
            ${profileBlockItemActionsHtml()}
        </div>`;
    }

    function profileBlockTeamItemHtml(it, i) {
        return `<div class="profile-block-item" data-item-idx="${i}">
            <div class="form-row">
                <div class="form-group"><label>Naam</label><input type="text" class="pb-name" value="${escapeHtml(it?.name || '')}"></div>
                <div class="form-group"><label>Rol</label><input type="text" class="pb-role" value="${escapeHtml(it?.role || '')}"></div>
            </div>
            <div class="form-group"><label>Notitie</label><input type="text" class="pb-note" value="${escapeHtml(it?.note || '')}"></div>
            ${profileBlockItemActionsHtml()}
        </div>`;
    }

    function profileBlockLinkItemHtml(it, i) {
        return `<div class="profile-block-item" data-item-idx="${i}">
            <div class="form-row">
                <div class="form-group"><label>Label</label><input type="text" class="pb-label" value="${escapeHtml(it?.label || '')}"></div>
                <div class="form-group"><label>URL</label><input type="url" class="pb-url" value="${escapeHtml(it?.url || '')}"></div>
            </div>
            ${profileBlockItemActionsHtml()}
        </div>`;
    }

    function wireProfileBlockForm(overlay, blockType) {
        const alwaysOpenCb = overlay.querySelector('#pb_always_open');
        const weekSchedule = overlay.querySelector('#pb_week_schedule');
        const holidayBox = overlay.querySelector('#pb_holidays');
        const syncAlwaysOpen = () => {
            const hidden = !!alwaysOpenCb?.checked;
            if (weekSchedule) weekSchedule.classList.toggle('form-group--hidden', hidden);
            if (holidayBox) holidayBox.classList.toggle('form-group--hidden', hidden);
        };
        alwaysOpenCb?.addEventListener('change', syncAlwaysOpen);
        syncAlwaysOpen();
        overlay.querySelectorAll('.pb-day-open').forEach((cb) => {
            cb.addEventListener('change', () => {
                const day = cb.getAttribute('data-day');
                const start = overlay.querySelector(`.pb-day-start[data-day="${day}"]`);
                const end = overlay.querySelector(`.pb-day-end[data-day="${day}"]`);
                const enabled = cb.checked;
                if (start) start.disabled = !enabled;
                if (end) end.disabled = !enabled;
            });
        });
        overlay.querySelectorAll('.pb-holiday-mode').forEach((sel) => {
            const sync = () => {
                const row = sel.closest('.pb-holiday');
                const custom = sel.value === 'custom';
                row?.querySelectorAll('.pb-holiday-open, .pb-holiday-close').forEach((input) => {
                    input.disabled = !custom;
                });
            };
            sel.addEventListener('change', sync);
            sync();
        });
        overlay.querySelector('#pb_add_item')?.addEventListener('click', () => {
            const wrap = overlay.querySelector('#pb_items_wrap');
            if (!wrap) return;
            const idx = wrap.querySelectorAll('.profile-block-item').length;
            let html = '';
            if (blockType === 'service_schedule') html = profileBlockServiceItemHtml({}, idx, profileBlocksMeta.weekday_labels);
            else if (blockType === 'match_schedule') html = profileBlockMatchItemHtml({}, idx);
            else if (blockType === 'membership') html = profileBlockKvItemHtml({}, idx);
            else if (blockType === 'facilities') html = profileBlockFacilityItemHtml({}, idx);
            else if (blockType === 'team') html = profileBlockTeamItemHtml({}, idx);
            else if (blockType === 'links') html = profileBlockLinkItemHtml({}, idx);
            if (!html) return;
            const div = document.createElement('div');
            div.innerHTML = html;
            const node = div.firstElementChild;
            wrap.appendChild(node);
            overlay._updateProfileBlockItemButtons?.();
        });
        wireProfileBlockItemActions(overlay);
    }

    function collectProfileBlockData(overlay, blockType) {
        switch (blockType) {
            case 'opening_hours': {
                const days = [];
                for (let day = 0; day <= 6; day++) {
                    const isOpen = overlay.querySelector(`.pb-day-open[data-day="${day}"]`)?.checked;
                    days.push({
                        day,
                        closed: !isOpen,
                        open: overlay.querySelector(`.pb-day-start[data-day="${day}"]`)?.value || '09:00',
                        close: overlay.querySelector(`.pb-day-end[data-day="${day}"]`)?.value || '17:00',
                    });
                }
                return {
                    note: overlay.querySelector('#pb_note')?.value?.trim() || '',
                    always_open: overlay.querySelector('#pb_always_open')?.checked === true,
                    days,
                    exceptions: collectHolidayExceptions(overlay),
                };
            }
            case 'service_schedule':
                return {
                    items: [...overlay.querySelectorAll('.profile-block-item')].map((el) => ({
                        weekday: parseInt(el.querySelector('.pb-weekday')?.value, 10) || 0,
                        time: el.querySelector('.pb-time')?.value || '',
                        title: el.querySelector('.pb-title')?.value?.trim() || '',
                        location: el.querySelector('.pb-location')?.value?.trim() || '',
                        note: el.querySelector('.pb-note')?.value?.trim() || '',
                    })),
                };
            case 'match_schedule':
                return {
                    header_icon: overlay.querySelector('input[name="pb_header_icon"]:checked')?.value || 'football',
                    items: [...overlay.querySelectorAll('.profile-block-item')].map((el) => ({
                        date: el.querySelector('.pb-date')?.value || '',
                        time: el.querySelector('.pb-time')?.value || '',
                        opponent: el.querySelector('.pb-opponent')?.value?.trim() || '',
                        location: el.querySelector('.pb-location')?.value?.trim() || '',
                        is_home: el.querySelector('.pb-is-home')?.checked !== false,
                        competition: el.querySelector('.pb-competition')?.value?.trim() || '',
                    })),
                };
            case 'membership':
                return {
                    intro: overlay.querySelector('#pb_intro')?.value?.trim() || '',
                    fee: overlay.querySelector('#pb_fee')?.value?.trim() || '',
                    contact: overlay.querySelector('#pb_contact')?.value?.trim() || '',
                    signup_url: overlay.querySelector('#pb_signup_url')?.value?.trim() || '',
                    items: [...overlay.querySelectorAll('.profile-block-item')].map((el) => ({
                        label: el.querySelector('.pb-label')?.value?.trim() || '',
                        value: el.querySelector('.pb-value')?.value?.trim() || '',
                    })),
                };
            case 'facilities':
                return {
                    items: [...overlay.querySelectorAll('.profile-block-item')].map((el) => ({
                        label: el.querySelector('.pb-label')?.value?.trim() || '',
                        text: el.querySelector('.pb-text')?.value?.trim() || '',
                    })),
                };
            case 'team':
                return {
                    items: [...overlay.querySelectorAll('.profile-block-item')].map((el) => ({
                        name: el.querySelector('.pb-name')?.value?.trim() || '',
                        role: el.querySelector('.pb-role')?.value?.trim() || '',
                        note: el.querySelector('.pb-note')?.value?.trim() || '',
                    })),
                };
            case 'links':
                return {
                    items: [...overlay.querySelectorAll('.profile-block-item')].map((el) => ({
                        label: el.querySelector('.pb-label')?.value?.trim() || '',
                        url: el.querySelector('.pb-url')?.value?.trim() || '',
                        icon: 'link',
                    })),
                };
            case 'notice':
                return {
                    text: overlay.querySelector('#pb_text')?.value?.trim() || '',
                    until: overlay.querySelector('#pb_until')?.value || '',
                };
            case 'download':
                return {
                    pdf_url: overlay.querySelector('#pb_pdf_url')?.value?.trim() || '',
                };
            default:
                return {};
        }
    }

    async function openProfileBlockModal(blockId) {
        await ensureProfileBlocksMetaLoaded();
        const existing = blockId ? profileBlocksCache.find((b) => b.id === blockId) : null;
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay show';
        const typeOptions = (profileBlocksMeta.block_types || []).map((t) =>
            `<option value="${escapeHtml(t.id)}" ${existing?.block_type === t.id ? 'selected' : ''}>${escapeHtml(t.label)}</option>`
        ).join('');
        const initialType = existing?.block_type || profileBlocksMeta.suggested_types?.[0] || profileBlocksMeta.block_types?.[0]?.id || 'notice';
        overlay.innerHTML = `
            <div class="modal-content modal-content--wide">
                <div class="modal-header">
                    <h3>${existing ? 'Profielblok bewerken' : 'Nieuw profielblok'}</h3>
                    <button type="button" class="modal-close">&times;</button>
                </div>
                <div class="modal-body">
                    <div class="form-block">
                        <div class="form-block__head">
                            <h4 class="form-block__title"><i class="fas fa-puzzle-piece" aria-hidden="true"></i> Basis</h4>
                            <p class="form-block__intro">Titel, type en zichtbaarheid van dit blok in de app.</p>
                        </div>
                        <div class="form-group">
                            <label for="pb_title">Titel</label>
                            <input type="text" id="pb_title" maxlength="255" value="${escapeHtml(existing?.title || '')}">
                        </div>
                        <div class="form-group">
                            <label for="pb_block_type">Type</label>
                            <select id="pb_block_type" ${existing ? 'disabled' : ''}>${typeOptions}</select>
                            ${existing ? '<p class="form-hint">Het type kan na aanmaken niet meer worden gewijzigd.</p>' : ''}
                        </div>
                        ${checkboxFieldHtml('pb_visible', 'Zichtbaar in de app', { checked: existing?.is_visible !== false })}
                    </div>
                    <div id="pb_form_body" class="pb-form-body"></div>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary modal-close-btn">Annuleren</button>
                    <button type="button" class="btn btn-primary" id="pb_save_btn">Opslaan</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);

        const renderFormBody = () => {
            const type = existing?.block_type || overlay.querySelector('#pb_block_type')?.value || initialType;
            const data = existing?.data || {};
            const body = overlay.querySelector('#pb_form_body');
            if (body) {
                body.innerHTML = profileBlockFormHtml(type, data, profileBlocksMeta.weekday_labels, profileBlocksMeta.header_icons, profileBlocksMeta.upcoming_holidays);
                wireProfileBlockForm(overlay, type);
            }
        };
        renderFormBody();
        if (!existing) {
            overlay.querySelector('#pb_block_type')?.addEventListener('change', renderFormBody);
        }

        const close = () => overlay.remove();
        overlay.querySelector('.modal-close')?.addEventListener('click', close);
        overlay.querySelector('.modal-close-btn')?.addEventListener('click', close);
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

        overlay.querySelector('#pb_save_btn')?.addEventListener('click', async () => {
            const title = overlay.querySelector('#pb_title')?.value?.trim();
            if (!title) { alert('Titel is verplicht'); return; }
            const blockType = existing?.block_type || overlay.querySelector('#pb_block_type')?.value;
            const saveBtn = overlay.querySelector('#pb_save_btn');
            if (saveBtn) saveBtn.disabled = true;
            try {
                let data = collectProfileBlockData(overlay, blockType);
                if (blockType === 'download') {
                    const file = overlay.querySelector('#pb_pdf')?.files?.[0];
                    if (file) {
                        const uploaded = await uploadPdfFile(file);
                        if (!uploaded) throw new Error('PDF-upload mislukt');
                        data = { pdf_url: uploaded };
                    }
                    if (!data?.pdf_url) throw new Error('Kies een PDF-bestand.');
                }
                const payload = {
                    title,
                    data,
                    is_visible: overlay.querySelector('#pb_visible')?.checked !== false,
                };
                let res;
                if (existing) {
                    res = await fetch(`${apiBase}/org/profile-blocks/${existing.id}`, {
                        method: 'PUT',
                        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
                        body: JSON.stringify(payload),
                    });
                } else {
                    res = await fetch(`${apiBase}/org/profile-blocks`, {
                        method: 'POST',
                        headers: { ...authHeaders(), 'Content-Type': 'application/json' },
                        body: JSON.stringify({ ...payload, block_type: blockType }),
                    });
                }
                const saved = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(saved.error || saved.message || 'Opslaan mislukt');
                close();
                await loadProfileBlocks();
            } catch (err) {
                alert(err.message || 'Opslaan mislukt');
            } finally {
                if (saveBtn) saveBtn.disabled = false;
            }
        });
    }
})();

/**
 * Opmaak-toolbar: wraps de geselecteerde tekst in de opgegeven textarea met HTML-tags.
 * @param {string} textareaId
 * @param {'bold'|'italic'|'link'} format
 */
function adminFormatText(textareaId, format) {
    const ta = document.getElementById(textareaId);
    if (!ta) return;
    const start = ta.selectionStart;
    const end   = ta.selectionEnd;
    const selected = ta.value.substring(start, end);
    let before, after, newCursor;
    if (format === 'bold')        { before = '<strong>'; after = '</strong>'; }
    else if (format === 'italic') { before = '<em>';     after = '</em>'; }
    else if (format === 'link') {
        const url = prompt('URL van de link:', 'https://');
        if (!url) return;
        before = `<a href="${url}">`; after = '</a>';
    } else {
        return;
    }
    const replacement = before + (selected || 'tekst') + after;
    ta.value = ta.value.substring(0, start) + replacement + ta.value.substring(end);
    if (selected) {
        ta.setSelectionRange(start, start + replacement.length);
    } else {
        newCursor = start + before.length;
        ta.setSelectionRange(newCursor, newCursor + 5);
    }
    ta.focus();
}

function insertHtmlAtCursor(textareaId, html) {
    const ta = document.getElementById(textareaId);
    if (!ta || !html) return;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const insert = `\n${html}\n`;
    ta.value = ta.value.substring(0, start) + insert + ta.value.substring(end);
    const pos = start + insert.length;
    ta.setSelectionRange(pos, pos);
    ta.focus();
}
