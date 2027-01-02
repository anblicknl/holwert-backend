console.log('=== SCRIPT LOADED - VERSION 20260723-admin-orgs ===');

const NEWS_SHARE_BASE_URL = 'https://holwert.appenvloed.com/app-link/';
/** Publieke pagina met Open Graph op eigen domein — voor Facebook-deelvenster */
const NEWS_PUBLIC_SHARE_BASE_URL = 'https://holwert.appenvloed.com/nieuws/';
/**
 * Fotogalerij-UI (onder nieuws-tekst). Aan sinds store-versie 1.0.26 de galerie-strip toont.
 */
const NEWS_GALLERY_UI_ENABLED = true;

function getNewsShareUrl(newsId) {
    return `${NEWS_SHARE_BASE_URL}?t=news&id=${Number(newsId)}`;
}

function getNewsPublicShareUrl(newsId) {
    return `${NEWS_PUBLIC_SHARE_BASE_URL}${Number(newsId)}`;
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

/** Blok-HTML (RSS, Drupal). Een losse link of vetgedrukte tekst uit de textarea hoort hier niet bij. */
const RICH_TEXT_BLOCK_TAG =
    /<\/?(?:p|div|h[1-6]|ul|ol|li|blockquote|section|article|figure|figcaption|picture|table|tr|td|th|thead|tbody)\b/i;

function newsPreviewBrandColor(ev) {
    const raw = String(ev?.organization_brand_color || '').trim();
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

function newsPreviewLinkedEventHtml(article, escHtml) {
    const ev = article?.linked_event;
    const id = ev?.id || article?.linked_event_id;
    if (!id) return '';
    const title = ev?.title || ('Agendapunt #' + id);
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
        ? `<img src="${escHtml(ev.image_url)}" alt="">`
        : '<span class="news-preview-agenda-placeholder"><i class="fas fa-calendar-alt"></i></span>';
    const meta = ev?.location || 'Bekijk in agenda';
    const brand = newsPreviewBrandColor(ev);
    const dateText = newsPreviewBrandText(brand);
    return `
        <div class="news-preview-agenda-block">
            <div class="news-preview-agenda-label">Agenda</div>
            <div class="news-preview-agenda" aria-label="Gekoppeld agendapunt">
                <div class="news-preview-agenda-date" style="background:${escHtml(brand)};color:${escHtml(dateText)}">
                    <strong>${escHtml(day)}</strong>
                    ${month ? `<span>${escHtml(month)}</span>` : ''}
                    ${year ? `<span>${escHtml(year)}</span>` : ''}
                    ${time ? `<span class="news-preview-agenda-time">${escHtml(time)}</span>` : ''}
                </div>
                <div class="news-preview-agenda-image">${img}</div>
                <div class="news-preview-agenda-body">
                    <strong>${escHtml(title)}</strong>
                    <span>${escHtml(meta)}</span>
                </div>
            </div>
        </div>`;
}

/** Web/HTML-weergave: enters blijven staan bij een link, vet of cursief. Echte alinea-HTML niet. */
function formatRichTextForWeb(raw) {
    if (!raw) return '';
    let s = String(raw).replace(/\r\n/g, '\n');
    s = s.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
    s = s.replace(/<!--[\s\S]*?-->/g, '');
    if (!RICH_TEXT_BLOCK_TAG.test(s)) {
        const hasHtml = /<[a-z][\s\S]*>/i.test(s);
        if (!hasHtml) {
            s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        }
        s = s.replace(/\n/g, '<br />');
    }
    return s;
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
        if (typeof admin !== 'undefined' && admin?.showNotification) {
            admin.showNotification('Kon geen geldige deellink maken voor dit bericht.', 'error');
        } else {
            alert('Kon geen geldige deellink maken voor dit bericht.');
        }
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
    if (typeof admin !== 'undefined' && admin?.showNotification) {
        admin.showNotification(
            message
                ? 'Facebook geopend. Titel en inhoud staan op je klembord — plak in het bericht (Ctrl+V).'
                : 'Facebook geopend met linkpreview van dit bericht.',
            'success'
        );
    }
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

function formatAppPlatformLabel(platform) {
    const p = String(platform || '').trim().toLowerCase();
    if (p === 'ios') return 'iOS';
    if (p === 'android') return 'Android';
    if (p === 'web') return 'Web';
    return platform ? String(platform) : '';
}

function formatUserAppClientSummary(user) {
    const version = user?.last_app_version ? String(user.last_app_version) : '';
    const platform = formatAppPlatformLabel(user?.last_app_platform);
    if (!version && !platform) return 'Onbekend';
    if (version && platform) return `${version} · ${platform}`;
    return version || platform;
}

function populateOrgCategoryFilterSelect() {
    const sel = document.getElementById('orgCategoryFilter');
    if (!sel) return;
    const current = sel.value;
    sel.innerHTML = '<option value="">Alle categorieën</option>' +
        ORG_CATEGORIES.map((c) => `<option value="${c.id}">${c.label}</option>`).join('');
    if (current) sel.value = current;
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

class HolwertAdmin {
    constructor() {
        // Lokaal (localhost of 127.0.0.1) → backend op poort 3000; anders productie-API
        const host = window.location.hostname;
        const isLocalDev = host === 'localhost' || host === '127.0.0.1';
        this.apiBaseUrl = isLocalDev
            ? 'http://localhost:3000/api'
            : 'https://holwert-backend.vercel.app/api';
        this.token = localStorage.getItem('authToken');
        this.currentUser = null;

        // Gebruikers-tab state (App-gebruikers / Organisatie-inlog)
        this.currentUsersTab = 'app-gebruikers';
        this.allUsersCache = [];
        this._usersFiltersWired = false;

        // Events-tab state (Actief / Archief)
        this.currentEventsTab = 'actief';
        this.allEventsCache = [];

        /** Gevulde na loadOrganizations / ensureOrganizationsListForUsers (dropdown bij gebruikers). */
        this.organizationsList = [];

        this.init();
    }

    /** Introductietekst bovenaan een modal-formulier. */
    modalIntro(html, { warn = false } = {}) {
        return `<p class="modal-intro${warn ? ' modal-intro--warn' : ''}">${html}</p>`;
    }

    /** Consistente checkbox-rij (vinkje links, optionele hint). */
    checkboxFieldHtml(id, labelText, { checked = false, hint = '' } = {}) {
        const hintHtml = hint ? `<span class="form-hint">${hint}</span>` : '';
        return `
            <div class="form-group checkbox-field">
                <label class="checkbox-label" for="${id}">
                    <input type="checkbox" id="${id}"${checked ? ' checked' : ''}>
                    <span>${labelText}</span>
                </label>
                ${hintHtml}
            </div>`;
    }

    init() {
        populateOrgCategoryFilterSelect();
        this.setupEventListeners();
        this.checkAuth();
    }

    /** Tekst veilig in HTML (moderatie-items). */
    escHtml(s) {
        if (s == null || s === '') return '';
        const d = document.createElement('div');
        d.textContent = String(s);
        return d.innerHTML;
    }

    /** Gelijk aan server `normalizeAdminRole`: robuuste vergelijking van rollen. */
    normalizeAdminPanelRole(roleRaw) {
        if (roleRaw == null || roleRaw === '') return '';
        const s = String(roleRaw).trim().toLowerCase();
        if (!s || s === 'null' || s === 'undefined') return '';
        return s;
    }

    /** Rol uit JWT-payload (zonder verify) als fallback wanneer `user.role` ontbreekt in het login-antwoord. */
    roleFromAccessToken(jwtToken) {
        if (!jwtToken || typeof jwtToken !== 'string') return '';
        try {
            const parts = jwtToken.split('.');
            if (parts.length < 2) return '';
            let b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
            const pad = b64.length % 4;
            if (pad) b64 += '='.repeat(4 - pad);
            const payload = JSON.parse(atob(b64));
            return this.normalizeAdminPanelRole(payload.role);
        } catch {
            return '';
        }
    }

    setupAdminPasswordReset() {
        const loginForm = document.getElementById('loginForm');
        const forgotForm = document.getElementById('adminForgotForm');
        const resetForm = document.getElementById('adminResetForm');
        const showBtn = document.getElementById('showAdminForgotBtn');
        const backBtn = document.getElementById('adminForgotBackBtn');
        const errorDiv = document.getElementById('loginError');
        const params = new URLSearchParams(window.location.search);
        const resetToken = (params.get('reset') || '').trim();

        const showLogin = () => {
            if (loginForm) loginForm.hidden = false;
            if (forgotForm) forgotForm.hidden = true;
            if (resetForm) resetForm.hidden = true;
            if (showBtn) showBtn.hidden = false;
        };
        const showForgot = () => {
            if (loginForm) loginForm.hidden = true;
            if (forgotForm) forgotForm.hidden = false;
            if (resetForm) resetForm.hidden = true;
            if (showBtn) showBtn.hidden = true;
            const emailEl = document.getElementById('email');
            const forgotEmail = document.getElementById('adminForgotEmail');
            if (emailEl && forgotEmail && !forgotEmail.value) forgotEmail.value = emailEl.value || '';
        };
        const showMessage = (text, isError) => {
            if (!errorDiv) return;
            errorDiv.textContent = text || '';
            errorDiv.style.color = isError ? '#b91c1c' : '#15803d';
        };

        showBtn?.addEventListener('click', () => {
            showMessage('');
            showForgot();
        });
        backBtn?.addEventListener('click', () => {
            showMessage('');
            showLogin();
        });
        forgotForm?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = (document.getElementById('adminForgotEmail')?.value || '').trim().toLowerCase();
            const btn = forgotForm.querySelector('button[type="submit"]');
            if (btn) btn.disabled = true;
            try {
                const res = await fetch(`${this.apiBaseUrl}/auth/admin-forgot-password`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ email }),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.error || data.message || 'Versturen mislukt');
                showMessage(data.message || 'Als dit adres bekend is, ontvang je een e-mail.', false);
            } catch (err) {
                showMessage(err.message || 'Versturen mislukt', true);
            } finally {
                if (btn) btn.disabled = false;
            }
        });

        if (!/^[a-f0-9]{64}$/i.test(resetToken)) return;
        if (loginForm) loginForm.hidden = true;
        if (forgotForm) forgotForm.hidden = true;
        if (resetForm) resetForm.hidden = false;
        if (showBtn) showBtn.hidden = true;

        resetForm?.addEventListener('submit', async (e) => {
            e.preventDefault();
            const password = document.getElementById('adminResetPassword')?.value || '';
            const again = document.getElementById('adminResetPassword2')?.value || '';
            if (password.length < 6) {
                showMessage('Het wachtwoord moet minimaal 6 tekens zijn.', true);
                return;
            }
            if (password !== again) {
                showMessage('De wachtwoorden komen niet overeen.', true);
                return;
            }
            const btn = resetForm.querySelector('button[type="submit"]');
            if (btn) btn.disabled = true;
            try {
                const res = await fetch(`${this.apiBaseUrl}/auth/admin-reset-password`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token: resetToken, password }),
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.error || data.message || 'Opslaan mislukt');
                showMessage(data.message || 'Je wachtwoord is bijgewerkt. Je kunt nu inloggen.', false);
                if (resetForm) resetForm.hidden = true;
                showLogin();
                const url = new URL(window.location.href);
                url.searchParams.delete('reset');
                window.history.replaceState(null, '', url.pathname + url.search);
            } catch (err) {
                showMessage(err.message || 'Opslaan mislukt', true);
            } finally {
                if (btn) btn.disabled = false;
            }
        });
    }

    setupEventListeners() {
        // Login form
        const loginForm = document.getElementById('loginForm');
        if (loginForm) {
            loginForm.addEventListener('submit', (e) => {
                e.preventDefault();
                this.handleLogin();
            });
        }
        this.setupAdminPasswordReset();

        const loginPwToggle = document.getElementById('loginPasswordToggle');
        const loginPwInput = document.getElementById('password');
        if (loginPwToggle && loginPwInput) {
            loginPwToggle.addEventListener('click', () => {
                const tonen = loginPwInput.type === 'password';
                loginPwInput.type = tonen ? 'text' : 'password';
                loginPwToggle.setAttribute('aria-pressed', tonen ? 'true' : 'false');
                loginPwToggle.setAttribute('aria-label', tonen ? 'Wachtwoord verbergen' : 'Wachtwoord tonen');
                loginPwToggle.title = tonen ? 'Wachtwoord verbergen' : 'Wachtwoord tonen';
                const icon = loginPwToggle.querySelector('i');
                if (icon) {
                    icon.className = tonen ? 'fas fa-eye-slash' : 'fas fa-eye';
                }
            });
        }

        // Logout button
        const logoutBtn = document.getElementById('logoutBtn');
        if (logoutBtn) {
            logoutBtn.addEventListener('click', () => {
                this.handleLogout();
            });
        }

        // Add News button
        const addNewsBtn = document.getElementById('addNewsBtn');
        if (addNewsBtn) {
            addNewsBtn.addEventListener('click', () => {
                this.showCreateNewsModal();
            });
        }

        // Add Organization button
        const addOrganizationBtn = document.getElementById('addOrganizationBtn');
        if (addOrganizationBtn) {
            addOrganizationBtn.addEventListener('click', () => {
                this.showCreateOrganizationModal();
            });
        }

        const orgOverviewBtn = document.getElementById('orgOverviewBtn');
        if (orgOverviewBtn) {
            orgOverviewBtn.addEventListener('click', () => {
                void this.openOrganizationsOverviewModal();
            });
        }

        const migrateOrgLogosBtn = document.getElementById('migrateOrgLogosBtn');
        if (migrateOrgLogosBtn) {
            migrateOrgLogosBtn.addEventListener('click', () => this.migrateEmbeddedLogos({ manual: true }));
        }

        const bindRecompress = (id, type, hintId) => {
            const btn = document.getElementById(id);
            if (btn) {
                btn.addEventListener('click', () => this.recompressHostedMedia({
                    manual: true,
                    type,
                    hintId,
                    buttonId: id,
                }));
            }
        };
        bindRecompress('recompressMediaBtn', 'all', null);
        bindRecompress('recompressProfilesBtn', 'profiles', 'profilesOptimizeHint');
        bindRecompress('recompressPracticalBtn', 'practical', 'practicalOptimizeHint');

        const checkBrokenLinksBtn = document.getElementById('checkBrokenLinksBtn');
        if (checkBrokenLinksBtn) {
            checkBrokenLinksBtn.addEventListener('click', () => this.scanBrokenMediaLinks());
        }
        const clearBrokenLinksBtn = document.getElementById('clearBrokenLinksBtn');
        if (clearBrokenLinksBtn) {
            clearBrokenLinksBtn.addEventListener('click', () => this.clearBrokenMediaLinks());
        }
        const findOrphansBtn = document.getElementById('findOrphansBtn');
        if (findOrphansBtn) {
            findOrphansBtn.addEventListener('click', () => this.scanOrphanUploads());
        }
        const deleteOrphansBtn = document.getElementById('deleteOrphansBtn');
        if (deleteOrphansBtn) {
            deleteOrphansBtn.addEventListener('click', () => this.deleteOrphanUploads());
        }
        const flushCacheBtn = document.getElementById('flushCacheBtn');
        if (flushCacheBtn) {
            flushCacheBtn.addEventListener('click', () => this.flushApiCache());
        }
        const scanFallbackMediaBtn = document.getElementById('scanFallbackMediaBtn');
        if (scanFallbackMediaBtn) {
            scanFallbackMediaBtn.addEventListener('click', () => this.scanFallbackMedia({ delete: false }));
        }
        const pruneFallbackMediaBtn = document.getElementById('pruneFallbackMediaBtn');
        if (pruneFallbackMediaBtn) {
            pruneFallbackMediaBtn.addEventListener('click', () => this.pruneFallbackMedia());
        }

        const addOrgDashboardAccountBtn = document.getElementById('addOrgDashboardAccountBtn');
        if (addOrgDashboardAccountBtn) {
            addOrgDashboardAccountBtn.addEventListener('click', () => {
                void this.showCreateOrgDashboardUserModal();
            });
        }

        // Add User / dashboard-account button (afhankelijk van actieve gebruikers-tab)
        const addUserBtn = document.getElementById('addUserBtn');
        if (addUserBtn) {
            addUserBtn.addEventListener('click', () => {
                if (this.currentUsersTab === 'organisatie-inlog') {
                    void this.showCreateOrgDashboardUserModal();
                } else {
                    void this.showCreateUserModal();
                }
            });
        }

        // Add Event button
        const addEventBtn = document.getElementById('addEventBtn');
        if (addEventBtn) {
            addEventBtn.addEventListener('click', () => {
                console.log('[Admin] + Nieuw evenement klik geregistreerd');
                this.openCreateEventModal();
            });
        }

        // Events tabs (Actief / Archief)
        const eventTabs = document.querySelectorAll('.events-tab');
        if (eventTabs && eventTabs.length) {
            eventTabs.forEach(tab => {
                tab.addEventListener('click', () => {
                    const tabKey = tab.getAttribute('data-events-tab') || 'actief';
                    console.log('[Admin] Events tab klik:', tabKey);
                    this.currentEventsTab = tabKey;

                    // Active styling
                    eventTabs.forEach(t => t.classList.remove('active'));
                    tab.classList.add('active');

                    // Herteken events-lijst op basis van geselecteerde tab
                    this.updateEventsView();
                });
            });
        }

        // Users tabs (App-gebruikers / Organisatie-inlog)
        const userTabs = document.querySelectorAll('.users-tab');
        if (userTabs && userTabs.length) {
            userTabs.forEach(tab => {
                tab.addEventListener('click', () => {
                    const tabKey = tab.getAttribute('data-users-tab') || 'app-gebruikers';
                    console.log('[Admin] Users tab klik:', tabKey);
                    this.currentUsersTab = tabKey;

                    // Active styling
                    userTabs.forEach(t => t.classList.remove('active'));
                    tab.classList.add('active');

                    this.updateUsersTabActions();
                    this.updateUsersView();
                });
            });
            this.updateUsersTabActions();
        }

        // Gebruikers: oog / bewerken / verwijderen (geen inline onclick — werkt niet bij CSP op sommige hosts)
        const usersContentEl = document.getElementById('usersContent');
        if (usersContentEl && !usersContentEl.dataset.actionsBound) {
            usersContentEl.dataset.actionsBound = '1';
            usersContentEl.addEventListener('click', (e) => {
                const el = e.target.closest('[data-user-action]');
                if (!el || !usersContentEl.contains(el)) return;
                e.preventDefault();
                const action = el.getAttribute('data-user-action');
                const id = parseInt(el.getAttribute('data-user-id'), 10);
                if (!action || Number.isNaN(id)) return;
                if (action === 'view') {
                    this.viewUser(id);
                    return;
                }
                if (action === 'edit') {
                    this.editUser(id);
                    return;
                }
                if (action === 'delete') {
                    this.deleteUser(id);
                    return;
                }
                if (action === 'role') {
                    this.changeUserRole(id);
                    return;
                }
                if (action === 'status') {
                    const a = el.getAttribute('data-user-active');
                    const isActive = a === '1' || a === 'true';
                    this.toggleUserStatus(id, isActive);
                }
            });
        }

        // Evenementen: bekijken / bewerken / verwijderen (geen inline onclick — CSP)
        const eventsContentEl = document.getElementById('eventsContent');
        if (eventsContentEl && !eventsContentEl.dataset.actionsBound) {
            eventsContentEl.dataset.actionsBound = '1';
            eventsContentEl.addEventListener('click', (e) => {
                const el = e.target.closest('[data-event-action]');
                if (!el || !eventsContentEl.contains(el)) return;
                e.preventDefault();
                const action = el.getAttribute('data-event-action');
                const id = parseInt(el.getAttribute('data-event-id'), 10);
                if (Number.isNaN(id)) return;
                if (action === 'view') {
                    this.viewEvent(id);
                    return;
                }
                if (action === 'edit') {
                    this.editEvent(id);
                    return;
                }
                if (action === 'duplicate') {
                    this.duplicateEvent(id);
                    return;
                }
                if (action === 'delete') {
                    let title = '';
                    const enc = el.getAttribute('data-event-title');
                    if (enc) {
                        try {
                            title = decodeURIComponent(enc);
                        } catch {
                            title = '';
                        }
                    }
                    this.deleteEvent(id, title || 'dit evenement');
                }
            });
        }

        // Organizations table + mobiele kaarten (edit/delete/approve) via event delegation
        const organizationsListWrap = document.getElementById('organizationsListWrap');
        if (organizationsListWrap) {
            organizationsListWrap.addEventListener('click', (e) => {
                const viewBtn = e.target.closest('.organization-view-btn');
                const editBtn = e.target.closest('.organization-edit-btn');
                const blocksBtn = e.target.closest('.organization-blocks-btn');
                const deleteBtn = e.target.closest('.organization-delete-btn');
                const approveBtn = e.target.closest('.organization-approve-btn');
                if (viewBtn && viewBtn.dataset.orgId) {
                    const orgId = parseInt(viewBtn.dataset.orgId, 10);
                    if (!isNaN(orgId)) {
                        void this.viewOrganization(orgId);
                    }
                } else if (blocksBtn && blocksBtn.dataset.orgId) {
                    const orgId = parseInt(blocksBtn.dataset.orgId, 10);
                    const orgName = decodeURIComponent(blocksBtn.getAttribute('data-org-name') || '');
                    if (!isNaN(orgId)) {
                        this.openOrganizationProfileBlocks(orgId, orgName);
                    }
                } else if (editBtn && editBtn.dataset.orgId) {
                    const orgId = parseInt(editBtn.dataset.orgId, 10);
                    console.log('[Admin] Edit organization klik geregistreerd, id =', orgId);
                    if (!isNaN(orgId)) {
                        this.editOrganization(orgId);
                    }
                } else if (approveBtn && approveBtn.dataset.orgId) {
                    const orgId = parseInt(approveBtn.dataset.orgId, 10);
                    if (!isNaN(orgId)) {
                        void this.approveContent('organization', orgId);
                    }
                } else if (deleteBtn && deleteBtn.dataset.orgId) {
                    const orgId = parseInt(deleteBtn.dataset.orgId, 10);
                    console.log('[Admin] Delete organization klik geregistreerd, id =', orgId);
                    if (!isNaN(orgId)) {
                        this.deleteOrganization(orgId);
                    }
                }
            });
        }

        // Navigation
        const navLinks = document.querySelectorAll('.nav-item');
        navLinks.forEach(link => {
            link.addEventListener('click', (e) => {
                e.preventDefault();
                const section = e.currentTarget.getAttribute('data-section');
                this.showSection(section);
            });
        });

        this.initSidebarToggle();
        document.querySelectorAll('#usage [data-usage-period]').forEach((btn) => {
            btn.addEventListener('click', () => {
                this.loadUsage(btn.getAttribute('data-usage-period') || 'month');
            });
        });

        // Praktisch (tegels) - nieuw item
        const addPracticalBtn = document.getElementById('addPracticalBtn');
        if (addPracticalBtn) {
            addPracticalBtn.addEventListener('click', () => this.createPracticalItem());
        }

        // Afvalkalender (Content sectie)
        const saveAfvalkalenderBtn = document.getElementById('saveAfvalkalenderBtn');
        if (saveAfvalkalenderBtn) {
            saveAfvalkalenderBtn.addEventListener('click', () => this.saveAfvalkalender());
        }

        const saveModerationNotificationEmailBtn = document.getElementById('saveModerationNotificationEmailBtn');
        if (saveModerationNotificationEmailBtn) {
            saveModerationNotificationEmailBtn.addEventListener('click', () => this.saveModerationNotificationEmail());
        }
        const testModerationNotificationEmailBtn = document.getElementById('testModerationNotificationEmailBtn');
        if (testModerationNotificationEmailBtn) {
            testModerationNotificationEmailBtn.addEventListener('click', () => this.testModerationNotificationEmail());
        }
        const saveDorpsomroeperBtn = document.getElementById('saveDorpsomroeperBtn');
        if (saveDorpsomroeperBtn) {
            saveDorpsomroeperBtn.addEventListener('click', () => this.saveDorpsomroeper());
        }
        const saveDashboardBannerBtn = document.getElementById('saveDashboardBannerBtn');
        if (saveDashboardBannerBtn) {
            saveDashboardBannerBtn.addEventListener('click', () => this.saveDashboardBanner());
        }
        const dashboardBannerEnabled = document.getElementById('dashboardBannerEnabled');
        if (dashboardBannerEnabled) {
            dashboardBannerEnabled.addEventListener('change', (e) => {
                if (!e.target.checked) void this.saveDashboardBanner();
            });
        }
        const dorpsomroeperEnabled = document.getElementById('dorpsomroeperEnabled');
        if (dorpsomroeperEnabled) {
            dorpsomroeperEnabled.addEventListener('change', (e) => {
                if (!e.target.checked) {
                    void this.saveDorpsomroeper();
                }
            });
        }
        const afvalOudPapierType = document.getElementById('afvalOudPapierType');
        if (afvalOudPapierType) {
            afvalOudPapierType.addEventListener('change', (e) => {
                const isRecurring = e.target.value === 'recurring';
                const recurringEl = document.getElementById('afvalOudPapierRecurring');
                const datesEl = document.getElementById('afvalOudPapierDates');
                if (recurringEl) recurringEl.style.display = isRecurring ? 'block' : 'none';
                if (datesEl) datesEl.style.display = isRecurring ? 'none' : 'block';
            });
        }
    }

    async checkAuth() {
        console.log('=== CHECK AUTH ===');
        console.log('HolwertAdmin initialized');
        console.log('API Base URL:', this.apiBaseUrl);
        console.log('Token:', this.token);
        
        if (this.token) {
            console.log('Token found, showing main screen');
            try {
                const profRes = await fetch(`${this.apiBaseUrl}/auth/profile`, {
                    headers: { Authorization: `Bearer ${this.token}` },
                });
                if (profRes.ok) {
                    const profData = await profRes.json();
                    if (profData.user) this.currentUser = profData.user;
                }
            } catch (e) {
                console.warn('Kon profiel bij checkAuth niet laden:', e);
            }
            this.showMainScreen();
            console.log('Calling showSection(dashboard)');
            this.showSection('dashboard');
            console.log('Calling loadDashboard()');
            this.loadDashboard();
        } else {
            console.log('No token, showing login screen');
            this.showLoginScreen();
        }
        console.log('=== END CHECK AUTH ===');
    }

    initSidebarToggle() {
        const mainScreen = document.getElementById('mainScreen');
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

        document.querySelectorAll('.nav-item').forEach((el) => {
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

    showLoginScreen() {
        const loginScreen = document.getElementById('loginScreen');
        const mainScreen = document.getElementById('mainScreen');

        document.body.classList.add('admin-login-open');
        if (loginScreen) {
            loginScreen.classList.add('active');
            loginScreen.style.display = '';
        }
        if (mainScreen) {
            mainScreen.classList.remove('active');
            mainScreen.style.display = '';
            mainScreen.classList.remove('sidebar-open');
        }
        document.body.style.overflow = '';
    }

    showMainScreen() {
        console.log('=== SHOW MAIN SCREEN ===');
        const loginScreen = document.getElementById('loginScreen');
        const mainScreen = document.getElementById('mainScreen');

        document.body.classList.remove('admin-login-open');
        if (loginScreen) {
            loginScreen.classList.remove('active');
            loginScreen.style.display = '';
        }
        if (mainScreen) {
            mainScreen.classList.add('active');
            mainScreen.style.display = '';
        } else {
            console.error('Main screen element not found!');
        }

        // Start automatische polling van notificatie-badges
        this.startBadgePolling();
        this.updateSuperAdminUiVisibility();

        console.log('=== END SHOW MAIN SCREEN ===');
    }

    updateSuperAdminUiVisibility() {
        const role = String(this.currentUser?.role || '').trim().toLowerCase();
        const canManageDorpsomroeper = role === 'superadmin' || role === 'admin';
        const navItem = document.getElementById('dorpsomroeperNavItem');
        if (navItem) {
            navItem.style.display = canManageDorpsomroeper ? '' : 'none';
        }
        const bannerNav = document.getElementById('dashboardBannerNavItem');
        if (bannerNav) {
            bannerNav.style.display = canManageDorpsomroeper ? '' : 'none';
        }
    }

    startBadgePolling() {
        // Voorkomen dat er meerdere intervals tegelijk lopen
        if (this._badgePollTimer) clearInterval(this._badgePollTimer);
        if (this._badgeVisibilityHandler) {
            document.removeEventListener('visibilitychange', this._badgeVisibilityHandler);
        }

        const POLL_MS = 10 * 60 * 1000; // 10 minuten; alleen als tab zichtbaar is
        const tick = () => {
            if (!this.token) {
                this.stopBadgePolling();
                return;
            }
            if (typeof document !== 'undefined' && document.hidden) return;
            this.loadNotificationCounts();
        };

        this._badgePollTimer = setInterval(tick, POLL_MS);
        this._badgeVisibilityHandler = () => {
            if (!document.hidden && this.token) {
                this.loadNotificationCounts();
            }
        };
        document.addEventListener('visibilitychange', this._badgeVisibilityHandler);
    }

    stopBadgePolling() {
        if (this._badgePollTimer) {
            clearInterval(this._badgePollTimer);
            this._badgePollTimer = null;
        }
        if (this._badgeVisibilityHandler) {
            document.removeEventListener('visibilitychange', this._badgeVisibilityHandler);
            this._badgeVisibilityHandler = null;
        }
    }

    async handleLogin() {
        console.log('=== LOGIN START ===');
        /** Voorkomt dat `finally` meteen «Succesvol!» overschrijft (daardoor leek inloggen «niets» te doen). */
        let loginSucceeded = false;

        const emailEl = document.getElementById('email');
        const passwordEl = document.getElementById('password');
        const errorDiv = document.getElementById('loginError');
        const submitBtn = document.querySelector('#loginForm button[type="submit"]')
            || document.querySelector('#loginForm input[type="submit"]')
            || document.querySelector('#loginForm .btn')
            || document.querySelector('button[type="submit"]');
        let span = null;

        const email = emailEl ? emailEl.value : '';
        const password = passwordEl ? passwordEl.value : '';

        console.log('Email element present:', !!emailEl);
        console.log('Password element present:', !!passwordEl);
        console.log('Submit button present:', !!submitBtn);
        console.log('Email:', email);
        console.log('Password length:', password ? password.length : 0);

        // Clear previous errors
        if (errorDiv) {
            errorDiv.innerHTML = '';
            errorDiv.style.display = 'none';
        }

        // Basic validation
        if (!email || !password) {
            console.log('Validation failed: missing fields');
            if (errorDiv) {
                errorDiv.innerHTML = 'Vul alle velden in';
                errorDiv.style.display = 'block';
            }
            return;
        }

        // Show loading state (null-safe)
        if (submitBtn) {
            submitBtn.disabled = true;
            span = submitBtn.querySelector('span');
            if (span) span.textContent = 'Inloggen...';
        }

        try {
            console.log('Sending request to:', `${this.apiBaseUrl}/auth/login`);
            
            const response = await fetch(`${this.apiBaseUrl}/auth/login`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ email, password }),
            });

            console.log('Response status:', response.status);

            const data = await response.json();
            console.log('Response data:', data);

            if (response.ok) {
                console.log('Login successful!');
                this.token = data.token;
                const elevated = new Set(['admin', 'superadmin', 'editor']);
                // Toegang baseren op login-antwoord + JWT-payload; profiel-fetch blokkeert niet meer de login
                // (was: lege rol als /auth/profile faalt of JSON breekt → geen toegang).
                let panelRole = this.normalizeAdminPanelRole(data.user && data.user.role);
                if (!panelRole) panelRole = this.roleFromAccessToken(data.token);

                if (!panelRole || !elevated.has(panelRole)) {
                    this.token = null;
                    if (errorDiv) {
                        errorDiv.innerHTML = 'Dit account heeft geen rechten voor het beheerderspaneel. Je rol moet <strong>admin</strong>, <strong>superadmin</strong> of <strong>editor</strong> zijn (niet alleen «gebruiker»).';
                        errorDiv.style.display = 'block';
                        errorDiv.style.color = 'red';
                    }
                    return;
                }

                this.currentUser = data.user || null;
                try {
                    const profRes = await fetch(`${this.apiBaseUrl}/auth/profile`, {
                        headers: { 'Authorization': `Bearer ${this.token}` }
                    });
                    if (profRes.ok) {
                        const profData = await profRes.json();
                        if (profData.user) this.currentUser = profData.user;
                    }
                } catch (e) {
                    console.warn('Kon profiel na login niet laden (niet kritiek):', e);
                }

                loginSucceeded = true;
                localStorage.setItem('authToken', this.token);
                
                if (span) span.textContent = 'Succesvol!';
                
                // Show success message
                if (errorDiv) {
                    errorDiv.innerHTML = 'Inloggen succesvol!';
                    errorDiv.style.display = 'block';
                    errorDiv.style.color = 'green';
                }
                
                setTimeout(() => {
                    console.log('Switching to main screen');
                    const loginSpan = document.querySelector('#loginForm button[type="submit"] span');
                    if (loginSpan) loginSpan.textContent = 'Inloggen';
                    this.showMainScreen();
                    this.showSection('dashboard');
                }, 400);
            } else {
                console.log('Login failed:', data);
                if (errorDiv) {
                    const msg = data.error || data.message || 'Inloggen mislukt';
                    errorDiv.textContent = typeof msg === 'string' ? msg : 'Inloggen mislukt';
                    errorDiv.style.display = 'block';
                    errorDiv.style.color = 'red';
                }
            }
        } catch (error) {
            console.error('Login error:', error);
            if (errorDiv) {
                errorDiv.innerHTML = 'Verbindingsfout: ' + error.message;
                errorDiv.style.display = 'block';
                errorDiv.style.color = 'red';
            }
        } finally {
            if (submitBtn) submitBtn.disabled = false;
            if (!loginSucceeded && span) span.textContent = 'Inloggen';
            console.log('=== LOGIN END ===');
        }
    }

    handleLoginError(data, email, password) {
        const errorDiv = document.getElementById('loginError');
        
        // Clear field errors first
        this.clearFieldErrors();

        if (data.field === 'email') {
            this.showFieldError('email', data.error);
            this.showError(data.suggestion || data.error);
        } else if (data.field === 'password') {
            this.showFieldError('password', data.error);
            this.showError(data.suggestion || data.error);
        } else if (data.field === 'account') {
            this.showError(data.error + '. ' + (data.suggestion || ''));
        } else {
            this.showError(data.error || 'Inloggen mislukt');
        }
    }

    showFieldError(fieldName, message) {
        const field = document.getElementById(fieldName);
        if (field) {
            field.style.borderColor = '#ff3b30';
            field.style.boxShadow = '0 0 0 4px rgba(255, 59, 48, 0.1)';
            
            // Add error message below field
            let errorMsg = field.parentNode.querySelector('.field-error');
            if (!errorMsg) {
                errorMsg = document.createElement('div');
                errorMsg.className = 'field-error';
                errorMsg.style.color = '#ff3b30';
                errorMsg.style.fontSize = '12px';
                errorMsg.style.marginTop = '4px';
                field.parentNode.appendChild(errorMsg);
            }
            errorMsg.textContent = message;
        }
    }

    clearFieldErrors() {
        // Clear email field error
        const emailField = document.getElementById('email');
        if (emailField) {
            emailField.style.borderColor = '';
            emailField.style.boxShadow = '';
            const emailError = emailField.parentNode.querySelector('.field-error');
            if (emailError) emailError.remove();
        }

        // Clear password field error
        const passwordField = document.getElementById('password');
        if (passwordField) {
            passwordField.style.borderColor = '';
            passwordField.style.boxShadow = '';
            const passwordError = passwordField.parentNode.querySelector('.field-error');
            if (passwordError) passwordError.remove();
        }
    }

    showError(message) {
        const errorDiv = document.getElementById('loginError');
        errorDiv.innerHTML = `
            <div style="display: flex; align-items: center; gap: 8px;">
                <i class="fas fa-exclamation-triangle" style="color: #ff3b30;"></i>
                <span>${message}</span>
            </div>
        `;
        errorDiv.classList.add('show');
    }

    handleLogout() {
        this.stopBadgePolling();
        this.token = null;
        this.currentUser = null;
        localStorage.removeItem('authToken');
        this.showLoginScreen();
    }

    showSection(sectionName) {
        console.log('=== SHOW SECTION ===');
        console.log('Section name:', sectionName);
        
        // Update navigation
        document.querySelectorAll('.nav-item').forEach(link => {
            link.classList.remove('active');
        });
        const navLink = document.querySelector(`.nav-item[data-section="${sectionName}"]`);
        if (navLink) {
            navLink.classList.add('active');
            console.log('Nav link activated:', navLink);
        } else {
            console.error('Nav link not found for section:', sectionName);
        }

        // Show section content - support both .section and .content-section
        document.querySelectorAll('.section, .content-section').forEach(section => {
            section.classList.remove('active');
            console.log('Removed active from section:', section.id);
        });
        const targetSection = document.getElementById(sectionName);
        if (targetSection) {
            targetSection.classList.add('active');
            console.log('Activated section:', targetSection);
            console.log('Section classes:', targetSection.className);
        } else {
            console.error('Target section not found:', sectionName);
        }

        // Load section data
        this.loadSectionData(sectionName);
        
        // Refresh notification counts when navigating
        this.loadNotificationCounts();
        
        console.log('=== END SHOW SECTION ===');
    }

    async loadSectionData(sectionName) {
        switch (sectionName) {
            case 'dashboard':
                this.loadDashboard();
                break;
            case 'users':
                this.loadUsers();
                break;
            case 'organizations':
                console.log('Loading organizations section...');
                this.loadOrganizations();
                break;
            case 'news':
                this.loadNews();
                break;
            case 'events':
                this.loadEvents();
                break;
            case 'found-lost':
                this.loadFoundLost();
                break;
            case 'dorpsomroeper':
                this.loadDorpsomroeper();
                break;
            case 'dashboard-banner':
                this.loadDashboardBanner();
                break;
            case 'moderation':
                this.loadModeration();
                break;
            case 'practical':
                this.loadPractical();
                this.loadAfvalkalender();
                break;
            case 'content-pages':
                this.loadContentPages();
                break;
            case 'usage':
                this.loadUsage(this.usagePeriod || 'month');
                break;
        }
    }

    usageTable(rows, withWeekly = false) {
        const used = rows.filter((row) => row.views > 0);
        const unused = rows.filter((row) => !row.views);
        const head = withWeekly
            ? '<th>Onderdeel</th><th>Keer</th><th>Uniek</th><th>Per week</th>'
            : '<th>Onderdeel</th><th>Keer</th><th>Uniek</th>';
        const table = used.length
            ? `<div class="data-table-container"><table class="data-table"><thead><tr>${head}</tr></thead><tbody>
                ${used.map((row) => `<tr><td>${this.escHtml(row.label)}</td><td>${row.views}</td><td>${row.devices}</td>${withWeekly ? `<td>${row.weekly || 0}</td>` : ''}</tr>`).join('')}
               </tbody></table></div>`
            : '<p class="text-muted">Nog niets gemeten.</p>';
        const quiet = unused.length
            ? `<p class="usage-unused"><strong>Nog niet gebruikt:</strong> ${unused.map((row) => this.escHtml(row.label)).join(' · ')}</p>`
            : '';
        return table + quiet;
    }

    usageFunnels(funnels) {
        return `<div class="usage-split">${(funnels || []).map((funnel) => {
            const first = Number(funnel.steps?.[0]?.views) || 0;
            const steps = (funnel.steps || []).map((step, index) => {
                const views = Number(step.views) || 0;
                const pct = index === 0 || !first ? '' : ` <span class="text-muted">${Math.round((views / first) * 100)}%</span>`;
                return `<div class="usage-bar-row"><span>${this.escHtml(step.label)}</span><span>${views}${pct}</span></div>`;
            }).join('');
            return `<div><h3 class="usage-heading">${this.escHtml(funnel.title)}</h3>${steps}</div>`;
        }).join('')}</div>`;
    }

    usageBars(items, labelKey) {
        const max = Math.max(1, ...items.map((item) => item.views || 0));
        return `<div class="usage-bars">${items.map((item) => {
            const width = Math.round(((item.views || 0) / max) * 100);
            return `<div class="usage-bar-row"><span>${this.escHtml(String(item[labelKey]))}</span><span class="usage-bar"><span style="width:${width}%"></span></span><span>${item.views || 0}</span></div>`;
        }).join('')}</div>`;
    }

    async loadUsage(period = 'month') {
        this.usagePeriod = period;
        const container = document.getElementById('usageContent');
        if (!container) return;
        document.querySelectorAll('#usage [data-usage-period]').forEach((btn) => {
            const active = btn.getAttribute('data-usage-period') === period;
            btn.classList.toggle('btn-primary', active);
            btn.classList.toggle('btn-secondary', !active);
        });
        container.innerHTML = '<p class="text-muted">Laden…</p>';
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/usage?period=${encodeURIComponent(period)}`, {
                headers: { Authorization: `Bearer ${this.token}` },
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.message || data.error || 'Laden mislukt');
            const total = Number(data.total) || 0;
            const previous = Number(data.previous_total) || 0;
            const delta = previous === 0 ? null : Math.round(((total - previous) / previous) * 100);
            const deltaText = delta == null
                ? 'Geen vorige periode om mee te vergelijken.'
                : `${delta > 0 ? delta + '% meer' : delta < 0 ? Math.abs(delta) + '% minder' : 'evenveel'} dan de periode ervoor.`;
            const push = data.push || {};
            const hours = Array.isArray(data.hours) ? data.hours : [];
            const busiest = hours.reduce((best, row) => (row.views > (best?.views || 0) ? row : best), null);
            const hourNote = busiest && busiest.views
                ? `Drukste uur: ${String(busiest.hour).padStart(2, '0')}:00–${String(busiest.hour).padStart(2, '0')}:59.`
                : '';
            const groups = (data.groups || []).map((group) =>
                `<p><strong>${this.escHtml(group.label)}:</strong> ${(group.items || []).map((item) => `${this.escHtml(item.label)} (${item.devices})`).join(' · ') || 'geen schermen'}</p>`
            ).join('');
            if (!total) {
                container.innerHTML = '<p class="text-muted">Nog geen gebruik gemeten in deze periode. De telling start zodra de volgende app-versie is geïnstalleerd.</p>';
                return;
            }
            container.innerHTML = `
                <div class="stats-grid usage-stats">
                    <div class="stat-card"><div class="stat-content"><h3>${total}</h3><p>Keer geopend</p></div></div>
                    <div class="stat-card"><div class="stat-content"><h3>${Number(data.devices) || 0}</h3><p>Verschillende apparaten</p></div></div>
                    <div class="stat-card"><div class="stat-content"><h3>${Number(push.devices) || 0}</h3><p>Via een melding (${Number(push.views) || 0} keer)</p></div></div>
                </div>
                <p class="section-description">${this.escHtml(data.label || '')}. ${this.escHtml(deltaText)} ${this.escHtml(hourNote)} Uniek is het aantal verschillende apparaten. Per week is het gemiddelde daarvan. Er worden geen namen opgeslagen.</p>
                <h3 class="usage-heading">Onderdelen</h3>
                ${this.usageTable(data.screens || [], true)}
                <h3 class="usage-heading">Afgemaakt</h3>
                ${this.usageFunnels(data.funnels || [])}
                <h3 class="usage-heading">Per relatie met Holwert</h3>
                ${groups || '<p class="text-muted">Nog geen ingelogd gebruik in deze periode.</p>'}
                <h3 class="usage-heading">Functies</h3>
                ${this.usageTable(data.actions || [], true)}
                <div class="usage-split">
                    <div>
                        <h3 class="usage-heading">Dagen</h3>
                        ${this.usageBars(data.weekdays || [], 'label')}
                    </div>
                    <div>
                        <h3 class="usage-heading">Uren</h3>
                        ${this.usageBars((data.hours || []).filter((row) => row.views > 0).map((row) => ({ ...row, label: String(row.hour).padStart(2, '0') + ':00' })), 'label')}
                    </div>
                </div>
                <div class="usage-split">
                    <div>
                        <h3 class="usage-heading">Toestel</h3>
                        ${this.usageTable((data.platforms || []).map((row) => ({ label: row.platform, views: row.views, devices: row.devices })))}
                    </div>
                    <div>
                        <h3 class="usage-heading">App-versies</h3>
                        ${this.usageTable((data.versions || []).map((row) => ({ label: row.version, views: row.views, devices: row.devices })))}
                    </div>
                </div>`;
        } catch (error) {
            container.innerHTML = `<p class="text-muted">${this.escHtml(error.message || 'Laden mislukt')}</p>`;
        }
    }

    renderDashboardStats(statsData) {
        const totalUsersEl = document.getElementById('totalUsers');
        const totalOrgsEl = document.getElementById('totalOrganizations');
        const totalNewsEl = document.getElementById('totalNews');
        const totalEventsEl = document.getElementById('totalEvents');

        if (totalUsersEl) {
            const appUsers = statsData.app_users ?? statsData.users ?? 0;
            totalUsersEl.textContent = String(appUsers);
        }
        if (totalOrgsEl) {
            const orgs = statsData.organizations || 0;
            const orgLogins = statsData.org_dashboard_users || 0;
            if (orgLogins > 0) {
                totalOrgsEl.innerHTML =
                    `${orgs} <span class="stat-sub" title="Dashboard-inlogaccounts voor organisaties">(${orgLogins})</span>`;
            } else {
                totalOrgsEl.textContent = String(orgs);
            }
        }
        if (totalNewsEl) {
            totalNewsEl.textContent = String(statsData.news || 0);
        }
        if (totalEventsEl) {
            const upcoming = Number(statsData.events_upcoming);
            const past = Number(statsData.events_past);
            if (Number.isFinite(upcoming) && Number.isFinite(past)) {
                totalEventsEl.innerHTML =
                    `${upcoming} <span class="stat-sub" title="Aantal dat al geweest is">(${past})</span>`;
            } else {
                totalEventsEl.textContent = String(statsData.events || 0);
            }
        }
    }

    formatCurrentWithTotal(current, total) {
        const now = Number(current) || 0;
        const all = Number(total);
        if (!Number.isFinite(all)) return String(now);
        return `${now} <span class="stat-sub" title="Totaal sinds de telling, inclusief later verwijderde items">(${all})</span>`;
    }

    async loadDashboard() {
        try {
            console.log('=== LOADING DASHBOARD ===');
            console.log('API Base URL:', this.apiBaseUrl);
            console.log('Token:', this.token);
            
            // Load dashboard statistics from original admin routes
            // Load stats from single endpoint
            const statsRes = await fetch(`${this.apiBaseUrl}/admin/stats`, {
                    headers: { 'Authorization': `Bearer ${this.token}` }
            });

            console.log('Stats response status:', statsRes.status);
            console.log('Stats response ok:', statsRes.ok);

            if (statsRes.ok) {
                const statsData = await statsRes.json();
                console.log('Stats loaded:', statsData);
                this.renderDashboardStats(statsData);
            } else {
                console.error('Failed to load stats:', statsRes.status);
                const errorText = await statsRes.text();
                console.error('Error response:', errorText);
            }

            // Load pending content
            this.loadPendingContent();
            this.loadRecentActivity();
            this.loadFallbackStatus();
            this.loadDashboardTopOrganizations();
            
            // Load notification counts
            this.loadNotificationCounts();

        } catch (error) {
            console.error('Error loading dashboard:', error);
        }
    }

    async loadDashboardTopOrganizations() {
        const el = document.getElementById('dashTop10Orgs');
        if (!el) return;
        el.innerHTML = '<p class="muted">Laden…</p>';
        try {
            const res = await fetch(`${this.apiBaseUrl}/admin/organizations/overview?days=30`, {
                headers: { Authorization: `Bearer ${this.token}` },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) throw new Error(data.error || data.message || 'Laden mislukt');
            const rows = (Array.isArray(data.organizations) ? data.organizations : [])
                .slice()
                .sort((a, b) => (Number(b.followers_total) || 0) - (Number(a.followers_total) || 0))
                .slice(0, 10);
            this.renderDashboardTopOrganizations(rows);
        } catch (err) {
            el.innerHTML = `<p class="muted">Top 10 laden mislukt: ${this.escHtml(err.message || 'onbekend')}</p>`;
        }
    }

    renderDashboardTopOrganizations(rows) {
        const el = document.getElementById('dashTop10Orgs');
        if (!el) return;
        if (!rows.length) {
            el.innerHTML = '<p class="muted">Nog geen volgersdata.</p>';
            return;
        }
        const maxFollowers = Math.max(1, ...rows.map((o) => Number(o.followers_total) || 0));
        el.innerHTML = rows.map((o, i) => {
            const total = Number(o.followers_total) || 0;
            const neu = Number(o.followers_period) || 0;
            const width = Math.max(4, Math.round((total / maxFollowers) * 100));
            const name = this.escHtml(o.name || '—');
            const cat = this.escHtml(typeof orgCategoryLabel === 'function' ? orgCategoryLabel(o.category) : (o.category || ''));
            return `<div class="dash-top10-row">
                <div class="dash-top10-rank">${i + 1}</div>
                <div class="dash-top10-main">
                    <div class="dash-top10-name" title="${name}">${name}</div>
                    <div class="dash-top10-meta">${cat || '—'}</div>
                    <div class="dash-top10-track"><span style="width:${width}%"></span></div>
                </div>
                <div class="dash-top10-stats">
                    <strong>${total}</strong>
                    <span class="dash-top10-delta${neu > 0 ? ' is-up' : ''}">${neu > 0 ? `+${neu}` : neu}</span>
                </div>
            </div>`;
        }).join('');
    }

    formatFallbackTime(iso) {
        if (!iso) return '—';
        try {
            const d = new Date(iso);
            if (!Number.isFinite(d.getTime())) return String(iso);
            return d.toLocaleString('nl-NL', {
                day: '2-digit',
                month: 'short',
                year: 'numeric',
                hour: '2-digit',
                minute: '2-digit',
            });
        } catch {
            return String(iso);
        }
    }

    formatFallbackRelative(iso) {
        if (!iso) return null;
        const t = new Date(iso).getTime();
        if (!Number.isFinite(t)) return null;
        const sec = Math.round((Date.now() - t) / 1000);
        if (sec < 0) return 'zojuist';
        if (sec < 60) return `${sec} seconden geleden`;
        const min = Math.round(sec / 60);
        if (min < 60) return `${min} minuut${min === 1 ? '' : 'en'} geleden`;
        const hr = Math.round(min / 60);
        if (hr < 48) return `${hr} uur geleden`;
        const days = Math.round(hr / 24);
        return `${days} dag${days === 1 ? '' : 'en'} geleden`;
    }

    fallbackReasonLabel(reason) {
        const map = {
            live_unavailable: 'Hoofddatabase was tijdelijk niet bereikbaar',
            live_unavailable_no_snapshot: 'Database niet bereikbaar — voor dit onderdeel was geen backup klaar',
            no_snapshot: 'Geen backup beschikbaar voor dit onderdeel',
            forced: 'Handmatige testmodus (FORCE_PUBLIC_FALLBACK)',
            forced_no_snapshot: 'Testmodus zonder beschikbare backup',
        };
        return map[reason] || (reason ? String(reason) : 'Onbekende reden');
    }

    fallbackKeyLabel(key) {
        const map = {
            bootstrap: 'App-start',
            'news-list': 'Nieuwslijst',
            'news-list-minimal': 'Nieuwslijst (licht)',
            'news-list-filtered': 'Nieuws (gefilterd)',
            'news-head': 'Nieuws (eerste berichten)',
            'events-list': 'Agenda',
            'events-list-filtered': 'Agenda (gefilterd)',
            'organizations-list': 'Organisaties',
            'organizations-list-minimal': 'Organisaties (licht)',
            'organizations-list-filtered': 'Organisaties (gefilterd)',
            'practical-info': 'Praktisch',
            afvalkalender: 'Afvalkalender',
            dorpsomroeper: 'Dorpsomroeper',
        };
        if (map[key]) return map[key];
        if (String(key || '').startsWith('news/')) return `Nieuwsbericht #${String(key).slice(5)}`;
        if (String(key || '').startsWith('events/')) return `Evenement #${String(key).slice(7)}`;
        if (String(key || '').startsWith('organizations/')) return `Organisatie #${String(key).slice(14)}`;
        return key || 'Onbekend onderdeel';
    }

    async loadFallbackStatus() {
        const body = document.getElementById('fallbackStatusBody');
        if (!body) return;
        try {
            const response = await fetch(`${this.apiBaseUrl}/app/fallback-status`, {
                cache: 'no-store',
            });
            if (!response.ok) {
                body.innerHTML = `<p class="fallback-status-error">Kon fallback-status niet laden (${response.status}).</p>`;
                return;
            }
            const data = await response.json();
            const u = data.usage || {};
            const configured = data.storeConfigured !== false;
            const active = u.activeNow === true;
            const lastHit = u.lastHitAt;
            const relative = this.formatFallbackRelative(lastHit);
            const snaps = Array.isArray(data.snapshots) ? data.snapshots : [];
            const recent = Array.isArray(u.recent) ? u.recent.slice(0, 6) : [];
            const retention = data.retentionDays || 21;

            let oldestSnap = null;
            let newestSnap = null;
            for (const s of snaps) {
                if (!s?.lastUpdated) continue;
                const t = new Date(s.lastUpdated).getTime();
                if (!Number.isFinite(t)) continue;
                if (!oldestSnap || t < oldestSnap.t) oldestSnap = { t, age: s.age, key: s.key };
                if (!newestSnap || t > newestSnap.t) newestSnap = { t, age: s.age, key: s.key };
            }

            let stateClass = 'fallback-ok';
            let badge = 'Stabiel';
            let title = 'Noodbackup niet nodig';
            let whenHtml = 'Er is recent geen beroep gedaan op de noodbackup.';
            if (!configured) {
                stateClass = 'fallback-off';
                badge = 'Niet geconfigureerd';
                title = 'Fallback-store staat niet aan';
                whenHtml = 'Controleer FALLBACK_STORE_URL / FALLBACK_STORE_SECRET in Vercel.';
            } else if (active) {
                stateClass = 'fallback-active';
                badge = 'Nu actief';
                title = 'Noodbackup wordt nu gebruikt';
                whenHtml = relative
                    ? `Laatste beroep: <strong>${this.formatFallbackTime(lastHit)}</strong> <span class="muted">(${relative})</span>`
                    : 'Actief in de laatste 15 minuten.';
            } else if (lastHit) {
                stateClass = 'fallback-recent';
                badge = 'Eerder gebruikt';
                title = 'Noodbackup is eerder aangesproken';
                whenHtml = `Laatste beroep: <strong>${this.formatFallbackTime(lastHit)}</strong>${relative ? ` <span class="muted">(${relative})</span>` : ''}`;
            }

            const whyHtml = lastHit
                ? `<p class="fallback-hero__why"><strong>Waarom:</strong> ${this.escapeHtml(this.fallbackReasonLabel(u.lastHitReason))}
                   ${u.lastHitKey ? ` · <strong>Onderdeel:</strong> ${this.escapeHtml(this.fallbackKeyLabel(u.lastHitKey))}` : ''}</p>`
                : '';

            const recentHtml = recent.length
                ? `<ul class="fallback-recent-list">${recent
                      .map((e) => {
                          const rel = this.formatFallbackRelative(e.at);
                          return `<li>
                            <span class="fallback-recent-at">${this.formatFallbackTime(e.at)}${rel ? `<br><span class="muted" style="font-weight:500">${this.escapeHtml(rel)}</span>` : ''}</span>
                            <span class="fallback-recent-main">
                              <span class="fallback-recent-key">${this.escapeHtml(this.fallbackKeyLabel(e.key))}</span>
                              <span class="fallback-recent-reason">${this.escapeHtml(this.fallbackReasonLabel(e.reason))}</span>
                            </span>
                          </li>`;
                      })
                      .join('')}</ul>`
                : `<p class="muted">Nog geen eerdere berichten. Dit vult zich zodra de hoofddatabase even niet bereikbaar is.</p>`;

            body.innerHTML = `
                <div class="fallback-hero ${stateClass}">
                    <span class="fallback-hero__badge"><i class="fas fa-${active ? 'exclamation-triangle' : lastHit ? 'history' : 'check'}"></i> ${badge}</span>
                    <p class="fallback-hero__title">${title}</p>
                    <p class="fallback-hero__when">${whenHtml}</p>
                    ${whyHtml}
                </div>
                <div class="fallback-stat-grid">
                    <div class="fallback-stat">
                        <span class="fallback-stat__label">Backup-pakketten</span>
                        <span class="fallback-stat__value">${snaps.length} klaar</span>
                    </div>
                    <div class="fallback-stat">
                        <span class="fallback-stat__label">Keer gebruikt</span>
                        <span class="fallback-stat__value">${u.hitsTotal || 0}×</span>
                    </div>
                    <div class="fallback-stat">
                        <span class="fallback-stat__label">Bewaartermijn</span>
                        <span class="fallback-stat__value">±${retention} dagen</span>
                    </div>
                    <div class="fallback-stat">
                        <span class="fallback-stat__label">Backup bijgewerkt</span>
                        <span class="fallback-stat__value">${newestSnap?.age || '—'}</span>
                    </div>
                </div>
                <div class="fallback-recent">
                    <h4>Recente momenten</h4>
                    ${recentHtml}
                </div>
                <p class="fallback-status-link muted">
                    Technisch detail:
                    <a href="${this.apiBaseUrl}/app/fallback-status" target="_blank" rel="noopener">status-JSON</a>
                    ${data.forceFallback ? ' · <strong>testmodus aan</strong>' : ''}
                </p>
            `;
        } catch (error) {
            console.error('Error loading fallback status:', error);
            body.innerHTML = `<p class="fallback-status-error">Kon fallback-status niet laden.</p>`;
        }
    }

    escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    newsPublishStatus(article) {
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

    async loadNotificationCounts() {
        try {
            // Eén endpoint: bevat orgs + events (geen aparte organizations?status=pending-call)
            const response = await fetch(`${this.apiBaseUrl}/admin/moderation/count`, {
                headers: { 'Authorization': `Bearer ${this.token}` },
                cache: 'no-store',
            });
            if (!response.ok) return;
            const data = await response.json();
            const orgs = parseInt(data.organizations, 10) || 0;
            const events = parseInt(data.events, 10) || 0;
            const news = parseInt(data.news, 10) || 0;
            const moderationTotal = (parseInt(data.count, 10) || 0) || (orgs + news + events);

            this.updateNotificationBadge('moderation', moderationTotal);
            this.updateNotificationBadge('organizations', orgs);
            this.updateNotificationBadge('events', events);
        } catch (error) {
            console.error('Error loading notification counts:', error);
        }
    }

    async getModerationCount() {
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/moderation/count`, {
                headers: { 'Authorization': `Bearer ${this.token}` },
                cache: 'no-store',
            });
            if (response.ok) {
                const data = await response.json();
                return (parseInt(data.organizations, 10) || 0)
                     + (parseInt(data.news, 10) || 0)
                     + (parseInt(data.events, 10) || 0);
            }
        } catch (error) {
            console.error('Error getting moderation count:', error);
        }
        return 0;
    }

    async getPendingOrganizationsCount() {
        // Bewaard voor call-sites die dit nog apart aanroepen; poll gebruikt loadNotificationCounts.
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/moderation/count`, {
                headers: { 'Authorization': `Bearer ${this.token}` },
                cache: 'no-store',
            });
            if (response.ok) {
                const data = await response.json();
                return parseInt(data.organizations, 10) || 0;
            }
        } catch (error) {
            console.error('Error getting pending organizations count:', error);
        }
        return 0;
    }

    async getPendingEventsCount() {
        // Events zijn automatisch goedgekeurd, geen pending count nodig
        return 0;
    }

    updateNotificationBadge(section, count) {
        const navLink = document.querySelector(`[data-section="${section}"]`);
        if (!navLink) return;

        // Verwijder bestaande badge
        const existingBadge = navLink.querySelector('.notification-badge');
        if (existingBadge) {
            existingBadge.remove();
        }

        // Badge: zelfde vorm als organisaties (cirkel met cijfer); moderatie = rood, overig = grijs
        if (count > 0) {
            const badge = document.createElement('span');
            const label = count > 99 ? '99+' : String(count);
            if (section === 'moderation') {
                badge.className = 'notification-badge notification-badge--moderation';
                badge.textContent = label;
                badge.title = `${count} item(s) wachten op moderatie`;
                badge.setAttribute('aria-label', `${count} item(s) wachten op moderatie`);
            } else {
                badge.className = 'notification-badge';
                badge.textContent = label;
            }
            navLink.appendChild(badge);
        }
    }

    updateDashboardStats(data) {
        if (data.statistics) {
            this.renderDashboardStats({
                app_users: data.statistics.app_users ?? data.statistics.totalUsers,
                organizations: data.statistics.totalOrganizations,
                org_dashboard_users: data.statistics.org_dashboard_users,
                news: data.statistics.totalNews,
                news_total: data.statistics.news_total,
                events: data.statistics.totalEvents,
                events_total: data.statistics.events_total,
                events_past: data.statistics.events_past,
                events_upcoming: data.statistics.events_upcoming,
            });
        }

        // Update pending content
        if (data.pendingContent) {
            this.updatePendingContent(data.pendingContent);
        }

        // Update recent activity
        if (data.recentActivity) {
            this.updateRecentActivity(data.recentActivity);
        }
    }

    updatePendingContent(pendingContent) {
        const container = document.getElementById('pendingContent');
        if (!container) return;

        if (pendingContent.length === 0) {
            container.innerHTML = '<p class="form-hint" style="margin:0;">Geen wachtende content.</p>';
            return;
        }

        container.innerHTML = pendingContent.map(item => `
            <div class="pending-item">
                <div class="content-icon">
                    <i class="fas fa-${this.getContentIcon(item.type)}"></i>
                </div>
                <div class="content-info">
                    <div class="content-title">${item.title}</div>
                    <div class="content-meta">${item.organization_name || 'Gebruiker'} • ${this.formatDate(item.timestamp)}</div>
                </div>
                <div class="content-actions">
                    <button class="btn btn-sm btn-primary" onclick="admin.approveContent('${item.type}', ${item.id})">
                        Goedkeuren
                    </button>
                    <button class="btn btn-sm btn-secondary" onclick="admin.rejectContent('${item.type}', ${item.id})">
                        Afwijzen
                    </button>
                </div>
            </div>
        `).join('');
    }

    updateRecentActivity(recentActivity) {
        const container = document.getElementById('recentActivity');
        if (!container) return;

        if (recentActivity.length === 0) {
            container.innerHTML = '<p class="text-muted">Geen recente activiteit</p>';
            return;
        }

        container.innerHTML = recentActivity.map(item => `
            <div class="activity-item">
                <div class="content-icon">
                    <i class="fas fa-${this.getActivityIcon(item.type)}"></i>
                </div>
                <div class="content-info">
                    <div class="content-title">${item.title}</div>
                    <div class="content-meta">${item.description} • ${this.formatDate(item.timestamp)}</div>
                </div>
            </div>
        `).join('');
    }

    getContentIcon(type) {
        const icons = {
            news: 'newspaper',
            event: 'calendar',
            organization: 'building',
            found_lost: 'search',
        };
        return icons[type] || 'file';
    }

    getActivityIcon(type) {
        const icons = {
            'user': 'user-plus',
            'news': 'newspaper',
            'event': 'calendar',
            'organization': 'building'
        };
        return icons[type] || 'activity';
    }

    formatDate(dateString) {
        const date = new Date(dateString);
        const now = new Date();
        const diffInHours = Math.floor((now - date) / (1000 * 60 * 60));

        if (diffInHours < 1) {
            return 'Zojuist';
        } else if (diffInHours < 24) {
            return `${diffInHours} uur geleden`;
        } else {
            const diffInDays = Math.floor(diffInHours / 24);
            return `${diffInDays} dag${diffInDays > 1 ? 'en' : ''} geleden`;
        }
    }

    /** Publieke inlog-URL van het organisatie-dashboard (zelfde domein als dit beheer). */
    getOrganizationDashboardPublicUrl() {
        try {
            return new URL('/dashboard/', window.location.origin).href;
        } catch {
            return `${window.location.origin}/dashboard/`;
        }
    }

    async copyTextToClipboard(text, okMsg = 'Gekopieerd naar het klembord') {
        const t = text != null ? String(text) : '';
        if (!t) {
            this.showNotification('Niets om te kopiëren.', 'error');
            return;
        }
        try {
            await navigator.clipboard.writeText(t);
            this.showNotification(okMsg, 'success');
        } catch {
            this.showNotification('Kopiëren mislukt; selecteer de tekst handmatig.', 'error');
        }
    }

    /** Eenmalig tonen na auto-aanmaak dashboard-gebruiker bij goedkeuren organisatie. */
    showOrganizationDashboardCredentialsModal(result) {
        const email = result.dashboard_login_email != null ? String(result.dashboard_login_email) : '';
        const pw = result.temporary_password != null ? String(result.temporary_password) : '';
        const notice = result.user_notice != null ? String(result.user_notice) : '';
        const dashUrl = this.getOrganizationDashboardPublicUrl();

        const modal = document.createElement('div');
        modal.className = 'modal-overlay';
        modal.style.display = 'flex';
        modal.innerHTML = `
            <div class="modal-content" style="max-width: 32rem;">
                <div class="modal-header">
                    <h3>Dashboard-account</h3>
                    <button type="button" class="modal-close" aria-label="Sluiten">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
                <div class="modal-body">
                    <p style="margin-top:0;">Er is een inlog voor het <strong>organisatie-dashboard</strong> aangemaakt (zelfde e-mail als bij de organisatie).</p>
                    <p style="margin-bottom:0.75rem;">
                        <a href="${this.escHtml(dashUrl)}" target="_blank" rel="noopener noreferrer">Open inlogpagina dashboard</a>
                        <small style="display:block;margin-top:0.35rem;color:#666;">Als het pad bij jullie anders is, gebruik dan die URL (meestal <code>/dashboard/</code> op hetzelfde domein).</small>
                    </p>
                    <div id="orgDashCredNotice" class="org-dash-cred-notice" style="display:none;margin-bottom:1rem;padding:0.65rem 0.75rem;background:#fff3cd;border:1px solid #ffc107;border-radius:6px;color:#664d03;font-size:0.9rem;"></div>
                    <div id="orgDashCredEmailStatus" class="org-dash-cred-notice" style="display:none;margin-bottom:1rem;padding:0.65rem 0.75rem;border-radius:6px;font-size:0.9rem;"></div>
                    <div class="form-group">
                        <label for="orgDashCredEmail">E-mail (inlognaam)</label>
                        <div style="display:flex;gap:0.5rem;align-items:center;">
                            <input type="text" id="orgDashCredEmail" readonly class="org-dash-cred-field" style="flex:1;font-family:ui-monospace,monospace;">
                            <button type="button" class="btn btn-secondary" id="orgDashCredCopyEmail">Kopiëren</button>
                        </div>
                    </div>
                    <div class="form-group">
                        <label for="orgDashCredPw">Tijdelijk wachtwoord</label>
                        <div style="display:flex;gap:0.5rem;align-items:center;">
                            <input type="text" id="orgDashCredPw" readonly class="org-dash-cred-field" style="flex:1;font-family:ui-monospace,monospace;">
                            <button type="button" class="btn btn-secondary" id="orgDashCredCopyPw">Kopiëren</button>
                        </div>
                    </div>
                    <p style="margin-bottom:0;font-size:0.9rem;color:#666;">Bewaar dit wachtwoord niet in e-mail of chat; geef het zo mogelijk persoonlijk door. De organisatie ontvangt deze gegevens ook per e-mail (indien verzending lukt). De organisatie kan daarna het wachtwoord wijzigen na inloggen (of jij wijzigt het onder Gebruikers).</p>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-primary" data-org-dash-cred-close>Sluiten</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);

        const emailInput = modal.querySelector('#orgDashCredEmail');
        const pwInput = modal.querySelector('#orgDashCredPw');
        if (emailInput) emailInput.value = email;
        if (pwInput) pwInput.value = pw;

        const noticeEl = modal.querySelector('#orgDashCredNotice');
        if (noticeEl && notice) {
            noticeEl.textContent = notice;
            noticeEl.style.display = 'block';
        }

        const emailStatusEl = modal.querySelector('#orgDashCredEmailStatus');
        if (emailStatusEl) {
            if (result.credentials_email_sent) {
                emailStatusEl.textContent = 'Inloggegevens zijn per e-mail naar de organisatie verstuurd.';
                emailStatusEl.style.display = 'block';
                emailStatusEl.style.background = '#d1e7dd';
                emailStatusEl.style.border = '1px solid #badbcc';
                emailStatusEl.style.color = '#0f5132';
            } else if (result.credentials_email_error) {
                emailStatusEl.textContent = `E-mail versturen mislukt: ${result.credentials_email_error}. Geef de gegevens handmatig door.`;
                emailStatusEl.style.display = 'block';
                emailStatusEl.style.background = '#f8d7da';
                emailStatusEl.style.border = '1px solid #f5c2c7';
                emailStatusEl.style.color = '#842029';
            }
        }

        const close = () => modal.remove();
        modal.querySelector('.modal-close')?.addEventListener('click', close);
        modal.querySelector('[data-org-dash-cred-close]')?.addEventListener('click', close);
        modal.querySelector('.modal-content')?.addEventListener('click', (e) => e.stopPropagation());
        modal.addEventListener('click', (e) => {
            if (e.target === modal) close();
        });

        modal.querySelector('#orgDashCredCopyEmail')?.addEventListener('click', () => {
            void this.copyTextToClipboard(emailInput?.value, 'E-mail gekopieerd');
        });
        modal.querySelector('#orgDashCredCopyPw')?.addEventListener('click', () => {
            void this.copyTextToClipboard(pwInput?.value, 'Wachtwoord gekopieerd');
        });
    }

    // Content moderation functions
    async approveContent(type, id) {
        try {
            console.log(`Approving ${type} with id ${id}`);
            const headers = {
                Authorization: `Bearer ${this.token}`,
                'Content-Type': 'application/json',
            };
            let response;

            if (type === 'organization') {
                response = await fetch(`${this.apiBaseUrl}/admin/organizations/${id}/approve`, {
                    method: 'POST',
                    headers,
                });
            } else if (type === 'news') {
                response = await fetch(`${this.apiBaseUrl}/admin/news/${id}/publish`, {
                    method: 'POST',
                    headers,
                });
            } else if (type === 'event') {
                response = await fetch(`${this.apiBaseUrl}/admin/events/${id}/publish`, {
                    method: 'POST',
                    headers,
                });
            } else {
                this.showNotification(`Goedkeuren voor type "${type}" is niet geconfigureerd.`, 'error');
                return;
            }

            if (response.ok) {
                const result = await response.json().catch(() => ({}));
                this.showNotification(result.message || 'Goedgekeurd', 'success');
                if (type === 'organization' && result) {
                    if (result.temporary_password && result.dashboard_login_email) {
                        this.showOrganizationDashboardCredentialsModal(result);
                    } else if (result.user_notice) {
                        this.showNotification(this.escHtml(result.user_notice), 'info');
                    }
                }
                this.loadDashboard();
                this.loadPendingContent();
                this.loadModeration();
                this.loadNotificationCounts();
                if (typeof this.loadOrganizations === 'function') {
                    this.loadOrganizations();
                }
                if (typeof this.loadUsers === 'function') {
                    this.loadUsers();
                }
            } else {
                const error = await response.json().catch(() => ({}));
                this.showNotification(error.message || error.error || 'Fout bij goedkeuren', 'error');
            }
        } catch (error) {
            console.error('Error approving content:', error);
            this.showNotification('Verbindingsfout bij goedkeuren', 'error');
        }
    }

    async rejectContent(type, id) {
        try {
            console.log(`Rejecting ${type} with id ${id}`);
            const msg =
                type === 'organization'
                    ? 'Deze organisatie-aanmelding definitief verwijderen? Dit kan niet ongedaan worden gemaakt.'
                    : 'Weet je zeker dat je dit item wilt verwijderen? Dit kan niet ongedaan worden gemaakt.';
            if (!confirm(msg)) {
                return;
            }

            let url;
            if (type === 'organization') {
                url = `${this.apiBaseUrl}/admin/organizations/${id}`;
            } else if (type === 'news') {
                url = `${this.apiBaseUrl}/admin/news/${id}`;
            } else if (type === 'event') {
                url = `${this.apiBaseUrl}/admin/events/${id}`;
            } else {
                this.showNotification(`Afwijzen voor type "${type}" is niet geconfigureerd.`, 'error');
                return;
            }

            const response = await fetch(url, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${this.token}` },
            });

            if (response.ok) {
                const result = await response.json().catch(() => ({}));
                this.showNotification(result.message || 'Verwijderd', 'success');
                this.loadDashboard();
                this.loadPendingContent();
                this.loadModeration();
                this.loadNotificationCounts();
                if (type === 'organization' && typeof this.loadOrganizations === 'function') {
                    this.loadOrganizations();
                }
            } else {
                const error = await response.json().catch(() => ({}));
                this.showNotification(error.message || error.error || 'Fout bij afwijzen', 'error');
            }
        } catch (error) {
            console.error('Error rejecting content:', error);
            this.showNotification('Verbindingsfout bij afwijzen', 'error');
        }
    }

    // Bulk operations
    async bulkApproveContent(items) {
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/moderate/bulk-approve`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${this.token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ items })
            });

            if (response.ok) {
                const result = await response.json();
                this.showNotification(result.message, 'success');
                this.loadDashboard(); // Refresh dashboard
            } else {
                const error = await response.json();
                this.showNotification(error.error || 'Fout bij bulk goedkeuring', 'error');
            }
        } catch (error) {
            console.error('Error bulk approving content:', error);
            this.showNotification('Verbindingsfout', 'error');
        }
    }

    // Search functionality
    async searchContent(query, type = null) {
        try {
            const params = new URLSearchParams({ q: query });
            if (type) params.append('type', type);

            const response = await fetch(`${this.apiBaseUrl}/admin/search?${params}`, {
                headers: {
                    'Authorization': `Bearer ${this.token}`
                }
            });

            if (response.ok) {
                const data = await response.json();
                return data.results;
            } else {
                console.error('Search failed');
                return null;
            }
        } catch (error) {
            console.error('Error searching:', error);
            return null;
        }
    }

    /** Zelfde logica als backend/API: id kan number of string zijn (MySQL/driver). */
    findUserById(id, list) {
        const n = Number(id);
        if (Number.isNaN(n)) return undefined;
        return (Array.isArray(list) ? list : []).find((u) => Number(u.id) === n);
    }

    // User management
    async loadUsers() {
        try {
            console.log('Loading users...');
            const response = await fetch(`${this.apiBaseUrl}/admin/users?limit=5000`, {
                headers: {
                    'Authorization': `Bearer ${this.token}`
                }
            });

            if (response.ok) {
                const data = await response.json();
                console.log('Users loaded:', data);
                this.allUsersCache = Array.isArray(data.users) ? data.users : [];
                await this.ensureOrganizationsListForUsers();
                this.updateUsersView();
            } else {
                console.error('Failed to load users:', response.status);
                let msg = `Gebruikers laden mislukt (HTTP ${response.status})`;
                try {
                    const error = await response.json();
                    console.error('Error:', error);
                    if (error.message) {
                        msg = error.message;
                    } else if (error.error) {
                        msg = error.error;
                    }
                    if (response.status === 403 && error.dbRole != null) {
                        msg += ` (rol in database: ${error.dbRole})`;
                    }
                } catch (_) { /* body geen JSON */ }
                this.showNotification(msg, 'error');
            }
        } catch (error) {
            console.error('Error loading users:', error);
            this.showNotification('Gebruikers laden mislukt. Controleer verbinding en probeer opnieuw.', 'error');
        }
    }

    /** Knop rechtsboven in Gebruikers-sectie: label/actie per tab. */
    updateUsersTabActions() {
        const addUserBtn = document.getElementById('addUserBtn');
        if (!addUserBtn) return;
        if (this.currentUsersTab === 'organisatie-inlog') {
            addUserBtn.innerHTML = '<i class="fas fa-id-card"></i> Dashboard-account';
            addUserBtn.title = 'Inlogaccount voor het organisatie-webdashboard (/dashboard)';
        } else {
            addUserBtn.innerHTML = '<i class="fas fa-plus"></i> Nieuwe app-gebruiker';
            addUserBtn.title = 'Account voor registratie in de Holwert-app';
        }
    }

    /** Fouttekst uit API-response (error + message, geen dubbele Engelse generieke teksten). */
    formatApiErrorMessage(data, status) {
        const err = data?.error != null ? String(data.error).trim() : '';
        const detail = data?.message != null ? String(data.message).trim() : '';
        if (err && detail && err !== detail) return `${err} ${detail}`;
        if (err) return err;
        if (detail) return detail;
        return status ? `HTTP ${status}` : 'Onbekende fout';
    }

    /** Zoek organisatie bij account zonder organization_id (e-mail of alleen organisatienaam als voornaam). */
    inferOrgLinkForUser(user) {
        const orgs = this.organizationsList || [];
        if (!orgs.length || !user) return null;

        const email = String(user.email || '').trim().toLowerCase();
        if (email) {
            const byEmail = orgs.find(
                (o) => String(o.email || '').trim().toLowerCase() === email,
            );
            if (byEmail) return byEmail;
        }

        const fn = String(user.first_name || '').trim().toLowerCase();
        const ln = String(user.last_name || '').trim();
        if (fn && !ln) {
            const byName = orgs.find(
                (o) => String(o.name || '').trim().toLowerCase() === fn,
            );
            if (byName) return byName;
        }
        return null;
    }

    /** Gekoppelde organisatie (organization_id of afgeleid uit e-mail/naam). */
    getLinkedOrganizationForUser(user) {
        const orgs = this.organizationsList || [];
        const oid = user?.organization_id;
        if (oid != null && oid !== '') {
            const n = Number(oid);
            if (!Number.isNaN(n) && n > 0) {
                const direct = orgs.find((o) => Number(o.id) === n);
                if (direct) return direct;
            }
        }
        return this.inferOrgLinkForUser(user);
    }

    formatUserOrganizationCell(user) {
        const esc = (s) =>
            String(s ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/"/g, '&quot;');
        const org = this.getLinkedOrganizationForUser(user);
        if (org) {
            const hasDbLink =
                user.organization_id != null &&
                user.organization_id !== '' &&
                Number(user.organization_id) > 0;
            const title = hasDbLink
                ? esc(org.name || `Organisatie ${org.id}`)
                : `${esc(org.name || `Organisatie ${org.id}`)} — koppeling nog niet opgeslagen in database; bewerk account om vast te leggen`;
            return `<span class="user-org-link" title="${title}"><i class="fas fa-building" aria-hidden="true"></i> ${esc(org.name || `Organisatie ${org.id}`)}</span>`;
        }
        const role = String(user?.role || '').toLowerCase();
        if (['admin', 'superadmin', 'editor'].includes(role)) {
            return '<span class="text-muted">—</span>';
        }
        return '<span class="text-muted">Niet gekoppeld</span>';
    }

    _wireUserFilters() {
        if (this._usersFiltersWired) return;
        this._usersFiltersWired = true;
        const registered = document.getElementById('userRegisteredFilter');
        const sort = document.getElementById('userSortFilter');
        const run = () => this.updateUsersView();
        if (registered) registered.addEventListener('change', run);
        if (sort) sort.addEventListener('change', run);
    }

    formatUserRegisteredAt(dateString) {
        if (!dateString) return '—';
        const date = new Date(dateString);
        if (Number.isNaN(date.getTime())) return '—';
        return date.toLocaleDateString('nl-NL', {
            day: 'numeric',
            month: 'short',
            year: 'numeric',
        });
    }

    userCreatedAtMs(user) {
        const t = new Date(user?.created_at || 0).getTime();
        return Number.isNaN(t) ? 0 : t;
    }

    userMatchesRegisteredFilter(user, filter) {
        if (!filter) return true;
        const created = this.userCreatedAtMs(user);
        if (!created) return false;
        const now = Date.now();
        if (filter === '7d') return created >= now - 7 * 24 * 60 * 60 * 1000;
        if (filter === '30d') return created >= now - 30 * 24 * 60 * 60 * 1000;
        if (filter === 'month') {
            const d = new Date(created);
            const today = new Date();
            return d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth();
        }
        return true;
    }

    /** App-gebruiker (dorpsbewoner): aangemaakt via de app-registratie met relatie tot Holwert. */
    isAppDorpsbewoner(user) {
        const role = String(user?.role || '').toLowerCase();
        if (role !== 'user') return false;
        const rel = user?.relationship_with_holwert;
        return rel != null && String(rel).trim() !== '';
    }

    /** Dashboard-account gekoppeld aan een vereniging/organisatie. */
    isOrgDashboardUser(user) {
        if (this.isAppDorpsbewoner(user)) return false;

        const oid = user?.organization_id;
        if (oid != null && oid !== '') {
            const n = Number(oid);
            if (!Number.isNaN(n) && n > 0) return true;
        }

        return this.inferOrgLinkForUser(user) != null;
    }

    relationshipLabel(user) {
        const labels = {
            resident: 'Inwoner',
            former_resident: 'Oud-inwoner',
            entrepreneur: 'Ondernemer',
            association: 'Vereniging',
            visitor: 'Bezoeker',
            vacation_home: 'Vakantiewoning',
            interested: 'Geïnteresseerde',
            tourist: 'Toerist',
        };
        const key = String(user?.relationship_with_holwert || '').trim();
        return labels[key] || (key ? key : 'Niet ingevuld');
    }

    relationshipOptionsHtml(selected) {
        const options = [
            ['', 'Niet ingevuld'],
            ['resident', 'Inwoner'],
            ['former_resident', 'Oud-inwoner'],
            ['entrepreneur', 'Ondernemer'],
            ['association', 'Vereniging'],
            ['visitor', 'Bezoeker'],
            ['vacation_home', 'Vakantiewoning'],
            ['interested', 'Geïnteresseerde'],
            ['tourist', 'Toerist'],
        ];
        const current = String(selected || '').trim();
        return options.map(([value, label]) =>
            `<option value="${value}" ${current === value ? 'selected' : ''}>${label}</option>`
        ).join('');
    }

    /** Label voor rol-kolom: onderscheid org-dashboard vs app-inwoner vs beheerder. */
    userRoleLabel(user) {
        if (this.isOrgDashboardUser(user)) return 'organisatie';
        if (this.isAppDorpsbewoner(user)) return 'app-gebruiker';
        return String(user?.role || 'user');
    }

    /** @deprecated gebruik isAppDorpsbewoner */
    isDorpsbewonerUser(user) {
        return this.isAppDorpsbewoner(user);
    }

    updateUsersView() {
        this._wireUserFilters();
        const users = Array.isArray(this.allUsersCache) ? [...this.allUsersCache] : [];
        if (!users.length) {
            this.displayUsers([]);
            return;
        }

        const registeredFilter = document.getElementById('userRegisteredFilter')?.value || '';
        const sortMode = document.getElementById('userSortFilter')?.value || 'newest';

        let filtered;
        if (this.currentUsersTab === 'organisatie-inlog') {
            // Dashboard-accounts + beheerders (niet app-gebruikers)
            filtered = users.filter((u) => !this.isAppDorpsbewoner(u));
        } else {
            // Alleen accounts via app-registratie (relationship_with_holwert)
            filtered = users.filter((u) => this.isAppDorpsbewoner(u));
        }

        filtered = filtered.filter((u) => this.userMatchesRegisteredFilter(u, registeredFilter));

        filtered.sort((a, b) => {
            if (sortMode === 'name') {
                const nameA = `${a.first_name || ''} ${a.last_name || ''}`.trim().toLowerCase();
                const nameB = `${b.first_name || ''} ${b.last_name || ''}`.trim().toLowerCase();
                if (nameA < nameB) return -1;
                if (nameA > nameB) return 1;
                return 0;
            }
            const diff = this.userCreatedAtMs(a) - this.userCreatedAtMs(b);
            return sortMode === 'oldest' ? diff : -diff;
        });

        this.displayUsers(filtered);
    }

    displayUsers(users) {
        const container = document.getElementById('usersContent');
        if (!container) return;

        if (users.length === 0) {
            const cache = Array.isArray(this.allUsersCache) ? this.allUsersCache : [];
            const tabLabel = this.currentUsersTab === 'organisatie-inlog' ? 'Organisatie-inlog' : 'App-gebruikers';
            const otherTab = this.currentUsersTab === 'organisatie-inlog' ? 'App-gebruikers' : 'Organisatie-inlog';
            let extra = '';
            if (cache.length > 0) {
                extra = `<p class="text-muted" style="margin-top:8px;">Er zijn wél accounts geladen (${cache.length}). Probeer het tabblad <strong>${otherTab}</strong>: daar staan accounts die niet onder «${tabLabel}» vallen (filter op rol).</p>`;
            }
            container.innerHTML = `<p class="text-muted">Geen gebruikers in dit overzicht.</p>${extra}`;
            return;
        }

        const showOrgColumn = this.currentUsersTab === 'organisatie-inlog';
        const showRelation = !showOrgColumn;
        const orgHeader = showOrgColumn ? '<th>Organisatie</th>' : '';
        const orgCell = (user) =>
            showOrgColumn ? `<td>${this.formatUserOrganizationCell(user)}</td>` : '';
        const relationCounts = showRelation
            ? users.reduce((acc, user) => {
                const label = this.relationshipLabel(user);
                acc[label] = (acc[label] || 0) + 1;
                return acc;
            }, {})
            : null;
        const relationSummary = relationCounts
            ? `<p class="section-description">Relatie met Holwert: ${Object.entries(relationCounts).map(([label, count]) => `${this.escHtml(label)} ${count}`).join(' · ')}</p>`
            : '';

        container.innerHTML = `
            ${relationSummary}
            <!-- Desktop Table View -->
            <div class="data-table-container desktop-view">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>Profielfoto</th>
                            <th>Naam</th>
                            ${orgHeader}
                            <th>Aangemeld</th>
                            <th>${showRelation ? 'Relatie' : 'Rol'}</th>
                            <th>Status</th>
                            <th>Acties</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${users.map(user => `
                            <tr>
                                <td>
                                    <div class="user-avatar">
                                        ${user.profile_image_url && user.profile_image_url !== '' ? 
                                            `<img src="${user.profile_image_url}" alt="Profielfoto" class="avatar-img">` : 
                                            `<div class="avatar-placeholder">
                                                <i class="fas fa-user"></i>
                                            </div>`
                                        }
                                    </div>
                                </td>
                                <td>
                                    <div class="user-name">
                                        <strong>${user.first_name} ${user.last_name}</strong>
                                    </div>
                                </td>
                                ${orgCell(user)}
                                <td title="${user.created_at ? this.escHtml(String(user.created_at)) : ''}">${this.formatUserRegisteredAt(user.created_at)}</td>
                                <td>
                                    <span class="role-badge role-${this.userRoleLabel(user)}" data-user-action="role" data-user-id="${user.id}" style="cursor: pointer;" title="${showRelation ? 'Relatie met Holwert' : 'Klik om rol te wijzigen'}">
                                        ${showRelation ? this.escHtml(this.relationshipLabel(user)) : this.userRoleLabel(user)}
                                    </span>
                                </td>
                                <td>
                                    <span class="status-badge status-${user.is_active ? 'active' : 'inactive'}" data-user-action="status" data-user-id="${user.id}" data-user-active="${user.is_active ? 1 : 0}" style="cursor: pointer;" title="Klik om status te wijzigen">
                                        ${user.is_active ? 'Actief' : 'Inactief'}
                                    </span>
                                </td>
                                <td>
                                    <div class="action-buttons">
                                        <button type="button" class="btn-icon btn-view" data-user-action="view" data-user-id="${user.id}" title="Bekijk volledig profiel">
                                            <i class="fas fa-eye"></i>
                                        </button>
                                        <button type="button" class="btn-icon btn-edit" data-user-action="edit" data-user-id="${user.id}" title="Bewerken">
                                            <i class="fas fa-edit"></i>
                                        </button>
                                        <button type="button" class="btn-icon btn-delete" data-user-action="delete" data-user-id="${user.id}" title="Verwijderen">
                                            <i class="fas fa-trash"></i>
                                        </button>
                                    </div>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            </div>

            <!-- Mobile Card View -->
            <div class="mobile-cards-container mobile-view">
                ${users.map(user => `
                    <div class="user-card">
                        <div class="user-card-header">
                            <div class="user-avatar">
                                ${user.profile_image_url && user.profile_image_url !== '' ? 
                                    `<img src="${user.profile_image_url}" alt="Profielfoto" class="avatar-img">` : 
                                    `<div class="avatar-placeholder">
                                        <i class="fas fa-user"></i>
                                    </div>`
                                }
                            </div>
                            <div class="user-info">
                                <div class="user-name">
                                    <strong>${user.first_name} ${user.last_name}</strong>
                                </div>
                                <div class="text-muted" style="font-size:0.85rem;margin-top:2px;">Aangemeld: ${this.formatUserRegisteredAt(user.created_at)}</div>
                                ${showOrgColumn ? `<div class="user-org-mobile">${this.formatUserOrganizationCell(user)}</div>` : ''}
                                <div class="user-badges">
                                    <span class="role-badge role-${this.userRoleLabel(user)}" data-user-action="role" data-user-id="${user.id}" style="cursor: pointer;" title="${showRelation ? 'Relatie met Holwert' : 'Klik om rol te wijzigen'}">
                                        ${showRelation ? this.escHtml(this.relationshipLabel(user)) : this.userRoleLabel(user)}
                                    </span>
                                    <span class="status-badge status-${user.is_active ? 'active' : 'inactive'}" data-user-action="status" data-user-id="${user.id}" data-user-active="${user.is_active ? 1 : 0}" style="cursor: pointer;" title="Klik om status te wijzigen">
                                        ${user.is_active ? 'Actief' : 'Inactief'}
                                    </span>
                                </div>
                            </div>
                        </div>
                        <div class="user-card-actions">
                            <button type="button" class="btn-icon btn-view" data-user-action="view" data-user-id="${user.id}" title="Bekijk volledig profiel">
                                <i class="fas fa-eye"></i>
                            </button>
                            <button type="button" class="btn-icon btn-edit" data-user-action="edit" data-user-id="${user.id}" title="Bewerken">
                                <i class="fas fa-edit"></i>
                            </button>
                            <button type="button" class="btn-icon btn-delete" data-user-action="delete" data-user-id="${user.id}" title="Verwijderen">
                                <i class="fas fa-trash"></i>
                            </button>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    }

    async showCreateUserModal() {
        const self = this;
        const modal = document.createElement('div');
        modal.className = 'modal-overlay';
        modal.style.display = 'flex';
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <h3>Nieuwe app-gebruiker</h3>
                    <button type="button" class="modal-close">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
                <div class="modal-body">
                    <form id="createUserForm" class="edit-form">
                        ${this.modalIntro('Account voor de Holwert-app (inwoners, bezoekers, geïnteresseerden). Voor organisatie-dashboard: tab <strong>Organisatie-inlog</strong> of menu <strong>Organisaties → Dashboard-account</strong>.')}
                        <div class="form-group">
                            <label for="createEmail">E-mail *</label>
                            <input type="email" id="createEmail" name="email" required autocomplete="email">
                        </div>
                        <div class="form-group">
                            <label for="createPassword">Wachtwoord *</label>
                            <input type="password" id="createPassword" name="password" required minlength="6" autocomplete="new-password">
                        </div>
                        <div class="form-row" id="createNameRow">
                            <div class="form-group">
                                <label for="createFirstName">Voornaam *</label>
                                <input type="text" id="createFirstName" name="first_name" required autocomplete="given-name">
                            </div>
                            <div class="form-group">
                                <label for="createLastName">Achternaam *</label>
                                <input type="text" id="createLastName" name="last_name" required autocomplete="family-name">
                            </div>
                        </div>
                        <div class="form-group">
                            <label for="createPhone">Telefoon</label>
                            <input type="tel" id="createPhone" name="phone" autocomplete="tel" placeholder="Optioneel">
                        </div>
                        <div class="form-group">
                            <label for="createRelationship">Relatie met Holwert *</label>
                            <select id="createRelationship" name="relationship_with_holwert" required>
                                <option value="" disabled selected>— Kies —</option>
                                <option value="resident">Inwoner</option>
                                <option value="former_resident">Oud-inwoner</option>
                                <option value="vacation_home">Vakantiewoning</option>
                                <option value="interested">Geïnteresseerde</option>
                                <option value="tourist">Toerist</option>
                            </select>
                            <span class="form-hint">Zelfde opties als in de app; nodig voor een volledig profiel.</span>
                        </div>
                    </form>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" data-modal-close>Annuleren</button>
                    <button type="button" class="btn btn-primary" id="createUserSubmitBtn">Aanmaken</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
        modal.querySelector('.modal-close').addEventListener('click', () => modal.remove());
        modal.querySelector('[data-modal-close]').addEventListener('click', () => modal.remove());
        modal.querySelector('#createUserSubmitBtn').addEventListener('click', function(e) {
            e.preventDefault();
            self.saveNewUser();
        });
        modal.querySelector('.modal-content').addEventListener('click', (e) => e.stopPropagation());
        modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });
    }

    async saveNewUser() {
        try {
            const first_name = document.getElementById('createFirstName')?.value?.trim();
            const last_name = document.getElementById('createLastName')?.value?.trim();
            const email = document.getElementById('createEmail')?.value?.trim();
            const password = document.getElementById('createPassword')?.value;
            const phoneRaw = document.getElementById('createPhone')?.value?.trim();
            const relationship_with_holwert = document.getElementById('createRelationship')?.value?.trim();
            if (!email || !password || password.length < 6) {
                this.showNotification('Vul e-mail en wachtwoord in (minimaal 6 tekens).', 'error');
                return;
            }
            if (!first_name || !last_name) {
                this.showNotification('Voornaam en achternaam zijn verplicht.', 'error');
                return;
            }
            if (!relationship_with_holwert) {
                this.showNotification('Kies een relatie met Holwert.', 'error');
                return;
            }
            if (!this.token) {
                this.showNotification('Niet ingelogd. Log opnieuw in.', 'error');
                return;
            }
            const payload = {
                email,
                password,
                role: 'user',
                is_active: true,
                first_name,
                last_name,
                relationship_with_holwert,
            };
            if (phoneRaw) payload.phone = phoneRaw;
            const res = await fetch(`${this.apiBaseUrl}/admin/users`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.token}`
                },
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                this.showNotification('App-gebruiker succesvol aangemaakt', 'success');
                document.getElementById('createFirstName')?.closest('.modal-overlay')?.remove();
                this.loadUsers();
            } else {
                const msg = this.formatApiErrorMessage(data, res.status);
                this.showNotification(msg, 'error');
            }
        } catch (e) {
            this.showNotification('Fout: ' + (e?.message || e), 'error');
        }
    }

    /** Organisatie-dashboard: alleen e-mail, wachtwoord en organisatie (naam volgt organisatie op de server). */
    async showCreateOrgDashboardUserModal() {
        const self = this;
        if (!this.token) {
            this.showNotification('Niet ingelogd. Log opnieuw in.', 'error');
            return;
        }
        this.organizationsList = [];
        await this.ensureOrganizationsListForUsers();
        const modal = document.createElement('div');
        modal.className = 'modal-overlay';
        modal.style.display = 'flex';
        const hasOrgs = (this.organizationsList || []).length > 0;
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <h3>Dashboard-account (organisatie)</h3>
                    <button type="button" class="modal-close" aria-label="Sluiten">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
                <div class="modal-body">
                    <form id="createOrgDashUserForm" class="edit-form">
                        ${this.modalIntro('Inlog voor <strong>/dashboard</strong>. Je mag hetzelfde e-mailadres gebruiken als het contactadres van de organisatie — dat is de bedoeling. Na aanmaken gaat er een e-mail met inloggegevens naar dit adres.')}
                        ${
                            !hasOrgs
                                ? this.modalIntro('Er is nog geen organisatie. Maak eerst een organisatie aan (knop hieronder), daarna kun je het account koppelen.', { warn: true })
                                : ''
                        }
                        <div class="form-group">
                            <label for="createOrgDashOrganizationId">Organisatie *</label>
                            <select id="createOrgDashOrganizationId" name="organization_id" required ${!hasOrgs ? 'disabled' : ''}>
                                ${hasOrgs ? this.buildOrganizationSelectHtml(null, { requiredPick: true }) : '<option value="">— Geen organisaties —</option>'}
                            </select>
                        </div>
                        <div class="form-group">
                            <button type="button" class="btn btn-secondary btn-sm" id="createOrgDashNewOrgBtn">
                                <i class="fas fa-plus"></i> Eerst nieuwe organisatie aanmaken
                            </button>
                        </div>
                        <div class="form-group">
                            <label for="createOrgDashEmail">E-mail *</label>
                            <input type="email" id="createOrgDashEmail" required autocomplete="email">
                        </div>
                        <div class="form-group">
                            <label for="createOrgDashPassword">Wachtwoord *</label>
                            <input type="password" id="createOrgDashPassword" required minlength="6" autocomplete="new-password">
                        </div>
                    </form>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" data-modal-close>Annuleren</button>
                    <button type="button" class="btn btn-primary" id="createOrgDashSubmitBtn" ${!hasOrgs ? 'disabled' : ''}>Account aanmaken</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
        const close = () => modal.remove();
        modal.querySelector('.modal-close')?.addEventListener('click', close);
        modal.querySelector('[data-modal-close]')?.addEventListener('click', close);
        modal.querySelector('.modal-content')?.addEventListener('click', (e) => e.stopPropagation());
        modal.addEventListener('click', (e) => {
            if (e.target === modal) close();
        });
        modal.querySelector('#createOrgDashNewOrgBtn')?.addEventListener('click', () => {
            self.showCreateOrganizationModal((createdOrg) => {
                const sel = document.getElementById('createOrgDashOrganizationId');
                const submitBtn = document.getElementById('createOrgDashSubmitBtn');
                if (!sel) return;
                sel.removeAttribute('disabled');
                sel.innerHTML = self.buildOrganizationSelectHtml(createdOrg?.id, { requiredPick: true });
                sel.value = String(createdOrg.id);
                if (submitBtn) submitBtn.removeAttribute('disabled');
            });
        });
        modal.querySelector('#createOrgDashSubmitBtn')?.addEventListener('click', (e) => {
            e.preventDefault();
            void self.saveNewOrgDashboardUser();
        });
    }

    async saveNewOrgDashboardUser() {
        try {
            const orgRaw = document.getElementById('createOrgDashOrganizationId')?.value;
            const email = document.getElementById('createOrgDashEmail')?.value?.trim();
            const password = document.getElementById('createOrgDashPassword')?.value;
            const n = parseInt(orgRaw, 10);
            if (!orgRaw || Number.isNaN(n) || n <= 0) {
                this.showNotification('Kies een organisatie.', 'error');
                return;
            }
            if (!email || !password || password.length < 6) {
                this.showNotification('Vul e-mail en wachtwoord in (minimaal 6 tekens).', 'error');
                return;
            }
            if (!this.token) {
                this.showNotification('Niet ingelogd. Log opnieuw in.', 'error');
                return;
            }
            const payload = {
                email,
                password,
                role: 'user',
                is_active: true,
                organization_id: n,
                first_name: '',
                last_name: '',
            };
            const res = await fetch(`${this.apiBaseUrl}/admin/users`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.token}`
                },
                body: JSON.stringify(payload),
            });
            const data = await res.json().catch(() => ({}));
            if (res.ok) {
                const linked = data.linked === true;
                let msg = data.message ||
                    (linked
                        ? 'Bestaand account gekoppeld aan de organisatie (zelfde e-mail als contactadres).'
                        : 'Dashboard-account aangemaakt');
                if (data.credentials_email_sent && !String(msg).includes('e-mail')) {
                    msg = `${msg} Inloggegevens zijn per e-mail verstuurd.`;
                } else if (data.credentials_email_error && !String(msg).includes('e-mail')) {
                    msg = `${msg} E-mail versturen mislukt: ${data.credentials_email_error}.`;
                }
                this.showNotification(msg, data.credentials_email_error && !data.credentials_email_sent ? 'warning' : 'success');
                document.getElementById('createOrgDashEmail')?.closest('.modal-overlay')?.remove();
                this.loadUsers();
                if (typeof this.loadOrganizations === 'function') this.loadOrganizations();
            } else {
                const msg = this.formatApiErrorMessage(data, res.status);
                this.showNotification(msg, 'error');
            }
        } catch (e) {
            this.showNotification('Fout: ' + (e?.message || e), 'error');
        }
    }

    // Organization management
    organizationActionButtonsHtml(org) {
        return `
            <button type="button" class="btn-icon btn-view organization-view-btn" data-org-id="${org.id}" title="Bekijken"><i class="fas fa-eye"></i></button>
            ${!org.is_approved ? `<button type="button" class="btn-icon btn-approve organization-approve-btn" data-org-id="${org.id}" title="Goedkeuren"><i class="fas fa-check"></i></button>` : ''}
            <button class="btn-icon btn-edit organization-edit-btn" data-org-id="${org.id}" title="Bewerken"><i class="fas fa-edit"></i></button>
            <button type="button" class="btn-icon organization-blocks-btn" data-org-id="${org.id}" data-org-name="${encodeURIComponent(org.name || '')}" title="Profielblokken"><i class="fas fa-th-large"></i></button>
            <button class="btn-icon btn-delete organization-delete-btn" data-org-id="${org.id}" title="Verwijderen"><i class="fas fa-trash"></i></button>
        `;
    }

    displayOrganizations(organizations) {
        const container = document.getElementById('organizationsTableBody');
        const mobileList = document.getElementById('organizationsMobileList');
        if (!container) {
            console.error('organizationsTableBody container not found');
            return;
        }

        if (!organizations || organizations.length === 0) {
            container.innerHTML = '<tr><td colspan="7" class="empty-message">Geen organisaties gevonden</td></tr>';
            if (mobileList) mobileList.innerHTML = '<p class="empty-message">Geen organisaties gevonden</p>';
            return;
        }

        container.innerHTML = organizations.map(org => `
            <tr>
                <td>
                    <div class="user-avatar">
                        ${
                            org.logo_url
                                ? `<img src="${org.logo_url}" alt="Logo ${org.name || ''}" class="avatar-img">`
                                : `<div class="avatar-placeholder">
                                        <i class="fas fa-building"></i>
                                   </div>`
                        }
                    </div>
                </td>
                <td>${org.name || '-'}</td>
                <td>${orgCategoryLabel(org.category)}${org.is_ondernemer ? ' <span class="status-badge status-published" title="Ondernemer">Ondernemer</span>' : ''}</td>
                <td>${this._orgDashboardAccountsHtml(org)}</td>
                <td>${org.followers_count ?? 0}</td>
                <td>
                    <span class="status-badge ${org.is_approved ? 'status-published' : 'status-draft'}">
                        ${org.is_approved ? 'Goedgekeurd' : 'In afwachting'}
                    </span>
                </td>
                <td>
                    <div class="action-buttons">
                        ${this.organizationActionButtonsHtml(org)}
                    </div>
                </td>
            </tr>
        `).join('');

        if (mobileList) {
            mobileList.innerHTML = organizations.map(org => {
                const category = orgCategoryLabel(org.category);
                const statusLabel = org.is_approved ? 'Goedgekeurd' : 'In afwachting';
                const statusClass = org.is_approved ? 'status-published' : 'status-draft';
                return `<div class="list-card">
                    <div class="list-card-title">${this.escHtml(org.name || '-')}</div>
                    <div class="list-card-meta">
                        <span>${this.escHtml(category)}${org.is_ondernemer ? ' · Ondernemer' : ''}</span>
                        <span class="list-card-meta-sep" aria-hidden="true">·</span>
                        <span>${org.followers_count ?? 0} volgers</span>
                        <span class="list-card-meta-sep" aria-hidden="true">·</span>
                        <span class="list-card-status ${statusClass}">${statusLabel}</span>
                    </div>
                    <div class="list-card-meta" style="margin-top:6px;">${this._orgDashboardAccountsHtml(org)}</div>
                    <div class="list-card-actions action-buttons">
                        ${this.organizationActionButtonsHtml(org)}
                    </div>
                </div>`;
            }).join('');
        }
    }

    _orgDashboardAccountsHtml(org) {
        const accounts = Array.isArray(org.dashboard_accounts) ? org.dashboard_accounts : [];
        const count = org.dashboard_accounts_count != null ? Number(org.dashboard_accounts_count) : accounts.length;
        if (!count) {
            return '<span class="status-badge status-draft" title="Geen dashboard-inlog gekoppeld">Geen account</span>';
        }
        const emails = accounts
            .map((a) => {
                const email = this.escHtml(a.email || '—');
                const inactive = a.is_active === false ? ' (inactief)' : '';
                return `<div class="org-account-email" title="${email}${inactive}">${email}${inactive}</div>`;
            })
            .join('');
        const badgeClass = count > 1 ? 'status-draft' : 'status-published';
        const badgeLabel = count > 1 ? `${count} accounts` : '1 account';
        const badgeTitle = count > 1 ? 'Meerdere dashboard-accounts gekoppeld' : 'Eén dashboard-account';
        return `<div class="org-accounts-cell">
            <span class="status-badge ${badgeClass}" title="${badgeTitle}">${badgeLabel}</span>
            ${emails}
        </div>`;
    }

    _filterOrganizationsList() {
        const all = this.organizationsList || [];
        const q = (document.getElementById('orgSearch')?.value || '').trim().toLowerCase();
        const cat = document.getElementById('orgCategoryFilter')?.value || '';
        const accountFilter = document.getElementById('orgAccountFilter')?.value || '';

        const filtered = all.filter((org) => {
            if (cat) {
                const orgCat = resolveOrgCategoryId(org.category);
                if (orgCat !== cat && String(org.category || '').toLowerCase() !== cat) return false;
            }
            const count = Array.isArray(org.dashboard_accounts)
                ? org.dashboard_accounts.length
                : Number(org.dashboard_accounts_count) || 0;
            if (accountFilter === 'none' && count !== 0) return false;
            if (accountFilter === 'one' && count !== 1) return false;
            if (accountFilter === 'multi' && count < 2) return false;
            if (q) {
                const name = String(org.name || '').toLowerCase();
                const emails = (org.dashboard_accounts || []).map((a) => String(a.email || '').toLowerCase()).join(' ');
                if (!name.includes(q) && !emails.includes(q)) return false;
            }
            return true;
        });
        this.displayOrganizations(filtered);
    }

    _wireOrganizationFilters() {
        if (this._orgFiltersWired) return;
        this._orgFiltersWired = true;
        const search = document.getElementById('orgSearch');
        const cat = document.getElementById('orgCategoryFilter');
        const account = document.getElementById('orgAccountFilter');
        const run = () => this._filterOrganizationsList();
        if (search) search.addEventListener('input', run);
        if (cat) cat.addEventListener('change', run);
        if (account) account.addEventListener('change', run);
    }

    async openOrganizationsOverviewModal(days = 30) {
        const periodDays = Math.min(Math.max(parseInt(days, 10) || 30, 1), 365);
        document.querySelectorAll('.modal-overlay').forEach((el) => {
            if (el.querySelector('#orgOverviewTable')) el.remove();
        });

        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.style.display = 'flex';
        overlay.innerHTML = `
            <div class="modal-content modal-large" style="max-width:1100px;width:96vw;">
                <div class="modal-header">
                    <h3><i class="fas fa-chart-bar"></i> Organisatie-overzicht</h3>
                    <button type="button" class="modal-close" data-modal-close aria-label="Sluiten"><i class="fas fa-times"></i></button>
                </div>
                <div class="modal-body">
                    <div class="org-overview-toolbar" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-bottom:1rem;">
                        <label for="orgOverviewDays" style="margin:0;font-weight:500;">Periode</label>
                        <select id="orgOverviewDays" style="min-width:8rem;">
                            <option value="7" ${periodDays === 7 ? 'selected' : ''}>7 dagen</option>
                            <option value="30" ${periodDays === 30 ? 'selected' : ''}>30 dagen</option>
                            <option value="90" ${periodDays === 90 ? 'selected' : ''}>90 dagen</option>
                            <option value="365" ${periodDays === 365 ? 'selected' : ''}>365 dagen</option>
                        </select>
                        <button type="button" class="btn btn-secondary btn-sm" id="orgOverviewReloadBtn"><i class="fas fa-sync"></i> Vernieuwen</button>
                        <button type="button" class="btn btn-primary btn-sm" id="orgOverviewCsvBtn" disabled><i class="fas fa-download"></i> Download CSV</button>
                        <span id="orgOverviewStatus" class="form-hint" style="margin:0;">Laden…</span>
                    </div>
                    <div class="table-container" style="max-height:55vh;overflow:auto;">
                        <table class="data-table" id="orgOverviewTable">
                            <thead>
                                <tr>
                                    <th data-sort="name">Naam</th>
                                    <th data-sort="category">Categorie</th>
                                    <th data-sort="followers_total">Volgers</th>
                                    <th data-sort="followers_period">Nieuw (periode)</th>
                                    <th data-sort="news_total">Nieuws</th>
                                    <th data-sort="news_period">Nieuws (periode)</th>
                                    <th data-sort="events_total">Agenda</th>
                                    <th data-sort="events_period">Agenda (periode)</th>
                                    <th data-sort="dashboard_accounts">Accounts</th>
                                    <th data-sort="is_approved">Status</th>
                                </tr>
                            </thead>
                            <tbody id="orgOverviewTableBody">
                                <tr><td colspan="10" class="empty-message">Laden…</td></tr>
                            </tbody>
                        </table>
                    </div>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" data-modal-close>Sluiten</button>
                </div>
            </div>`;
        document.body.appendChild(overlay);

        const close = () => overlay.remove();
        overlay.querySelectorAll('[data-modal-close], .modal-close').forEach((el) => {
            el.addEventListener('click', close);
        });
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
        overlay.querySelector('.modal-content')?.addEventListener('click', (e) => e.stopPropagation());

        this._orgOverviewState = { days: periodDays, rows: [], sortKey: 'followers_total', sortDir: 'desc' };

        const load = async () => {
            const daysSel = overlay.querySelector('#orgOverviewDays');
            const d = parseInt(daysSel?.value || '30', 10) || 30;
            this._orgOverviewState.days = d;
            const status = overlay.querySelector('#orgOverviewStatus');
            const body = overlay.querySelector('#orgOverviewTableBody');
            const csvBtn = overlay.querySelector('#orgOverviewCsvBtn');
            if (status) status.textContent = 'Laden…';
            if (csvBtn) csvBtn.disabled = true;
            if (body) body.innerHTML = '<tr><td colspan="10" class="empty-message">Laden…</td></tr>';
            try {
                const res = await fetch(`${this.apiBaseUrl}/admin/organizations/overview?days=${d}`, {
                    headers: { Authorization: `Bearer ${this.token}` },
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.error || data.message || 'Laden mislukt');
                this._orgOverviewState.rows = Array.isArray(data.organizations) ? data.organizations : [];
                this._orgOverviewState.totals = data.totals || {};
                this._orgOverviewState.days = data.days || d;
                this._renderOrganizationsOverview(overlay);
                if (csvBtn) csvBtn.disabled = false;
                if (status) {
                    const when = data.generated_at
                        ? new Date(data.generated_at).toLocaleString('nl-NL')
                        : '';
                    status.textContent = `${this._orgOverviewState.rows.length} organisaties${when ? ` · ${when}` : ''}`;
                }
            } catch (err) {
                if (body) {
                    body.innerHTML = `<tr><td colspan="10" class="empty-message">Fout: ${this.escHtml(err.message || 'onbekend')}</td></tr>`;
                }
                if (status) status.textContent = 'Mislukt';
                this.showNotification(err.message || 'Overzicht laden mislukt', 'error');
            }
        };

        overlay.querySelector('#orgOverviewReloadBtn')?.addEventListener('click', () => void load());
        overlay.querySelector('#orgOverviewDays')?.addEventListener('change', () => void load());
        overlay.querySelector('#orgOverviewCsvBtn')?.addEventListener('click', () => {
            this.downloadOrganizationsOverviewCsv();
        });
        overlay.querySelectorAll('#orgOverviewTable thead th[data-sort]').forEach((th) => {
            th.style.cursor = 'pointer';
            th.addEventListener('click', () => {
                const key = th.getAttribute('data-sort');
                if (!key) return;
                if (this._orgOverviewState.sortKey === key) {
                    this._orgOverviewState.sortDir = this._orgOverviewState.sortDir === 'asc' ? 'desc' : 'asc';
                } else {
                    this._orgOverviewState.sortKey = key;
                    this._orgOverviewState.sortDir = key === 'name' || key === 'category' ? 'asc' : 'desc';
                }
                this._renderOrganizationsOverview(overlay);
            });
        });

        await load();
    }

    _renderOrganizationsOverview(overlay) {
        const state = this._orgOverviewState || { rows: [], sortKey: 'followers_total', sortDir: 'desc', days: 30 };
        const body = overlay.querySelector('#orgOverviewTableBody');
        if (!body) return;

        const key = state.sortKey || 'followers_total';
        const dir = state.sortDir === 'asc' ? 1 : -1;
        const rows = [...(state.rows || [])].sort((a, b) => {
            const av = a?.[key];
            const bv = b?.[key];
            if (typeof av === 'string' || typeof bv === 'string') {
                return String(av || '').localeCompare(String(bv || ''), 'nl', { sensitivity: 'base' }) * dir;
            }
            return ((Number(av) || 0) - (Number(bv) || 0)) * dir;
        });

        if (!rows.length) {
            body.innerHTML = '<tr><td colspan="10" class="empty-message">Geen organisaties</td></tr>';
            return;
        }

        body.innerHTML = rows.map((o) => `
            <tr>
                <td>${this.escHtml(o.name || '—')}${o.is_ondernemer ? ' <span class="status-badge status-published">Ondernemer</span>' : ''}</td>
                <td>${this.escHtml(orgCategoryLabel(o.category))}</td>
                <td>${o.followers_total ?? 0}</td>
                <td>${o.followers_period ?? 0}</td>
                <td>${o.news_total ?? 0}</td>
                <td>${o.news_period ?? 0}</td>
                <td>${o.events_total ?? 0}</td>
                <td>${o.events_period ?? 0}</td>
                <td>${o.dashboard_accounts ?? 0}</td>
                <td><span class="status-badge ${o.is_approved ? 'status-published' : 'status-draft'}">${o.is_approved ? 'Goedgekeurd' : 'In afwachting'}</span></td>
            </tr>
        `).join('');
    }

    downloadOrganizationsOverviewCsv() {
        const state = this._orgOverviewState;
        const rows = Array.isArray(state?.rows) ? state.rows : [];
        if (!rows.length) {
            this.showNotification('Geen data om te downloaden', 'error');
            return;
        }
        const days = state.days || 30;
        const esc = (v) => {
            const s = String(v ?? '');
            if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
            return s;
        };
        const header = [
            'id',
            'naam',
            'categorie',
            'ondernemer',
            'goedgekeurd',
            'volgers_totaal',
            `volgers_nieuw_${days}d`,
            'nieuws_totaal',
            `nieuws_${days}d`,
            'agenda_totaal',
            `agenda_${days}d`,
            'dashboard_accounts',
            'aangemaakt',
        ];
        const lines = [header.join(',')];
        for (const o of rows) {
            lines.push([
                o.id,
                esc(o.name || ''),
                esc(orgCategoryLabel(o.category)),
                o.is_ondernemer ? 'ja' : 'nee',
                o.is_approved ? 'ja' : 'nee',
                o.followers_total ?? 0,
                o.followers_period ?? 0,
                o.news_total ?? 0,
                o.news_period ?? 0,
                o.events_total ?? 0,
                o.events_period ?? 0,
                o.dashboard_accounts ?? 0,
                esc(o.created_at || ''),
            ].join(','));
        }
        const blob = new Blob([`\uFEFF${lines.join('\n')}`], { type: 'text/csv;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const stamp = new Date().toISOString().slice(0, 10);
        a.href = url;
        a.download = `holwert-organisaties-overzicht-${days}d-${stamp}.csv`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        this.showNotification('CSV gedownload', 'success');
    }

    async loadOrganizations() {
        try {
            this._wireOrganizationFilters();
            populateOrgCategoryFilterSelect();
            console.log('Loading organizations from:', this._adminOrganizationsUrl());
            console.log('Token exists:', !!this.token);
            
            const response = await fetch(this._adminOrganizationsUrl(), {
                headers: {
                    'Authorization': `Bearer ${this.token}`
                }
            });

            console.log('Response status:', response.status);
            console.log('Response ok:', response.ok);

            if (response.ok) {
                const data = await response.json();
                console.log('Organizations data:', data);
                console.log('Organizations count:', data.organizations ? data.organizations.length : 0);
                
                if (data.organizations && data.organizations.length > 0) {
                    const sorted = this._sortOrganizationsByName(data.organizations);
                    this.organizationsList = sorted;
                    this._filterOrganizationsList();
                    if (!this._logoMigrateDone) {
                        this._logoMigrateDone = true;
                        void this.migrateEmbeddedLogos({ silent: true });
                    }
                } else {
                    console.log('No organizations found in response');
                    this.organizationsList = [];
                    const container = document.getElementById('organizationsTableBody');
                    if (container) {
                        container.innerHTML = '<tr><td colspan="7" class="empty-message">Geen organisaties gevonden</td></tr>';
                    }
                }
            } else {
                const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
                console.error('Failed to load organizations:', response.status, errorData);
                
                // Als token verlopen is, log uit
                if (response.status === 401 || errorData.error === 'Invalid token') {
                    this.showNotification('Sessie verlopen. Log opnieuw in.', 'error');
                    setTimeout(() => this.logout(), 2000);
                    return;
                }
                
                this.showNotification(`Fout bij laden organisaties: ${errorData.message || errorData.error || response.statusText}`, 'error');
                
                const container = document.getElementById('organizationsTableBody');
                if (container) {
                    container.innerHTML = `<tr><td colspan="7" class="empty-message">Fout: ${errorData.message || errorData.error || response.statusText}</td></tr>`;
                }
            }
        } catch (error) {
            console.error('Error loading organizations:', error);
            this.showNotification(`Fout bij laden organisaties: ${error.message}`, 'error');
            
            const container = document.getElementById('organizationsTableBody');
            if (container) {
                container.innerHTML = `<tr><td colspan="7" class="empty-message">Fout: ${error.message}</td></tr>`;
            }
        }
    }

    formatBytesAsMb(bytes) {
        const n = Number(bytes) || 0;
        return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    }

    updateMediaRecompressPanel(totals, statusText) {
        const panel = document.getElementById('mediaRecompressPanel');
        if (!panel) return;
        const q = (role) => panel.querySelector(`[data-role="${role}"]`);
        const set = (role, value) => {
            const el = q(role);
            if (el) el.textContent = value;
        };
        set('status', statusText || '');
        set('converted', String(totals.converted || 0));
        set('skipped', String(totals.skipped || 0));
        set('failed', String(totals.failed || 0));
        set('saved', this.formatBytesAsMb(totals.bytesSaved));
        set('before-mb', this.formatBytesAsMb(totals.bytesBefore));
        set('after-mb', this.formatBytesAsMb(totals.bytesAfter));

        const max = Math.max(totals.bytesBefore || 0, totals.bytesAfter || 0, 1);
        const beforeBar = q('bar-before');
        const afterBar = q('bar-after');
        if (beforeBar) beforeBar.style.width = `${Math.round(((totals.bytesBefore || 0) / max) * 100)}%`;
        if (afterBar) afterBar.style.width = `${Math.round(((totals.bytesAfter || 0) / max) * 100)}%`;

        const hint = q('hint');
        if (hint && totals.bytesSaved > 0) {
            const pct = totals.bytesBefore > 0
                ? Math.round((totals.bytesSaved / totals.bytesBefore) * 100)
                : 0;
            hint.textContent = `Behaalde winst: ${this.formatBytesAsMb(totals.bytesSaved)} (${pct}% lichter) op ${totals.converted} foto’s.`;
        }
    }

    async recompressHostedMedia({
        manual = false,
        type = 'all',
        hintId = null,
        buttonId = 'recompressMediaBtn',
    } = {}) {
        if (!this.token || this._mediaRecompressRunning) return;
        this._mediaRecompressRunning = true;
        const btn = document.getElementById(buttonId);
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Bezig…';
        }
        const hintEl = hintId ? document.getElementById(hintId) : null;
        if (hintEl) hintEl.textContent = 'Bezig…';

        // Profielfoto's: eerst base64 → CDN
        if (type === 'profiles') {
            try {
                for (let i = 0; i < 12; i++) {
                    const mig = await fetch(`${this.apiBaseUrl}/admin/media/migrate-profile-images`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            Authorization: `Bearer ${this.token}`,
                        },
                        body: JSON.stringify({ limit: 6 }),
                    });
                    if (!mig.ok) break;
                    const migData = await mig.json();
                    if (!migData.remaining) break;
                    if (!(migData.converted || []).length) break;
                }
            } catch (e) {
                console.warn('migrate-profile-images:', e);
            }
        }

        const totals = {
            converted: 0,
            skipped: 0,
            failed: 0,
            bytesBefore: 0,
            bytesAfter: 0,
            bytesSaved: 0,
        };
        let cursors = {};
        const maxRounds = 40;

        try {
            if (type === 'all') this.updateMediaRecompressPanel(totals, 'Bezig…');
            for (let i = 0; i < maxRounds; i++) {
                const response = await fetch(`${this.apiBaseUrl}/admin/media/recompress`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${this.token}`,
                    },
                    body: JSON.stringify({
                        limit: 6,
                        type,
                        cursors,
                        afterNewsId: cursors.news || 0,
                        afterEventsId: cursors.events || 0,
                    }),
                });
                if (response.status === 404) {
                    if (manual) {
                        this.showNotification('API is nog aan het bijwerken. Probeer zo opnieuw.', 'warning');
                    }
                    return;
                }
                if (!response.ok) {
                    const err = await response.json().catch(() => ({}));
                    throw new Error(err.message || err.error || `HTTP ${response.status}`);
                }
                const data = await response.json();
                const st = data.stats || {};
                totals.converted += st.convertedCount || (data.converted || []).length;
                totals.skipped += st.skippedCount || (data.skipped || []).length;
                totals.failed += st.failedCount || (data.failed || []).length;
                for (const item of data.converted || []) {
                    totals.bytesBefore += item.beforeBytes || 0;
                    totals.bytesAfter += item.afterBytes || 0;
                    totals.bytesSaved += item.savedBytes || 0;
                }
                if (data.cursors) cursors = data.cursors;
                else if (data.cursor) cursors = data.cursor;
                const remaining = data.remaining != null ? data.remaining : 0;
                const status = remaining > 0 ? `Bezig… nog ca. ${remaining}` : 'Klaar';
                if (type === 'all') this.updateMediaRecompressPanel(totals, status);
                if (hintEl) {
                    hintEl.textContent = totals.converted
                        ? `${totals.converted} verkleind (−${this.formatBytesAsMb(totals.bytesSaved)}). ${status}`
                        : status;
                }
                if (data.done || remaining === 0) break;
                if (!(data.converted || []).length && !(data.skipped || []).length && !(data.failed || []).length) {
                    break;
                }
            }

            if (totals.converted > 0) {
                this.showNotification(
                    `${totals.converted} foto’s verkleind (−${this.formatBytesAsMb(totals.bytesSaved)}).`,
                    'success',
                );
            } else if (manual) {
                this.showNotification('Geen foto’s gevonden die nog winst opleveren.', 'success');
                if (hintEl) hintEl.textContent = 'Geen winst meer — alles is al licht genoeg.';
            }
        } catch (error) {
            console.warn('recompressHostedMedia:', error);
            if (manual) {
                this.showNotification(`Optimalisatie mislukt: ${error.message}`, 'error');
            }
            if (type === 'all') this.updateMediaRecompressPanel(totals, `Fout: ${error.message}`);
            if (hintEl) hintEl.textContent = `Fout: ${error.message}`;
        } finally {
            this._mediaRecompressRunning = false;
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-play"></i> Start';
            }
        }
    }

    async scanBrokenMediaLinks() {
        if (!this.token || this._brokenScanRunning) return;
        this._brokenScanRunning = true;
        this._brokenLinkItems = [];
        const hint = document.getElementById('brokenLinksHint');
        const list = document.getElementById('brokenLinksList');
        const clearBtn = document.getElementById('clearBrokenLinksBtn');
        const scanBtn = document.getElementById('checkBrokenLinksBtn');
        if (scanBtn) {
            scanBtn.disabled = true;
            scanBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Scannen…';
        }
        if (clearBtn) clearBtn.disabled = true;
        if (list) {
            list.innerHTML = '';
            list.hidden = true;
        }
        if (hint) hint.textContent = 'Bezig met scannen…';

        let cursors = {};
        try {
            for (let i = 0; i < 50; i++) {
                const response = await fetch(`${this.apiBaseUrl}/admin/media/check-links`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${this.token}`,
                    },
                    body: JSON.stringify({ limit: 8, cursors }),
                });
                if (!response.ok) {
                    const err = await response.json().catch(() => ({}));
                    throw new Error(err.message || err.error || `HTTP ${response.status}`);
                }
                const data = await response.json();
                if (data.cursors) cursors = data.cursors;
                for (const item of data.broken || []) this._brokenLinkItems.push(item);
                if (hint) {
                    hint.textContent = `Gevonden: ${this._brokenLinkItems.length} dode link(s). Nog ca. ${data.remaining || 0} te scannen…`;
                }
                if (data.done || !data.remaining) break;
            }

            if (list && this._brokenLinkItems.length) {
                list.hidden = false;
                list.innerHTML = this._brokenLinkItems.slice(0, 80).map((item) =>
                    `<li><strong>${item.type}</strong> #${item.id} ${item.label || ''} — HTTP ${item.status || '?'}<br><span style="color:#888">${item.url}</span></li>`
                ).join('');
            }
            if (hint) {
                hint.textContent = this._brokenLinkItems.length
                    ? `${this._brokenLinkItems.length} dode link(s). Klik “Wissen uit content” om de kapotte afbeelding te ontkoppelen.`
                    : 'Geen dode CDN-links gevonden.';
            }
            if (clearBtn) clearBtn.disabled = this._brokenLinkItems.length === 0;
            this.showNotification(
                this._brokenLinkItems.length
                    ? `${this._brokenLinkItems.length} dode link(s) gevonden`
                    : 'Geen dode links',
                this._brokenLinkItems.length ? 'warning' : 'success',
            );
        } catch (error) {
            if (hint) hint.textContent = `Fout: ${error.message}`;
            this.showNotification(`Linkcheck mislukt: ${error.message}`, 'error');
        } finally {
            this._brokenScanRunning = false;
            if (scanBtn) {
                scanBtn.disabled = false;
                scanBtn.innerHTML = '<i class="fas fa-search"></i> Scannen';
            }
        }
    }

    async clearBrokenMediaLinks() {
        if (!this.token || !this._brokenLinkItems?.length) return;
        if (!confirm(`Weet je zeker dat je ${this._brokenLinkItems.length} dode afbeeldingslink(s) wilt wissen uit de content? Tekst blijft bewaard.`)) {
            return;
        }
        const hint = document.getElementById('brokenLinksHint');
        const clearBtn = document.getElementById('clearBrokenLinksBtn');
        if (clearBtn) clearBtn.disabled = true;
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/media/clear-broken`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${this.token}`,
                },
                body: JSON.stringify({ items: this._brokenLinkItems }),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.message || data.error || `HTTP ${response.status}`);
            this.showNotification(data.message || 'Dode links gewist', 'success');
            if (hint) hint.textContent = data.message || 'Klaar.';
            this._brokenLinkItems = [];
            const list = document.getElementById('brokenLinksList');
            if (list) {
                list.innerHTML = '';
                list.hidden = true;
            }
        } catch (error) {
            this.showNotification(`Wissen mislukt: ${error.message}`, 'error');
            if (clearBtn) clearBtn.disabled = false;
        }
    }

    async scanOrphanUploads() {
        if (!this.token || this._orphanScanRunning) return;
        this._orphanScanRunning = true;
        this._orphanPaths = [];
        const hint = document.getElementById('orphansHint');
        const list = document.getElementById('orphansList');
        const findBtn = document.getElementById('findOrphansBtn');
        const delBtn = document.getElementById('deleteOrphansBtn');
        if (findBtn) {
            findBtn.disabled = true;
            findBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Scannen…';
        }
        if (delBtn) delBtn.disabled = true;
        if (hint) hint.textContent = 'Bezig…';
        if (list) {
            list.innerHTML = '';
            list.hidden = true;
        }
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/media/find-orphans`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${this.token}`,
                },
                body: '{}',
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                throw new Error(
                    (data.hint ? `${data.message} ${data.hint}` : null)
                    || data.message
                    || data.error
                    || `HTTP ${response.status}`,
                );
            }
            this._orphanPaths = (data.orphans || []).map((o) => o.path).filter(Boolean);
            if (list && data.orphans?.length) {
                list.hidden = false;
                list.innerHTML = data.orphans.slice(0, 100).map((o) =>
                    `<li>${o.path}${o.size != null ? ` <span style="color:#888">(${Math.round(o.size / 1024)} KB)</span>` : ''}</li>`
                ).join('');
            }
            if (hint) {
                hint.textContent = data.orphanCount
                    ? `${data.orphanCount} weesbestand(en) (getoond max. 200). ${data.truncated ? 'Lijst is afgekapt.' : ''}`
                    : 'Geen weesbestanden gevonden.';
            }
            if (delBtn) delBtn.disabled = this._orphanPaths.length === 0;
            this.showNotification(data.message || 'Scan klaar', data.orphanCount ? 'warning' : 'success');
        } catch (error) {
            if (hint) hint.textContent = `Fout: ${error.message}`;
            this.showNotification(`Weesscan mislukt: ${error.message}`, 'error');
        } finally {
            this._orphanScanRunning = false;
            if (findBtn) {
                findBtn.disabled = false;
                findBtn.innerHTML = '<i class="fas fa-search"></i> Scannen';
            }
        }
    }

    async deleteOrphanUploads() {
        if (!this.token || !this._orphanPaths?.length) return;
        if (!confirm(`Weet je zeker dat je ${this._orphanPaths.length} weesbestand(en) wilt verwijderen van de server? Dit kan niet ongedaan worden.`)) {
            return;
        }
        const hint = document.getElementById('orphansHint');
        const delBtn = document.getElementById('deleteOrphansBtn');
        if (delBtn) delBtn.disabled = true;
        try {
            // In chunks van 40
            let deleted = 0;
            for (let i = 0; i < this._orphanPaths.length; i += 40) {
                const chunk = this._orphanPaths.slice(i, i + 40);
                const response = await fetch(`${this.apiBaseUrl}/admin/media/delete-orphans`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${this.token}`,
                    },
                    body: JSON.stringify({ paths: chunk }),
                });
                const data = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error(data.message || data.error || `HTTP ${response.status}`);
                deleted += (data.deleted || []).length;
            }
            this.showNotification(`${deleted} weesbestand(en) verwijderd`, 'success');
            if (hint) hint.textContent = `${deleted} verwijderd. Scan opnieuw om te controleren.`;
            this._orphanPaths = [];
            const list = document.getElementById('orphansList');
            if (list) {
                list.innerHTML = '';
                list.hidden = true;
            }
        } catch (error) {
            this.showNotification(`Verwijderen mislukt: ${error.message}`, 'error');
            if (delBtn) delBtn.disabled = false;
        }
    }

    async flushApiCache() {
        if (!this.token) return;
        const hint = document.getElementById('cacheFlushHint');
        const btn = document.getElementById('flushCacheBtn');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Bezig…';
        }
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/cache/flush`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${this.token}`,
                },
                body: '{}',
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.message || data.error || `HTTP ${response.status}`);
            if (hint) hint.textContent = data.message || 'Cache geleegd.';
            this.showNotification(data.message || 'Cache geleegd', 'success');
        } catch (error) {
            if (hint) hint.textContent = `Fout: ${error.message}`;
            this.showNotification(`Cache legen mislukt: ${error.message}`, 'error');
        } finally {
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-sync"></i> Cache legen';
            }
        }
    }

    async scanFallbackMedia({ delete: doDelete = false } = {}) {
        if (!this.token || this._fallbackMediaRunning) return;
        this._fallbackMediaRunning = true;
        const hint = document.getElementById('fallbackMediaHint');
        const list = document.getElementById('fallbackMediaList');
        const scanBtn = document.getElementById('scanFallbackMediaBtn');
        const pruneBtn = document.getElementById('pruneFallbackMediaBtn');
        if (scanBtn) {
            scanBtn.disabled = true;
            scanBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Scannen…';
        }
        if (pruneBtn) pruneBtn.disabled = true;
        if (hint) hint.textContent = 'Bezig…';
        if (list) {
            list.innerHTML = '';
            list.hidden = true;
        }
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/fallback/prune-media`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${this.token}`,
                },
                body: JSON.stringify({ dryRun: !doDelete, delete: !!doDelete }),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                throw new Error(
                    (data.hint ? `${data.message} ${data.hint}` : null)
                    || data.message
                    || data.error
                    || `HTTP ${response.status}`,
                );
            }
            this._fallbackOrphans = (data.orphans || []).map((o) => o.name).filter(Boolean);
            if (list && data.orphans?.length) {
                list.hidden = false;
                list.innerHTML = data.orphans.slice(0, 100).map((o) =>
                    `<li>${o.name}${o.bytes != null ? ` <span style="color:#888">(${Math.round(o.bytes / 1024)} KB)</span>` : ''}</li>`
                ).join('');
            }
            const mb = ((data.orphanBytes || 0) / (1024 * 1024)).toFixed(2);
            if (hint) {
                hint.textContent = doDelete
                    ? (data.message || 'Klaar.')
                    : (data.orphanCount
                      ? `${data.orphanCount} ongebruikt (±${mb} MB) op ${data.mediaCount || 0} media-bestanden / ${data.snapshotCount || 0} snapshots.`
                      : `Geen ongebruikte media (${data.mediaCount || 0} bestanden in ${data.snapshotCount || 0} snapshots).`);
            }
            if (pruneBtn) pruneBtn.disabled = !this._fallbackOrphans?.length;
            this.showNotification(data.message || 'Scan klaar', data.orphanCount ? 'warning' : 'success');
            if (doDelete) {
                this._fallbackOrphans = [];
                if (pruneBtn) pruneBtn.disabled = true;
            }
        } catch (error) {
            if (hint) hint.textContent = `Fout: ${error.message}`;
            this.showNotification(`Fallback-media: ${error.message}`, 'error');
        } finally {
            this._fallbackMediaRunning = false;
            if (scanBtn) {
                scanBtn.disabled = false;
                scanBtn.innerHTML = '<i class="fas fa-search"></i> Scannen';
            }
        }
    }

    async pruneFallbackMedia() {
        if (!this._fallbackOrphans?.length) return;
        if (!confirm(`Weet je zeker dat je ${this._fallbackOrphans.length} ongebruikte fallback-bestanden op holwert.frl wilt verwijderen?`)) {
            return;
        }
        const pruneBtn = document.getElementById('pruneFallbackMediaBtn');
        if (pruneBtn) {
            pruneBtn.disabled = true;
            pruneBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Wissen…';
        }
        try {
            await this.scanFallbackMedia({ delete: true });
        } finally {
            if (pruneBtn) {
                pruneBtn.innerHTML = '<i class="fas fa-trash"></i> Ongebruikte wissen';
            }
        }
    }

    async migrateEmbeddedLogos({ silent = false, manual = false } = {}) {
        if (!this.token || this._logoMigrateRunning) return 0;
        this._logoMigrateRunning = true;
        const btn = document.getElementById('migrateOrgLogosBtn');
        if (btn) {
            btn.disabled = true;
            btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Bezig…';
        }
        const logoHint = document.getElementById('logoMigrateHint');
        if (logoHint && manual) logoHint.textContent = 'Bezig met omzetten…';
        let converted = 0;
        try {
            for (let i = 0; i < 8; i++) {
                const response = await fetch(`${this.apiBaseUrl}/admin/organizations/migrate-logos`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${this.token}`,
                    },
                    body: JSON.stringify({ limit: 6 }),
                });
                if (response.status === 404) {
                    this._logoMigrateDone = false;
                    if (manual) this.showNotification('API is nog aan het bijwerken. Probeer zo opnieuw.', 'warning');
                    return 0;
                }
                if (!response.ok) {
                    const err = await response.json().catch(() => ({}));
                    throw new Error(err.message || err.error || `HTTP ${response.status}`);
                }
                const data = await response.json();
                converted += Array.isArray(data.converted) ? data.converted.length : 0;
                if (!data.remaining) break;
            }
            if (converted > 0) {
                this.showNotification(`${converted} logo's omgezet naar lichte bestanden.`, 'success');
                if (logoHint) logoHint.textContent = `${converted} logo’s omgezet naar lichte bestanden.`;
                if (typeof this.loadOrganizations === 'function') {
                    try { await this.loadOrganizations(); } catch (_) { /* ignore */ }
                }
            } else if (manual && !silent) {
                this.showNotification('Alle logo\'s staan al als bestand op de server.', 'success');
                if (logoHint) logoHint.textContent = 'Alle logo’s staan al als bestand op de server.';
            }
            return converted;
        } catch (error) {
            console.warn('migrateEmbeddedLogos:', error);
            if (manual || !silent) {
                this.showNotification(`Logo's omzetten mislukt: ${error.message}`, 'error');
            }
            if (logoHint && manual) logoHint.textContent = `Fout: ${error.message}`;
            return converted;
        } finally {
            this._logoMigrateRunning = false;
            if (btn) {
                btn.disabled = false;
                btn.innerHTML = '<i class="fas fa-play"></i> Start';
            }
        }
    }

    /** Voor gebruikersbeheer: organisatielijst als die nog niet uit het Organisaties-tabblad geladen is. */
    async ensureOrganizationsListForUsers() {
        if (this.organizationsList && this.organizationsList.length) return;
        if (!this.token) return;
        try {
            this.organizationsList = await this._fetchAdminOrganizationsList();
        } catch (e) {
            console.warn('ensureOrganizationsListForUsers:', e);
        }
    }

    /**
     * @param {number|string|null|undefined} selectedId
     * @param {{ requiredPick?: boolean }} [opts] — `requiredPick`: geen «geen organisatie»; eerste optie is placeholder.
     */
    buildOrganizationSelectHtml(selectedId, opts = {}) {
        const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
        const requiredPick = !!opts.requiredPick;
        let html = '';
        if (requiredPick) {
            const selPh = selectedId == null || selectedId === '' ? ' selected' : '';
            html += `<option value="" disabled${selPh}>${esc('— Kies een organisatie —')}</option>`;
        } else {
            html += `<option value="">${esc('— Geen (geen organisatie-dashboard) —')}</option>`;
        }
        for (const org of this.organizationsList || []) {
            const sel = String(selectedId ?? '') === String(org.id) ? ' selected' : '';
            html += `<option value="${org.id}"${sel}>${esc(org.name || `Organisatie ${org.id}`)}</option>`;
        }
        return html;
    }

    /** Logo naar CDN via backend-upload; `organizationId` bepaalt de server-map (twee cijfers). */
    async uploadOrganizationLogo(organizationId, file) {
        if (!this.token || !organizationId || !file) return null;
        const compressedBase64 = await this.compressNewsImage(file);
        if (compressedBase64.length > 4 * 1024 * 1024) {
            throw new Error('Afbeelding is te groot (max. ca. 4 MB na compressie).');
        }
        const uploadRes = await fetch(`${this.apiBaseUrl}/upload/image`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${this.token}`
            },
            body: JSON.stringify({
                imageData: compressedBase64,
                filename: `org-logo-${organizationId}-${Date.now()}.jpg`,
                organizationId
            })
        });
        if (!uploadRes.ok) {
            let msg = `HTTP ${uploadRes.status}`;
            try {
                const j = await uploadRes.json();
                msg = j.message || j.error || msg;
            } catch (_) { /* */ }
            throw new Error(msg);
        }
        const uploadJson = await uploadRes.json();
        return uploadJson.imageUrl || null;
    }

    /** PDF naar CDN via backend-upload. */
    async uploadPdfFile(file, organizationId) {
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
        const uploadRes = await fetch(`${this.apiBaseUrl}/upload/file`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${this.token}`
            },
            body: JSON.stringify({
                fileData: base64,
                filename: file.name || `document-${Date.now()}.pdf`,
                mimeType: 'application/pdf',
                organizationId: organizationId != null ? organizationId : undefined
            })
        });
        if (!uploadRes.ok) {
            let msg = `HTTP ${uploadRes.status}`;
            try { const j = await uploadRes.json(); msg = j.message || j.error || msg; } catch {}
            throw new Error(msg);
        }
        const uploadJson = await uploadRes.json();
        return uploadJson.fileUrl || null;
    }

    /** HTML voor huidige PDF + verwijder-knop (hidden flag voor opslaan). */
    pdfAttachmentControlsHtml(pdfUrl, flagId) {
        if (!pdfUrl) return '';
        return `
            <input type="hidden" id="${flagId}" class="js-pdf-remove-flag" value="0">
            <div class="js-pdf-current" style="margin-top:8px;display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
                <small>Huidige PDF: <a href="${pdfUrl}" target="_blank" rel="noopener noreferrer">bekijken</a></small>
                <button type="button" class="btn btn-sm btn-danger js-pdf-remove-btn">Verwijder PDF</button>
            </div>
            <p class="form-hint js-pdf-marked" hidden style="margin-top:6px;color:#c0304f;">
                PDF wordt verwijderd bij opslaan.
                <button type="button" class="btn btn-sm btn-secondary js-pdf-undo-btn">Ongedaan maken</button>
            </p>
        `;
    }

    wirePdfRemoveControl(scope = document) {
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

    /**
     * @param {(createdOrganization: object) => void} [onCreatedOrg] — optioneel, na succesvol aanmaken (bijv. dashboard-accountmodal bijwerken).
     */
    showCreateOrganizationModal(onCreatedOrg) {
        const self = this;
        if (!this.token) {
            this.showNotification('Niet ingelogd. Log opnieuw in.', 'error');
            return;
        }
        const modal = document.createElement('div');
        modal.className = 'modal-overlay';
        modal.style.display = 'flex';
        modal.innerHTML = `
            <div class="modal-content modal-large">
                <div class="modal-header">
                    <h3>Nieuwe organisatie</h3>
                    <button type="button" class="modal-close" data-modal-close aria-label="Sluiten"><i class="fas fa-times"></i></button>
                </div>
                <div class="modal-body">
                    <form id="createOrganizationForm">
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-building" aria-hidden="true"></i> Basis</h4>
                                <p class="form-block__intro">Naam, categorie en korte teksten zoals die in de app verschijnen.</p>
                            </div>
                            <div class="form-group">
                                <label for="createOrgName">Naam *</label>
                                <input type="text" id="createOrgName" required placeholder="Naam van de organisatie">
                            </div>
                            <div class="form-group">
                                <label for="createOrgCategory">Categorie</label>
                                ${orgCategorySelectHtml('createOrgCategory', 'vereniging')}
                            </div>
                            ${this.checkboxFieldHtml('createOrgOndernemer', 'Dit is een ondernemer (zichtbaar bij Ondernemers in de app)')}
                            <div class="form-group">
                                <label for="createOrgDescription">Beschrijving</label>
                                <textarea id="createOrgDescription" rows="3" placeholder="Korte beschrijving"></textarea>
                            </div>
                            <div class="form-group">
                                <label for="createOrgBio">Bio</label>
                                <textarea id="createOrgBio" rows="2" placeholder="Optionele bio"></textarea>
                            </div>
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-address-card" aria-hidden="true"></i> Contact</h4>
                                <p class="form-block__intro">Hoe bezoekers de organisatie kunnen bereiken.</p>
                            </div>
                            <div class="form-group">
                                <label for="createOrgEmail">E-mail</label>
                                <input type="email" id="createOrgEmail" placeholder="contact@voorbeeld.nl">
                            </div>
                            <div class="form-row">
                                <div class="form-group">
                                    <label for="createOrgPhone">Telefoon</label>
                                    <input type="text" id="createOrgPhone" placeholder="Telefoonnummer">
                                </div>
                                <div class="form-group">
                                    <label for="createOrgWhatsapp">WhatsApp</label>
                                    <input type="text" id="createOrgWhatsapp" placeholder="Nummer of link">
                                </div>
                            </div>
                            <div class="form-group">
                                <label for="createOrgWebsite">Website</label>
                                <input type="url" id="createOrgWebsite" placeholder="https://">
                            </div>
                            <div class="form-group">
                                <label for="createOrgAddress">Adres</label>
                                <input type="text" id="createOrgAddress" placeholder="Straat, postcode, plaats">
                            </div>
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-share-alt" aria-hidden="true"></i> Social media</h4>
                                <p class="form-block__intro">Optionele links naar kanalen.</p>
                            </div>
                            <div class="form-row">
                                <div class="form-group">
                                    <label for="createOrgFacebook">Facebook</label>
                                    <input type="url" id="createOrgFacebook" placeholder="https://facebook.com/...">
                                </div>
                                <div class="form-group">
                                    <label for="createOrgInstagram">Instagram</label>
                                    <input type="url" id="createOrgInstagram" placeholder="https://instagram.com/...">
                                </div>
                            </div>
                            <div class="form-row">
                                <div class="form-group">
                                    <label for="createOrgTwitter">Twitter / X</label>
                                    <input type="url" id="createOrgTwitter" placeholder="https://">
                                </div>
                                <div class="form-group">
                                    <label for="createOrgLinkedin">LinkedIn</label>
                                    <input type="url" id="createOrgLinkedin" placeholder="https://">
                                </div>
                            </div>
                        </div>
                        <div class="form-block">
                            <div class="form-block__head">
                                <h4 class="form-block__title"><i class="fas fa-palette" aria-hidden="true"></i> Huisstijl &amp; logo</h4>
                                <p class="form-block__intro">Kleur, logo en of de organisatie meteen zichtbaar is.</p>
                            </div>
                            <div class="form-group">
                                <label for="createOrgBrandColorHex">Brandkleur (hex, bijv. #0066CC)</label>
                                <div class="color-input-row">
                                    <input type="color" id="createOrgBrandColorPicker" value="#0066CC">
                                    <input type="text" id="createOrgBrandColorHex" placeholder="#RRGGBB">
                                </div>
                            </div>
                            <div class="form-group">
                                <label for="createOrgLogoUrl">Logo-URL</label>
                                <input type="url" id="createOrgLogoUrl" placeholder="https://... (of upload hieronder)">
                                <span class="form-hint">Na opslaan kun je ook een bestand uploaden; dat krijgt voorrang boven de URL.</span>
                                <input type="file" id="createOrgLogoFile" accept="image/*">
                            </div>
                            ${this.checkboxFieldHtml('createOrgApproved', 'Direct goedgekeurd (zichtbaar in app)', { checked: true })}
                        </div>
                    </form>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" data-modal-close>Annuleren</button>
                    <button type="button" class="btn btn-primary" id="createOrganizationSubmitBtn">Organisatie aanmaken</button>
                </div>
            </div>
        `;
        document.body.appendChild(modal);
        const picker = modal.querySelector('#createOrgBrandColorPicker');
        const hexEl = modal.querySelector('#createOrgBrandColorHex');
        if (picker && hexEl) {
            picker.addEventListener('input', () => { hexEl.value = picker.value.toUpperCase(); });
            hexEl.addEventListener('change', () => {
                const v = hexEl.value.trim();
                if (/^#[0-9A-Fa-f]{6}$/i.test(v)) picker.value = v;
            });
        }
        const close = () => modal.remove();
        modal.querySelectorAll('.modal-close, [data-modal-close]').forEach((el) => el.addEventListener('click', close));
        modal.querySelector('.modal-content')?.addEventListener('click', (e) => e.stopPropagation());
        modal.addEventListener('click', (e) => {
            if (e.target === modal) close();
        });
        modal.querySelector('#createOrganizationSubmitBtn')?.addEventListener('click', async () => {
            const name = document.getElementById('createOrgName')?.value?.trim();
            if (!name) {
                self.showNotification('Naam is verplicht', 'error');
                return;
            }
            const hexRaw = document.getElementById('createOrgBrandColorHex')?.value?.trim() || '';
            const brand_color = /^#[0-9A-Fa-f]{6}$/i.test(hexRaw) ? hexRaw : undefined;
            const logoUrlField = document.getElementById('createOrgLogoUrl')?.value?.trim() || '';
            const logoFile = document.getElementById('createOrgLogoFile')?.files?.[0];
            const body = {
                name,
                category: document.getElementById('createOrgCategory')?.value || 'vereniging',
                description: document.getElementById('createOrgDescription')?.value?.trim() || undefined,
                bio: document.getElementById('createOrgBio')?.value?.trim() || undefined,
                email: document.getElementById('createOrgEmail')?.value?.trim() || undefined,
                website: document.getElementById('createOrgWebsite')?.value?.trim() || undefined,
                phone: document.getElementById('createOrgPhone')?.value?.trim() || undefined,
                whatsapp: document.getElementById('createOrgWhatsapp')?.value?.trim() || undefined,
                address: document.getElementById('createOrgAddress')?.value?.trim() || undefined,
                facebook: document.getElementById('createOrgFacebook')?.value?.trim() || undefined,
                instagram: document.getElementById('createOrgInstagram')?.value?.trim() || undefined,
                twitter: document.getElementById('createOrgTwitter')?.value?.trim() || undefined,
                linkedin: document.getElementById('createOrgLinkedin')?.value?.trim() || undefined,
                brand_color,
                logo_url: !logoFile && logoUrlField ? logoUrlField : undefined,
                is_approved: document.getElementById('createOrgApproved')?.checked !== false,
                is_ondernemer: document.getElementById('createOrgOndernemer')?.checked === true
            };
            try {
                const res = await fetch(`${self.apiBaseUrl}/admin/organizations`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${self.token}`
                    },
                    body: JSON.stringify(body)
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                    self.showNotification(data.message || data.error || `Aanmaken mislukt (${res.status})`, 'error');
                    return;
                }
                const newId = data.organization?.id;
                const createdOrg = data.organization;
                if (logoFile && newId) {
                    try {
                        const uploaded = await self.uploadOrganizationLogo(newId, logoFile);
                        if (uploaded) {
                            await fetch(`${self.apiBaseUrl}/admin/organizations/${newId}`, {
                                method: 'PUT',
                                headers: {
                                    'Content-Type': 'application/json',
                                    'Authorization': `Bearer ${self.token}`
                                },
                                body: JSON.stringify({ logo_url: uploaded })
                            });
                        }
                    } catch (upErr) {
                        console.error(upErr);
                        self.showNotification(`Organisatie aangemaakt, maar logo upload mislukt: ${upErr.message || upErr}`, 'warning');
                    }
                }
                await self.loadOrganizations();
                self.showNotification('Organisatie aangemaakt', 'success');
                if (typeof onCreatedOrg === 'function' && createdOrg) {
                    try {
                        onCreatedOrg(createdOrg);
                    } catch (cbErr) {
                        console.warn('onCreatedOrg:', cbErr);
                    }
                }
                close();
            } catch (e) {
                console.error(e);
                self.showNotification('Fout bij aanmaken organisatie', 'error');
            }
        });
    }

    async editOrganization(id) {
        try {
            console.log('[Admin] editOrganization gestart, id =', id);
            const response = await fetch(`${this.apiBaseUrl}/admin/organizations/${id}`, {
                headers: { 'Authorization': `Bearer ${this.token}` }
            });
            console.log('[Admin] editOrganization response status:', response.status, 'ok:', response.ok);
            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                console.error('[Admin] editOrganization error response:', err);
                this.showNotification(err.error || 'Organisatie laden mislukt', 'error');
                return;
            }
            const data = await response.json();
            console.log('[Admin] editOrganization data:', data);
            const org = data.organization;
            if (!org) {
                console.error('[Admin] editOrganization: geen organization in response');
                this.showNotification('Organisatie niet gevonden', 'error');
                return;
            }
            const escQ = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;');
            const escTA = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            const brandPickerVal = (org.brand_color && /^#[0-9A-Fa-f]{6}$/i.test(org.brand_color)) ? org.brand_color : '#0066CC';
            const logoPreview = org.logo_url
                ? `<div class="form-group"><label>Huidig logo</label><img src="${escQ(org.logo_url)}" alt="Logo" class="avatar-img" style="max-height:80px;border-radius:8px;display:block;" onerror="this.style.display='none'"></div>`
                : '';
            const modal = document.createElement('div');
            modal.className = 'modal-overlay';
            modal.style.display = 'flex';
            modal.innerHTML = `
                <div class="modal-content modal-large">
                    <div class="modal-header">
                        <h3>Organisatie bewerken</h3>
                        <button type="button" class="modal-close" data-modal-close aria-label="Sluiten"><i class="fas fa-times"></i></button>
                    </div>
                    <div class="modal-body">
                        <form id="editOrganizationForm">
                            <div class="form-block">
                                <div class="form-block__head">
                                    <h4 class="form-block__title"><i class="fas fa-building" aria-hidden="true"></i> Basis</h4>
                                    <p class="form-block__intro">Naam, categorie en korte teksten zoals die in de app verschijnen.</p>
                                </div>
                                <div class="form-group">
                                    <label for="editOrgName">Naam *</label>
                                    <input type="text" id="editOrgName" value="${escQ(org.name)}" required>
                                </div>
                                <div class="form-group">
                                    <label for="editOrgCategory">Categorie</label>
                                    ${orgCategorySelectHtml('editOrgCategory', org.category)}
                                </div>
                                ${this.checkboxFieldHtml('editOrgOndernemer', 'Dit is een ondernemer (zichtbaar bij Ondernemers in de app)', { checked: !!org.is_ondernemer })}
                                ${this.checkboxFieldHtml('editOrgShowOnWebsite', 'Tonen op holwert.frl', { checked: org.show_on_website !== false && org.show_on_website !== 0 })}
                                <div class="form-group">
                                    <label for="editOrgDescription">Beschrijving</label>
                                    <textarea id="editOrgDescription" rows="3">${escTA(org.description)}</textarea>
                                </div>
                                <div class="form-group">
                                    <label for="editOrgBio">Bio</label>
                                    <textarea id="editOrgBio" rows="2">${escTA(org.bio)}</textarea>
                                </div>
                            </div>
                            <div class="form-block">
                                <div class="form-block__head">
                                    <h4 class="form-block__title"><i class="fas fa-address-card" aria-hidden="true"></i> Contact</h4>
                                    <p class="form-block__intro">Hoe bezoekers de organisatie kunnen bereiken.</p>
                                </div>
                                <div class="form-group">
                                    <label for="editOrgEmail">E-mail</label>
                                    <input type="email" id="editOrgEmail" value="${escQ(org.email)}" placeholder="Optioneel">
                                    <div class="form-group__sub checkbox-field">
                                        <label class="checkbox-label" for="editOrgShowEmail">
                                            <input type="checkbox" id="editOrgShowEmail" ${org.show_email !== false ? 'checked' : ''}>
                                            <span>Toon e-mailadres publiek in de app</span>
                                        </label>
                                        <span class="form-hint">Uitgeschakeld = e-mailadres alleen intern zichtbaar.</span>
                                    </div>
                                </div>
                                <div class="form-row">
                                    <div class="form-group">
                                        <label for="editOrgPhone">Telefoon</label>
                                        <input type="text" id="editOrgPhone" value="${escQ(org.phone)}">
                                    </div>
                                    <div class="form-group">
                                        <label for="editOrgWhatsapp">WhatsApp</label>
                                        <input type="text" id="editOrgWhatsapp" value="${escQ(org.whatsapp)}">
                                    </div>
                                </div>
                                <div class="form-group">
                                    <label for="editOrgWebsite">Website</label>
                                    <input type="url" id="editOrgWebsite" value="${escQ(org.website)}" placeholder="https://">
                                </div>
                                <div class="form-group">
                                    <label for="editOrgAddress">Adres</label>
                                    <input type="text" id="editOrgAddress" value="${escQ(org.address)}">
                                </div>
                            </div>
                            <div class="form-block">
                                <div class="form-block__head">
                                    <h4 class="form-block__title"><i class="fas fa-share-alt" aria-hidden="true"></i> Social media</h4>
                                    <p class="form-block__intro">Optionele links naar kanalen.</p>
                                </div>
                                <div class="form-row">
                                    <div class="form-group">
                                        <label for="editOrgFacebook">Facebook</label>
                                        <input type="url" id="editOrgFacebook" value="${escQ(org.facebook)}" placeholder="https://">
                                    </div>
                                    <div class="form-group">
                                        <label for="editOrgInstagram">Instagram</label>
                                        <input type="url" id="editOrgInstagram" value="${escQ(org.instagram)}" placeholder="https://">
                                    </div>
                                </div>
                                <div class="form-row">
                                    <div class="form-group">
                                        <label for="editOrgTwitter">Twitter / X</label>
                                        <input type="url" id="editOrgTwitter" value="${escQ(org.twitter)}" placeholder="https://">
                                    </div>
                                    <div class="form-group">
                                        <label for="editOrgLinkedin">LinkedIn</label>
                                        <input type="url" id="editOrgLinkedin" value="${escQ(org.linkedin)}" placeholder="https://">
                                    </div>
                                </div>
                            </div>
                            <div class="form-block">
                                <div class="form-block__head">
                                    <h4 class="form-block__title"><i class="fas fa-palette" aria-hidden="true"></i> Huisstijl &amp; logo</h4>
                                    <p class="form-block__intro">Kleur en logo zoals die bij de organisatie in de app horen.</p>
                                </div>
                                <div class="form-group">
                                    <label for="editOrgBrandColorHex">Brandkleur (hex)</label>
                                    <div class="color-input-row">
                                        <input type="color" id="editOrgBrandColorPicker" value="${brandPickerVal}">
                                        <input type="text" id="editOrgBrandColorHex" placeholder="#RRGGBB" value="${escQ(org.brand_color || '')}">
                                    </div>
                                </div>
                                ${logoPreview}
                                <div class="form-group">
                                    <label for="editOrgLogoUrl">Logo-URL</label>
                                    <input type="url" id="editOrgLogoUrl" value="${escQ(org.logo_url)}" placeholder="https://...">
                                    <span class="form-hint">Nieuw bestand uploaden overschrijft de URL hierboven.</span>
                                    <input type="file" id="editOrgLogoFile" accept="image/*">
                                </div>
                            </div>
                            <div class="form-block">
                                <div class="form-block__head">
                                    <h4 class="form-block__title"><i class="fas fa-shield-alt" aria-hidden="true"></i> Privacy &amp; zichtbaarheid</h4>
                                    <p class="form-block__intro">Privacytekst en of de organisatie in de app zichtbaar is.</p>
                                </div>
                                <div class="form-group">
                                    <label for="editOrgPrivacy">Privacyverklaring (tekst voor in de app)</label>
                                    <textarea id="editOrgPrivacy" rows="4" placeholder="Optioneel">${escTA(org.privacy_statement)}</textarea>
                                </div>
                                ${this.checkboxFieldHtml('editOrgApproved', 'Goedgekeurd (zichtbaar in app)', { checked: !!org.is_approved })}
                            </div>
                            <div class="form-block">
                                <div class="form-block__head">
                                    <h4 class="form-block__title"><i class="fas fa-rss" aria-hidden="true"></i> RSS-nieuws</h4>
                                    <p class="form-block__intro">Optioneel: automatisch nieuws importeren uit een feed.</p>
                                </div>
                                <div class="form-group">
                                    <label for="editOrgRssFeedUrl">RSS-feed-URL</label>
                                    <input type="url" id="editOrgRssFeedUrl" value="${escQ(org.rss_feed_url || '')}" placeholder="https://…/feed/rss/nieuws">
                                    <p class="form-hint">Nieuws uit deze feed wordt dagelijks geïmporteerd en direct gepubliceerd. Handmatige berichten blijven mogelijk. Gebruik «Nu synchroniseren» voor een directe import.</p>
                                    ${org.rss_last_synced_at ? `<p class="form-hint">Laatst gesynchroniseerd: ${escTA(new Date(org.rss_last_synced_at).toLocaleString('nl-NL'))}</p>` : ''}
                                </div>
                                <div class="form-group">
                                    <button type="button" class="btn btn-secondary" id="editOrgRssSyncBtn" ${org.rss_feed_url ? '' : 'disabled'}>
                                        <i class="fas fa-rss"></i> Nu synchroniseren
                                    </button>
                                </div>
                            </div>
                        </form>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-modal-close>Annuleren</button>
                        <button type="button" class="btn btn-primary" id="editOrganizationSubmitBtn">Opslaan</button>
                    </div>
                </div>
            `;
            document.body.appendChild(modal);
            console.log('[Admin] editOrganization: modal toegevoegd aan DOM');
            const picker = modal.querySelector('#editOrgBrandColorPicker');
            const hexEl = modal.querySelector('#editOrgBrandColorHex');
            if (picker && hexEl) {
                picker.addEventListener('input', () => { hexEl.value = picker.value.toUpperCase(); });
                hexEl.addEventListener('change', () => {
                    const v = hexEl.value.trim();
                    if (/^#[0-9A-Fa-f]{6}$/i.test(v)) picker.value = v;
                });
            }
            modal.querySelectorAll('.modal-close, [data-modal-close]').forEach(el => {
                el.addEventListener('click', () => modal.remove());
            });
            modal.querySelector('.modal-content').addEventListener('click', (e) => e.stopPropagation());
            modal.addEventListener('click', (e) => { if (e.target === modal) modal.remove(); });

            const rssUrlInput = modal.querySelector('#editOrgRssFeedUrl');
            const rssSyncBtn = modal.querySelector('#editOrgRssSyncBtn');
            rssUrlInput?.addEventListener('input', () => {
                if (rssSyncBtn) rssSyncBtn.disabled = !(rssUrlInput.value || '').trim();
            });
            rssSyncBtn?.addEventListener('click', async () => {
                const urlNow = (rssUrlInput?.value || '').trim();
                if (!urlNow) {
                    this.showNotification('Vul eerst een RSS-URL in.', 'error');
                    return;
                }
                const orig = rssSyncBtn.innerHTML;
                rssSyncBtn.disabled = true;
                rssSyncBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Bezig…';
                try {
                    // URL + sync in één request (geen aparte PUT die op oude API faalt)
                    const syncRes = await fetch(`${this.apiBaseUrl}/admin/organizations/${id}/rss-sync`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${this.token}`,
                        },
                        body: JSON.stringify({ rss_feed_url: urlNow }),
                    });
                    const syncData = await syncRes.json().catch(() => ({}));
                    if (!syncRes.ok) {
                        this.showNotification(syncData.message || syncData.error || 'RSS-sync mislukt', 'error');
                        return;
                    }
                    org.rss_feed_url = urlNow;
                    if (rssUrlInput) rssUrlInput.value = urlNow;
                    this.showNotification(
                        `RSS-sync klaar: ${syncData.created || 0} nieuw, ${syncData.updated || 0} bijgewerkt, ${syncData.skipped || 0} overgeslagen` +
                          (syncData.errors?.length ? ` (${syncData.errors.length} fout)` : ''),
                        syncData.errors?.length ? 'error' : 'success',
                    );
                    if (syncData.errors?.length) console.warn('[RSS sync]', syncData.errors);
                } catch (e) {
                    this.showNotification(e.message || 'RSS-sync mislukt', 'error');
                } finally {
                    rssSyncBtn.disabled = !(rssUrlInput?.value || '').trim();
                    rssSyncBtn.innerHTML = orig;
                }
            });

            modal.querySelector('#editOrganizationSubmitBtn').addEventListener('click', async () => {
                console.log('[Admin] editOrganization: Opslaan-knop geklikt');
                const name = document.getElementById('editOrgName').value.trim();
                if (!name) {
                    this.showNotification('Naam is verplicht', 'error');
                    return;
                }
                let logo_url = document.getElementById('editOrgLogoUrl').value.trim();
                const logoFile = document.getElementById('editOrgLogoFile')?.files?.[0];
                if (logoFile) {
                    try {
                        const up = await this.uploadOrganizationLogo(id, logoFile);
                        if (up) logo_url = up;
                    } catch (e) {
                        console.error(e);
                        this.showNotification(e.message || 'Logo upload mislukt', 'error');
                        return;
                    }
                } else if (logo_url === '') {
                    logo_url = null;
                }
                const hexRaw = document.getElementById('editOrgBrandColorHex').value.trim();
                const brand_color = /^#[0-9A-Fa-f]{6}$/i.test(hexRaw) ? hexRaw : undefined;
                const body = {
                    name,
                    category: document.getElementById('editOrgCategory').value || 'vereniging',
                    description: document.getElementById('editOrgDescription').value.trim() || undefined,
                    bio: document.getElementById('editOrgBio').value.trim() || undefined,
                    email: document.getElementById('editOrgEmail').value.trim() || null,
                    show_email: document.getElementById('editOrgShowEmail')?.checked !== false,
                    website: document.getElementById('editOrgWebsite').value.trim() || undefined,
                    phone: document.getElementById('editOrgPhone').value.trim() || undefined,
                    whatsapp: document.getElementById('editOrgWhatsapp').value.trim() || undefined,
                    address: document.getElementById('editOrgAddress').value.trim() || undefined,
                    facebook: document.getElementById('editOrgFacebook').value.trim() || undefined,
                    instagram: document.getElementById('editOrgInstagram').value.trim() || undefined,
                    twitter: document.getElementById('editOrgTwitter').value.trim() || undefined,
                    linkedin: document.getElementById('editOrgLinkedin').value.trim() || undefined,
                    brand_color,
                    logo_url,
                    privacy_statement: document.getElementById('editOrgPrivacy').value.trim() || undefined,
                    rss_feed_url: document.getElementById('editOrgRssFeedUrl')?.value.trim() || null,
                    is_approved: document.getElementById('editOrgApproved').checked,
                    is_ondernemer: document.getElementById('editOrgOndernemer')?.checked === true,
                    show_on_website: document.getElementById('editOrgShowOnWebsite')?.checked !== false
                };
                const res = await fetch(`${this.apiBaseUrl}/admin/organizations/${id}`, {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json',
                        'Authorization': `Bearer ${this.token}`
                    },
                    body: JSON.stringify(body)
                });
                console.log('[Admin] editOrganization save response status:', res.status, 'ok:', res.ok);
                if (!res.ok) {
                    const err = await res.json().catch(() => ({}));
                    console.error('[Admin] editOrganization save error response:', err);
                    this.showNotification(err.error || 'Opslaan mislukt', 'error');
                    return;
                }
                this.showNotification('Organisatie bijgewerkt', 'success');
                modal.remove();
                this.loadOrganizations();
            });
        } catch (e) {
            console.error('editOrganization error:', e);
            this.showNotification(e.message || 'Fout bij laden organisatie', 'error');
        }
    }

    async openOrganizationProfileBlocks(orgId, orgName) {
        if (!this.token) {
            this.showNotification('Niet ingelogd.', 'error');
            return;
        }
        if (typeof HolwertProfileBlocksUi === 'undefined') {
            this.showNotification('Profielblokken-UI niet geladen. Vernieuw de pagina.', 'error');
            return;
        }
        const esc = HolwertProfileBlocksUi.esc;
        const modal = document.createElement('div');
        modal.className = 'modal-overlay';
        modal.style.display = 'flex';
        modal.style.zIndex = '10040';
        modal.innerHTML = `
            <div class="modal-content modal-large">
                <div class="modal-header">
                    <h3>Profielblokken — ${esc(orgName || `Organisatie #${orgId}`)}</h3>
                    <button type="button" class="modal-close" data-modal-close aria-label="Sluiten"><i class="fas fa-times"></i></button>
                </div>
                <div class="modal-body">
                    <p class="form-hint">Beheer extra profielinformatie in de app (openingstijden, diensten, downloads, links, enz.). Dezelfde blokken zijn ook zichtbaar in het organisatie-dashboard.</p>
                    <div style="margin:0 0 1rem;display:flex;justify-content:flex-end;">
                        <button type="button" class="btn btn-primary" id="adminAddProfileBlockBtn"><i class="fas fa-plus"></i> Nieuw blok</button>
                    </div>
                    <div id="adminProfileBlocksList"><p class="form-hint">Laden…</p></div>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" data-modal-close>Sluiten</button>
                </div>
            </div>`;
        document.body.appendChild(modal);

        const closeModal = () => modal.remove();
        modal.querySelectorAll('.modal-close, [data-modal-close]').forEach((el) => {
            el.addEventListener('click', closeModal);
        });
        modal.querySelector('.modal-content')?.addEventListener('click', (e) => e.stopPropagation());
        modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(); });

        let meta = { block_types: [], weekday_labels: [], suggested_types: [] };
        let blocks = [];

        const authHeaders = () => ({
            Authorization: `Bearer ${this.token}`,
            'Content-Type': 'application/json',
        });

        const refreshList = async () => {
            const listEl = modal.querySelector('#adminProfileBlocksList');
            if (!listEl) return;
            listEl.innerHTML = '<p class="form-hint">Laden…</p>';
            try {
                const [metaRes, blocksRes] = await Promise.all([
                    fetch(`${this.apiBaseUrl}/admin/organizations/${orgId}/profile-blocks/meta`, { headers: { Authorization: `Bearer ${this.token}` } }),
                    fetch(`${this.apiBaseUrl}/admin/organizations/${orgId}/profile-blocks`, { headers: { Authorization: `Bearer ${this.token}` } }),
                ]);
                const metaData = await metaRes.json().catch(() => ({}));
                const blocksData = await blocksRes.json().catch(() => ({}));
                if (metaRes.ok) {
                    meta = metaData;
                }
                if (!blocksRes.ok) {
                    const blocksErr = blocksData.message || blocksData.error || 'Blokken laden mislukt';
                    blocks = [];
                    if (!metaRes.ok) throw new Error(blocksErr);
                    listEl.innerHTML = `
                        <p class="form-hint" style="color:#b45309;margin-bottom:1rem;">${esc(blocksErr)}</p>
                        <p class="empty-message">Nog geen profielblokken voor deze organisatie (lijst kon niet worden geladen).</p>`;
                    return;
                }
                blocks = Array.isArray(blocksData.blocks) ? blocksData.blocks : [];
                if (!metaRes.ok) throw new Error(metaData.message || metaData.error || 'Meta laden mislukt');
                const typeLabel = (id) => meta.block_types?.find((b) => b.id === id)?.label || id;
                if (!blocks.length) {
                    listEl.innerHTML = '<p class="empty-message">Nog geen profielblokken voor deze organisatie.</p>';
                    return;
                }
                listEl.innerHTML = `
                    <div class="profile-blocks-list">
                        ${blocks.map((block, idx) => `
                            <div class="profile-block-row">
                                <div class="profile-block-row-main">
                                    <strong>${esc(block.title || '')}</strong>
                                    <span class="form-hint">${esc(typeLabel(block.block_type))}${block.is_visible === false ? ' · verborgen' : ''}</span>
                                </div>
                                <div class="action-buttons">
                                    <button type="button" class="btn-icon" data-admin-pb-up="${block.id}" title="Omhoog" ${idx === 0 ? 'disabled' : ''}><i class="fas fa-arrow-up"></i></button>
                                    <button type="button" class="btn-icon" data-admin-pb-down="${block.id}" title="Omlaag" ${idx === blocks.length - 1 ? 'disabled' : ''}><i class="fas fa-arrow-down"></i></button>
                                    <button type="button" class="btn-icon btn-edit" data-admin-pb-edit="${block.id}" title="Bewerken"><i class="fas fa-edit"></i></button>
                                    <button type="button" class="btn-icon btn-delete" data-admin-pb-delete="${block.id}" title="Verwijderen"><i class="fas fa-trash"></i></button>
                                </div>
                            </div>`).join('')}
                    </div>`;
                listEl.querySelectorAll('[data-admin-pb-edit]').forEach((btn) => {
                    btn.addEventListener('click', () => {
                        const blockId = parseInt(btn.getAttribute('data-admin-pb-edit'), 10);
                        const existing = blocks.find((b) => b.id === blockId);
                        HolwertProfileBlocksUi.openBlockEditorModal({
                            meta,
                            existingBlock: existing,
                            uploadPdf: (file) => this.uploadPdfFile(file, orgId),
                            onSave: async (payload) => {
                                const res = await fetch(`${this.apiBaseUrl}/admin/organizations/${orgId}/profile-blocks/${blockId}`, {
                                    method: 'PUT',
                                    headers: authHeaders(),
                                    body: JSON.stringify(payload),
                                });
                                const data = await res.json().catch(() => ({}));
                                if (!res.ok) throw new Error(data.error || data.message || 'Opslaan mislukt');
                                await refreshList();
                                this.showNotification('Profielblok bijgewerkt', 'success');
                            },
                        });
                    });
                });
                listEl.querySelectorAll('[data-admin-pb-delete]').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        const blockId = parseInt(btn.getAttribute('data-admin-pb-delete'), 10);
                        const block = blocks.find((b) => b.id === blockId);
                        if (!block || !confirm(`Weet je zeker dat je "${block.title}" wilt verwijderen?`)) return;
                        const res = await fetch(`${this.apiBaseUrl}/admin/organizations/${orgId}/profile-blocks/${blockId}`, {
                            method: 'DELETE',
                            headers: { Authorization: `Bearer ${this.token}` },
                        });
                        const data = await res.json().catch(() => ({}));
                        if (!res.ok) {
                            this.showNotification(data.error || data.message || 'Verwijderen mislukt', 'error');
                            return;
                        }
                        await refreshList();
                        this.showNotification('Profielblok verwijderd', 'success');
                    });
                });
                listEl.querySelectorAll('[data-admin-pb-up]').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        const blockId = parseInt(btn.getAttribute('data-admin-pb-up'), 10);
                        const idx = blocks.findIndex((b) => b.id === blockId);
                        if (idx <= 0) return;
                        const a = blocks[idx];
                        const b = blocks[idx - 1];
                        await Promise.all([
                            fetch(`${this.apiBaseUrl}/admin/organizations/${orgId}/profile-blocks/${a.id}`, {
                                method: 'PUT', headers: authHeaders(), body: JSON.stringify({ sort_order: idx - 1 }),
                            }),
                            fetch(`${this.apiBaseUrl}/admin/organizations/${orgId}/profile-blocks/${b.id}`, {
                                method: 'PUT', headers: authHeaders(), body: JSON.stringify({ sort_order: idx }),
                            }),
                        ]);
                        await refreshList();
                    });
                });
                listEl.querySelectorAll('[data-admin-pb-down]').forEach((btn) => {
                    btn.addEventListener('click', async () => {
                        const blockId = parseInt(btn.getAttribute('data-admin-pb-down'), 10);
                        const idx = blocks.findIndex((b) => b.id === blockId);
                        if (idx < 0 || idx >= blocks.length - 1) return;
                        const a = blocks[idx];
                        const b = blocks[idx + 1];
                        await Promise.all([
                            fetch(`${this.apiBaseUrl}/admin/organizations/${orgId}/profile-blocks/${a.id}`, {
                                method: 'PUT', headers: authHeaders(), body: JSON.stringify({ sort_order: idx + 1 }),
                            }),
                            fetch(`${this.apiBaseUrl}/admin/organizations/${orgId}/profile-blocks/${b.id}`, {
                                method: 'PUT', headers: authHeaders(), body: JSON.stringify({ sort_order: idx }),
                            }),
                        ]);
                        await refreshList();
                    });
                });
            } catch (err) {
                listEl.innerHTML = `<p class="empty-message">Fout: ${esc(err.message || 'onbekende fout')}</p>`;
            }
        };

        modal.querySelector('#adminAddProfileBlockBtn')?.addEventListener('click', async () => {
            if (!meta.block_types?.length) {
                try {
                    const metaRes = await fetch(`${this.apiBaseUrl}/admin/organizations/${orgId}/profile-blocks/meta`, {
                        headers: { Authorization: `Bearer ${this.token}` },
                    });
                    const metaData = await metaRes.json().catch(() => ({}));
                    if (metaRes.ok) meta = metaData;
                } catch {
                    /* fallback in profile-blocks-ui */
                }
            }
            HolwertProfileBlocksUi.openBlockEditorModal({
                meta,
                existingBlock: null,
                uploadPdf: (file) => this.uploadPdfFile(file, orgId),
                onSave: async (payload) => {
                    const res = await fetch(`${this.apiBaseUrl}/admin/organizations/${orgId}/profile-blocks`, {
                        method: 'POST',
                        headers: authHeaders(),
                        body: JSON.stringify(payload),
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) throw new Error(data.message || data.error || 'Opslaan mislukt');
                    await refreshList();
                    this.showNotification('Profielblok toegevoegd', 'success');
                },
            });
        });

        await refreshList();
    }

    async deleteOrganization(id) {
        if (!this.token) {
            this.showNotification('Niet ingelogd.', 'error');
            return;
        }
        const org = (this.organizationsList || []).find(
            (o) => o.id === id || o.id === parseInt(id, 10),
        );
        const name = org?.name || `organisatie #${id}`;
        if (
            !confirm(
                `"${name}" definitief verwijderen?\n\nGekoppeld nieuws, events, volgers en dashboard-accounts worden ook verwijderd. Dit kan niet ongedaan worden.`,
            )
        ) {
            return;
        }
        try {
            const res = await fetch(`${this.apiBaseUrl}/admin/organizations/${id}`, {
                method: 'DELETE',
                headers: { Authorization: `Bearer ${this.token}` },
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                this.showNotification(
                    data.message || data.error || `Verwijderen mislukt (${res.status})`,
                    'error',
                );
                return;
            }
            this.showNotification(data.message || 'Organisatie verwijderd', 'success');
            this.loadOrganizations();
            this.loadDashboard();
            this.loadNotificationCounts();
            if (typeof this.loadUsers === 'function') {
                this.loadUsers();
            }
            if (typeof this.loadPendingContent === 'function') {
                this.loadPendingContent();
            }
        } catch (e) {
            console.error('deleteOrganization error:', e);
            this.showNotification('Verwijderen mislukt.', 'error');
        }
    }


    // Notification system
    showNotification(message, type = 'info') {
        // Create notification element
        const notification = document.createElement('div');
        notification.className = `notification notification-${type}`;
        notification.innerHTML = `
            <div class="notification-content">
                <span class="notification-message">${message}</span>
                <button class="notification-close" onclick="this.parentElement.parentElement.remove()">×</button>
            </div>
        `;

        // Add to page
        document.body.appendChild(notification);

        // Auto remove after 5 seconds
        setTimeout(() => {
            if (notification.parentElement) {
                notification.remove();
            }
        }, 5000);
    }

    // Load pending content
    async loadPendingContent() {
        const container = document.getElementById('pendingContent');
        if (!container) return;

        try {
            console.log('Loading pending content...');
            const response = await fetch(`${this.apiBaseUrl}/admin/pending`, {
                headers: { 'Authorization': `Bearer ${this.token}` }
            });

            if (response.ok) {
                const data = await response.json();
                console.log('Pending content loaded:', data);
                
                // Combine all pending items
                const allPending = [];
                
                // Add pending users
                if (data.users && data.users.length > 0) {
                    data.users.forEach(user => {
                        allPending.push({
                            type: 'user',
                            id: user.id,
                            title: `${user.first_name} ${user.last_name}`,
                            meta: `${user.email} • ${this.formatDate(user.created_at)}`,
                            icon: 'user-plus'
                        });
                    });
                }
                
                // Add pending organizations
                if (data.organizations && data.organizations.length > 0) {
                    data.organizations.forEach(org => {
                        allPending.push({
                            type: 'organization',
                            id: org.id,
                            title: org.name,
                            meta: `${org.contact_email || 'Geen email'} • ${this.formatDate(org.created_at)}`,
                            icon: 'building'
                        });
                    });
                }
                
                // Geen nieuws in moderatie: organisaties beheren publicatie/concept zelf in hun dashboard.

                if (data.events && data.events.length > 0) {
                    data.events.forEach((event) => {
                        allPending.push({
                            type: 'event',
                            id: event.id,
                            title: event.name || event.title || 'Zonder titel',
                            meta: `Evenement • ${this.formatDate(event.created_at)}`,
                            icon: 'calendar',
                        });
                    });
                }
                
                if (allPending.length === 0) {
                    container.innerHTML = '<p class="text-muted">Geen wachtende content</p>';
                } else {
                    container.innerHTML = allPending.map(item => `
            <div class="pending-item">
                <div class="content-icon">
                                <i class="fas fa-${item.icon}"></i>
                </div>
                <div class="content-info">
                                <div class="content-title">${item.title}</div>
                                <div class="content-meta">${item.meta}</div>
                </div>
                <div class="content-actions">
                                <button class="btn-icon btn-approve" onclick="admin.approveContent('${item.type}', ${item.id})" title="Goedkeuren">
                                    <i class="fas fa-check"></i>
                    </button>
                                <button class="btn-icon btn-reject" onclick="admin.rejectContent('${item.type}', ${item.id})" title="Afwijzen">
                                    <i class="fas fa-times"></i>
                    </button>
                </div>
            </div>
                    `).join('');
                }
            } else {
                console.log('Failed to load pending content:', response.status);
                container.innerHTML = '<p class="text-muted">Geen content wacht op goedkeuring</p>';
            }
        } catch (error) {
            console.log('Error loading pending content:', error.message);
            container.innerHTML = '<p class="text-muted">Geen content wacht op goedkeuring</p>';
        }
    }

    // Load recent activity
    async loadRecentActivity() {
        const container = document.getElementById('recentActivity');
        if (!container) return;

        try {
            console.log('Loading recent activity...');
            const response = await fetch(`${this.apiBaseUrl}/admin/pending`, {
                headers: { 'Authorization': `Bearer ${this.token}` }
            });

            if (response.ok) {
                const data = await response.json();
                console.log('Recent activity data:', data);
                
                // Show recent registrations (users and organizations)
                const recentActivity = [];
                
                // Add recent users
                if (data.users && data.users.length > 0) {
                    data.users.forEach(user => {
                        recentActivity.push({
                            title: `Nieuwe gebruiker geregistreerd`,
                            meta: `${user.first_name} ${user.last_name} • ${this.formatDate(user.created_at)}`,
                            icon: 'user-plus'
                        });
                    });
                }
                
                // Add recent organizations
                if (data.organizations && data.organizations.length > 0) {
                    data.organizations.forEach(org => {
                        recentActivity.push({
                            title: `Nieuwe organisatie geregistreerd`,
                            meta: `${org.name} • ${this.formatDate(org.created_at)}`,
                            icon: 'building'
                        });
                    });
                }
                
                if (recentActivity.length === 0) {
                    container.innerHTML = '<p class="text-muted">Geen recente activiteit</p>';
                } else {
                    container.innerHTML = recentActivity.map(item => `
            <div class="activity-item">
                <div class="content-icon">
                                <i class="fas fa-${item.icon}"></i>
                </div>
                <div class="content-info">
                                <div class="content-title">${item.title}</div>
                                <div class="content-meta">${item.meta}</div>
                </div>
            </div>
                    `).join('');
                }
            } else {
                console.log('Failed to load recent activity:', response.status);
                container.innerHTML = '<p class="text-muted">Geen recente activiteit</p>';
            }
        } catch (error) {
            console.log('Error loading recent activity:', error.message);
            container.innerHTML = '<p class="text-muted">Geen recente activiteit</p>';
        }
    }

    // ===== NEWS MANAGEMENT =====
    async loadNews() {
        try {
            console.log('🔄 Loading news from:', `${this.apiBaseUrl}/admin/news?minimal=true&limit=50`);
            const response = await fetch(`${this.apiBaseUrl}/admin/news?minimal=true&limit=50`, {
                headers: {
                    'Authorization': `Bearer ${this.token}`
                }
            });

            console.log('📡 News response status:', response.status);
            console.log('📡 News response ok:', response.ok);
            
            if (response.ok) {
                const data = await response.json();
                console.log('✅ News data received:', data);
                console.log('📰 Number of articles:', data.news ? data.news.length : 0);
                this.displayNews(data.news || []);
            } else {
                const errorText = await response.text();
                console.error('❌ Failed to load news:', response.status, errorText);
                this.displayNews([]);
            }
        } catch (error) {
            console.error('💥 Error loading news:', error);
            console.error('Error details:', error.message, error.stack);
            this.displayNews([]);
        }
    }

    displayNews(news) {
        console.log('displayNews called with:', news);
        
        // Wait a bit for the DOM to update after section activation
        setTimeout(() => {
            // Try multiple possible container IDs
            let container = document.getElementById('newsList');
            if (!container) {
                container = document.getElementById('newsContent');
                console.log('newsList not found, trying newsContent:', container);
            }
            if (!container) {
                // Try old table body approach
                container = document.getElementById('newsTableBody');
                console.log('newsContent not found, trying newsTableBody:', container);
            }
            if (!container) {
                // Last resort: create container in news section
                const newsSection = document.getElementById('news');
                if (newsSection) {
                    console.log('Creating new container in news section');
                    container = document.createElement('div');
                    container.id = 'newsList';
                    newsSection.innerHTML = '';
                    newsSection.appendChild(container);
                }
            }
            
            console.log('Container found:', container);
            
            if (!container) {
                console.error('No container found!');
                console.log('Available elements with "news" in ID:', document.querySelectorAll('[id*="news"]'));
                return;
            }
            
            this.renderNewsContent(container, news);
        }, 200);
    }
    
    renderNewsContent(container, news) {
        console.log('🎯 renderNewsContent called');
        console.log('📦 News data:', news);
        console.log('📍 Container:', container);
        
        if (!news || news.length === 0) {
            console.log('❌ No news, showing empty state');
            container.innerHTML = `
                <div class="empty-message">
                    <p class="text-muted">Geen nieuws artikelen gevonden</p>
                    <p><small>Er zijn nog geen nieuwsartikelen aangemaakt.</small></p>
                </div>
            `;
            return;
        }
        
        console.log('✅ Rendering', news.length, 'news articles');

        const newsHTML = `
            <div class="desktop-view data-table-container">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>Titel</th>
                            <th>Categorie</th>
                            <th>Organisatie</th>
                            <th>Status</th>
                            <th title="Aantal keer geopend">Geopend</th>
                            <th title="Unieke ingelogde accounts">Gebruiker</th>
                            <th>Datum</th>
                            <th>Acties</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${news.map(article => {
                            const preview = this.newsContentPreview(article.content);
                            return `
                            <tr>
                                <td>
                                    <div class="news-title">
                                        <strong>${article.title}</strong>
                                        ${preview ? `<br><small class="text-muted">${preview}</small>` : ''}
                                    </div>
                                </td>
                                <td>
                                    <span class="category-badge">${article.custom_category || article.category}</span>
                                </td>
                                <td>
                                    ${article.organization_name ? `
                                        <div class="org-info">
                                            <span>${article.organization_name}</span>
                                        </div>
                                    ` : '<span class="text-muted">Geen organisatie</span>'}
                                </td>
                                <td>
                                    <span class="status-badge ${this.newsPublishStatus(article).className.replace('status-', '')}">
                                        ${this.newsPublishStatus(article).label}
                                    </span>
                                </td>
                                <td>${Number(article.open_count) || 0}</td>
                                <td>${Number(article.user_open_count) || 0}</td>
                                <td>
                                    <small>${this.formatNewsArticleDate(article)}</small>
                                </td>
                                <td>
                                    <div class="action-buttons">
                                        <button class="btn btn-icon btn-view" data-action="view" data-id="${article.id}" title="Bekijken">
                                            <i class="fas fa-eye"></i>
                                        </button>
                                        <button class="btn btn-icon btn-edit" data-action="edit" data-id="${article.id}" title="Bewerken">
                                            <i class="fas fa-edit"></i>
                                        </button>
                                        <button class="btn btn-icon btn-delete" data-action="delete" data-id="${article.id}" data-title="${article.title.replace(/"/g, '&quot;')}" title="Verwijderen">
                                            <i class="fas fa-trash"></i>
                                        </button>
                                    </div>
                                </td>
                            </tr>
                        `;
                        }).join('')}
                    </tbody>
                </table>
            </div>
            <div class="mobile-cards-container mobile-view">
                ${news.map(article => {
                    const dateStr = this.formatNewsArticleDate(article);
                    const category = article.custom_category || article.category || '–';
                    const org = article.organization_name || 'Geen organisatie';
                    return `<div class="list-card">
                        <div class="list-card-title">${this.escHtml(article.title || '')}</div>
                        <div class="list-card-meta">
                            <span>${dateStr}</span>
                            <span class="list-card-meta-sep" aria-hidden="true">·</span>
                            <span>${this.escHtml(category)}</span>
                            <span class="list-card-meta-sep" aria-hidden="true">·</span>
                            <span>${this.escHtml(org)}</span>
                            <span class="list-card-meta-sep" aria-hidden="true">·</span>
                            <span class="list-card-status ${this.newsPublishStatus(article).className}">${this.newsPublishStatus(article).label}</span>
                            <span class="list-card-meta-sep" aria-hidden="true">·</span>
                            <span title="Aantal keer geopend">Geopend ${Number(article.open_count) || 0}</span>
                            <span class="list-card-meta-sep" aria-hidden="true">·</span>
                            <span title="Unieke ingelogde accounts">Gebruiker ${Number(article.user_open_count) || 0}</span>
                        </div>
                        <div class="list-card-actions action-buttons">
                            <button class="btn btn-icon btn-view" data-action="view" data-id="${article.id}" title="Bekijken"><i class="fas fa-eye"></i></button>
                            <button class="btn btn-icon btn-edit" data-action="edit" data-id="${article.id}" title="Bewerken"><i class="fas fa-edit"></i></button>
                            <button class="btn btn-icon btn-delete" data-action="delete" data-id="${article.id}" data-title="${article.title.replace(/"/g, '&quot;')}" title="Verwijderen"><i class="fas fa-trash"></i></button>
                        </div>
                    </div>`;
                }).join('')}
            </div>
        `;

        container.innerHTML = newsHTML;
        
        // Add event listeners to action buttons
        console.log('📌 Attaching event listeners to news action buttons');
        
        const self = this; // Bewaar this context
        
        container.querySelectorAll('.btn-view').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                const id = parseInt(btn.getAttribute('data-id'));
                console.log('👁️ View button clicked for news:', id);
                self.viewNews(id);
            });
        });
        
        container.querySelectorAll('.btn-edit').forEach(btn => {
            btn.addEventListener('click', async (e) => {
                e.preventDefault();
                const id = parseInt(btn.getAttribute('data-id'));
                console.log('✏️ Edit button clicked for news:', id);
                console.log('🔍 Checking editNews function:', typeof self.editNews);
                console.log('🔍 Self object:', self);
                try {
                    console.log('🚀 About to call editNews...');
                    await self.editNews(id);
                    console.log('✅ editNews completed');
                } catch (err) {
                    console.error('💥 Error calling editNews:', err);
                    console.error('💥 Error stack:', err.stack);
                    alert('Error: ' + err.message);
                }
            });
        });
        
        container.querySelectorAll('.btn-delete').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                const id = parseInt(btn.getAttribute('data-id'));
                const title = btn.getAttribute('data-title');
                console.log('🗑️ Delete button clicked for news:', id, title);
                self.deleteNews(id, title);
            });
        });
    }

    /**
     * Zet een datum-string (MySQL "YYYY-MM-DD HH:MM:SS" of ISO met Z) om naar
     * een waarde voor <input type="datetime-local"> ZONDER UTC-conversie.
     * Alle event-tijden worden als naïeve lokale tijd behandeld; de opgeslagen
     * waarde moet 1-op-1 terugkomen in het veld om tijdverschuiving te voorkomen.
     */
    _toDatetimeInputValue(value) {
        if (!value) return '';
        // Normaliseer spatie → T, strip Z of +HH:MM timezone suffix
        return String(value).replace(' ', 'T').replace(/Z$/, '').replace(/\+\d{2}:\d{2}$/, '').slice(0, 16);
    }

    /** Lokale kalenderdatum voor <input type="date"> (niet UTC via toISOString). */
    _newsLocalDateForInput(value) {
        if (value == null || value === '') return '';
        const d = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(d.getTime())) return '';
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    }

    /** Lokale tijd voor <input type="time">. */
    _newsLocalTimeForInput(value) {
        if (value == null || value === '') return '12:00';
        const d = value instanceof Date ? value : new Date(value);
        if (Number.isNaN(d.getTime())) return '12:00';
        return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }

    /** Datum voor weergave in lijsten/modals: publicatiedatum (API: COALESCE), anders aanmaakmoment. */
    formatNewsArticleDate(article) {
        const when = article?.published_at || article?.created_at;
        if (!when) return '–';
        return new Date(when).toLocaleDateString('nl-NL');
    }

    /** Eerste woorden uit artikel-inhoud (voor lijstweergave; geen aparte samenvatting meer). */
    newsContentPreview(content, maxLen = 100) {
        if (!content) return '';
        const text = String(content)
            .replace(/<[^>]*>/g, ' ')
            .replace(/&nbsp;/gi, ' ')
            .replace(/\s+/g, ' ')
            .trim();
        if (!text) return '';
        return text.length > maxLen ? `${text.slice(0, maxLen)}...` : text;
    }

    /** Organisaties voor dropdowns alfabetisch op naam (nl). */
    _sortOrganizationsByName(organizations) {
        if (!Array.isArray(organizations)) return [];
        return [...organizations].sort((a, b) =>
            String(a?.name || '').localeCompare(String(b?.name || ''), 'nl', { sensitivity: 'base' })
        );
    }

    /** Admin-orglijst: API default is limit=20 — te weinig voor alle dropdowns. */
    _adminOrganizationsUrl(extraParams = {}) {
        const q = new URLSearchParams({ limit: '200', ...extraParams });
        return `${this.apiBaseUrl}/admin/organizations?${q.toString()}`;
    }

    _adminOrganizationsLiteUrl() {
        const q = new URLSearchParams({ limit: '200', lite: '1' });
        return `${this.apiBaseUrl}/admin/organizations?${q.toString()}`;
    }

    async _fetchAdminOrganizationsList(extraParams = {}) {
        if (!this.token) return [];
        try {
            const response = await fetch(this._adminOrganizationsUrl(extraParams), {
                headers: { Authorization: `Bearer ${this.token}` },
            });
            if (!response.ok) return [];
            const data = await response.json();
            return this._sortOrganizationsByName(data.organizations || []);
        } catch (e) {
            console.warn('_fetchAdminOrganizationsList:', e);
            return [];
        }
    }

    // Nieuwe uniforme functie voor nieuws modal (net als events)
    async openNewsModal(newsId = null, mode = 'create') {
        try {
            console.log('🎬 openNewsModal called');
            console.log('📝 Mode:', mode);
            console.log('🆔 News ID:', newsId);

            document.querySelectorAll('.modal-overlay').forEach((el) => {
                if (el.querySelector('#newsForm')) el.remove();
            });

            let organizations = Array.isArray(this.organizationsList) ? this.organizationsList : [];
            if (!organizations.length) {
                organizations = await this._fetchAdminOrganizationsList({ lite: '1' });
                if (organizations.length) this.organizationsList = organizations;
            }

            // Als edit mode, haal nieuws artikel op (vóór category-selectie)
            let article = null;
            if (mode === 'edit' && newsId) {
                console.log('📡 Fetching article:', `${this.apiBaseUrl}/admin/news/${newsId}`);
                const res = await fetch(`${this.apiBaseUrl}/admin/news/${newsId}`, {
                    headers: { 'Authorization': `Bearer ${this.token}` }
                });
                console.log('📡 Article fetch status:', res.status);
                if (res.ok) {
                    const response = await res.json();
                    article = response.article; // API returns { article: {...} }
                    console.log('✅ Article loaded:', article);
                } else {
                    console.error('❌ Failed to load article:', res.status);
                    const errorText = await res.text();
                    console.error('Error response:', errorText);
                }
            }

            const categories = [
                { id: 'dorpsnieuws', label: 'Dorpsnieuws' },
                { id: 'sport', label: 'Sport' },
                { id: 'cultuur', label: 'Cultuur' },
                { id: 'onderwijs', label: 'Onderwijs' },
                { id: 'zorg', label: 'Zorg' },
                { id: 'overig', label: 'Overig' },
            ];
            const selectedCategory = article?.category || 'dorpsnieuws';

            let eventsForLink = [];
            try {
                const evRes = await fetch(`${this.apiBaseUrl}/admin/events?limit=500`, {
                    headers: { Authorization: `Bearer ${this.token}` },
                });
                if (evRes.ok) {
                    const evData = await evRes.json();
                    eventsForLink = (evData.events || []).map((ev) => {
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
            } catch (e) {
                console.warn('Events laden voor nieuws-koppeling mislukt:', e);
            }

            console.log('🔍 Article object:', article);
            console.log('🔍 Article structure:', JSON.stringify(article, null, 2).substring(0, 500));
            
            const isEdit = mode === 'edit' && article;
            const title = isEdit ? 'Nieuws Bewerken' : 'Nieuw Nieuws Artikel';
            const buttonText = isEdit ? 'Bijwerken' : 'Opslaan';
            const escAttr = (s) =>
                String(s ?? '')
                    .replace(/&/g, '&amp;')
                    .replace(/"/g, '&quot;')
                    .replace(/</g, '&lt;');
            const escTextarea = (s) =>
                String(s ?? '')
                    .replace(/&/g, '&amp;')
                    .replace(/</g, '&lt;');
            
            // Publicatiedatum/tijd: API levert published_at als COALESCE(published_at, created_at) — die eerst gebruiken.
            // Geen toISOString() voor de datum (UTC verschuift de kalenderdag); lokale velden via helpers.
            const articleMoment = isEdit ? (article.published_at || article.created_at) : null;
            const pubDate = articleMoment
                ? this._newsLocalDateForInput(articleMoment)
                : this._newsLocalDateForInput(new Date());
            const pubTime = articleMoment
                ? this._newsLocalTimeForInput(articleMoment)
                : '12:00';

            console.log('📋 Creating modal overlay...');
            const overlay = document.createElement('div');
            overlay.className = 'modal-overlay';
            console.log('📝 Building modal HTML...');
            overlay.innerHTML = `
                <div class="modal-content large">
                    <div class="modal-header">
                        <h3>${title}</h3>
                        <button class="modal-close" onclick="this.closest('.modal-overlay').remove()">
                            <i class="fas fa-times"></i>
                        </button>
                    </div>
                    <div class="modal-body">
                        <form id="newsForm" class="event-form">
                            <div class="form-block">
                                <div class="form-block__head">
                                    <h4 class="form-block__title"><i class="fas fa-newspaper" aria-hidden="true"></i> Basis</h4>
                                    <p class="form-block__intro">Titel, onderwerp en organisatie van het bericht.</p>
                                </div>
                                <div class="form-group">
                                    <label for="newsTitle">Titel *</label>
                                    <input type="text" id="newsTitle" name="title"
                                        value="${escAttr(article?.title || '')}"
                                        placeholder="Titel van het artikel" required>
                                </div>
                                <div class="form-row">
                                    <div class="form-group">
                                        <label for="newsCategory">Onderwerp / categorie</label>
                                        <select id="newsCategory" name="category" onchange="admin.syncNewsCustomCategoryField()">
                                            ${categories.map(cat => `
                                                <option value="${cat.id}" ${selectedCategory === cat.id ? 'selected' : ''}>
                                                    ${cat.label}
                                                </option>
                                            `).join('')}
                                        </select>
                                    </div>
                                    <div class="form-group" id="newsCustomCategoryGroup" style="display: ${selectedCategory === 'overig' ? 'block' : 'none'}">
                                        <label for="newsCustomCategory">Eigen onderwerp</label>
                                        <input type="text" id="newsCustomCategory" name="custom_category" maxlength="100"
                                            value="${article?.custom_category || ''}"
                                            placeholder="bijv. Jaarverslag, Weersverwachting">
                                        <small class="form-hint">Wordt boven het artikel in de app getoond (alleen bij Overig)</small>
                                    </div>
                                    <div class="form-group">
                                        <label for="newsOrganization">Organisatie</label>
                                        <select id="newsOrganization" name="organization_id">
                                            <option value="">Geen organisatie</option>
                                            ${organizations.map(org => `
                                                <option value="${org.id}" ${article?.organization_id == org.id ? 'selected' : ''}>
                                                    ${escAttr(org.name)}
                                                </option>
                                            `).join('')}
                                        </select>
                                    </div>
                                </div>
                            </div>

                            <div class="form-block">
                                <div class="form-block__head">
                                    <h4 class="form-block__title"><i class="fas fa-align-left" aria-hidden="true"></i> Inhoud</h4>
                                    <p class="form-block__intro">De tekst van het artikel zoals die in de app verschijnt.</p>
                                </div>
                                <div class="form-group">
                                    <label for="newsArticleContent">Inhoud *</label>
                                    <div class="editor-toolbar">
                                        <button type="button" class="editor-btn" onclick="adminFormatText('newsArticleContent','bold')" title="Vet (Ctrl+B)"><b>B</b></button>
                                        <button type="button" class="editor-btn" onclick="adminFormatText('newsArticleContent','italic')" title="Cursief (Ctrl+I)"><i>I</i></button>
                                        <button type="button" class="editor-btn" onclick="adminFormatText('newsArticleContent','link')" title="Link invoegen">&#128279;</button>
                                        <button type="button" class="editor-btn" id="newsInlineImageBtn" title="Foto in tekst"><i class="fas fa-image"></i></button>
                                        <input type="file" id="newsInlineImageFile" accept="image/*" style="display:none">
                                    </div>
                                    <textarea id="newsArticleContent" name="content" rows="10"
                                        placeholder="De volledige inhoud van het artikel..." required>${escTextarea(article?.content || '')}</textarea>
                                    <small class="form-hint">Selecteer tekst en klik een knop om op te maken. Foto-icoon plaatst een afbeelding in de tekst (zichtbaar in de app).</small>
                                    ${NEWS_GALLERY_UI_ENABLED ? `
                                    <div class="form-group" style="margin-top:1rem;">
                                        <label>Fotogalerij (onder de tekst)</label>
                                        <input type="file" id="newsGalleryFiles" accept="image/*" multiple class="file-input">
                                        <small class="form-hint">Max. 8 foto’s. Worden onder het artikel in de app getoond als galerie (los van de hero-afbeelding).</small>
                                        <div id="newsGalleryPreview" class="news-gallery-preview" data-gallery='${escAttr(JSON.stringify(Array.isArray(article?.gallery) ? article.gallery : []))}'></div>
                                    </div>` : ''}
                                </div>
                            </div>

                            <div class="form-block">
                                <div class="form-block__head">
                                    <h4 class="form-block__title"><i class="fas fa-image" aria-hidden="true"></i> Media</h4>
                                    <p class="form-block__intro">Afbeelding, optionele video en PDF-bijlage.</p>
                                </div>
                                <div class="form-group">
                                    <label for="newsImage">Afbeelding</label>
                                    <input type="file" id="newsImage" accept="image/*" class="file-input"
                                        onchange="admin.previewNewsImage(this)">
                                    <small class="form-hint">JPG, PNG of WebP — wordt als WebP opgeslagen (JPEG als fallback). Leeg laten behoudt de huidige afbeelding.</small>
                                    <div id="newsImagePreview" class="image-preview" style="display: none;">
                                        <img id="newsImagePreviewImg" src="" alt="Preview">
                                        <button type="button" class="btn-remove-image"
                                            onclick="admin.removeNewsImagePreview()">
                                            <i class="fas fa-times"></i>
                                        </button>
                                    </div>
                                    ${article?.image_url ? `
                                        <div class="current-image">
                                            <small>Huidige afbeelding:</small>
                                            <img src="${article.image_url}" alt="Current" style="max-width: 200px; margin-top: 8px;">
                                        </div>
                                    ` : ''}
                                </div>
                                <div class="form-group">
                                    <label for="newsYoutubeUrl">Video (optioneel)</label>
                                    <input type="url" id="newsYoutubeUrl" name="youtube_url"
                                        value="${article?.youtube_url || ''}"
                                        placeholder="YouTube, Shorts of Instagram-reel/post">
                                    <small class="form-hint">Plak een YouTube-, Shorts- of Instagram-link. Die video wordt als Hero getoond in de app (vervangt de afbeelding hierboven).</small>
                                </div>
                                <div class="form-group">
                                    <label for="newsPdfFile">PDF-bijlage (optioneel)</label>
                                    <input type="file" id="newsPdfFile" accept="application/pdf,.pdf" class="file-input">
                                    <small class="form-hint">Wordt in de app als downloadlink onder het artikel getoond (max 15 MB).</small>
                                    ${this.pdfAttachmentControlsHtml(article?.pdf_url, 'newsPdfRemove')}
                                </div>
                            </div>

                            <div class="form-block">
                                <div class="form-block__head">
                                    <h4 class="form-block__title"><i class="fas fa-calendar-alt" aria-hidden="true"></i> Agenda</h4>
                                    <p class="form-block__intro">Optioneel. Toont onder het artikel in de app een aanklikbaar agenda-blok (datum, foto, titel).</p>
                                </div>
                                <div class="form-group">
                                    <label for="newsLinkedEvent">Gekoppeld agendapunt</label>
                                    <select id="newsLinkedEvent" name="linked_event_id">
                                        <option value="">Geen</option>
                                        ${eventsForLink.map((ev) => `
                                            <option value="${ev.id}" ${String(article?.linked_event_id || '') === String(ev.id) ? 'selected' : ''}>
                                                ${escAttr(ev._label || ev.title || ('#' + ev.id))}
                                            </option>
                                        `).join('')}
                                    </select>
                                    <small class="form-hint">Kies een agendapunt. Onder het nieuwsbericht verschijnt een agenda-kaart (datum, foto, titel).</small>
                                </div>
                            </div>

                            <div class="form-block">
                                <div class="form-block__head">
                                    <h4 class="form-block__title"><i class="fas fa-link" aria-hidden="true"></i> Bronvermelding</h4>
                                    <p class="form-block__intro">Optioneel. Wordt onder het artikel in de app getoond als &quot;Bron: …&quot;.</p>
                                </div>
                                <div class="form-group">
                                    <div class="form-subfields">
                                        <div class="form-subfield">
                                            <label for="newsSourceName">Naam bron</label>
                                            <input type="text" id="newsSourceName" value="${article?.source_name || ''}" placeholder="bijv. NOS, Omrop Fryslân…">
                                        </div>
                                        <div class="form-subfield" style="flex:2;">
                                            <label for="newsSourceUrl">URL (link naar bron)</label>
                                            <input type="url" id="newsSourceUrl" value="${article?.source_url || ''}" placeholder="https://…">
                                        </div>
                                    </div>
                                </div>
                            </div>

                            <div class="form-block">
                                <div class="form-block__head">
                                    <h4 class="form-block__title"><i class="fas fa-clock" aria-hidden="true"></i> Publicatie</h4>
                                    <p class="form-block__intro">Wanneer het bericht live gaat, reacties en delen.</p>
                                </div>
                                <div class="form-row">
                                    <div class="form-group">
                                        <label for="newsPubDate">Publicatiedatum *</label>
                                        <input type="date" id="newsPubDate" name="published_date"
                                            value="${pubDate}" required>
                                        <small class="form-hint">Toekomstige datum + publiceren = gepland tot die dag/tijd</small>
                                    </div>
                                    <div class="form-group">
                                        <label for="newsPubTime">Publicatietijd</label>
                                        <input type="time" id="newsPubTime" name="published_time"
                                            value="${pubTime}">
                                        <small class="form-hint">Leeg = 00:00 die dag</small>
                                    </div>
                                </div>
                                ${this.checkboxFieldHtml('newsReactionsOpen', 'Reageren open', {
                                    checked: !!article?.reactions_open,
                                    hint: 'Inwoners met een account kunnen in de app reageren. De reactie gaat naar de gekozen organisatie, niet naar dit paneel.',
                                })}
                                ${this.checkboxFieldHtml('newsPublished', 'Publiceren / inplannen (toon in app)', {
                                    checked: article?.is_published !== false,
                                    hint: 'Aan + toekomstige publicatiedatum = automatisch live vanaf dat moment. Uit = concept.',
                                })}
                                ${this.checkboxFieldHtml('newsShowOnWebsite', 'Tonen op holwert.frl', {
                                    checked: article?.show_on_website !== false && article?.show_on_website !== 0,
                                    hint: 'Uit = het bericht blijft in de app, maar de website slaat het over.',
                                })}
                                ${this.checkboxFieldHtml('newsShareFacebook', 'Na opslaan delen op Facebook', {
                                    hint: 'Linkpreview opent automatisch. Titel en begin van de inhoud staan op je klembord om te plakken.',
                                })}
                            </div>
                        </form>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" onclick="this.closest('.modal-overlay').remove()">
                            Annuleren
                        </button>
                        <button type="button" class="btn btn-primary" onclick="admin.saveNews(${newsId ? `'${newsId}'` : 'null'}, this)">
                            ${buttonText}
                        </button>
                    </div>
                </div>
            `;
            
            console.log('➕ Appending modal to body...');
            document.body.appendChild(overlay);
            console.log('✅ Modal appended successfully!');
            console.log('👁️ Modal overlay display:', window.getComputedStyle(overlay).display);
            console.log('👁️ Modal overlay visibility:', window.getComputedStyle(overlay).visibility);
            console.log('👁️ Modal overlay opacity:', window.getComputedStyle(overlay).opacity);
            console.log('👁️ Modal overlay z-index:', window.getComputedStyle(overlay).zIndex);
            
            // Force display
            overlay.style.display = 'flex';
            overlay.style.visibility = 'visible';
            overlay.style.opacity = '1';
            console.log('🔧 Forced modal display to flex');
            this.wirePdfRemoveControl(overlay);
            this.syncNewsCustomCategoryField();
            if (NEWS_GALLERY_UI_ENABLED) this.initNewsGalleryEditor(overlay);
            this.wireNewsInlineImage(overlay);
            const pubCheckbox = overlay.querySelector('#newsPublished');
            if (pubCheckbox) {
                pubCheckbox.addEventListener('change', () => syncNewsFacebookShareField(overlay));
                syncNewsFacebookShareField(overlay);
            }
        } catch (e) {
            console.error('openNewsModal error:', e);
            console.error('💥 Stack:', e.stack);
            this.showNotification('Fout bij openen nieuws-modal', 'error');
        }
    }

    async showCreateNewsModal() {
        // Roep nieuwe uniforme functie aan
        await this.openNewsModal(null, 'create');
    }

    async editNews(newsId) {
        console.log('✏️ editNews called with ID:', newsId);
        try {
            // Roep nieuwe uniforme functie aan
            await this.openNewsModal(newsId, 'edit');
        } catch (error) {
            console.error('💥 Error in editNews:', error);
            console.error('Stack:', error.stack);
            this.showNotification('Fout bij bewerken nieuws', 'error');
        }
    }

    // Helper functiesvoor image preview
    previewNewsImage(input) {
        if (input.files && input.files[0]) {
            const reader = new FileReader();
            reader.onload = (e) => {
                const preview = document.getElementById('newsImagePreview');
                const img = document.getElementById('newsImagePreviewImg');
                img.src = e.target.result;
                preview.style.display = 'block';
            };
            reader.readAsDataURL(input.files[0]);
        }
    }

    syncNewsCustomCategoryField() {
        const select = document.getElementById('newsCategory');
        const group = document.getElementById('newsCustomCategoryGroup');
        if (!select || !group) return;
        group.style.display = select.value === 'overig' ? 'block' : 'none';
    }

    removeNewsImagePreview() {
        document.getElementById('newsImage').value = '';
        document.getElementById('newsImagePreview').style.display = 'none';
    }

    canvasSupportsWebp() {
        try {
            const c = document.createElement('canvas');
            c.width = 1;
            c.height = 1;
            return c.toDataURL('image/webp').indexOf('data:image/webp') === 0;
        } catch (e) {
            return false;
        }
    }

    mimeFromDataUrl(dataUrl) {
        const m = String(dataUrl || '').match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/i);
        return m ? m[1].toLowerCase() : 'image/jpeg';
    }

    extFromImageMime(mime) {
        if (mime === 'image/webp') return 'webp';
        if (mime === 'image/png') return 'png';
        if (mime === 'image/gif') return 'gif';
        return 'jpg';
    }

    /** Foto voor nieuws/agenda: WebP als de browser het kan, anders JPEG. Max ~1600px langste zijde. */
    compressPhotoImage(file, { maxSize = 1600, quality = 0.72 } = {}) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                const img = new Image();
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    let width = img.width;
                    let height = img.height;
                    if (width > height && width > maxSize) {
                        height = (height / width) * maxSize;
                        width = maxSize;
                    } else if (height > maxSize) {
                        width = (width / height) * maxSize;
                        height = maxSize;
                    }
                    canvas.width = width;
                    canvas.height = height;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, width, height);

                    let mime = this.canvasSupportsWebp() ? 'image/webp' : 'image/jpeg';
                    let q = quality;
                    let compressed = canvas.toDataURL(mime, q);
                    if (this.mimeFromDataUrl(compressed) !== mime) {
                        mime = 'image/jpeg';
                        compressed = canvas.toDataURL(mime, q);
                    }
                    const maxBytes = 3 * 1024 * 1024;
                    while (compressed.length > maxBytes && q > 0.3) {
                        q -= 0.1;
                        compressed = canvas.toDataURL(mime, q);
                    }
                    const actualMime = this.mimeFromDataUrl(compressed);
                    resolve({
                        dataUrl: compressed,
                        mime: actualMime,
                        ext: this.extFromImageMime(actualMime),
                    });
                };
                img.onerror = reject;
                img.src = e.target.result;
            };
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
    }

    async uploadAdminNewsImageFile(file, prefix = 'news-content') {
        const organizationId = document.getElementById('newsOrganization')?.value || null;
        const compressed = await this.compressPhotoImage(file, { maxSize: 1600, quality: 0.72 });
        const uploadRes = await fetch(`${this.apiBaseUrl}/upload/image`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${this.token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                imageData: compressed.dataUrl,
                filename: `${prefix}-${Date.now()}.${compressed.ext}`,
                organizationId: organizationId || undefined,
            }),
        });
        const uploadJson = await uploadRes.json().catch(() => ({}));
        if (!uploadRes.ok) {
            throw new Error(uploadJson.error || uploadJson.message || 'Upload mislukt');
        }
        const url = uploadJson.imageUrl || uploadJson.url;
        if (!url) throw new Error('Geen image-URL ontvangen');
        return url;
    }

    wireNewsInlineImage(overlay) {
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
                const url = await this.uploadAdminNewsImageFile(file, 'news-inline');
                const esc = String(url).replace(/"/g, '&quot;');
                insertHtmlAtCursor('newsArticleContent', `<img src="${esc}" alt="">`);
                this.showNotification('Foto in tekst geplaatst', 'success');
            } catch (err) {
                this.showNotification(err.message || 'Foto uploaden mislukt', 'error');
            } finally {
                btn.disabled = false;
            }
        });
    }

    getNewsGalleryFromDom(el) {
        if (!el) return [];
        try {
            const raw = el.getAttribute('data-gallery') || '[]';
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed) ? parsed.filter((x) => x && x.url) : [];
        } catch {
            return [];
        }
    }

    setNewsGalleryDom(el, items) {
        if (!el) return;
        const list = Array.isArray(items) ? items.slice(0, 8) : [];
        el.setAttribute('data-gallery', JSON.stringify(list));
        this.renderNewsGalleryPreview(el);
    }

    renderNewsGalleryPreview(el) {
        if (!el) return;
        const items = this.getNewsGalleryFromDom(el);
        if (!items.length) {
            el.innerHTML = '<p class="form-hint" style="margin:0.5rem 0 0;">Nog geen galeriefoto’s.</p>';
            return;
        }
        el.innerHTML = items.map((item, idx) => `
            <div class="news-gallery-thumb" data-idx="${idx}">
                <img src="${String(item.url).replace(/"/g, '&quot;')}" alt="">
                <div class="news-gallery-thumb-actions">
                    <button type="button" class="btn btn-secondary btn-sm" data-gal-up title="Omhoog" ${idx === 0 ? 'disabled' : ''}>↑</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-gal-down title="Omlaag" ${idx === items.length - 1 ? 'disabled' : ''}>↓</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-gal-remove title="Verwijderen">×</button>
                </div>
            </div>
        `).join('');
        el.querySelectorAll('.news-gallery-thumb').forEach((thumb) => {
            const idx = parseInt(thumb.getAttribute('data-idx'), 10);
            thumb.querySelector('[data-gal-remove]')?.addEventListener('click', () => {
                const next = this.getNewsGalleryFromDom(el).filter((_, i) => i !== idx);
                this.setNewsGalleryDom(el, next);
            });
            thumb.querySelector('[data-gal-up]')?.addEventListener('click', () => {
                const list = this.getNewsGalleryFromDom(el);
                if (idx <= 0) return;
                [list[idx - 1], list[idx]] = [list[idx], list[idx - 1]];
                this.setNewsGalleryDom(el, list);
            });
            thumb.querySelector('[data-gal-down]')?.addEventListener('click', () => {
                const list = this.getNewsGalleryFromDom(el);
                if (idx >= list.length - 1) return;
                [list[idx], list[idx + 1]] = [list[idx + 1], list[idx]];
                this.setNewsGalleryDom(el, list);
            });
        });
    }

    initNewsGalleryEditor(overlay) {
        const preview = overlay?.querySelector('#newsGalleryPreview');
        const fileInput = overlay?.querySelector('#newsGalleryFiles');
        if (!preview) return;
        this.renderNewsGalleryPreview(preview);
        if (!fileInput) return;
        fileInput.addEventListener('change', async () => {
            const files = Array.from(fileInput.files || []);
            fileInput.value = '';
            if (!files.length) return;
            const current = this.getNewsGalleryFromDom(preview);
            const room = Math.max(0, 8 - current.length);
            if (!room) {
                this.showNotification('Maximaal 8 galeriefoto’s', 'error');
                return;
            }
            const toUpload = files.slice(0, room);
            for (const file of toUpload) {
                try {
                    const url = await this.uploadAdminNewsImageFile(file, 'news-gallery');
                    current.push({ url, alt: '' });
                    this.setNewsGalleryDom(preview, current);
                } catch (err) {
                    this.showNotification(err.message || 'Galerie-upload mislukt', 'error');
                    break;
                }
            }
        });
    }

    async compressNewsImage(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                const img = new Image();
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    let width = img.width;
                    let height = img.height;
                    
                    // Zelfde limiet als compressPhotoImage / server (max ~1600px, q≈0.72)
                    const maxSize = 1600;
                    if (width > height && width > maxSize) {
                        height = (height / width) * maxSize;
                        width = maxSize;
                    } else if (height > maxSize) {
                        width = (width / height) * maxSize;
                        height = maxSize;
                    }
                    
                    canvas.width = width;
                    canvas.height = height;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, width, height);
                    
                    let quality = 0.72;
                    let compressed = canvas.toDataURL('image/jpeg', quality);
                    
                    // Als nog te groot, comprimeer verder
                    const maxBytes = 3 * 1024 * 1024; // 3MB target
                    while (compressed.length > maxBytes && quality > 0.3) {
                        quality -= 0.1;
                        compressed = canvas.toDataURL('image/jpeg', quality);
                    }
                    
                    console.log('Compressed image:', {
                        originalSize: file.size,
                        compressedLength: compressed.length,
                        quality: quality.toFixed(1),
                        dimensions: `${Math.round(width)}x${Math.round(height)}`
                    });
                    
                    resolve(compressed);
                };
                img.onerror = reject;
                img.src = e.target.result;
            };
            reader.onerror = reject;
            reader.readAsDataURL(file);
        });
    }

    async saveNews(newsId, triggerEl) {
        try {
            // Parse newsId correct (kan 'null' string zijn)
            const actualNewsId = newsId && newsId !== 'null' && newsId !== null ? parseInt(newsId) : null;
            const overlay =
                (triggerEl && triggerEl.closest && triggerEl.closest('.modal-overlay')) ||
                document.querySelector('#newsForm')?.closest('.modal-overlay') ||
                document;
            const field = (id) => overlay.querySelector(`#${id}`);
            
            const title = (field('newsTitle')?.value || '').trim();
            const content = (field('newsArticleContent')?.value || '').trim();
            const category = field('newsCategory')?.value || 'dorpsnieuws';
            const custom_category = category === 'overig'
                ? ((field('newsCustomCategory')?.value || '').trim() || null)
                : null;
            const organization_id_val = field('newsOrganization')?.value;
            const organization_id = (organization_id_val && organization_id_val !== '' && organization_id_val !== '0') 
                ? parseInt(organization_id_val) 
                : null;

            const pubDateVal = (field('newsPubDate')?.value || '').trim();
            const pubTimeRaw = (field('newsPubTime')?.value || '').trim() || '12:00';
            const timeParts = pubTimeRaw.split(':');
            const hh = String(Math.min(23, Math.max(0, parseInt(timeParts[0], 10) || 0))).padStart(2, '0');
            const mm = String(Math.min(59, Math.max(0, parseInt(timeParts[1], 10) || 0))).padStart(2, '0');
            const published_at = pubDateVal ? `${pubDateVal} ${hh}:${mm}:00` : undefined;
            
            // Handle image upload
            const uploadedFile = field('newsImage')?.files[0];
            let imageUrl = null;
            
            if (uploadedFile) {
                try {
                    const compressed = await this.compressPhotoImage(uploadedFile, { maxSize: 1600, quality: 0.72 });
                    console.log('News image compressed (temp base64), length:', compressed.dataUrl.length, compressed.mime);
                    
                    if (compressed.dataUrl.length > 4 * 1024 * 1024) {
                        this.showNotification('Afbeelding is te groot. Kies een kleinere afbeelding.', 'error');
                        return;
                    }

                    // Upload to backend (folder uploads/YYYY/MM/<orgNum>/)
                    const uploadRes = await fetch(`${this.apiBaseUrl}/upload/image`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${this.token}`
                        },
                        body: JSON.stringify({
                            imageData: compressed.dataUrl,
                            filename: `news-image-${Date.now()}.${compressed.ext}`,
                            organizationId: organization_id != null ? organization_id : undefined
                        })
                    });
                    if (!uploadRes.ok) {
                        let msg = `HTTP ${uploadRes.status}`;
                        try { const j = await uploadRes.json(); msg = j.message || j.error || msg; } catch {}
                        throw new Error(msg);
                    }
                    const uploadJson = await uploadRes.json();
                    imageUrl = uploadJson.imageUrl || null;
                } catch (error) {
                    console.error('Error processing image:', error);
                    this.showNotification('Fout bij verwerken van afbeelding', 'error');
                    return;
                }
            } else if (actualNewsId) {
                // Bij bewerken zonder nieuwe afbeelding, behoud bestaande
                imageUrl = undefined; // Stuur undefined zodat backend bestaande waarde behoudt
            }

            // Validatie met debug logging
            console.log('=== NEWS VALIDATION ===');
            console.log('Title:', title, '(length:', title.length, ')');
            console.log('Content:', content, '(length:', content.length, ')');
            console.log('Title empty?', !title);
            console.log('Content empty?', !content);
            
            if (!title || !content) {
                const missingFields = [];
                if (!title) missingFields.push('Titel');
                if (!content) missingFields.push('Inhoud');
                this.showNotification(`Vul de volgende verplichte velden in: ${missingFields.join(', ')}`, 'error');
                return;
            }

            const body = {
                title,
                content,
                category,
                custom_category,
                organization_id,
                is_published: field('newsPublished')?.checked === true,
                show_on_website: field('newsShowOnWebsite')?.checked !== false,
                reactions_open: field('newsReactionsOpen')?.checked === true
            };
            if (published_at !== undefined) {
                body.published_at = published_at;
            }
            
            // Voeg image_url alleen toe als het gedefinieerd is
            if (imageUrl !== undefined) {
                body.image_url = imageUrl;
            }

            // YouTube-link meesturen (altijd, ook als leeg om te wissen)
            body.youtube_url = (field('newsYoutubeUrl')?.value || '').trim() || null;
            // Gekoppeld agendapunt (leeg = ontkoppelen)
            const linkedEv = (field('newsLinkedEvent')?.value || '').trim();
            body.linked_event_id = linkedEv ? parseInt(linkedEv, 10) : null;
            if (NEWS_GALLERY_UI_ENABLED) {
                body.gallery = this.getNewsGalleryFromDom(document.getElementById('newsGalleryPreview'));
            }
            // Bronvermelding
            body.source_name = (field('newsSourceName')?.value || '').trim() || null;
            body.source_url  = (field('newsSourceUrl')?.value  || '').trim() || null;

            const pdfFile = field('newsPdfFile')?.files?.[0];
            const removePdf = field('newsPdfRemove')?.value === '1';
            if (pdfFile) {
                try {
                    body.pdf_url = await this.uploadPdfFile(pdfFile, organization_id);
                } catch (error) {
                    console.error('PDF upload error:', error);
                    this.showNotification(error.message || 'PDF upload mislukt', 'error');
                    return;
                }
            } else if (removePdf) {
                body.pdf_url = null;
            } else if (actualNewsId) {
                body.pdf_url = undefined;
            }

            const url = actualNewsId ? `${this.apiBaseUrl}/admin/news/${actualNewsId}` : `${this.apiBaseUrl}/news`;
            const method = actualNewsId ? 'PUT' : 'POST';

            console.log('🚀 Sending request:', { url, method, body });
            console.log('🔍 Body keys:', Object.keys(body));
            console.log('❌ published_at in body?', 'published_at' in body);

            const res = await fetch(url, {
                method,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.token}`
                },
                body: JSON.stringify(body)
            });

            if (!res.ok) {
                let msg = `HTTP ${res.status}`;
                try { 
                    const j = await res.json(); 
                    msg = j.message || j.error || msg;
                } catch {}
                this.showNotification(`Opslaan mislukt: ${msg}`, 'error');
                return;
            }

            const savedJson = await res.json().catch(() => ({}));
            const shareOnFacebook = field('newsShareFacebook')?.checked;
            const isPublished = field('newsPublished')?.checked;
            const savedId = savedJson.article?.id || savedJson.articleId || actualNewsId;

            this.showNotification('Nieuws artikel opgeslagen', 'success');
            if (overlay && overlay !== document) overlay.remove();
            else document.getElementById('newsTitle')?.closest('.modal-overlay')?.remove();
            this.loadNews();

            if (isPublished && shareOnFacebook && savedId) {
                openFacebookShareForNews(savedId, body.title, body.content);
            }
        } catch (e) {
            console.error('saveNews error:', e);
            this.showNotification(`Fout bij opslaan nieuws: ${e?.message || 'Onbekende fout'}`, 'error');
        }
    }

    async viewNews(newsId) {
        try {
            const id = parseInt(newsId, 10);
            if (!Number.isFinite(id)) {
                this.showNotification('Nieuws artikel niet gevonden', 'error');
                return;
            }
            // Altijd het ene artikel ophalen. De lijst-API geeft standaard maar 20 items;
            // de nieuwspagina toont er 50, dus oudere berichten vielen buiten de preview.
            const response = await fetch(`${this.apiBaseUrl}/admin/news/${id}`, {
                headers: {
                    'Authorization': `Bearer ${this.token}`
                }
            });

            if (response.ok) {
                const data = await response.json();
                const article = data.article;
                if (article) {
                    if (!article.linked_event && article.linked_event_id) {
                        try {
                            const evRes = await fetch(`${this.apiBaseUrl}/admin/events/${article.linked_event_id}`, {
                                headers: { 'Authorization': `Bearer ${this.token}` },
                            });
                            if (evRes.ok) {
                                const evData = await evRes.json();
                                article.linked_event = evData.event || null;
                            }
                        } catch (_) {}
                    }
                    this.showNewsModal(article);
                } else {
                    this.showNotification('Nieuws artikel niet gevonden', 'error');
                }
            } else {
                this.showNotification('Fout bij laden nieuws artikel', 'error');
            }
        } catch (error) {
            console.error('Error viewing news:', error);
            this.showNotification('Fout bij laden nieuws artikel', 'error');
        }
    }

    showNewsModal(article) {
        console.log('🎬 showNewsModal started');
        console.log('📰 Article:', article);
        
        // Create modal element
        const modalOverlay = document.createElement('div');
        modalOverlay.className = 'modal-overlay';
        modalOverlay.style.display = 'flex';
        
        console.log('✅ Modal overlay created');
        
        // Close on overlay click
        modalOverlay.addEventListener('click', function(e) {
            if (e.target === modalOverlay) {
                console.log('🚪 Closing modal (overlay click)');
                modalOverlay.remove();
            }
        });
        
        // Create modal content
        const modalContent = document.createElement('div');
        modalContent.className = 'modal-content';
        
        console.log('✅ Modal content created');
        
        // Prevent content clicks from closing modal
        modalContent.addEventListener('click', function(e) {
            e.stopPropagation();
        });
        
        // Hero Image
        let heroHTML = '';
        if (article.image_url) {
            heroHTML = `
                <div class="modal-hero-image">
                    <img src="${article.image_url}" alt="${article.title}">
                    <div class="modal-hero-overlay"></div>
                </div>
            `;
        } else {
            heroHTML = `
                <div class="modal-hero-image">
                    <div class="modal-hero-fallback">
                        <i class="fas fa-newspaper"></i>
                    </div>
                </div>
            `;
        }
        
        // Close Button
        const closeBtn = document.createElement('button');
        closeBtn.className = 'modal-close-btn modal-close-btn-white';
        closeBtn.innerHTML = '<i class="fas fa-times"></i>';
        
        // Close button functionality
        closeBtn.addEventListener('click', function() {
            modalOverlay.remove();
        });
        
        // Content
        const contentHTML = `
            <div class="modal-body-content">
                <!-- Title -->
                <h2 class="modal-title">${article.title}</h2>
                
                <!-- Meta Info -->
                <div class="news-meta">
                    <div class="news-meta-item">
                        <i class="fas fa-calendar-alt"></i>
                        <span>${this.formatNewsArticleDate(article)}</span>
                    </div>
                    <div class="news-meta-item">
                        <i class="fas fa-tag"></i>
                        <span>${article.custom_category || article.category}</span>
                    </div>
                    ${article.organization_name ? `
                        <div class="news-meta-item">
                            <i class="fas fa-building"></i>
                            <span>${article.organization_name}</span>
                        </div>
                    ` : ''}
                </div>
                
                <!-- Content -->
                <div class="news-content">
                    <div class="news-content-text">${formatRichTextForWeb(article.content)}</div>
                    ${newsPreviewLinkedEventHtml(article, (s) => this.escHtml(s))}
                </div>
                
                <!-- Author -->
                <div class="news-author">
                    <i class="fas fa-user"></i>
                    <span>Door ${article.first_name} ${article.last_name}</span>
                </div>
            </div>
            
            <!-- Footer -->
            <div class="modal-footer-content">
                <button class="btn btn-secondary">Sluiten</button>
            </div>
        `;
        
        // Assemble modal
        modalContent.innerHTML = heroHTML + contentHTML;
        modalContent.appendChild(closeBtn);
        modalOverlay.appendChild(modalContent);
        
        // Add close functionality to footer button
        const footerBtn = modalContent.querySelector('.btn-secondary');
        footerBtn.addEventListener('click', function() {
            modalOverlay.remove();
        });
        
        // Add to DOM
        document.body.appendChild(modalOverlay);
    }


    async deleteNews(newsId, title) {
        if (!confirm(`Weet je zeker dat je "${title}" wilt verwijderen?`)) {
            return;
        }

        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/news/${newsId}`, {
                method: 'DELETE',
                headers: {
                    'Authorization': `Bearer ${this.token}`
                }
            });

            if (response.ok) {
                this.showNotification('Nieuws artikel verwijderd', 'success');
                this.loadNews();
            } else {
                const error = await response.json();
                this.showNotification(`Fout bij verwijderen: ${error.message || 'Onbekende fout'}`, 'error');
            }
        } catch (error) {
            console.error('Error deleting news:', error);
            this.showNotification('Fout bij verwijderen nieuws artikel', 'error');
        }
    }

    // Events management
    async loadEvents() {
        try {
            // Hoge limiet: API-default is 20, waardoor nieuwere/dichtbij liggende events uit het overzicht vielen
            const response = await fetch(`${this.apiBaseUrl}/admin/events?limit=5000`, {
                headers: {
                    'Authorization': `Bearer ${this.token}`
                }
            });

            if (response.ok) {
                const data = await response.json();
                this.allEventsCache = Array.isArray(data.events) ? data.events : [];
                this.updateEventsView();
            } else {
                const container = document.getElementById('eventsContent');
                if (container) container.innerHTML = '<p>Fout bij laden events.</p>';
            }
        } catch (error) {
            console.error('Error loading events:', error);
            const container = document.getElementById('eventsContent');
            if (container) container.innerHTML = '<p>Fout bij laden events.</p>';
        }
    }

    updateEventsView() {
        const events = Array.isArray(this.allEventsCache) ? [...this.allEventsCache] : [];
        const now = new Date();

        let filtered;
        if (this.currentEventsTab === 'archief') {
            // Verlopen evenementen: einddatum (of startdatum) ligt in het verleden
            filtered = events.filter(ev => {
                const end = ev.event_end_date || ev.end_date || ev.event_date;
                if (!end) return false;
                const endDate = new Date(end);
                return endDate < now;
            });
            filtered.sort((a, b) => {
                const da = new Date(a.event_end_date || a.end_date || a.event_date || 0).getTime();
                const db = new Date(b.event_end_date || b.end_date || b.event_date || 0).getTime();
                return db - da;
            });
        } else {
            // Actieve/toekomstige evenementen: geen datum óf einddatum ligt vandaag/in de toekomst
            filtered = events.filter(ev => {
                const end = ev.event_end_date || ev.end_date || ev.event_date;
                if (!end) return true;
                const endDate = new Date(end);
                return endDate >= now;
            });
            // Dichtstbijzijnde eerst — handiger om net geplaatste events te vinden
            filtered.sort((a, b) => {
                const da = new Date(a.event_date || a.event_end_date || 0).getTime() || Number.MAX_SAFE_INTEGER;
                const db = new Date(b.event_date || b.event_end_date || 0).getTime() || Number.MAX_SAFE_INTEGER;
                return da - db;
            });
        }

        this.displayEvents(filtered);
    }

    displayEvents(events) {
        const container = document.getElementById('eventsContent');
        if (!container) return;

        const rows = (events || []).map(ev => {
            const startTxt = ev.event_date ? new Date(ev.event_date).toLocaleString('nl-NL') : '-';
            const endTxt = ev.event_end_date ? new Date(ev.event_end_date).toLocaleString('nl-NL') : '';
            const dateCell = endTxt ? `${startTxt} – ${endTxt}` : startTxt;
            return `
            <tr>
                <td>${ev.title}</td>
                <td>${dateCell}</td>
                <td>${ev.location || '-'}</td>
                <td>${ev.organization_name || '-'}</td>
                <td><span class="status-badge status-published">GEPUBLICEERD</span></td>
                <td>
                    <div class="action-buttons">
                        <button type="button" class="btn-icon btn-view" data-event-action="view" data-event-id="${ev.id}" title="Bekijken">
                            <i class="fas fa-eye"></i>
                        </button>
                        <button type="button" class="btn-icon btn-edit" data-event-action="edit" data-event-id="${ev.id}" title="Bewerken">
                            <i class="fas fa-edit"></i>
                        </button>
                        <button type="button" class="btn-icon btn-secondary" data-event-action="duplicate" data-event-id="${ev.id}" title="Dupliceren">
                            <i class="fas fa-copy"></i>
                        </button>
                        <button type="button" class="btn-icon btn-delete" data-event-action="delete" data-event-id="${ev.id}" data-event-title="${encodeURIComponent(ev.title || '')}">
                            <i class="fas fa-trash"></i>
                        </button>
                    </div>
                </td>
            </tr>`;
        }).join('');

        const mobileCards = (events || []).map(ev => {
            const startTxt = ev.event_date ? new Date(ev.event_date).toLocaleString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Geen datum';
            const location = ev.location || 'Geen locatie';
            const org = ev.organization_name || 'Geen organisatie';
            return `<div class="list-card">
                <div class="list-card-title">${this.escHtml(ev.title || '')}</div>
                <div class="list-card-meta">
                    <span>${startTxt}</span>
                    <span class="list-card-meta-sep" aria-hidden="true">·</span>
                    <span>${this.escHtml(location)}</span>
                    <span class="list-card-meta-sep" aria-hidden="true">·</span>
                    <span>${this.escHtml(org)}</span>
                    <span class="list-card-meta-sep" aria-hidden="true">·</span>
                    <span class="list-card-status status-published">Gepubliceerd</span>
                </div>
                <div class="list-card-actions action-buttons">
                    <button type="button" class="btn-icon btn-view" data-event-action="view" data-event-id="${ev.id}" title="Bekijken"><i class="fas fa-eye"></i></button>
                    <button type="button" class="btn-icon btn-edit" data-event-action="edit" data-event-id="${ev.id}" title="Bewerken"><i class="fas fa-edit"></i></button>
                    <button type="button" class="btn-icon btn-secondary" data-event-action="duplicate" data-event-id="${ev.id}" title="Dupliceren"><i class="fas fa-copy"></i></button>
                    <button type="button" class="btn-icon btn-delete" data-event-action="delete" data-event-id="${ev.id}" data-event-title="${encodeURIComponent(ev.title || '')}" title="Verwijderen"><i class="fas fa-trash"></i></button>
                </div>
            </div>`;
        }).join('');

        container.innerHTML = `
            <div class="desktop-view data-table-container">
                <table class="data-table">
                    <thead>
                        <tr>
                            <th>Titel</th>
                            <th>Datum/Tijd</th>
                            <th>Locatie</th>
                            <th>Organisatie</th>
                            <th>Status</th>
                            <th>Acties</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rows || ''}
                    </tbody>
                </table>
            </div>
            <div class="mobile-cards-container mobile-view">
                ${mobileCards || '<p class="empty-message">Geen evenementen</p>'}
            </div>
        `;
    }

    async viewEvent(id, eventData = null) {
        try {
            let event;
            if (eventData) {
                event = eventData;
            } else if (Array.isArray(this.allEventsCache)) {
                event = this.allEventsCache.find((e) => Number(e.id) === Number(id));
            }
            if (!event) {
                const response = await fetch(`${this.apiBaseUrl}/events/${id}`);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                event = await response.json();
            }
            this.showEventPreviewModal(event);
        } catch (err) {
            console.error('Error loading event:', err);
            this.showNotification('Fout bij laden evenement', 'error');
        }
    }

    async editEvent(id) {
        // Gebruik de nieuwe uniforme openEventModal functie
        await this.openEventModal(id, 'edit');
    }

    async duplicateEvent(id) {
        await this.openEventModal(id, 'duplicate');
    }

    /** Voor dupliceren: titel met (kopie), datums leeg. */
    applyEventDuplicateDefaults(initial) {
        const baseTitle = String(initial.title || '').trim();
        initial.title =
            baseTitle && !/\(kopie\)\s*$/i.test(baseTitle)
                ? `${baseTitle} (kopie)`
                : baseTitle || 'Evenement (kopie)';
        initial.event_date = '';
        initial.event_end_date = '';
    }

    async deleteEvent(id, title) {
        if (!confirm(`Weet je zeker dat je "${title}" wilt verwijderen?`)) {
            return;
        }

        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/events/${id}`, {
                method: 'DELETE',
                headers: {
                    'Authorization': `Bearer ${this.token}`,
                    'Content-Type': 'application/json'
                }
            });

            if (response.ok) {
                this.showNotification('Evenement succesvol verwijderd', 'success');
                this.loadEvents(); // Herlaad de lijst
                this.loadNotificationCounts(); // Refresh notification badges
            } else {
                const error = await response.json();
                this.showNotification(error.message || 'Fout bij verwijderen', 'error');
            }
        } catch (err) {
            console.error('Error deleting event:', err);
            this.showNotification('Fout bij verwijderen evenement', 'error');
        }
    }

    async openCreateEventModal() {
        // Gebruik de nieuwe uniforme openEventModal functie
        await this.openEventModal(null, 'create');
    }

    showCreateEventModal(organizations) {
        const modal = document.createElement('div');
        modal.className = 'modal-overlay';
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <h3>Nieuw Evenement</h3>
                    <button class="modal-close" onclick="this.closest('.modal-overlay').remove()">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
                <div class="modal-body">
                    <form id="createEventForm">
                        <div class="form-group">
                            <label for="eventTitle">Titel *</label>
                            <input type="text" id="eventTitle" name="title" placeholder="Evenement titel">
                        </div>
                        
                        <div class="form-group">
                            <label for="eventOrganization">Organisatie</label>
                            <select id="eventOrganization" name="organization_id">
                                <option value="">Selecteer organisatie</option>
                                ${organizations.map(org => `<option value="${org.id}">${org.name}</option>`).join('')}
                            </select>
                        </div>
                        
                        <div class="form-group">
                            <label for="eventDescription">Beschrijving</label>
                            <textarea id="eventDescription" name="description" rows="4" placeholder="Beschrijving van het evenement"></textarea>
                        </div>
                        
                        <div class="form-group">
                            <label for="eventLocation">Locatie</label>
                            <input type="text" id="eventLocation" name="location" placeholder="Locatie van het evenement">
                        </div>
                        
                        <div class="form-row">
                            <div class="form-group">
                                <label for="eventStartDate">Start Datum</label>
                                <input type="date" id="eventStartDate" name="event_date">
                            </div>
                            <div class="form-group">
                                <label for="eventStartTime">Start Tijd</label>
                                <input type="time" id="eventStartTime" name="start_time">
                            </div>
                        </div>
                        
                        <div class="form-row">
                            <div class="form-group">
                                <label for="eventEndDate">Eind Datum</label>
                                <input type="date" id="eventEndDate" name="end_date">
                            </div>
                            <div class="form-group">
                                <label for="eventEndTime">Eind Tijd</label>
                                <input type="time" id="eventEndTime" name="end_time">
                            </div>
                        </div>
                        
                        <div class="form-group">
                            <label for="eventImageUrl">Afbeelding URL</label>
                            <input type="url" id="eventImageUrl" name="image_url" placeholder="https://...">
                        </div>
                        <div class="form-group">
                            <label for="eventPdfFile">PDF-bijlage (optioneel)</label>
                            <input type="file" id="eventPdfFile" accept="application/pdf,.pdf" class="file-input">
                            <small class="form-hint">Downloadlink onder het evenement in de app (max 15 MB).</small>
                        </div>
                    </form>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" onclick="this.closest('.modal-overlay').remove()">Annuleren</button>
                    <button type="button" class="btn btn-primary" onclick="admin.createEvent()">Opslaan</button>
                </div>
            </div>
        `;
        
        document.body.appendChild(modal);
    }

    async openEditEventModal(event, organizations) {
        const modal = document.createElement('div');
        modal.className = 'modal-overlay';
        
        // Format dates for input fields — gebruik _toDatetimeInputValue zodat de opgeslagen
        // tijd (behandeld als lokaal/naïef) 1-op-1 terugkomt in het veld, zonder UTC-verschuiving.
        const _dtv = (v) => this._toDatetimeInputValue(v);
        const startDate = event.event_date ? _dtv(event.event_date).slice(0, 10) : '';
        const startTime = event.event_date ? _dtv(event.event_date).slice(11, 16) : '';
        const endDate = event.event_end_date ? _dtv(event.event_end_date).slice(0, 10) : '';
        const endTime = event.event_end_date ? _dtv(event.event_end_date).slice(11, 16) : '';
        
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <h3>Evenement Bewerken</h3>
                    <button class="modal-close" onclick="this.closest('.modal-overlay').remove()">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
                <div class="modal-body">
                    <form id="editEventForm">
                        <div class="form-group">
                            <label for="editEventTitle">Titel *</label>
                            <input type="text" id="editEventTitle" name="title" value="${event.title || ''}" placeholder="Evenement titel">
                        </div>
                        
                        <div class="form-group">
                            <label for="editEventOrganization">Organisatie</label>
                            <select id="editEventOrganization" name="organization_id">
                                <option value="">Selecteer organisatie</option>
                                ${organizations.map(org => `<option value="${org.id}" ${org.id == event.organization_id ? 'selected' : ''}>${org.name}</option>`).join('')}
                            </select>
                        </div>
                        
                        <div class="form-group">
                            <label for="editEventDescription">Beschrijving</label>
                            <textarea id="editEventDescription" name="description" rows="4" placeholder="Beschrijving van het evenement">${event.description || ''}</textarea>
                        </div>
                        
                        <div class="form-group">
                            <label for="editEventLocation">Locatie</label>
                            <input type="text" id="editEventLocation" name="location" value="${event.location || ''}" placeholder="Locatie van het evenement">
                        </div>
                        
                        <div class="form-row">
                            <div class="form-group">
                                <label for="editEventStartDate">Start Datum</label>
                                <input type="date" id="editEventStartDate" name="event_date" value="${startDate}">
                            </div>
                            <div class="form-group">
                                <label for="editEventStartTime">Start Tijd</label>
                                <input type="time" id="editEventStartTime" name="start_time" value="${startTime}">
                            </div>
                        </div>
                        
                        <div class="form-row">
                            <div class="form-group">
                                <label for="editEventEndDate">Eind Datum</label>
                                <input type="date" id="editEventEndDate" name="end_date" value="${endDate}">
                            </div>
                            <div class="form-group">
                                <label for="editEventEndTime">Eind Tijd</label>
                                <input type="time" id="editEventEndTime" name="end_time" value="${endTime}">
                            </div>
                        </div>
                        
                        <div class="form-group">
                            <label for="editEventImageUrl">Afbeelding URL</label>
                            <input type="url" id="editEventImageUrl" name="image_url" value="${event.image_url || ''}" placeholder="https://...">
                        </div>
                        <div class="form-group">
                            <label for="editEventPdfFile">PDF-bijlage (optioneel)</label>
                            <input type="file" id="editEventPdfFile" accept="application/pdf,.pdf" class="file-input">
                            <small class="form-hint">Downloadlink onder het evenement in de app (max 15 MB).</small>
                            ${this.pdfAttachmentControlsHtml(event.pdf_url, 'editEventPdfRemove')}
                        </div>
                    </form>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" onclick="this.closest('.modal-overlay').remove()">Annuleren</button>
                    <button type="button" class="btn btn-primary" onclick="admin.updateEvent(${event.id})">Opslaan</button>
                </div>
            </div>
        `;
        
        document.body.appendChild(modal);
        this.wirePdfRemoveControl(modal);
    }

    async createEvent() {
        const form = document.getElementById('createEventForm');
        if (!form) return;

        const formData = new FormData(form);
        const eventData = {
            title: formData.get('title'),
            organization_id: formData.get('organization_id') || null,
            description: formData.get('description'),
            location: formData.get('location'),
            event_date: formData.get('event_date'),
            event_end_date: formData.get('end_date'),
            image_url: formData.get('image_url'),
            is_published: true // Automatisch goedgekeurd
        };

        const pdfFile = document.getElementById('eventPdfFile')?.files?.[0];
        if (pdfFile) {
            try {
                eventData.pdf_url = await this.uploadPdfFile(pdfFile, eventData.organization_id ? parseInt(eventData.organization_id, 10) : null);
            } catch (error) {
                console.error('PDF upload error:', error);
                this.showNotification(error.message || 'PDF upload mislukt', 'error');
                return;
            }
        }

        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/events`, {
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${this.token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(eventData)
            });

            if (response.ok) {
                this.showNotification('Evenement succesvol aangemaakt', 'success');
                document.getElementById('createEventForm')?.closest('.modal-overlay')?.remove();
                this.loadEvents(); // Herlaad de lijst
                this.loadNotificationCounts(); // Refresh notification badges
            } else {
                const error = await response.json();
                this.showNotification(error.message || 'Fout bij aanmaken', 'error');
            }
        } catch (err) {
            console.error('Error creating event:', err);
            this.showNotification('Fout bij aanmaken evenement', 'error');
        }
    }

    async updateEvent(id) {
        const form = document.getElementById('editEventForm');
        if (!form) return;

        const formData = new FormData(form);
        const eventData = {
            title: formData.get('title'),
            organization_id: formData.get('organization_id') || null,
            description: formData.get('description'),
            location: formData.get('location'),
            event_date: formData.get('event_date'),
            event_end_date: formData.get('end_date'),
            image_url: formData.get('image_url'),
            is_published: true // Automatisch goedgekeurd
        };

        const pdfFile = document.getElementById('editEventPdfFile')?.files?.[0];
        const removePdf = document.getElementById('editEventPdfRemove')?.value === '1';
        if (pdfFile) {
            try {
                eventData.pdf_url = await this.uploadPdfFile(pdfFile, eventData.organization_id ? parseInt(eventData.organization_id, 10) : null);
            } catch (error) {
                console.error('PDF upload error:', error);
                this.showNotification(error.message || 'PDF upload mislukt', 'error');
                return;
            }
        } else if (removePdf) {
            eventData.pdf_url = null;
        }

        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/events/${id}`, {
                method: 'PUT',
                headers: {
                    'Authorization': `Bearer ${this.token}`,
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(eventData)
            });

            if (response.ok) {
                this.showNotification('Evenement succesvol bijgewerkt', 'success');
                document.getElementById('editEventForm')?.closest('.modal-overlay')?.remove();
                this.loadEvents(); // Herlaad de lijst
                this.loadNotificationCounts(); // Refresh notification badges
            } else {
                const error = await response.json();
                this.showNotification(error.message || 'Fout bij bijwerken', 'error');
            }
        } catch (err) {
            console.error('Error updating event:', err);
            this.showNotification('Fout bij bijwerken evenement', 'error');
        }
    }

    showEventPreviewModal(event) {
        const eventDate = event.event_date ? new Date(event.event_date).toLocaleDateString('nl-NL', {
            weekday: 'long',
            year: 'numeric',
            month: 'long',
            day: 'numeric'
        }) : '';
        const eventTime = event.event_date ? new Date(event.event_date).toLocaleTimeString('nl-NL', {
            hour: '2-digit',
            minute: '2-digit'
        }) : '';
        const endTime = event.event_end_date ? new Date(event.event_end_date).toLocaleTimeString('nl-NL', {
            hour: '2-digit',
            minute: '2-digit'
        }) : '';

        // Create modal element
        const modalOverlay = document.createElement('div');
        modalOverlay.className = 'modal-overlay';
        
        // Close on overlay click
        modalOverlay.addEventListener('click', function(e) {
            if (e.target === modalOverlay) {
                modalOverlay.remove();
            }
        });
        
        // Create modal content
        const modalContent = document.createElement('div');
        modalContent.className = 'modal-content';
        
        // Prevent content clicks from closing modal
        modalContent.addEventListener('click', function(e) {
            e.stopPropagation();
        });
        
        // Hero Image
        const heroImage = event.image_url || 'https://images.unsplash.com/photo-1540575467063-178a50c2df87?ixlib=rb-4.0.3&auto=format&fit=crop&w=1200&q=80';
        let heroHTML = `
            <div class="modal-hero-image">
                <img src="${heroImage}" alt="${event.title || 'Event'}" onerror="this.style.display='none'; this.nextElementSibling.style.display='flex';">
                <div class="modal-hero-fallback" style="display: none;">
                    <i class="fas fa-calendar-alt"></i>
                </div>
                <div class="modal-hero-overlay"></div>
            </div>
        `;
        
        // Close Button
        const closeBtn = document.createElement('button');
        closeBtn.className = 'modal-close-btn';
        closeBtn.innerHTML = '<i class="fas fa-times"></i>';
        
        // Close button functionality
        closeBtn.addEventListener('click', function() {
            modalOverlay.remove();
        });
        
        // Content
        const contentHTML = `
            <div class="modal-body-content">
                <!-- Title -->
                <h1 class="modal-title">${event.title || 'Geen titel'}</h1>
                
                <!-- Event Details -->
                <div class="modal-details-box">
                    <!-- Date -->
                    <div class="modal-detail-item">
                        <div class="modal-detail-icon" style="background: #e3f2fd;">
                            <i class="fas fa-calendar" style="color: #1976d2;"></i>
                        </div>
                        <div class="modal-detail-content">
                            <div class="modal-detail-label">Datum</div>
                            <div class="modal-detail-value">${eventDate}</div>
                        </div>
                    </div>
                    
                    <!-- Time -->
                    <div class="modal-detail-item">
                        <div class="modal-detail-icon" style="background: #f3e5f5;">
                            <i class="fas fa-clock" style="color: #7b1fa2;"></i>
                        </div>
                        <div class="modal-detail-content">
                            <div class="modal-detail-label">Tijd</div>
                            <div class="modal-detail-value">${eventTime}${endTime ? ` - ${endTime}` : ''}</div>
                        </div>
                    </div>
                    
                    <!-- Location -->
                    <div class="modal-detail-item">
                        <div class="modal-detail-icon" style="background: #e8f5e8;">
                            <i class="fas fa-map-marker-alt" style="color: #388e3c;"></i>
                        </div>
                        <div class="modal-detail-content">
                            <div class="modal-detail-label">Locatie</div>
                            <div class="modal-detail-value">${event.location || 'Locatie onbekend'}</div>
                        </div>
                    </div>
                    
                    <!-- Organization -->
                    ${event.organization_name ? `
                        <div class="modal-detail-item">
                            <div class="modal-detail-icon" style="background: #fff3e0;">
                                <i class="fas fa-building" style="color: #f57c00;"></i>
                            </div>
                            <div class="modal-detail-content">
                                <div class="modal-detail-label">Organisatie</div>
                                <div class="modal-detail-value">${event.organization_name}</div>
                            </div>
                        </div>
                    ` : ''}
                </div>
                
                <!-- Description -->
                ${event.description ? `
                    <div class="modal-description">
                        <h3 class="modal-description-title">Over dit evenement</h3>
                        <div class="modal-description-text">${formatRichTextForWeb(event.description)}</div>
                    </div>
                ` : ''}
            </div>
            
            <!-- Footer -->
            <div class="modal-footer-content">
                <button class="btn btn-primary" style="width: 100%;">Sluiten</button>
            </div>
        `;
        
        // Assemble modal
        modalContent.innerHTML = heroHTML + contentHTML;
        modalContent.appendChild(closeBtn);
        modalOverlay.appendChild(modalContent);
        
        // Add close functionality to footer button
        const footerBtn = modalContent.querySelector('.btn-primary');
        footerBtn.addEventListener('click', function() {
            modalOverlay.remove();
        });
        
        // Add to DOM
        modalOverlay.style.display = 'flex';
        document.body.appendChild(modalOverlay);
    }

    async loadFoundLost() {
        document.getElementById('foundLostContent').innerHTML = '<p class="text-muted">Gevonden/Verloren sectie - Wordt geïmplementeerd</p>';
    }

    // ---- Afvalkalender (Content) ----
    afvalDateToNl(value) {
        const s = String(value || '').trim();
        const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (iso) return `${iso[3]}-${iso[2]}-${iso[1]}`;
        const nl = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})/);
        if (nl) return `${nl[1].padStart(2, '0')}-${nl[2].padStart(2, '0')}-${nl[3]}`;
        return s;
    }

    afvalDateToIso(value) {
        const s = String(value || '').trim();
        const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
        const nl = s.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
        if (!nl) return '';
        return `${nl[3]}-${nl[2].padStart(2, '0')}-${nl[1].padStart(2, '0')}`;
    }

    afvalExtraLineToNl(entry) {
        let date = '';
        let label = '';
        if (entry && typeof entry === 'object') {
            date = String(entry.date || '');
            label = String(entry.label || '').toLowerCase();
        } else {
            const raw = String(entry || '').trim();
            const match = raw.match(/^(\S+)(?:\s+(groen|groene|grijs|grijze|extra))?$/i);
            date = match ? match[1] : raw;
            label = match && match[2] ? match[2].toLowerCase() : '';
        }
        const nl = this.afvalDateToNl(date);
        if (!nl) return '';
        return label && label !== 'extra' ? `${nl} ${label === 'groene' ? 'groen' : label === 'grijze' ? 'grijs' : label}` : nl;
    }

    async loadAfvalkalender() {
        const msgEl = document.getElementById('afvalkalenderMessage');
        if (msgEl) msgEl.textContent = '';
        const typeEl = document.getElementById('afvalOudPapierType');
        const weekdayOp = document.getElementById('afvalOudPapierWeekday');
        const intervalOp = document.getElementById('afvalOudPapierInterval');
        const firstDateOp = document.getElementById('afvalOudPapierFirstDate');
        const datesListOp = document.getElementById('afvalOudPapierDatesList');
        const weekdayCont = document.getElementById('afvalContainersWeekday');
        const extraCont = document.getElementById('afvalContainersExtra');
        if (!typeEl) return;
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/afvalkalender`, {
                headers: { 'Authorization': `Bearer ${this.token}` }
            });
            if (!response.ok) throw new Error('Kon afvalkalender niet laden');
            const res = await response.json();
            const c = res.config || {};
            const op = c.oudPapier || {};
            const cont = c.containers || {};
            typeEl.value = op.type || 'recurring';
            if (weekdayOp) weekdayOp.value = op.weekday ?? 2;
            if (intervalOp) intervalOp.value = op.interval_weeks ?? 6;
            if (firstDateOp) firstDateOp.value = this.afvalDateToNl(op.first_date || '');
            if (datesListOp) datesListOp.value = (op.dates || []).map((d) => this.afvalDateToNl(d)).filter(Boolean).join('\n');
            if (weekdayCont) weekdayCont.value = cont.weekday ?? 5;
            if (extraCont) {
                extraCont.value = (cont.extra_dates || []).map((entry) => this.afvalExtraLineToNl(entry)).filter(Boolean).join('\n');
            }
            const skipCont = document.getElementById('afvalContainersSkip');
            if (skipCont) skipCont.value = (cont.skip_dates || []).map((entry) => this.afvalDateToNl(entry)).filter(Boolean).join('\n');
            const greenInEl = document.getElementById('afvalContainersGreenIn');
            if (greenInEl) {
                const evenLabel = cont.even_label === 'grijs' ? 'grijs' : 'groen';
                const oddLabel = cont.odd_label === 'groen' ? 'groen' : (evenLabel === 'groen' ? 'grijs' : 'groen');
                greenInEl.value = evenLabel === 'groen' ? 'even' : 'odd';
            }
            const isRecurring = (op.type || 'recurring') === 'recurring';
            const recurringEl = document.getElementById('afvalOudPapierRecurring');
            const datesEl = document.getElementById('afvalOudPapierDates');
            if (recurringEl) recurringEl.style.display = isRecurring ? 'block' : 'none';
            if (datesEl) datesEl.style.display = isRecurring ? 'none' : 'block';
        } catch (error) {
            if (msgEl) {
                msgEl.textContent = 'Kon afvalkalender niet laden: ' + (error.message || error);
                msgEl.className = 'form-message error';
            }
        }
    }

    // ---- Content-pagina's (privacy / voorwaarden) ----

    async loadContentPages() {
        const container = document.getElementById('contentPagesContainer');
        if (!container) return;
        container.innerHTML = '<p>Content pagina\'s laden...</p>';
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/content-pages`, {
                headers: { 'Authorization': `Bearer ${this.token}` }
            });
            if (!response.ok) {
                const text = await response.text().catch(() => '');
                console.error('Failed to load content pages:', response.status, text);
                container.innerHTML = `<p>Fout bij laden van content pagina's (status ${response.status}).</p>`;
                return;
            }
            const data = await response.json();
            const pages = data.pages || [];
            if (!pages.length) {
                container.innerHTML = '<p>Geen content pagina\'s gevonden.</p>';
                return;
            }
            container.innerHTML = pages.map(page => `
                <div class="form-card" data-slug="${page.slug}">
                    <h4>${page.title || page.slug}</h4>
                    <p class="form-hint" style="margin-top: 0; margin-bottom: 1rem;">Slug: <code>${page.slug}</code></p>
                    <div class="settings-panel__fields">
                        <div class="form-group">
                            <label for="contentPageTitle-${page.slug}">Titel</label>
                            <input type="text" id="contentPageTitle-${page.slug}" value="${(page.title || '').replace(/"/g, '&quot;')}">
                        </div>
                        <div class="form-group">
                            <label for="contentPageContent-${page.slug}">Tekst</label>
                            <textarea id="contentPageContent-${page.slug}" rows="8">${page.content || ''}</textarea>
                        </div>
                    </div>
                    <div class="form-actions">
                        <button type="button" class="btn btn-primary" onclick="admin.saveContentPage('${page.slug}')">
                            <i class="fas fa-save"></i> Opslaan
                        </button>
                    </div>
                </div>
            `).join('');
        } catch (error) {
            console.error('Error loading content pages:', error);
            container.innerHTML = '<p>Fout bij laden van content pagina\'s.</p>';
        }
    }

    async saveContentPage(slug) {
        const titleEl = document.getElementById(`contentPageTitle-${slug}`);
        const contentEl = document.getElementById(`contentPageContent-${slug}`);
        if (!titleEl || !contentEl) {
            alert('Kan velden voor deze pagina niet vinden.');
            return;
        }
        const title = titleEl.value.trim();
        const content = contentEl.value;
        if (!title) {
            alert('Titel is verplicht.');
            return;
        }
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/content-pages/${slug}`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.token}`
                },
                body: JSON.stringify({ title, content })
            });
            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                alert('Opslaan mislukt: ' + (err.error || err.message || `status ${response.status}`));
                return;
            }
            alert('Pagina opgeslagen.');
        } catch (error) {
            console.error('Error saving content page:', error);
            alert('Fout bij opslaan van content pagina.');
        }
    }

    // ---- Praktisch (tegels/kaarten) ----

    async loadPractical() {
        const tbody = document.getElementById('practicalTableBody');
        const mobileList = document.getElementById('practicalMobileList');
        if (!tbody) return;
        const emptyMsg = 'Nog geen praktische items. Klik op "Nieuw item" om de eerste tegel toe te voegen.';
        tbody.innerHTML = '<tr><td colspan="6">Laden...</td></tr>';
        if (mobileList) mobileList.innerHTML = '<p class="empty-message">Laden...</p>';
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/practical-info`, {
                headers: { 'Authorization': `Bearer ${this.token}` }
            });
            if (!response.ok) {
                const errText = await response.text().catch(() => '');
                console.error('Failed to load practical info:', response.status, errText);
                tbody.innerHTML = `<tr><td colspan="6">Fout bij laden (status ${response.status})</td></tr>`;
                if (mobileList) mobileList.innerHTML = `<p class="empty-message">Fout bij laden (status ${response.status})</p>`;
                return;
            }
            const data = await response.json();
            const items = data.items || [];
            if (!items.length) {
                tbody.innerHTML = `<tr><td colspan="6">${emptyMsg}</td></tr>`;
                if (mobileList) mobileList.innerHTML = `<p class="empty-message">${emptyMsg}</p>`;
                return;
            }
            tbody.innerHTML = items.map(item => `
                <tr>
                    <td>${item.sort_order ?? 0}</td>
                    <td><i class="${item.icon || 'fas fa-info-circle'}"></i></td>
                    <td>${item.title || ''}</td>
                    <td>${item.type || 'info'}</td>
                    <td><span class="status-badge status-${item.is_active ? 'active' : 'inactive'}">${item.is_active ? 'Actief' : 'Inactief'}</span></td>
                    <td>
                        <button class="btn btn-sm btn-warning" onclick="admin.editPractical(${item.id})"><i class="fas fa-edit"></i></button>
                        <button class="btn btn-sm btn-danger" onclick="admin.deletePractical(${item.id})"><i class="fas fa-trash"></i></button>
                    </td>
                </tr>
            `).join('');
            if (mobileList) {
                mobileList.innerHTML = items.map(item => {
                    const statusLabel = item.is_active ? 'Actief' : 'Inactief';
                    const statusClass = item.is_active ? 'status-published' : 'status-draft';
                    return `<div class="list-card">
                        <div class="list-card-title">${this.escHtml(item.title || '')}</div>
                        <div class="list-card-meta">
                            <span>Volgorde ${item.sort_order ?? 0}</span>
                            <span class="list-card-meta-sep" aria-hidden="true">·</span>
                            <span>${this.escHtml(item.type || 'info')}</span>
                            <span class="list-card-meta-sep" aria-hidden="true">·</span>
                            <span class="list-card-status ${statusClass}">${statusLabel}</span>
                        </div>
                        <div class="list-card-actions">
                            <button class="btn btn-sm btn-warning" onclick="admin.editPractical(${item.id})"><i class="fas fa-edit"></i> Bewerken</button>
                            <button class="btn btn-sm btn-danger" onclick="admin.deletePractical(${item.id})"><i class="fas fa-trash"></i> Verwijderen</button>
                        </div>
                    </div>`;
                }).join('');
            }
        } catch (error) {
            console.error('Error loading practical info:', error);
            tbody.innerHTML = '<tr><td colspan="6">Fout bij laden praktische info</td></tr>';
            if (mobileList) mobileList.innerHTML = '<p class="empty-message">Fout bij laden praktische info</p>';
        }
    }

    async createPracticalItem() {
        // Open mooie modal, zoals bij Nieuws/Evenementen
        this.openPracticalModal(null);
    }

    async editPractical(id) {
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/practical-info`, {
                headers: { 'Authorization': `Bearer ${this.token}` }
            });
            if (!response.ok) {
                alert('Kon praktische items niet laden voor bewerken.');
                return;
            }
            const data = await response.json();
            const items = data.items || [];
            const item = items.find(x => x.id === id);
            if (!item) {
                this.showNotification('Praktische tegel niet gevonden.', 'error');
                return;
            }
            this.openPracticalModal(item);
        } catch (error) {
            console.error('Error editing practical item:', error);
            this.showNotification('Fout bij bewerken praktische tegel.', 'error');
        }
    }

    openPracticalModal(item) {
        const isEdit = !!item;
        // Haal eventueel telefoon/website uit samengestelde URL (zoals de app dat ook doet)
        let phone = '';
        let website = '';
        if (item?.url) {
            const parts = String(item.url)
                .split(',')
                .map(p => p.trim())
                .filter(Boolean);
            phone = parts[0] || '';
            website = parts[1] || '';
        }

        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay practical-modal';
        overlay.style.display = 'flex';

        const title = isEdit ? 'Tegel bewerken' : 'Nieuwe tegel';

        overlay.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <h3>${title}</h3>
                    <button class="modal-close" data-modal-close><i class="fas fa-times"></i></button>
                </div>
                <div class="modal-body">
                    <form id="practicalForm">
                        <div class="form-group">
                            <label for="practicalTitle">Titel *</label>
                            <input type="text" id="practicalTitle" value="${(item?.title || '').replace(/"/g, '&quot;')}" required>
                        </div>
                        <div class="form-group">
                            <label for="practicalSubtitle">Subtitel</label>
                            <input type="text" id="practicalSubtitle" value="${(item?.subtitle || '').replace(/"/g, '&quot;')}">
                        </div>
                        <div class="form-group">
                            <label for="practicalIcon">Icoon (voor in de app)</label>
                            <input type="text" id="practicalIcon" value="${(item?.icon || 'information-circle-outline').replace(/"/g, '&quot;')}" placeholder="Ionicons-naam, of kies hieronder">
                            <span class="form-hint">Zoek of scroll en klik om te selecteren:</span>
                            <input type="search" id="practicalIconSearch" class="practical-icon-search" placeholder="Zoek bijv. 'phone', 'home', 'heart'…">
                            <div id="practicalIconCatalog" class="practical-icon-catalog"></div>
                            <span class="form-hint">Of upload een eigen foto als icoon (bijv. wijkagent, logo van partner):</span>
                            <div class="file-input-row">
                                <label class="btn btn-secondary btn-sm" style="cursor: pointer; margin: 0;">
                                    <i class="fas fa-upload"></i> Foto kiezen
                                    <input type="file" id="practicalIconUpload" accept="image/*" style="display: none;">
                                </label>
                                <span id="practicalIconUploadStatus" class="form-hint" style="margin: 0;"></span>
                                <img id="practicalIconPreview" src="" alt="preview" class="practical-icon-preview-thumb" style="display: none;">
                            </div>
                        </div>
                        <div class="form-group">
                            <label for="practicalType">Type</label>
                            <select id="practicalType">
                                <option value="info" ${!item || (item.type || 'info') === 'info' ? 'selected' : ''}>Informatief</option>
                                <option value="phone" ${(item?.type || '') === 'phone' ? 'selected' : ''}>Telefoon</option>
                                <option value="link" ${(item?.type || '') === 'link' ? 'selected' : ''}>Link</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label for="practicalPhone">Telefoonnummer</label>
                            <input type="tel" id="practicalPhone" value="${phone.replace(/"/g, '&quot;')}" placeholder="bijv. 0519 123 456">
                        </div>
                        <div class="form-group">
                            <label for="practicalUrl">Link-URL</label>
                            <input type="url" id="practicalUrl" value="${website.replace(/"/g, '&quot;')}" placeholder="https://...">
                            <span class="form-hint">Alleen gebruikt als type = Telefoon/Link. In de app worden telefoon en website beide getoond (indien ingevuld).</span>
                        </div>
                        <div class="form-group">
                            <label for="practicalDescription">Beschrijving / extra tekst</label>
                            <textarea id="practicalDescription" rows="6" placeholder="Korte omschrijving van deze tegel...">${(item?.content || '').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</textarea>
                            <span class="form-hint">Eenvoudige HTML mag, bijvoorbeeld &lt;i&gt;cursief&lt;/i&gt;, &lt;b&gt;vet&lt;/b&gt; en &lt;br&gt; voor een nieuwe regel. Regeleinden in dit vak blijven ook staan.</span>
                        </div>
                        <div class="form-group">
                            <label for="practicalSortOrder">Volgorde</label>
                            <input type="number" id="practicalSortOrder" value="${item?.sort_order ?? 0}">
                            <span class="form-hint">0 = bovenaan, hogere nummers komen lager in de lijst.</span>
                        </div>
                        <div class="form-group checkbox-field">
                            <label class="checkbox-label">
                                <input type="checkbox" id="practicalActive" ${item?.is_active ? 'checked' : ''}>
                                <span>Actief in de app</span>
                            </label>
                        </div>
                    </form>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" data-modal-close>Annuleren</button>
                    <button type="button" class="btn btn-primary" id="savePracticalBtn">Opslaan</button>
                </div>
            </div>
        `;

        document.body.appendChild(overlay);

        // Sluiten
        overlay.querySelectorAll('.modal-close, [data-modal-close]').forEach(el => {
            el.addEventListener('click', () => overlay.remove());
        });
        overlay.querySelector('.modal-content').addEventListener('click', (e) => e.stopPropagation());
        overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });

        // Opslaan
        const saveBtn = overlay.querySelector('#savePracticalBtn');
        saveBtn.addEventListener('click', () => {
            this.savePractical(item || null);
        });

        // ── Volledige Ionicons catalogus ──────────────────────────────────────
        const iconInput = overlay.querySelector('#practicalIcon');
        const currentIcon = (item?.icon || 'information-circle-outline').trim();

        // Alle Ionicons 5 outline-namen (opgeslagen als "naam-outline" in de app).
        // Logo-iconen hebben geen -outline variant en staan al als volledige naam.
        const ICONS_OUTLINE = [
            'accessibility','add','add-circle','airplane','alarm','albums','alert','alert-circle',
            'american-football','analytics','aperture','apps','archive',
            'arrow-back','arrow-back-circle','arrow-down','arrow-down-circle',
            'arrow-forward','arrow-forward-circle','arrow-redo','arrow-redo-circle',
            'arrow-undo','arrow-undo-circle','arrow-up','arrow-up-circle',
            'at','attach','backspace','bag','bag-add','bag-check','bag-handle','bag-remove',
            'balloon','ban','bandage','bar-chart','barbell','barcode','baseball',
            'basket','basketball','battery-charging','battery-dead','battery-full','battery-half',
            'beaker','bed','beer','bicycle','bluetooth','boat','body','bonfire',
            'book','bookmark','bookmarks','bowling-ball','briefcase','browsers','brush','bug',
            'build','bulb','bus','business','cafe','calculator',
            'calendar','calendar-clear','calendar-number',
            'call','camera','camera-reverse','car','car-sport','card',
            'caret-back','caret-back-circle','caret-down','caret-down-circle',
            'caret-forward','caret-forward-circle','caret-up','caret-up-circle',
            'cart','cash','cellular','chatbox','chatbox-ellipses',
            'chatbubble','chatbubble-ellipses','chatbubbles',
            'checkbox','checkmark','checkmark-circle','checkmark-done','checkmark-done-circle',
            'chevron-back','chevron-down','chevron-down-circle',
            'chevron-forward','chevron-up','chevron-up-circle',
            'clipboard','close','close-circle','cloud','cloud-circle',
            'cloud-done','cloud-download','cloud-offline','cloud-upload',
            'code','code-slash','code-working','cog','color-fill','color-filter',
            'color-palette','color-wand','compass','construct','contract','contrast',
            'copy','create','crop','cube','cut','desktop','disc','document',
            'document-attach','document-lock','document-text','documents','download',
            'duplicate','ear','earth','easel','egg','ellipse',
            'ellipsis-horizontal','ellipsis-horizontal-circle','ellipsis-vertical',
            'enter','exit','expand','extension-puzzle','eye','eye-off','eyedrop',
            'fast-food','female','file-tray','file-tray-full','file-tray-stacked',
            'film','filter','finger-print','fish','fitness','flag','flame',
            'flash','flash-off','flashlight','flask','flower','folder','folder-open',
            'football','footsteps','funnel','game-controller','gift',
            'git-branch','git-commit','git-compare','git-merge','git-network','git-pull-request',
            'glasses','globe','golf','grid','hammer','hand-left','hand-right',
            'happy','hardware-chip','headset','heart','heart-circle',
            'heart-dislike','heart-dislike-circle','heart-half',
            'help','help-buoy','help-circle','home','hourglass','ice-cream','id-card',
            'image','images','infinite','information','information-circle',
            'key','keypad','language','laptop','layers','leaf','library',
            'link','list','locate','location','lock-closed','lock-open',
            'log-in','log-out','magnet','mail','mail-open','mail-unread',
            'male','male-female','man','map','medal','medkit','medical','megaphone',
            'menu','mic','mic-circle','mic-off','mic-off-circle','mirror','moon','move',
            'musical-note','musical-notes','navigate','newspaper',
            'notifications','notifications-circle','notifications-off','notifications-off-circle',
            'nuclear','nutrition','open','options','paper-plane','partly-sunny','pause',
            'pause-circle','paw','pencil','people','person','person-add',
            'person-circle','person-remove','phone-landscape','phone-portrait',
            'pie-chart','pin','pint','pizza','planet','play','play-back',
            'play-back-circle','play-circle','play-forward','play-forward-circle',
            'play-skip-back','play-skip-back-circle','play-skip-forward','play-skip-forward-circle',
            'podium','power','print','prism','pulse','push','qr-code',
            'radio','radio-button-off','radio-button-on','rainy','reader','receipt',
            'recording','refresh','refresh-circle','reload','reload-circle',
            'remove','remove-circle','reorder-four','reorder-three','reorder-two',
            'repeat','resize','restaurant','return-down-back','return-down-forward',
            'return-up-back','return-up-forward','ribbon','rocket','rose','sad',
            'save','scan','scan-circle','school','search','search-circle',
            'send','server','settings','shapes','share','share-social',
            'shield','shield-checkmark','shirt','shuffle','skull','snow','speedometer',
            'square','star','star-half','stopwatch','storefront','subway','sunny',
            'swap-horizontal','swap-vertical','telescope','tennisball','terminal',
            'thermometer','thumbs-down','thumbs-up','thunderstorm','ticket',
            'time','timer','today','toggle','trail-sign','train','transgender',
            'trash','trash-bin','trending-down','trending-up','triangle','trophy','tv',
            'umbrella','unlink','videocam','videocam-off',
            'volume-high','volume-low','volume-medium','volume-mute','volume-off',
            'walk','wallet','warning','watch','water','wifi','woman',
        ];
        const ICONS_LOGO = [
            'logo-amazon','logo-android','logo-angular','logo-apple','logo-behance',
            'logo-bitcoin','logo-chrome','logo-discord','logo-docker','logo-dribbble',
            'logo-dropbox','logo-edge','logo-electron','logo-euro','logo-facebook',
            'logo-figma','logo-firebase','logo-firefox','logo-flickr','logo-github',
            'logo-gitlab','logo-google','logo-google-playstore','logo-html5',
            'logo-instagram','logo-ionic','logo-javascript','logo-laravel',
            'logo-linkedin','logo-markdown','logo-mastodon','logo-medium',
            'logo-microsoft','logo-nodejs','logo-npm','logo-paypal','logo-pinterest',
            'logo-python','logo-react','logo-reddit','logo-rss','logo-sass',
            'logo-skype','logo-slack','logo-snapchat','logo-stackoverflow',
            'logo-steam','logo-tumblr','logo-twitch','logo-twitter','logo-usd',
            'logo-vercel','logo-vimeo','logo-vue','logo-whatsapp',
            'logo-windows','logo-wordpress','logo-xbox','logo-yahoo','logo-youtube',
        ];

        // Bouw alle icon-namen: outline-iconen krijgen suffix -outline, logo's staan al als volledige naam
        const ALL_ICONS = [
            ...ICONS_OUTLINE.map(n => n + '-outline'),
            ...ICONS_LOGO,
        ];

        // Nederlandse zoeksynoniemen per icoon
        const NL = {
            'accessibility-outline':['toegankelijkheid','rolstoel'],
            'add-outline':['toevoegen','plus','nieuw'],
            'add-circle-outline':['toevoegen','nieuw'],
            'airplane-outline':['vliegtuig','vliegen','vliegveld'],
            'alarm-outline':['alarm','wekker','herinnering'],
            'alert-outline':['waarschuwing','let op'],
            'alert-circle-outline':['waarschuwing','fout','probleem'],
            'albums-outline':['albums','foto collectie'],
            'american-football-outline':['american football','sport'],
            'analytics-outline':['analyse','statistieken','cijfers'],
            'aperture-outline':['lens','diafragma','camera'],
            'apps-outline':['apps','toepassingen','tegels','mobiel'],
            'archive-outline':['archief','opslaan'],
            'at-outline':['emailadres','@'],
            'attach-outline':['bijlage','vastmaken'],
            'backspace-outline':['verwijderen','wissen'],
            'bag-outline':['tas','winkelen'],
            'bag-add-outline':['tas toevoegen','winkelen'],
            'balloon-outline':['ballon','feest','verjaardag'],
            'ban-outline':['verbod','niet toegestaan','stop'],
            'bandage-outline':['verband','wond','ehbo','plakster'],
            'bar-chart-outline':['staafdiagram','statistiek','grafiek'],
            'barbell-outline':['halter','gewichtheffen','fitness','sport'],
            'barcode-outline':['barcode','streepjescode','scannen'],
            'baseball-outline':['honkbal','sport'],
            'basketball-outline':['basketbal','sport'],
            'battery-charging-outline':['batterij opladen','stroom'],
            'battery-dead-outline':['batterij leeg','lege batterij'],
            'battery-full-outline':['batterij vol','stroom'],
            'battery-half-outline':['batterij half'],
            'beaker-outline':['beker','wetenschap','laboratorium'],
            'bed-outline':['bed','slaap','slapen','ziekenhuis'],
            'beer-outline':['bier','kroeg','café','drank'],
            'bicycle-outline':['fiets','fietsen','sport','vervoer'],
            'bluetooth-outline':['bluetooth','verbinding','draadloos'],
            'boat-outline':['boot','schip','vaartuig','water','varen'],
            'body-outline':['lichaam','persoon','mens'],
            'bonfire-outline':['kampvuur','vuur','brand'],
            'book-outline':['boek','lezen','literatuur'],
            'bookmark-outline':['bladwijzer','opslaan','bewaren'],
            'bookmarks-outline':['bladwijzers','bewaard'],
            'bowling-ball-outline':['bowlen','sport'],
            'briefcase-outline':['koffer','werk','zakelijk','job'],
            'brush-outline':['penseel','schilderen','kunst','verf'],
            'bug-outline':['bug','fout','probleem','insect'],
            'build-outline':['bouwen','gereedschap','repareren'],
            'bulb-outline':['lamp','idee','licht','gloeilamp'],
            'bus-outline':['bus','openbaar vervoer','ov'],
            'business-outline':['bedrijf','gebouw','kantoor','organisatie'],
            'cafe-outline':['cafe','café','koffie','koffiehuis'],
            'calculator-outline':['rekenmachine','berekenen'],
            'calendar-outline':['agenda','kalender','datum','afspraak'],
            'calendar-clear-outline':['lege agenda','kalender'],
            'calendar-number-outline':['datum','kalender'],
            'call-outline':['telefoon','bellen','mobiel','telefoneren'],
            'camera-outline':['camera','foto','afbeelding'],
            'camera-reverse-outline':['selfie','camera wisselen'],
            'car-outline':['auto','voertuig','rijden','parkeren'],
            'car-sport-outline':['sportwagen','auto'],
            'card-outline':['betaalkaart','pas','bankpas'],
            'cart-outline':['winkelwagen','winkelen','kopen'],
            'cash-outline':['geld','contant','betalen','kosten'],
            'cellular-outline':['mobiel netwerk','4g','5g','bereik'],
            'chatbox-outline':['berichtenvak','chat','bericht'],
            'chatbox-ellipses-outline':['typen','chat'],
            'chatbubble-outline':['berichtenbel','gesprek','bericht'],
            'chatbubble-ellipses-outline':['typen','gesprek'],
            'chatbubbles-outline':['gesprekken','berichten'],
            'checkbox-outline':['selectievakje','aanvinken'],
            'checkmark-outline':['vinkje','akkoord','klaar'],
            'checkmark-circle-outline':['goedgekeurd','voltooid','klaar'],
            'checkmark-done-outline':['alles gedaan','voltooid'],
            'clipboard-outline':['klembord','notitie','plakken'],
            'close-outline':['sluiten','annuleren','x','verwijderen'],
            'close-circle-outline':['sluiten','annuleren'],
            'cloud-outline':['wolk','bewolkt','cloud'],
            'cloud-download-outline':['downloaden','cloud'],
            'cloud-upload-outline':['uploaden','cloud'],
            'code-outline':['code','programmeren','it'],
            'code-slash-outline':['code','html','programmeren'],
            'cog-outline':['tandwiel','instellingen','techniek'],
            'color-palette-outline':['kleur','palet','schilderen'],
            'compass-outline':['kompas','richting','navigeren'],
            'construct-outline':['constructie','bouwen','gereedschap'],
            'contrast-outline':['contrast','helderheid'],
            'copy-outline':['kopiëren','dupliceren','kopie'],
            'create-outline':['bewerken','aanpassen','potlood'],
            'crop-outline':['bijsnijden','knippen','uitknippen'],
            'cut-outline':['knippen','schaar'],
            'desktop-outline':['computer','bureau','scherm','pc'],
            'disc-outline':['schijf','cd','dvd','muziek'],
            'document-outline':['document','bestand'],
            'document-attach-outline':['document bijlage','bestand'],
            'document-lock-outline':['beveiligd document'],
            'document-text-outline':['document','tekst','bestand'],
            'documents-outline':['documenten','bestanden'],
            'download-outline':['downloaden','ophalen'],
            'duplicate-outline':['dupliceren','kopiëren'],
            'ear-outline':['oor','horen','luisteren'],
            'earth-outline':['aarde','wereld','globe'],
            'easel-outline':['schildersezel','kunst','presentatie'],
            'egg-outline':['ei','eten'],
            'enter-outline':['invoer','enter'],
            'exit-outline':['uitgang','verlaten'],
            'expand-outline':['uitvouwen','groter','volledig scherm'],
            'extension-puzzle-outline':['puzzel','uitbreiding','plugin'],
            'eye-outline':['oog','zien','bekijken'],
            'eye-off-outline':['verbergen','onzichtbaar','privé'],
            'eyedrop-outline':['pipet','kleur oppakken'],
            'fast-food-outline':['fastfood','snackbar','eten'],
            'female-outline':['vrouw','vrouwelijk'],
            'file-tray-outline':['postbak','inbox'],
            'filter-outline':['filter','sorteren'],
            'finger-print-outline':['vingerafdruk','inloggen','biometrie'],
            'fish-outline':['vis','vissen'],
            'fitness-outline':['fitness','sport','gezondheid'],
            'flag-outline':['vlag','markeren'],
            'flame-outline':['vuur','brandweer','brand','heet'],
            'flash-outline':['flits','bliksem','snel','energie'],
            'flask-outline':['kolf','wetenschap','laboratorium'],
            'flower-outline':['bloem','tuin','plant','natuur'],
            'folder-outline':['map','opslaan','bestanden'],
            'folder-open-outline':['map open','bestanden'],
            'football-outline':['voetbal','sport','bal'],
            'footsteps-outline':['voetafdrukken','stappen','wandelen','lopen'],
            'funnel-outline':['trechter','filter','sorteren'],
            'game-controller-outline':['spelcontroller','gaming','spel'],
            'gift-outline':['cadeau','gift','aanwezig','verjaardag'],
            'globe-outline':['wereld','website','internet','globe'],
            'golf-outline':['golf','sport'],
            'grid-outline':['raster','overzicht','tegels'],
            'hammer-outline':['hamer','klussen','gereedschap','bouwen'],
            'hand-left-outline':['hand links','stoppen','aanwijzen'],
            'hand-right-outline':['hand rechts','stoppen','wijzen'],
            'happy-outline':['blij','smiley','positief','lachen'],
            'hardware-chip-outline':['chip','processor','techniek','it'],
            'headset-outline':['koptelefoon','muziek','klantenservice'],
            'heart-outline':['hart','liefde','favoriet','zorg'],
            'heart-circle-outline':['hart','zorg','gezondheid'],
            'heart-dislike-outline':['niet leuk','dislike'],
            'heart-half-outline':['half hart','beoordeling'],
            'help-outline':['hulp','vraag','informatie'],
            'help-buoy-outline':['reddingsboei','hulp','water'],
            'help-circle-outline':['hulp','vraag','faq'],
            'home-outline':['huis','woning','thuis','wonen'],
            'hourglass-outline':['zandloper','wachten','tijd'],
            'ice-cream-outline':['ijsje','ijs','zomer'],
            'id-card-outline':['identiteitskaart','legitimatie','id','pas'],
            'image-outline':['afbeelding','foto','plaatje'],
            'images-outline':['afbeeldingen','foto\'s','galerij'],
            'information-outline':['informatie','info'],
            'information-circle-outline':['informatie','info','hulp'],
            'key-outline':['sleutel','toegang','wachtwoord','code'],
            'keypad-outline':['toetsenblok','pincode'],
            'language-outline':['taal','vertalen'],
            'laptop-outline':['laptop','computer','notebook'],
            'layers-outline':['lagen','ordenen','stapelen'],
            'leaf-outline':['blad','natuur','groen','milieu','duurzaam'],
            'library-outline':['bibliotheek','boeken'],
            'link-outline':['link','verbinding','url'],
            'list-outline':['lijst','overzicht'],
            'locate-outline':['lokaliseren','gps','positie'],
            'location-outline':['locatie','adres','plek','gps'],
            'lock-closed-outline':['slot','vergrendeld','beveiligd'],
            'lock-open-outline':['ontgrendeld','open','slot open'],
            'log-in-outline':['inloggen','aanmelden'],
            'log-out-outline':['uitloggen','afmelden'],
            'magnet-outline':['magneet'],
            'mail-outline':['email','e-mail','post','bericht','brief'],
            'mail-open-outline':['email geopend','gelezen','bericht'],
            'mail-unread-outline':['ongelezen mail','nieuw bericht'],
            'male-outline':['man','mannelijk'],
            'male-female-outline':['geslacht','gender'],
            'man-outline':['man','persoon'],
            'map-outline':['kaart','plattegrond','locatie','routekaart'],
            'medal-outline':['medaille','prijs','sport','kampioen'],
            'medkit-outline':['ehbo','eerste hulp','dokter','zorg','gezondheid'],
            'medical-outline':['medisch','ziekenhuis','arts','dokter'],
            'megaphone-outline':['megafoon','aankondiging','omroepen'],
            'menu-outline':['menu','navigatie','hamburgermenu'],
            'mic-outline':['microfoon','opnemen','geluid','spreken'],
            'mic-off-outline':['microfoon uit','stil'],
            'mirror-outline':['spiegel','omdraaien'],
            'moon-outline':['maan','nacht','donker'],
            'move-outline':['verplaatsen','slepen'],
            'musical-note-outline':['muziek','noot','liedje'],
            'musical-notes-outline':['muziek','noten','liedje','melodie'],
            'navigate-outline':['navigeren','richting','kompas'],
            'newspaper-outline':['krant','nieuws','artikel'],
            'notifications-outline':['meldingen','berichten','alerts','bel'],
            'notifications-off-outline':['meldingen uit','stilzetten'],
            'nuclear-outline':['nucleair','gevaar','radioactief'],
            'nutrition-outline':['voeding','gezond eten','maaltijd'],
            'open-outline':['openen','link','extern','website'],
            'options-outline':['opties','instellingen','meer'],
            'paper-plane-outline':['papieren vliegtuig','versturen','bericht'],
            'partly-sunny-outline':['gedeeltelijk bewolkt','bewolkt','weer'],
            'pause-outline':['pauzeren','stoppen'],
            'paw-outline':['poot','dier','huisdier','hond','kat'],
            'pencil-outline':['potlood','bewerken','schrijven'],
            'people-outline':['mensen','groep','vereniging','club','buurtbewoners'],
            'person-outline':['persoon','mens','gebruiker'],
            'person-add-outline':['persoon toevoegen','vriend'],
            'person-circle-outline':['contactpersoon','profiel','gebruiker'],
            'person-remove-outline':['persoon verwijderen'],
            'phone-landscape-outline':['telefoon liggend','mobiel'],
            'phone-portrait-outline':['telefoon','mobiel','smartphone','app'],
            'pie-chart-outline':['taartdiagram','statistiek','grafiek'],
            'pin-outline':['pin','locatie','vastmaken','pushpin'],
            'pint-outline':['pint','bier','glas','café'],
            'pizza-outline':['pizza','eten'],
            'planet-outline':['planeet','ruimte'],
            'podium-outline':['podium','spreken','presentatie','speech'],
            'power-outline':['aan uit','stroom','knop'],
            'pricetag-outline':['prijskaartje','prijs','aanbieding'],
            'pricetags-outline':['prijskaartjes','aanbiedingen'],
            'print-outline':['afdrukken','printer'],
            'prism-outline':['prisma','licht'],
            'pulse-outline':['hartslag','gezondheid','vitaal'],
            'push-outline':['pushmelding','notificatie'],
            'qr-code-outline':['qr-code','scannen','barcode'],
            'radio-outline':['radio','muziek','uitzending'],
            'rainy-outline':['regen','regenachtig','weer'],
            'reader-outline':['lezen','e-reader','artikel'],
            'receipt-outline':['bon','rekening','betaling','kassabon'],
            'recording-outline':['opnemen','video','record'],
            'refresh-outline':['vernieuwen','opnieuw laden'],
            'reload-outline':['herladen','vernieuwen'],
            'remove-circle-outline':['verwijderen','min'],
            'repeat-outline':['herhalen','opnieuw','loop'],
            'restaurant-outline':['restaurant','eten','horeca','diner'],
            'ribbon-outline':['lint','prijs','award','onderscheiding'],
            'rocket-outline':['raket','snel','lanceren'],
            'rose-outline':['roos','bloem','romantisch'],
            'sad-outline':['verdrietig','negatief','boos'],
            'save-outline':['opslaan','bewaren'],
            'scan-outline':['scannen','camera','qr'],
            'school-outline':['school','onderwijs','leren','klas'],
            'search-outline':['zoeken','zoekbalk','vergrootglas'],
            'send-outline':['versturen','verzenden','sturen'],
            'server-outline':['server','computers','hosting'],
            'settings-outline':['instellingen','configuratie','beheer'],
            'shapes-outline':['vormen','figuren'],
            'share-outline':['delen','doorsturen'],
            'share-social-outline':['sociaal media','delen'],
            'shield-outline':['schild','veiligheid','politie','bescherming','wijkagent'],
            'shield-checkmark-outline':['veilig','beschermd','beveiligd'],
            'shirt-outline':['shirt','kleding'],
            'shuffle-outline':['willekeurig','mixen'],
            'skull-outline':['schedel','gevaar','dood'],
            'snow-outline':['sneeuw','winter','sneeuwvlok'],
            'speedometer-outline':['snelheidsmeter','snelheid','tempo'],
            'star-outline':['ster','favoriet','beoordeling','uitgelicht'],
            'star-half-outline':['halve ster','beoordeling'],
            'stopwatch-outline':['stopwatch','timing','tijd meten'],
            'storefront-outline':['winkel','winkelpand','winkelfront'],
            'subway-outline':['metro','ondergronds','openbaar vervoer'],
            'sunny-outline':['zon','zonnig','lekker weer'],
            'swap-horizontal-outline':['wisselen','omwisselen'],
            'swap-vertical-outline':['wisselen','verticaal'],
            'telescope-outline':['telescoop','kijken','astronomie'],
            'tennisball-outline':['tennis','sport','bal'],
            'terminal-outline':['terminal','command line','it','programmeren'],
            'thermometer-outline':['thermometer','temperatuur','koorts'],
            'thumbs-down-outline':['duim omlaag','slecht','negatief'],
            'thumbs-up-outline':['duim omhoog','goed','positief'],
            'thunderstorm-outline':['onweer','bliksem','storm'],
            'ticket-outline':['kaartje','ticket','entree','evenement'],
            'time-outline':['tijd','klok','openingstijden','uur'],
            'timer-outline':['timer','aftellen'],
            'today-outline':['vandaag','datum'],
            'toggle-outline':['schakelaar','aan uit'],
            'trail-sign-outline':['wandelpad','wandelen','natuur','bordje'],
            'train-outline':['trein','spoor','station'],
            'transgender-outline':['transgender','gender'],
            'trash-outline':['prullenbak','afval','verwijderen','weggooien'],
            'trash-bin-outline':['prullenbak','afval','container','weggooien'],
            'trending-down-outline':['daling','neergang','omlaag'],
            'trending-up-outline':['stijging','groei','omhoog'],
            'trophy-outline':['trofee','prijs','winnaar','kampioen'],
            'tv-outline':['televisie','tv','scherm','kijken'],
            'umbrella-outline':['paraplu','regen'],
            'unlink-outline':['link verbreken','losgekoppeld'],
            'videocam-outline':['video','webcam','opnemen','film'],
            'videocam-off-outline':['camera uit','video uit'],
            'volume-high-outline':['geluid','volume','luid'],
            'volume-low-outline':['zacht','geluid laag'],
            'volume-medium-outline':['geluid middel'],
            'volume-mute-outline':['stil','geluid uit','mute'],
            'volume-off-outline':['geluid uit','stil'],
            'walk-outline':['wandelen','lopen','voetganger','stap'],
            'wallet-outline':['portemonnee','geld','betalen'],
            'warning-outline':['waarschuwing','gevaar','let op'],
            'watch-outline':['horloge','tijd'],
            'water-outline':['water','zee','rivier','vloeistof'],
            'wifi-outline':['wifi','draadloos','internet','verbinding'],
            'woman-outline':['vrouw','persoon'],
            'logo-facebook':['facebook','sociaal','social media'],
            'logo-instagram':['instagram','foto','social media'],
            'logo-twitter':['twitter','social media','x'],
            'logo-whatsapp':['whatsapp','bericht','chat','appje'],
            'logo-youtube':['youtube','video','kijken'],
            'logo-linkedin':['linkedin','zakelijk','werk','netwerken'],
            'logo-github':['github','code','programmeren'],
            'logo-google':['google','zoeken'],
            'logo-apple':['apple','iphone','ipad','mac'],
            'logo-android':['android','telefoon','google'],
            'logo-windows':['windows','microsoft','pc'],
            'logo-microsoft':['microsoft','windows'],
            'logo-wordpress':['wordpress','website','blog'],
            'logo-slack':['slack','werk','chat','berichten'],
            'logo-discord':['discord','gaming','chat','community'],
            'logo-paypal':['paypal','betalen','geld','transactie'],
            'logo-dropbox':['dropbox','opslaan','cloud','bestanden'],
            'logo-chrome':['chrome','browser','google'],
            'logo-firefox':['firefox','browser'],
            'logo-rss':['rss','feed','nieuws','abonneren'],
            'logo-snapchat':['snapchat','foto','social','verhalen'],
            'logo-pinterest':['pinterest','foto','inspiratie'],
            'logo-reddit':['reddit','forum','community'],
            'logo-twitch':['twitch','gaming','streaming','live'],
        };

        const catalog = overlay.querySelector('#practicalIconCatalog');
        const searchInput = overlay.querySelector('#practicalIconSearch');

        const renderCatalog = (filter) => {
            const q = (filter || '').toLowerCase().trim();
            const filtered = q ? ALL_ICONS.filter(n => {
                if (n.includes(q)) return true;
                const nl = NL[n];
                return nl && nl.some(kw => kw.includes(q));
            }) : ALL_ICONS;
            catalog.innerHTML = '';
            filtered.forEach(iconName => {
                const btn = document.createElement('button');
                btn.type = 'button';
                btn.className = 'practical-icon-option' + (iconName === currentIcon ? ' active' : '');
                btn.dataset.icon = iconName;
                btn.title = iconName;
                btn.innerHTML = '<ion-icon name="' + iconName + '"></ion-icon><span>' + iconName.replace(/-outline$/, '').replace(/^logo-/, '') + '</span>';
                btn.addEventListener('click', () => {
                    if (iconInput) iconInput.value = iconName;
                    catalog.querySelectorAll('.practical-icon-option').forEach(b => b.classList.remove('active'));
                    btn.classList.add('active');
                    const previewEl = overlay.querySelector('#practicalIconPreview');
                    const statusEl = overlay.querySelector('#practicalIconUploadStatus');
                    if (previewEl) previewEl.style.display = 'none';
                    if (statusEl) statusEl.textContent = '';
                });
                catalog.appendChild(btn);
            });
            if (!filtered.length) {
                catalog.innerHTML = '<p style="padding: 1rem; color: #999; font-size: 0.85rem;">Geen iconen gevonden voor "' + q + '".</p>';
            }
        };

        renderCatalog('');

        if (searchInput) {
            searchInput.addEventListener('input', () => renderCatalog(searchInput.value));
        }

        // Scroll het actieve icoon in beeld
        requestAnimationFrame(() => {
            const active = catalog.querySelector('.practical-icon-option.active');
            if (active) active.scrollIntoView({ block: 'nearest' });
        });

        // ── Foto-upload als icoon ─────────────────────────────────────────────
        const iconUploadInput = overlay.querySelector('#practicalIconUpload');
        const iconUploadStatus = overlay.querySelector('#practicalIconUploadStatus');
        const iconPreview = overlay.querySelector('#practicalIconPreview');

        if (currentIcon.startsWith('http') && iconPreview) {
            iconPreview.src = currentIcon;
            iconPreview.style.display = 'block';
            if (iconUploadStatus) iconUploadStatus.textContent = 'Eigen foto actief';
        }

        if (iconUploadInput) {
            iconUploadInput.addEventListener('change', async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                if (iconUploadStatus) iconUploadStatus.textContent = 'Bezig met uploaden…';
                try {
                    const compressed = await this.compressNewsImage(file);
                    const uploadRes = await fetch(`${this.apiBaseUrl}/upload/image`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${this.token}`
                        },
                        body: JSON.stringify({
                            imageData: compressed,
                            filename: `practical-icon-${Date.now()}.jpg`
                        })
                    });
                    if (!uploadRes.ok) throw new Error(`HTTP ${uploadRes.status}`);
                    const uploadJson = await uploadRes.json();
                    const imgUrl = uploadJson.imageUrl;
                    if (imgUrl && iconInput) {
                        iconInput.value = imgUrl;
                        if (iconPreview) { iconPreview.src = imgUrl; iconPreview.style.display = 'block'; }
                        if (iconUploadStatus) iconUploadStatus.textContent = 'Foto geüpload ✓';
                        catalog.querySelectorAll('.practical-icon-option').forEach(b => b.classList.remove('active'));
                    }
                } catch (err) {
                    if (iconUploadStatus) iconUploadStatus.textContent = 'Upload mislukt: ' + err.message;
                }
            });
        }
    }

    async savePractical(existingItem = null) {
        try {
            const modal = document.querySelector('.modal-overlay.practical-modal');
            const q = (sel) => modal?.querySelector(sel) || document.getElementById(sel.replace('#', ''));
            const titleEl = q('#practicalTitle');
            const subtitleEl = q('#practicalSubtitle');
            const iconEl = q('#practicalIcon');
            const typeEl = q('#practicalType');
            const phoneEl = q('#practicalPhone');
            const urlEl = q('#practicalUrl');
            const contentEl = q('#practicalDescription');
            const sortEl = q('#practicalSortOrder');
            const activeEl = q('#practicalActive');

            if (!titleEl) {
                this.showNotification('Formulier voor Praktisch niet gevonden.', 'error');
                return;
            }

            const title = titleEl.value.trim();
            if (!title) {
                this.showNotification('Titel is verplicht voor een tegel.', 'error');
                return;
            }

            const subtitle = subtitleEl?.value?.trim() || '';
            const icon = iconEl?.value?.trim() || 'information-circle-outline';
            const type = typeEl?.value || 'info';
            const phone = phoneEl?.value?.trim() || '';
            const website = urlEl?.value?.trim() || '';
            // Altijd telefoon en website opslaan als ingevuld (app toont ze altijd; bij type phone/link is de tegel ook klikbaar)
            const parts = [];
            if (phone) parts.push(phone);
            if (website) parts.push(website);
            const url = parts.length ? parts.join(', ') : '';
            const sort_order = parseInt(sortEl?.value || '0', 10) || 0;
            const is_active = !!activeEl?.checked;
            const content = (contentEl?.value ?? '').trim() || null;

            const body = {
                title,
                subtitle: subtitle || null,
                icon,
                content: content || null,
                type,
                url: url || null,
                sort_order,
                is_active
            };

            const isEdit = !!existingItem?.id;
            const urlEndpoint = isEdit
                ? `${this.apiBaseUrl}/admin/practical-info/${existingItem.id}`
                : `${this.apiBaseUrl}/admin/practical-info`;
            const method = isEdit ? 'PUT' : 'POST';

            const response = await fetch(urlEndpoint, {
                method,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.token}`
                },
                body: JSON.stringify(body)
            });

            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                this.showNotification('Opslaan mislukt: ' + (err.error || err.message || `status ${response.status}`), 'error');
                return;
            }

            this.showNotification('Praktische tegel opgeslagen', 'success');
            document.querySelector('.modal-overlay.practical-modal')?.remove();
            await this.loadPractical();
        } catch (error) {
            console.error('Error saving practical item:', error);
            this.showNotification('Fout bij opslaan praktische tegel.', 'error');
        }
    }

    async deletePractical(id) {
        if (!confirm('Weet je zeker dat je deze tegel wilt verwijderen?')) {
            return;
        }
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/practical-info/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${this.token}` }
            });
            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                alert('Verwijderen mislukt: ' + (err.error || err.message || `status ${response.status}`));
                return;
            }
            await this.loadPractical();
        } catch (error) {
            console.error('Error deleting practical item:', error);
            alert('Fout bij verwijderen praktische tegel.');
        }
    }

    async saveAfvalkalender() {
        const msgEl = document.getElementById('afvalkalenderMessage');
        if (msgEl) msgEl.textContent = '';
        const type = document.getElementById('afvalOudPapierType').value;
        const oudPapier = type === 'dates'
            ? {
                type: 'dates',
                dates: document.getElementById('afvalOudPapierDatesList').value.split('\n').map(s => this.afvalDateToIso(s.trim())).filter(Boolean)
            }
            : {
                type: 'recurring',
                weekday: parseInt(document.getElementById('afvalOudPapierWeekday').value, 10) || 2,
                interval_weeks: parseInt(document.getElementById('afvalOudPapierInterval').value, 10) || 6,
                first_date: this.afvalDateToIso(document.getElementById('afvalOudPapierFirstDate').value.trim()) || new Date().toISOString().slice(0, 10)
            };
        const extraText = document.getElementById('afvalContainersExtra').value.split('\n').map((line) => {
            const raw = line.trim();
            if (!raw) return '';
            const match = raw.match(/^(\S+)(?:\s+(groen|groene|grijs|grijze|extra))?$/i);
            if (!match) return '';
            const iso = this.afvalDateToIso(match[1]);
            if (!iso) return '';
            const label = match[2] ? match[2].toLowerCase() : '';
            return label && label !== 'extra' ? `${iso} ${label === 'groene' ? 'groen' : label === 'grijze' ? 'grijs' : label}` : iso;
        }).filter(Boolean);
        const skipText = (document.getElementById('afvalContainersSkip')?.value || '').split('\n').map(s => this.afvalDateToIso(s.trim())).filter(Boolean);
        const greenInEl = document.getElementById('afvalContainersGreenIn');
        const greenIn = greenInEl && greenInEl.value === 'odd' ? 'odd' : 'even';
        const even_label = greenIn === 'odd' ? 'grijs' : 'groen';
        const odd_label = even_label === 'groen' ? 'grijs' : 'groen';
        const containers = {
            weekday: parseInt(document.getElementById('afvalContainersWeekday').value, 10) || 5,
            extra_dates: extraText,
            skip_dates: skipText,
            even_label,
            odd_label
        };
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/afvalkalender`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.token}`
                },
                body: JSON.stringify({ oudPapier, containers })
            });
            if (!response.ok) {
                const err = await response.json().catch(() => ({}));
                throw new Error(err.error || err.message || 'Opslaan mislukt');
            }
            if (msgEl) {
                msgEl.textContent = 'Afvalkalender opgeslagen. De app toont de nieuwe datums na vernieuwen.';
                msgEl.className = 'form-message success';
            }
            this.showNotification('Afvalkalender opgeslagen. De app toont de nieuwe datums na vernieuwen.', 'success');
        } catch (error) {
            if (msgEl) {
                msgEl.textContent = 'Opslaan mislukt: ' + (error.message || error);
                msgEl.className = 'form-message error';
            }
            // Extra feedback als het message-element om wat voor reden dan ook niet zichtbaar is
            alert('Opslaan afvalkalender mislukt: ' + (error.message || error));
        }
    }

    async loadModerationNotificationEmail() {
        const input = document.getElementById('moderationNotificationEmail');
        if (!input) return;
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/settings/moderation-notification`, {
                headers: {
                    Authorization: `Bearer ${this.token}`,
                    'Content-Type': 'application/json',
                },
            });
            if (!response.ok) return;
            const data = await response.json();
            input.value = data.email || '';
        } catch (error) {
            console.warn('Kon moderation notification email niet laden:', error.message);
        }
    }

    async loadDorpsomroeper() {
        const enabledEl = document.getElementById('dorpsomroeperEnabled');
        const textEl = document.getElementById('dorpsomroeperText');
        const untilEl = document.getElementById('dorpsomroeperUntil');
        const sendPushEl = document.getElementById('dorpsomroeperSendPush');
        if (!enabledEl || !textEl || !untilEl) return;

        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/settings/dorpsomroeper`, {
                cache: 'no-store',
                headers: {
                    Authorization: `Bearer ${this.token}`,
                    'Content-Type': 'application/json',
                },
            });
            if (!response.ok) return;
            const data = await response.json();
            enabledEl.checked = data.enabled === true;
            textEl.value = data.text || '';
            untilEl.value = data.until || '';
            if (sendPushEl) sendPushEl.checked = false;
        } catch (error) {
            console.warn('Kon dorpsomroeper niet laden:', error.message);
        }
    }

    async saveDorpsomroeper() {
        const enabledEl = document.getElementById('dorpsomroeperEnabled');
        const textEl = document.getElementById('dorpsomroeperText');
        const untilEl = document.getElementById('dorpsomroeperUntil');
        const sendPushEl = document.getElementById('dorpsomroeperSendPush');
        const msgEl = document.getElementById('dorpsomroeperMsg');
        const saveBtn = document.getElementById('saveDorpsomroeperBtn');
        if (!enabledEl || !textEl || !untilEl) return;

        const enabled = enabledEl.checked;
        const sendPush = sendPushEl ? sendPushEl.checked : false;
        const text = (textEl.value || '').trim();
        const until = (untilEl.value || '').trim();

        if (enabled && !text) {
            if (msgEl) {
                msgEl.textContent = 'Voer tekst in voor een actieve mededeling.';
                msgEl.className = 'form-message error';
            }
            return;
        }

        if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.textContent = 'Opslaan…';
        }

        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/settings/dorpsomroeper`, {
                method: 'PUT',
                cache: 'no-store',
                headers: {
                    Authorization: `Bearer ${this.token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ enabled, text, until: until || null, sendPush }),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                throw new Error(data.message || data.error || `HTTP ${response.status}`);
            }
            if (sendPushEl) sendPushEl.checked = false;
            enabledEl.checked = data.enabled === true;
            if (msgEl) {
                if (!enabled) {
                    msgEl.textContent = 'Dorpsomroeper uitgeschakeld — mededeling verschijnt niet meer in de app.';
                } else if (sendPush && (data.pushSent || 0) > 0) {
                    msgEl.textContent = `Mededeling actief. Push verstuurd naar ${data.pushSent} apparaat(en).`;
                } else if (sendPush) {
                    msgEl.textContent = 'Mededeling opgeslagen. Geen push verstuurd (geen actieve apparaat-tokens).';
                    msgEl.className = 'form-message error';
                } else {
                    msgEl.textContent = 'Mededeling opgeslagen (alleen banner in de app).';
                }
                if (msgEl.className !== 'form-message error') {
                    msgEl.className = 'form-message success';
                }
            }
            const note = !enabled
                ? 'Dorpsomroeper uitgeschakeld'
                : sendPush && (data.pushSent || 0) > 0
                    ? `Dorpsomroeper actief — push naar ${data.pushSent} apparaat(en)`
                    : sendPush
                        ? 'Dorpsomroeper opgeslagen — geen push (geen tokens)'
                        : 'Dorpsomroeper opgeslagen';
            this.showNotification(note, sendPush && enabled && !(data.pushSent > 0) ? 'error' : 'success');
        } catch (error) {
            if (msgEl) {
                msgEl.textContent = 'Opslaan mislukt: ' + (error.message || error);
                msgEl.className = 'form-message error';
            }
            this.showNotification('Dorpsomroeper opslaan mislukt: ' + (error.message || error), 'error');
        } finally {
            if (saveBtn) {
                saveBtn.disabled = false;
                saveBtn.textContent = 'Opslaan';
            }
        }
    }

    async loadDashboardBanner() {
        const enabledEl = document.getElementById('dashboardBannerEnabled');
        const textEl = document.getElementById('dashboardBannerText');
        if (!enabledEl || !textEl) return;
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/settings/dashboard-banner`, {
                cache: 'no-store',
                headers: {
                    Authorization: `Bearer ${this.token}`,
                    'Content-Type': 'application/json',
                },
            });
            if (!response.ok) return;
            const data = await response.json();
            enabledEl.checked = data.enabled === true;
            textEl.value = data.text || '';
        } catch (error) {
            console.warn('Kon dashboardmelding niet laden:', error.message);
        }
    }

    async saveDashboardBanner() {
        const enabledEl = document.getElementById('dashboardBannerEnabled');
        const textEl = document.getElementById('dashboardBannerText');
        const msgEl = document.getElementById('dashboardBannerMsg');
        const saveBtn = document.getElementById('saveDashboardBannerBtn');
        if (!enabledEl || !textEl) return;

        const enabled = enabledEl.checked;
        const text = (textEl.value || '').trim();
        if (enabled && !text) {
            if (msgEl) {
                msgEl.textContent = 'Voer tekst in voor een actieve balk.';
                msgEl.className = 'form-message error';
            }
            return;
        }
        if (saveBtn) {
            saveBtn.disabled = true;
            saveBtn.textContent = 'Opslaan…';
        }
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/settings/dashboard-banner`, {
                method: 'PUT',
                cache: 'no-store',
                headers: {
                    Authorization: `Bearer ${this.token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ enabled, text }),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(data.message || data.error || `HTTP ${response.status}`);
            enabledEl.checked = data.enabled === true;
            if (msgEl) {
                msgEl.textContent = enabled
                    ? 'Balk staat aan in het organisatie-dashboard.'
                    : 'Balk uitgeschakeld.';
                msgEl.className = 'form-message success';
            }
            this.showNotification(enabled ? 'Dashboardmelding actief' : 'Dashboardmelding uit', 'success');
        } catch (error) {
            if (msgEl) {
                msgEl.textContent = 'Opslaan mislukt: ' + (error.message || error);
                msgEl.className = 'form-message error';
            }
            this.showNotification('Dashboardmelding opslaan mislukt: ' + (error.message || error), 'error');
        } finally {
            if (saveBtn) {
                saveBtn.disabled = false;
                saveBtn.textContent = 'Opslaan';
            }
        }
    }

    async saveModerationNotificationEmail() {
        const input = document.getElementById('moderationNotificationEmail');
        const msgEl = document.getElementById('moderationNotificationEmailMsg');
        if (!input) return;

        const email = (input.value || '').trim();
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
            if (msgEl) {
                msgEl.textContent = 'Voer een geldig e-mailadres in.';
                msgEl.className = 'form-message error';
            }
            return;
        }

        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/settings/moderation-notification`, {
                method: 'PUT',
                headers: {
                    Authorization: `Bearer ${this.token}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ email }),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                throw new Error(data.message || data.error || `HTTP ${response.status}`);
            }
            if (msgEl) {
                msgEl.textContent = email
                    ? 'Notificatie-adres opgeslagen.'
                    : 'Notificaties uitgeschakeld (geen adres ingesteld).';
                msgEl.className = 'form-message success';
            }
            this.showNotification(
                email ? 'Notificatie-adres opgeslagen' : 'Moderatie-mails uitgeschakeld',
                'success',
            );
        } catch (error) {
            if (msgEl) {
                msgEl.textContent = 'Opslaan mislukt: ' + (error.message || error);
                msgEl.className = 'form-message error';
            }
        }
    }

    async testModerationNotificationEmail() {
        const msgEl = document.getElementById('moderationNotificationEmailMsg');
        const btn = document.getElementById('testModerationNotificationEmailBtn');
        if (btn) btn.disabled = true;
        if (msgEl) {
            msgEl.textContent = 'Testmail versturen…';
            msgEl.className = 'form-message';
        }
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/settings/moderation-notification/test`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${this.token}`,
                    'Content-Type': 'application/json',
                },
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                throw new Error(data.message || data.error || `HTTP ${response.status}`);
            }
            if (msgEl) {
                msgEl.textContent = data.message || 'Testmail verstuurd.';
                msgEl.className = 'form-message success';
            }
            this.showNotification(data.message || 'Testmail verstuurd', 'success');
        } catch (error) {
            if (msgEl) {
                msgEl.textContent = 'Testmail mislukt: ' + (error.message || error);
                msgEl.className = 'form-message error';
            }
        } finally {
            if (btn) btn.disabled = false;
        }
    }

    async loadModeration() {
        try {
            this.updateSuperAdminUiVisibility();
            await this.loadModerationNotificationEmail();

            const container = document.getElementById('moderationContent');
            if (!container) return;

            container.innerHTML = '<div class="loading-spinner">Laden...</div>';

            const response = await fetch(`${this.apiBaseUrl}/admin/pending`, {
                headers: {
                    Authorization: `Bearer ${this.token}`,
                    'Content-Type': 'application/json',
                },
            });

            if (!response.ok) {
                container.innerHTML = '<p class="text-muted">Kon moderatiewachtrij niet laden.</p>';
                return;
            }

            const data = await response.json();
            const items = [];
            (data.organizations || []).forEach((o) => {
                items.push({
                    type: 'organization',
                    id: o.id,
                    title: o.name,
                    description: o.description || '',
                    author_name: o.contact_email || 'Organisatie-aanmelding',
                    created_at: o.created_at,
                });
            });
            (data.news || []).forEach((n) => {
                const author = [n.first_name, n.last_name].filter(Boolean).join(' ').trim();
                items.push({
                    type: 'news',
                    id: n.id,
                    title: n.name || n.title || 'Zonder titel',
                    description: n.description || '',
                    author_name: author || 'Onbekende auteur',
                    created_at: n.created_at,
                });
            });
            (data.events || []).forEach((ev) => {
                const author = [ev.first_name, ev.last_name].filter(Boolean).join(' ').trim();
                items.push({
                    type: 'event',
                    id: ev.id,
                    title: ev.name || ev.title || 'Zonder titel',
                    description: ev.description || '',
                    author_name: author || 'Onbekende organisator',
                    created_at: ev.created_at,
                });
            });

            this.displayModerationContent(items);
        } catch (error) {
            console.error('Error loading moderation content:', error);
            const el = document.getElementById('moderationContent');
            if (el) el.innerHTML = '<p class="text-muted">Fout bij laden moderatie content</p>';
        }
    }

    displayModerationContent(items) {
        const container = document.getElementById('moderationContent');
        if (!container) return;

        if (!items || items.length === 0) {
            container.innerHTML = `
                <div class="empty-state">
                    <i class="fas fa-check-circle"></i>
                    <h3>Alles is gemodereerd!</h3>
                    <p>Er is momenteel geen content die wacht op goedkeuring.</p>
                </div>
            `;
            return;
        }

        const typeLabel = (t) =>
            ({
                organization: 'Organisatie',
                news: 'Nieuws',
                event: 'Evenement',
            }[t] || t || 'Onbekend');

        const itemsHtml = items
            .map((item) => {
                const t = item.type || '';
                const title = this.escHtml(item.title || 'Geen titel');
                const desc = item.description ? this.escHtml(item.description) : '';
                const author = this.escHtml(item.author_name || 'Onbekende gebruiker');
                const typeNl = this.escHtml(typeLabel(t));
                return `
            <article class="moderation-item">
                <div class="moderation-item__head">
                    <div>
                        <h4 class="moderation-item__title">${title}</h4>
                        <p class="moderation-item__type">
                            <i class="fas fa-tag"></i>${typeNl}
                        </p>
                    </div>
                    <div class="moderation-item__actions">
                        ${
                            t === 'organization'
                                ? `<button type="button" class="btn btn-secondary btn-sm" onclick="admin.viewOrganization(${item.id})" title="Volledig organisatieprofiel bekijken">
                            <i class="fas fa-eye"></i> Preview
                        </button>`
                                : ''
                        }
                        <button type="button" class="btn-icon btn-approve" onclick="admin.approveContent('${t}', ${item.id})" title="Goedkeuren">
                            <i class="fas fa-check"></i>
                        </button>
                        <button type="button" class="btn-icon btn-reject" onclick="admin.rejectContent('${t}', ${item.id})" title="Afwijzen / verwijderen">
                            <i class="fas fa-times"></i>
                        </button>
                    </div>
                </div>
                ${
                    desc
                        ? `<div class="moderation-item__body"><p style="margin:0;">${desc}</p></div>`
                        : ''
                }
                <div class="moderation-item__meta">
                    <span><i class="fas fa-user"></i>${author}</span>
                    <span><i class="fas fa-clock"></i>${
                        item.created_at ? new Date(item.created_at).toLocaleDateString('nl-NL') : 'Onbekende datum'
                    }</span>
                </div>
            </article>`;
            })
            .join('');

        container.innerHTML = `
            <div class="moderation-header">
                <h3>Content wacht op moderatie (${items.length})</h3>
                <p>Beoordeel en goedkeur of wijs af.</p>
            </div>
            <div class="moderation-list">
            ${itemsHtml}
            </div>
        `;
    }

    /** Alias voor moderatie — zelfde view als bij Organisaties. */
    async previewOrganizationFromModeration(id) {
        return this.viewOrganization(id);
    }

    /** Organisatie bekijken: gegevens, volgers, nieuws en agenda. */
    async viewOrganization(id) {
        try {
            const response = await fetch(`${this.apiBaseUrl}/admin/organizations/${id}`, {
                headers: { Authorization: `Bearer ${this.token}` },
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok) {
                this.showNotification(data.error || data.message || 'Organisatie laden mislukt', 'error');
                return;
            }
            const org = data.organization;
            if (!org) {
                this.showNotification('Geen organisatiegegevens ontvangen', 'error');
                return;
            }

            const listOrg = Array.isArray(this.organizationsList)
                ? this.organizationsList.find((o) => Number(o.id) === Number(org.id))
                : null;
            const followersHint = listOrg?.followers_count;

            const h = (s) => this.escHtml(s == null ? '' : String(s));
            const escAttr = (s) =>
                String(s ?? '')
                    .replace(/&/g, '&amp;')
                    .replace(/"/g, '&quot;')
                    .replace(/</g, '&lt;');
            const block = (label, innerHtml) =>
                `<div class="moderation-org-preview-row"><strong>${h(label)}</strong><div>${innerHtml}</div></div>`;
            const textOrDash = (s) => {
                const t = (s == null ? '' : String(s)).trim();
                return t ? `<div class="rich-text-body">${formatRichTextForWeb(t)}</div>` : '<span class="text-muted">—</span>';
            };
            const linkOrDash = (url) => {
                const u = (url || '').trim();
                if (!u) return '<span class="text-muted">—</span>';
                return `<a href="${escAttr(u)}" target="_blank" rel="noopener noreferrer">${h(u)}</a>`;
            };
            const bcRaw = String(org.brand_color || '').trim();
            const bcCss = /^#[0-9A-Fa-f]{6}$/i.test(bcRaw) ? bcRaw : null;
            const brand = bcCss
                ? `<span style="display:inline-flex;align-items:center;gap:10px;"><span style="width:32px;height:32px;border-radius:8px;background:${bcCss};border:1px solid #ccc;"></span><code>${h(bcRaw)}</code></span>`
                : '<span class="text-muted">—</span>';
            const logoSection = org.logo_url
                ? `<div class="form-group" style="margin-top:1rem;"><label>Logo</label><img src="${escAttr(org.logo_url)}" alt="" style="max-height:120px;border-radius:8px;border:1px solid #eee;display:block;" loading="lazy" onerror="this.replaceWith(document.createTextNode('(logo niet te tonen)'))"></div>`
                : '';
            const statusNl = org.is_approved ? 'Goedgekeurd' : 'In afwachting';
            const created = org.created_at
                ? new Date(org.created_at).toLocaleString('nl-NL', { dateStyle: 'medium', timeStyle: 'short' })
                : '—';
            const orgId = Number(org.id);
            const followersLabel =
                typeof followersHint === 'number'
                    ? `Volgers (${followersHint})`
                    : 'Volgers';

            const profileHtml = `
                <div class="moderation-org-preview-grid">
                    ${block('Status', `<span class="status-badge ${org.is_approved ? 'status-published' : 'status-draft'}">${h(statusNl)}</span>`)}
                    ${block('Aangemeld', h(created))}
                    ${block('Naam', textOrDash(org.name))}
                    ${block('Categorie', textOrDash(orgCategoryLabel(org.category)))}
                    ${block('Ondernemer', org.is_ondernemer ? 'Ja' : 'Nee')}
                    ${block('Beschrijving', textOrDash(org.description))}
                    ${block('Bio', textOrDash(org.bio))}
                    ${block('E-mail', textOrDash(org.email))}
                    ${block('Website', linkOrDash(org.website))}
                    ${block('Telefoon', textOrDash(org.phone))}
                    ${block('WhatsApp', textOrDash(org.whatsapp))}
                    ${block('Adres', textOrDash(org.address))}
                    ${block('Facebook', linkOrDash(org.facebook))}
                    ${block('Instagram', linkOrDash(org.instagram))}
                    ${block('Twitter / X', linkOrDash(org.twitter))}
                    ${block('LinkedIn', linkOrDash(org.linkedin))}
                    ${block('Brandkleur', brand)}
                </div>
                ${logoSection}
                <div class="form-group" style="margin-top:1rem;">
                    <label>Privacyverklaring</label>
                    ${textOrDash(org.privacy_statement)}
                </div>`;

            const modal = document.createElement('div');
            modal.className = 'modal-overlay';
            modal.style.display = 'flex';
            modal.innerHTML = `
                <div class="modal-content modal-large moderation-org-preview-modal">
                    <div class="modal-header">
                        <h3><i class="fas fa-eye" style="margin-right:8px;"></i> ${h(org.name || 'Organisatie')}</h3>
                        <button type="button" class="modal-close" data-org-preview-close aria-label="Sluiten"><i class="fas fa-times"></i></button>
                    </div>
                    <div class="modal-body" style="max-height:72vh;overflow-y:auto;">
                        <p class="text-muted" style="margin-bottom:0.75rem;font-size:0.9rem;">ID ${h(String(org.id))}</p>
                        <div class="org-view-tabs" role="tablist">
                            <button type="button" class="org-tab-btn active" data-org-tab="profile" data-org-id="${orgId}">Gegevens</button>
                            <button type="button" class="org-tab-btn" data-org-tab="followers" data-org-id="${orgId}">${h(followersLabel)}</button>
                            <button type="button" class="org-tab-btn" data-org-tab="news" data-org-id="${orgId}">Nieuws</button>
                            <button type="button" class="org-tab-btn" data-org-tab="events" data-org-id="${orgId}">Agenda</button>
                        </div>
                        <div id="org-tab-profile" class="org-tab-pane active">${profileHtml}</div>
                        <div id="org-tab-followers" class="org-tab-pane"></div>
                        <div id="org-tab-news" class="org-tab-pane"></div>
                        <div id="org-tab-events" class="org-tab-pane"></div>
                    </div>
                    <div class="modal-footer">
                        <button type="button" class="btn btn-secondary" data-org-preview-close>Sluiten</button>
                        <button type="button" class="btn btn-primary" data-org-preview-edit data-org-id="${orgId}">Bewerken</button>
                    </div>
                </div>`;
            document.body.appendChild(modal);
            const close = () => modal.remove();
            modal.querySelectorAll('[data-org-preview-close]').forEach((el) => el.addEventListener('click', close));
            modal.querySelector('[data-org-preview-edit]')?.addEventListener('click', () => {
                close();
                void this.editOrganization(orgId);
            });
            modal.addEventListener('click', (e) => {
                if (e.target === modal) close();
            });
            modal.querySelector('.modal-content')?.addEventListener('click', (e) => e.stopPropagation());
            modal.querySelectorAll('.org-tab-btn').forEach((btn) => {
                btn.addEventListener('click', () => {
                    const tab = btn.getAttribute('data-org-tab');
                    if (tab) this.switchOrgTab(tab, orgId, modal);
                });
            });
        } catch (error) {
            console.error('viewOrganization:', error);
            this.showNotification('Fout bij laden van organisatie', 'error');
        }
    }

    // User management methods
    async viewUser(id) {
        try {
            let user = this.findUserById(id, this.allUsersCache);
            if (!user) {
                const response = await fetch(`${this.apiBaseUrl}/admin/users?limit=5000`, {
                    headers: {
                        'Authorization': `Bearer ${this.token}`
                    }
                });

                if (response.ok) {
                    const data = await response.json();
                    user = this.findUserById(id, data.users);
                } else {
                    this.showNotification('Fout bij ophalen gebruikersgegevens', 'error');
                    return;
                }
            }
            if (user) {
                this.showUserModal(user);
            } else {
                this.showNotification('Gebruiker niet gevonden in de lijst. Vernieuw de pagina of controleer rechten.', 'error');
            }
        } catch (error) {
            console.error('Error getting user details:', error);
            this.showNotification('Fout bij ophalen gebruikersgegevens', 'error');
        }
    }

    showUserModal(user) {
        const modal = document.createElement('div');
        modal.className = 'modal-overlay';
        const uid = user.id;
        modal.innerHTML = `
            <div class="modal-content">
                <div class="modal-header">
                    <h3>Gebruikersprofiel</h3>
                    <button type="button" class="modal-close" aria-label="Sluiten">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
                <div class="modal-body">
                    <div class="user-profile">
                        <div class="profile-avatar">
                            ${user.profile_image_url && user.profile_image_url !== '' ? 
                                `<img src="${user.profile_image_url}" alt="Profielfoto" class="profile-img">` : 
                                `<div class="profile-placeholder">
                                    <i class="fas fa-user"></i>
                                </div>`
                            }
                        </div>
                        <div class="profile-info">
                            <h4>${user.first_name} ${user.last_name}</h4>
                            <div class="profile-details">
                                <div class="detail-row">
                                    <label>ID:</label>
                                    <span>${user.id}</span>
                                </div>
                                <div class="detail-row">
                                    <label>E-mail:</label>
                                    <span>${user.email}</span>
                                </div>
                                <div class="detail-row">
                                    <label>Telefoon:</label>
                                    <span>${user.phone || 'Niet opgegeven'}</span>
                                </div>
                                <div class="detail-row">
                                    <label>Relatie met Holwert:</label>
                                    <span>${this.escHtml(this.relationshipLabel(user))}</span>
                                </div>
                                <div class="detail-row">
                                    <label>Accountrol:</label>
                                    <span class="role-badge role-${user.role}">${this.escHtml(this.userRoleLabel(user))}</span>
                                </div>
                                <div class="detail-row">
                                    <label>Status:</label>
                                    <span class="status-badge status-${user.is_active ? 'active' : 'inactive'}">${user.is_active ? 'Actief' : 'Inactief'}</span>
                                </div>
                                <div class="detail-row">
                                    <label>App-versie:</label>
                                    <span>${formatUserAppClientSummary(user)}${user.last_app_version_at ? ` <span class="text-muted">(laatst gezien ${new Date(user.last_app_version_at).toLocaleString('nl-NL')})</span>` : ''}</span>
                                </div>
                                <div class="detail-row">
                                    <label>Platform:</label>
                                    <span>${formatAppPlatformLabel(user.last_app_platform) || 'Onbekend'}</span>
                                </div>
                                <div class="detail-row">
                                    <label>Geregistreerd:</label>
                                    <span>${new Date(user.created_at).toLocaleDateString('nl-NL')} om ${new Date(user.created_at).toLocaleTimeString('nl-NL')}</span>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary js-user-view-close">Sluiten</button>
                    <button type="button" class="btn btn-primary js-user-view-edit">Bewerken</button>
                </div>
            </div>
        `;
        modal.style.display = 'flex';
        document.body.appendChild(modal);
        const close = () => modal.remove();
        modal.querySelector('.modal-close')?.addEventListener('click', close);
        modal.querySelector('.js-user-view-close')?.addEventListener('click', close);
        modal.querySelector('.js-user-view-edit')?.addEventListener('click', () => {
            close();
            this.editUser(uid);
        });
        modal.addEventListener('click', (e) => {
            if (e.target === modal) close();
        });
    }

    async editUser(id) {
        try {
            let user = this.findUserById(id, this.allUsersCache);
            if (!user) {
                const response = await fetch(`${this.apiBaseUrl}/admin/users?limit=5000`, {
                    headers: {
                        'Authorization': `Bearer ${this.token}`
                    }
                });

                if (response.ok) {
                    const data = await response.json();
                    user = this.findUserById(id, data.users);
                } else {
                    this.showNotification('Fout bij ophalen gebruikersgegevens', 'error');
                    return;
                }
            }
            if (user) {
                await this.ensureOrganizationsListForUsers();
                this.showEditUserModal(user);
            } else {
                this.showNotification('Gebruiker niet gevonden in de lijst. Vernieuw de pagina of controleer rechten.', 'error');
            }
        } catch (error) {
            console.error('Error getting user details:', error);
            this.showNotification('Fout bij ophalen gebruikersgegevens', 'error');
        }
    }

    showEditUserModal(user) {
        const modal = document.createElement('div');
        modal.className = 'modal-overlay';
        const userId = user.id;
        const isSuperAdmin = String(this.currentUser?.role || '').trim().toLowerCase() === 'superadmin';
        const inferredOrg = this.inferOrgLinkForUser(user);
        const orgSelectId = user.organization_id ?? inferredOrg?.id ?? null;
        const orgLinkHint = !user.organization_id && inferredOrg
            ? this.modalIntro(`Dit account hoort waarschijnlijk bij «${String(inferredOrg.name || '').replace(/</g, '&lt;')}». Kies die organisatie hieronder en sla op om de koppeling vast te leggen.`, { warn: true })
            : '';
        modal.innerHTML = `
            <div class="modal-content modal-large" id="editUserModalRoot">
                <div class="modal-header">
                    <h3>Gebruiker Bewerken</h3>
                    <button type="button" class="modal-close" aria-label="Sluiten">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
                <div class="modal-body">
                    <form id="editUserForm" class="edit-form">
                        <div class="form-row">
                            <div class="form-group">
                                <label for="editFirstName">Voornaam *</label>
                                <input type="text" id="editFirstName" name="first_name" value="${user.first_name}" required>
                            </div>
                            <div class="form-group">
                                <label for="editLastName">Achternaam *</label>
                                <input type="text" id="editLastName" name="last_name" value="${user.last_name}" required>
                            </div>
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label for="editEmail">E-mail *</label>
                                <input type="email" id="editEmail" name="email" value="${user.email}" required>
                            </div>
                            <div class="form-group">
                                <label for="editPhone">Telefoon</label>
                                <input type="tel" id="editPhone" name="phone" value="${user.phone || ''}">
                            </div>
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label for="editRole">Rol</label>
                                <select id="editRole" name="role">
                                    <option value="user" ${user.role === 'user' ? 'selected' : ''}>Gebruiker</option>
                                    <option value="admin" ${user.role === 'admin' ? 'selected' : ''}>Admin</option>
                                    <option value="superadmin" ${user.role === 'superadmin' ? 'selected' : ''}>Super Admin</option>
                                </select>
                            </div>
                            <div class="form-group">
                                <label for="editStatus">Status</label>
                                <select id="editStatus" name="is_active">
                                    <option value="true" ${user.is_active ? 'selected' : ''}>Actief</option>
                                    <option value="false" ${!user.is_active ? 'selected' : ''}>Inactief</option>
                                </select>
                            </div>
                        </div>
                        ${orgLinkHint}
                        <div class="form-group">
                            <label for="editOrganizationId">Organisatie (dashboard)</label>
                            <select id="editOrganizationId" name="organization_id">
                                ${this.buildOrganizationSelectHtml(orgSelectId)}
                            </select>
                            <span class="form-hint">Voor dashboard-inlog: juiste organisatie kiezen en rol «Gebruiker» laten staan.</span>
                        </div>
                        <div class="form-group">
                            <label for="editRelationship">Relatie met Holwert</label>
                            <select id="editRelationship" name="relationship_with_holwert">
                                ${this.relationshipOptionsHtml(user.relationship_with_holwert)}
                            </select>
                            <span class="form-hint">Dit vult iemand in bij het aanmaken van een app-account: inwoner, oud-inwoner, vakantiewoning, geïnteresseerde of toerist.</span>
                        </div>
                        ${isSuperAdmin ? `
                        <div class="form-group">
                            <label for="editPassword">Nieuw wachtwoord</label>
                            <input type="password" id="editPassword" name="password" minlength="6" autocomplete="new-password" placeholder="Leeg laten = ongewijzigd">
                            <span class="form-hint">Minimaal 6 tekens. Alleen invullen als je het wachtwoord wilt vervangen. Dit geldt voor app-accounts, organisatie-inlog en beheerders.</span>
                        </div>` : ''}
                        <div class="form-group">
                            <label>Profielfoto</label>
                            <div class="profile-image-section">
                                <div class="current-image">
                                    <label>Huidige foto:</label>
                                    <div class="current-image-preview">
                                        ${user.profile_image_url && user.profile_image_url !== '' ? 
                                            `<img src="${user.profile_image_url}" alt="Huidige foto" class="preview-img">` : 
                                            `<div class="preview-placeholder">
                                                <i class="fas fa-user"></i>
                                                <span>Geen foto</span>
                                            </div>`
                                        }
                                    </div>
                                </div>
                                <div class="image-options">
                                    <div class="option-tabs">
                                        <button type="button" class="tab-btn active" data-image-tab="url">URL</button>
                                        <button type="button" class="tab-btn" data-image-tab="upload">Upload</button>
                                    </div>
                                    <div class="tab-content">
                                        <div id="url-tab" class="tab-pane active">
                                            <input type="url" id="editProfileImage" name="profile_image_url" value="${user.profile_image_url || ''}" placeholder="https://...">
                                        </div>
                                        <div id="upload-tab" class="tab-pane">
                                            <input type="file" id="profileImageUpload" name="profile_image_file" accept="image/*">
                                            <div id="uploadPreview" class="upload-preview" style="display: none;">
                                                <img id="uploadedImagePreview" src="" alt="Preview" class="preview-img">
                                                <button type="button" class="btn btn-sm btn-secondary js-clear-upload-preview">Verwijder</button>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </form>
                </div>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary js-edit-user-cancel">Annuleren</button>
                    <button type="button" class="btn btn-primary js-edit-user-save">Opslaan</button>
                </div>
            </div>
        `;
        modal.style.display = 'flex';
        document.body.appendChild(modal);
        const closeEdit = () => modal.remove();
        modal.querySelector('.modal-close')?.addEventListener('click', closeEdit);
        modal.querySelector('.js-edit-user-cancel')?.addEventListener('click', closeEdit);
        modal.querySelector('.js-edit-user-save')?.addEventListener('click', () => this.saveUserChanges(userId));
        modal.querySelectorAll('[data-image-tab]').forEach((btn) => {
            btn.addEventListener('click', () => this.switchImageTab(btn.getAttribute('data-image-tab')));
        });
        modal.querySelector('#profileImageUpload')?.addEventListener('change', (e) => this.previewUploadedImage(e.target));
        modal.querySelector('.js-clear-upload-preview')?.addEventListener('click', () => this.clearUploadPreview());
        modal.addEventListener('click', (e) => {
            if (e.target === modal) closeEdit();
        });
    }

    changeUserRole(id) {
        const u = this.findUserById(id, this.allUsersCache);
        const r = u && u.role != null ? u.role : '';
        this.showNotification(
            `Rol wijzigen: gebruik de knop «Bewerken» (potlood). Huidige rol: ${r || '—'}.`,
            'info'
        );
    }

    async toggleUserStatus(id, isActive) {
        if (!this.token) {
            this.showNotification('Niet ingelogd.', 'error');
            return;
        }
        const next = !Boolean(isActive);
        try {
            const res = await fetch(`${this.apiBaseUrl}/admin/users/${id}`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.token}`
                },
                body: JSON.stringify({ is_active: next })
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                this.showNotification(data.message || data.error || `Status bijwerken mislukt (${res.status})`, 'error');
                return;
            }
            this.showNotification(next ? 'Gebruiker geactiveerd' : 'Gebruiker gedeactiveerd', 'success');
            this.loadUsers();
        } catch (e) {
            console.error(e);
            this.showNotification('Status bijwerken mislukt.', 'error');
        }
    }

    async deleteUser(id) {
        if (!this.token) {
            this.showNotification('Niet ingelogd.', 'error');
            return;
        }
        if (!confirm('Deze gebruiker definitief verwijderen? Dit kan niet ongedaan worden.')) {
            return;
        }
        try {
            const res = await fetch(`${this.apiBaseUrl}/admin/users/${id}`, {
                method: 'DELETE',
                headers: { 'Authorization': `Bearer ${this.token}` }
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                this.showNotification(data.message || data.error || `Verwijderen mislukt (${res.status})`, 'error');
                return;
            }
            this.showNotification('Gebruiker verwijderd', 'success');
            this.loadUsers();
        } catch (e) {
            console.error(e);
            this.showNotification('Verwijderen mislukt.', 'error');
        }
    }

    async saveUserChanges(userId) {
        try {
            // Check if token is still valid
            if (!this.token) {
                this.showNotification('Sessie verlopen. Log opnieuw in.', 'error');
                this.showLoginScreen();
                return;
            }

            const form = document.getElementById('editUserForm');
            const formData = new FormData(form);
            
            // Check if we have an uploaded file
            const uploadedFile = document.getElementById('profileImageUpload').files[0];
            let profileImageUrl = formData.get('profile_image_url') || null;
            
            // If file is uploaded, compress and convert to base64
            if (uploadedFile) {
                try {
                    const compressedBase64 = await this.compressAndConvertToBase64(uploadedFile);
                    profileImageUrl = compressedBase64;
                    console.log('File compressed and converted to base64, length:', compressedBase64.length);
                    
                    // Check if still too large (4MB limit for safety)
                    if (compressedBase64.length > 4 * 1024 * 1024) {
                        this.showNotification('Afbeelding is te groot. Kies een kleinere afbeelding.', 'error');
                        return;
                    }
                } catch (error) {
                    console.error('Error processing image:', error);
                    this.showNotification('Fout bij verwerken van afbeelding', 'error');
                    return;
                }
            }
            
            const userData = {
                first_name: formData.get('first_name'),
                last_name: formData.get('last_name'),
                email: formData.get('email'),
                phone: formData.get('phone') || null,
                role: formData.get('role'),
                is_active: formData.get('is_active') === 'true',
                profile_image_url: profileImageUrl,
                relationship_with_holwert: document.getElementById('editRelationship')?.value || null
            };
            const newPassword = String(document.getElementById('editPassword')?.value || '');
            if (newPassword.trim()) {
                if (newPassword.length < 6) {
                    this.showNotification('Het wachtwoord moet minimaal 6 tekens zijn.', 'error');
                    return;
                }
                userData.password = newPassword;
            }
            const orgEl = document.getElementById('editOrganizationId');
            if (orgEl) {
                const v = orgEl.value;
                if (v === '') userData.organization_id = null;
                else {
                    const n = parseInt(v, 10);
                    userData.organization_id = Number.isNaN(n) ? null : n;
                }
            }

            console.log('Saving user data:', { ...userData, password: userData.password ? '(nieuw)' : undefined, profile_image_url: profileImageUrl ? 'base64 data' : null });
            console.log('API URL:', `${this.apiBaseUrl}/admin/users/${userId}`);
            console.log('Token:', this.token ? 'Present' : 'Missing');

            const response = await fetch(`${this.apiBaseUrl}/admin/users/${userId}`, {
                method: 'PUT',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.token}`
                },
                body: JSON.stringify(userData)
            });

            console.log('Response status:', response.status);
            console.log('Response headers:', Object.fromEntries(response.headers.entries()));

            if (response.ok) {
                const result = await response.json();
                console.log('Update successful:', result);
                this.showNotification('Gebruiker succesvol bijgewerkt', 'success');
                document.getElementById('editUserModalRoot')?.closest('.modal-overlay')?.remove();
                this.loadUsers(); // Refresh the users list
            } else {
                let errorMessage = 'Onbekende fout';
                try {
                    const error = await response.json();
                    console.error('Update error response:', error);
                    errorMessage = error.message || error.error || 'Onbekende fout';
                } catch (parseError) {
                    console.error('Error parsing response:', parseError);
                    errorMessage = `HTTP ${response.status}: ${response.statusText}`;
                }
                this.showNotification(`Fout bij bijwerken: ${errorMessage}`, 'error');
            }
        } catch (error) {
            console.error('Error updating user:', error);
            this.showNotification('Fout bij bijwerken gebruiker', 'error');
        }
    }


    fileToBase64(file) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.readAsDataURL(file);
            reader.onload = () => resolve(reader.result);
            reader.onerror = error => reject(error);
        });
    }

    compressAndConvertToBase64(file) {
        return new Promise((resolve, reject) => {
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            const img = new Image();
            
            img.onload = () => {
                // Calculate new dimensions (max 48x48 for extremely small files to fit VARCHAR(500))
                const maxSize = 48;
                let { width, height } = img;
                
                if (width > height) {
                    if (width > maxSize) {
                        height = (height * maxSize) / width;
                        width = maxSize;
                    }
                } else {
                    if (height > maxSize) {
                        width = (width * maxSize) / height;
                        height = maxSize;
                    }
                }
                
                // Set canvas dimensions
                canvas.width = width;
                canvas.height = height;
                
                // Draw and compress
                ctx.drawImage(img, 0, 0, width, height);
                
                // Convert to base64 with extreme compression (0.2 quality for extremely small files)
                const compressedBase64 = canvas.toDataURL('image/jpeg', 0.2);
                resolve(compressedBase64);
            };
            
            img.onerror = () => reject(new Error('Failed to load image'));
            img.src = URL.createObjectURL(file);
        });
    }

    async compressEventImage(file) {
        const compressed = await this.compressPhotoImage(file, { maxSize: 1600, quality: 0.72 });
        return compressed.dataUrl;
    }

    async previewEventImage(input) {
        const file = input.files[0];
        if (file) {
            try {
                const compressedBase64 = await this.compressEventImage(file);
                const previewDiv = document.getElementById('evImagePreview');
                const previewImg = document.getElementById('evImagePreviewImg');
                if (previewDiv && previewImg) {
                    previewImg.src = compressedBase64;
                    previewDiv.style.display = 'block';
                }
            } catch (error) {
                console.error('Error previewing image:', error);
                this.showNotification('Fout bij voorvertoning afbeelding', 'error');
            }
        }
    }

    clearEventImagePreview() {
        const input = document.getElementById('evImage');
        const previewDiv = document.getElementById('evImagePreview');
        if (input) input.value = '';
        if (previewDiv) previewDiv.style.display = 'none';
    }

    switchImageTab(tab) {
        const root = document.getElementById('editUserModalRoot');
        if (!root) return;
        root.querySelectorAll('.tab-btn').forEach((btn) => btn.classList.remove('active'));
        root.querySelectorAll('.tab-pane').forEach((pane) => pane.classList.remove('active'));
        const selBtn = root.querySelector(`[data-image-tab="${tab}"]`);
        if (selBtn) selBtn.classList.add('active');
        const pane = root.querySelector(`#${tab}-tab`);
        if (pane) pane.classList.add('active');
    }

    async previewUploadedImage(input) {
        const file = input.files[0];
        if (file) {
            try {
                // Use compressed version for preview too
                const compressedBase64 = await this.compressAndConvertToBase64(file);
                document.getElementById('uploadedImagePreview').src = compressedBase64;
                document.getElementById('uploadPreview').style.display = 'block';
            } catch (error) {
                console.error('Error previewing image:', error);
                // Fallback to original method
                const reader = new FileReader();
                reader.onload = (e) => {
                    document.getElementById('uploadedImagePreview').src = e.target.result;
                    document.getElementById('uploadPreview').style.display = 'block';
                };
                reader.readAsDataURL(file);
            }
        }
    }

    clearUploadPreview() {
        document.getElementById('profileImageUpload').value = '';
        document.getElementById('uploadPreview').style.display = 'none';
    }

    // Color picker functions
    updateColorFromHex(hexValue) {
        // Validate hex color
        if (/^#[0-9A-F]{6}$/i.test(hexValue)) {
            document.getElementById('editOrgBrandColor').value = hexValue;
            document.getElementById('editOrgBrandColorHex').value = hexValue;
        } else {
            this.showNotification('Ongeldige hex kleur. Gebruik formaat #RRGGBB', 'error');
        }
    }

    // ===== ORGANIZATION TAB MANAGEMENT =====
    switchOrgTab(tabName, orgId, root = document) {
        const scope = root || document;
        scope.querySelectorAll('.org-tab-btn').forEach((btn) => btn.classList.remove('active'));
        scope.querySelectorAll('.org-tab-pane').forEach((pane) => pane.classList.remove('active'));

        const tabBtn = scope.querySelector(`.org-tab-btn[data-org-tab="${tabName}"]`);
        const tabPane = scope.querySelector(`#org-tab-${tabName}`);
        tabBtn?.classList.add('active');
        tabPane?.classList.add('active');

        this.loadOrgTabContent(tabName, orgId, tabPane);
    }

    async loadOrgTabContent(tabName, orgId, tabPane) {
        if (!tabPane) {
            tabPane = document.getElementById(`org-tab-${tabName}`);
        }
        if (!tabPane) return;

        switch (tabName) {
            case 'news':
                await this.loadOrgNews(orgId, tabPane);
                break;
            case 'events':
                await this.loadOrgEvents(orgId, tabPane);
                break;
            case 'followers':
                await this.loadOrgFollowers(orgId, tabPane);
                break;
            case 'profile':
            default:
                break;
        }
    }

    async loadOrgNews(orgId, tabPane) {
        try {
            tabPane.innerHTML = `
                <div class="tab-loading">
                    <i class="fas fa-spinner fa-spin"></i>
                    <span>Nieuws laden...</span>
                </div>
            `;

            const response = await fetch(`${this.apiBaseUrl}/admin/news?organization_id=${orgId}&limit=100`, {
                headers: {
                    'Authorization': `Bearer ${this.token}`
                }
            });

            if (response.ok) {
                const data = await response.json();
                this.displayOrgNews(data.news || [], tabPane);
            } else {
                tabPane.innerHTML = '<p>Fout bij laden nieuws.</p>';
            }
        } catch (error) {
            console.error('Error loading org news:', error);
            tabPane.innerHTML = '<p>Fout bij laden nieuws.</p>';
        }
    }

    async loadOrgEvents(orgId, tabPane) {
        try {
            tabPane.innerHTML = `
                <div class="tab-loading">
                    <i class="fas fa-spinner fa-spin"></i>
                    <span>Events laden...</span>
                </div>
            `;

            const response = await fetch(`${this.apiBaseUrl}/admin/events?organization_id=${orgId}&limit=100`, {
                headers: {
                    'Authorization': `Bearer ${this.token}`
                }
            });

            if (response.ok) {
                const data = await response.json();
                this.displayOrgEvents(data.events || [], tabPane);
            } else {
                tabPane.innerHTML = '<p>Fout bij laden events.</p>';
            }
        } catch (error) {
            console.error('Error loading org events:', error);
            tabPane.innerHTML = '<p>Fout bij laden events.</p>';
        }
    }

    async loadOrgFollowers(orgId, tabPane) {
        try {
            tabPane.innerHTML = `
                <div class="tab-loading">
                    <i class="fas fa-spinner fa-spin"></i>
                    <span>Volgers laden...</span>
                </div>
            `;

            const response = await fetch(`${this.apiBaseUrl}/admin/organizations/${orgId}/followers`, {
                headers: {
                    'Authorization': `Bearer ${this.token}`
                }
            });

            if (response.ok) {
                const data = await response.json();
                this.displayOrgFollowers(data.followers || [], data.count, tabPane);
            } else {
                tabPane.innerHTML = '<p>Fout bij laden volgers.</p>';
            }
        } catch (error) {
            console.error('Error loading org followers:', error);
            tabPane.innerHTML = '<p>Fout bij laden volgers.</p>';
        }
    }

    displayOrgNews(news, tabPane) {
        if (news.length === 0) {
            tabPane.innerHTML = '<p>Geen nieuws gevonden voor deze organisatie.</p>';
            return;
        }

        tabPane.innerHTML = `
            <div class="org-content-list">
                ${news.map(article => `
                    <div class="content-item">
                        <div class="content-header">
                            <h5>${article.title}</h5>
                            <span class="content-status status-active">
                                Gepubliceerd
                            </span>
                        </div>
                        <div class="content-meta">
                            <small>${this.formatNewsArticleDate(article)}</small>
                        </div>
                        <div class="content-actions">
                            <button class="btn btn-sm btn-primary" onclick="admin.viewNews(${article.id})">
                                <i class="fas fa-eye"></i> Bekijken
                            </button>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    }

    displayOrgEvents(events, tabPane) {
        if (events.length === 0) {
            tabPane.innerHTML = '<p>Geen events gevonden voor deze organisatie.</p>';
            return;
        }

        tabPane.innerHTML = `
            <div class="org-content-list">
                ${events.map(event => `
                    <div class="content-item">
                        <div class="content-header">
                            <h5>${event.title}</h5>
                            <span class="content-status status-${event.is_published ? 'active' : 'inactive'}">
                                ${event.is_published ? 'Gepubliceerd' : 'Wachtend'}
                            </span>
                        </div>
                        <div class="content-meta">
                            <small>${new Date(event.event_date).toLocaleDateString('nl-NL')} - ${event.location || 'Locatie onbekend'}</small>
                        </div>
                        <div class="content-actions">
                            <button type="button" class="btn btn-sm btn-secondary" data-org-event-action="edit" data-org-event-id="${event.id}">
                                <i class="fas fa-edit"></i> Bewerken
                            </button>
                            <button type="button" class="btn btn-sm btn-primary" data-org-event-action="view" data-org-event-id="${event.id}">
                                <i class="fas fa-eye"></i> Bekijken
                            </button>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
        tabPane.querySelectorAll('[data-org-event-action]').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                const eid = parseInt(btn.getAttribute('data-org-event-id'), 10);
                const mode = btn.getAttribute('data-org-event-action');
                if (!Number.isNaN(eid) && (mode === 'edit' || mode === 'view')) {
                    this.openEventModal(eid, mode);
                }
            });
        });
    }

    displayOrgFollowers(followers, count, tabPane) {
        const total = typeof count === 'number' ? count : followers.length;
        if (total === 0) {
            tabPane.innerHTML = '<p>Deze organisatie heeft nog geen volgers.</p>';
            return;
        }

        tabPane.innerHTML = `
            <p style="margin-bottom:1rem;font-size:0.95rem;"><strong>${total} volger${total === 1 ? '' : 's'}</strong></p>
            <div class="followers-list">
                ${followers.map(follower => `
                    <div class="follower-item">
                        <div class="follower-avatar">
                            ${follower.profile_image_url ? 
                                `<img src="${follower.profile_image_url}" alt="Avatar" class="avatar-img">` :
                                `<div class="avatar-placeholder">
                                    <i class="fas fa-user"></i>
                                </div>`
                            }
                        </div>
                        <div class="follower-info">
                            <strong>${follower.first_name} ${follower.last_name}</strong>
                            <small>${follower.email}</small>
                        </div>
                        <div class="follower-meta">
                            <small>Volgt sinds ${new Date(follower.followed_at).toLocaleDateString('nl-NL')}</small>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    }

    // Uniforme Event Modal (voor nieuw, bewerken en bekijken)
    async openEventModal(eventId, mode = 'create') {
        try {
            let initial = {
                title: '',
                description: '',
                event_date: '',
                event_end_date: '',
                location: '',
                organization_id: '',
                organization_name: '',
                image_url: '',
                price: '',
                presale_price: ''
            };
            
            let organizations = [];
            
            // Haal organisaties op voor dropdown (bij create en edit)
            if (mode !== 'view') {
                organizations = await this._fetchAdminOrganizationsList();
                console.log('Organizations loaded:', organizations.length);
                if (!organizations.length) {
                    this.showNotification('Organisaties konden niet worden geladen. Je kunt nog steeds een event aanmaken.', 'warning');
                }
            }
            
            if (eventId) {
                // Haal event data op voor bewerken/bekijken
                try {
                    const eventIdNum = parseInt(eventId);
                    if (isNaN(eventIdNum)) {
                        throw new Error(`Ongeldig event ID: ${eventId}`);
                    }
                    
                    // Try route parameter first, then fallback to query parameter
                    let eventUrl = `${this.apiBaseUrl}/admin/events/${eventIdNum}`;
                    console.log('Loading event with ID:', eventIdNum);
                    console.log('Trying route parameter URL:', eventUrl);
                    console.log('API Base URL:', this.apiBaseUrl);
                    console.log('Token present:', !!this.token);
                    
                    let res = await fetch(eventUrl, {
                        headers: { 
                            'Authorization': `Bearer ${this.token}`,
                            'Content-Type': 'application/json'
                        }
                    });
                    
                    // If route parameter fails with 404, try query parameter as fallback
                    if (!res.ok && res.status === 404) {
                        console.log('Route parameter failed, trying query parameter...');
                        eventUrl = `${this.apiBaseUrl}/admin/events?id=${eventIdNum}`;
                        console.log('Trying query parameter URL:', eventUrl);
                        res = await fetch(eventUrl, {
                            headers: { 
                                'Authorization': `Bearer ${this.token}`,
                                'Content-Type': 'application/json'
                            }
                        });
                    }
                    
                    console.log('Event response status:', res.status, 'OK:', res.ok);
                    console.log('Response URL:', res.url);
                    
                    if (!res.ok) {
                        const errorText = await res.text();
                        let errorData;
                        try {
                            errorData = JSON.parse(errorText);
                        } catch {
                            errorData = { error: errorText || `HTTP ${res.status}` };
                        }
                        console.error('Failed to load event:');
                        console.error('  Status:', res.status);
                        console.error('  URL:', eventUrl);
                        console.error('  Response URL:', res.url);
                        console.error('  Error data:', errorData);
                        throw new Error(errorData.error || errorData.message || `HTTP ${res.status}: ${errorText}`);
                    }
                    
                    const data = await res.json();
                    console.log('Event data received:', data);
                    
                    // Handle both response structures: { event: {...} } or { events: [...] }
                    let ev = null;
                    if (data && data.event) {
                        ev = data.event;
                    } else if (data && data.events && Array.isArray(data.events) && data.events.length > 0) {
                        // Fallback: if we got a list, find the event by ID
                        ev = data.events.find(e => e.id === eventIdNum);
                        if (!ev) {
                            throw new Error(`Event met ID ${eventIdNum} niet gevonden in response`);
                        }
                    } else {
                        throw new Error('Event data niet gevonden in response');
                    }
                    
                    if (!ev) {
                        throw new Error('Event data niet gevonden in response');
                    }
                    initial = {
                        title: ev.title || '',
                        description: ev.description || '',
                        event_date: ev.event_date ? this._toDatetimeInputValue(ev.event_date) : '',
                        event_end_date: ev.event_end_date ? this._toDatetimeInputValue(ev.event_end_date) : (ev.event_date ? this._toDatetimeInputValue(ev.event_date) : ''),
                        location: ev.location || '',
                        organization_id: ev.organization_id || '',
                        organization_name: ev.organization_name || '',
                        image_url: ev.image_url || '',
                        pdf_url: ev.pdf_url || '',
                        ticket_url: ev.ticket_url || '',
                        ticket_label: ev.ticket_label || '',
                        more_info_url: ev.more_info_url || '',
                        more_info_label: ev.more_info_label || '',
                        price: ev.price != null && ev.price !== '' ? ev.price : '',
                        presale_price: ev.presale_price != null && ev.presale_price !== '' ? ev.presale_price : ''
                    };
                    console.log('Initial data set:', initial);

                    if (mode === 'duplicate') {
                        this.applyEventDuplicateDefaults(initial);
                    }
                    
                } catch (err) {
                    console.error('Error loading event:', err);
                    const errorMsg = err.message || 'Onbekende fout';
                    this.showNotification(`Fout bij laden evenement: ${errorMsg}`, 'error');
                    // Stop hier - zonder event data kunnen we niet bewerken
                    return;
                }
            }

            const overlay = document.createElement('div');
            overlay.className = 'modal-overlay';
            
            if (mode === 'view') {
                // Preview modus - toon event zoals in de app
                const eventDate = initial.event_date ? new Date(initial.event_date).toLocaleDateString('nl-NL', {
                    weekday: 'long',
                    year: 'numeric',
                    month: 'long',
                    day: 'numeric'
                }) : '';
                const eventTime = initial.event_date ? new Date(initial.event_date).toLocaleTimeString('nl-NL', {
                    hour: '2-digit',
                    minute: '2-digit'
                }) : '';
                const endTime = initial.event_end_date ? new Date(initial.event_end_date).toLocaleTimeString('nl-NL', {
                    hour: '2-digit',
                    minute: '2-digit'
                }) : '';
                
                overlay.innerHTML = `
                    <div class="modal" style="max-width: 600px;">
                        <div class="modal-header">
                            <h3>Evenement bekijken</h3>
                            <button type="button" class="close js-event-modal-close" aria-label="Sluiten">&times;</button>
                        </div>
                        <div class="modal-body" style="padding: 0;">
                            <div class="admin-event-preview-hero">
                                <h1>${initial.title || 'Geen titel'}</h1>
                                <div class="admin-event-preview-meta">
                                    <div class="admin-event-preview-meta-row"><i class="fas fa-calendar"></i><span>${eventDate}</span></div>
                                    <div class="admin-event-preview-meta-row"><i class="fas fa-clock"></i><span>${eventTime}${endTime ? ` - ${endTime}` : ''}</span></div>
                                    <div class="admin-event-preview-meta-row"><i class="fas fa-map-marker-alt"></i><span>${initial.location || 'Locatie onbekend'}</span></div>
                                    ${initial.organization_name ? `<div class="admin-event-preview-meta-row"><i class="fas fa-building"></i><span>${initial.organization_name}</span></div>` : ''}
                                </div>
                            </div>
                            <div class="admin-event-preview-body">
                                <h3 class="modal-description-title">Beschrijving</h3>
                                <div class="modal-description-text">${formatRichTextForWeb(initial.description || '') || 'Geen beschrijving beschikbaar'}</div>
                            </div>
                        </div>
                        <div class="modal-footer">
                            <button type="button" class="btn btn-secondary js-event-modal-close">Sluiten</button>
                        </div>
                    </div>
                `;
            } else {
                // Create/Edit modus - toon formulier
                overlay.innerHTML = `
                    <div class="modal-content">
                        <div class="modal-header">
                            <h3>${mode === 'create' ? 'Nieuw event' : mode === 'duplicate' ? 'Evenement dupliceren' : 'Event bewerken'}</h3>
                            <button type="button" class="close js-event-modal-close" aria-label="Sluiten">&times;</button>
                        </div>
                        <div class="modal-body">
                            <form id="eventForm" class="form">
                                ${initial.pdf_url ? `<input type="hidden" id="evExistingPdf" value="${initial.pdf_url}">` : ''}
                                <div class="form-block">
                                    <div class="form-block__head">
                                        <h4 class="form-block__title"><i class="fas fa-align-left" aria-hidden="true"></i> Basis</h4>
                                        <p class="form-block__intro">Titel en omschrijving zoals die in de app verschijnen.</p>
                                    </div>
                                    <div class="form-group">
                                        <label>Titel</label>
                                        <input type="text" id="evTitle" value="${initial.title}" placeholder="Titel">
                                    </div>
                                    <div class="form-group">
                                        <label>Omschrijving</label>
                                        <textarea id="evDesc" style="min-height:120px" placeholder="Omschrijving">${initial.description}</textarea>
                                    </div>
                                </div>
                                <div class="form-block">
                                    <div class="form-block__head">
                                        <h4 class="form-block__title"><i class="fas fa-calendar-alt" aria-hidden="true"></i> Wanneer &amp; waar</h4>
                                        <p class="form-block__intro">Datum, tijd, locatie en eventueel de organisatie.</p>
                                    </div>
                                    <div class="form-row">
                                        <div class="form-group">
                                            <label>Begindatum</label>
                                            <input type="datetime-local" id="evStart" value="${initial.event_date}">
                                            ${mode === 'duplicate' ? '<small class="form-hint">Vul een nieuwe begindatum in.</small>' : ''}
                                        </div>
                                        <div class="form-group">
                                            <label>Einddatum</label>
                                            <input type="datetime-local" id="evEnd" value="${initial.event_end_date}">
                                            ${mode === 'duplicate' ? '<small class="form-hint">Optioneel; leeg = eendaags.</small>' : ''}
                                        </div>
                                    </div>
                                    <div class="form-group">
                                        <label>Locatie</label>
                                        <input type="text" id="evLocation" value="${initial.location}" placeholder="Locatie">
                                    </div>
                                    <div class="form-group">
                                        <label>Organisatie (optioneel)</label>
                                        <select id="evOrg">
                                            <option value="">Geen organisatie</option>
                                            ${organizations.map(org => `
                                                <option value="${org.id}" ${org.id == initial.organization_id ? 'selected' : ''}>${org.name || `Organisatie ${org.id}`}</option>
                                            `).join('')}
                                        </select>
                                    </div>
                                </div>
                                <div class="form-block">
                                    <div class="form-block__head">
                                        <h4 class="form-block__title"><i class="fas fa-image" aria-hidden="true"></i> Media</h4>
                                        <p class="form-block__intro">Afbeelding en optionele PDF-bijlage voor in de app.</p>
                                    </div>
                                    <div class="form-group">
                                        <label>Afbeelding (optioneel)</label>
                                        <input type="file" id="evImage" accept="image/*">
                                        <small class="form-hint">JPG, PNG of WebP — wordt als WebP opgeslagen (JPEG als fallback).</small>
                                        <div id="evImagePreview" class="image-preview-box" style="display: none;">
                                            <img id="evImagePreviewImg" src="" alt="Preview">
                                            <button type="button" class="btn btn-sm btn-secondary" id="evImageClearBtn" style="margin-top: 0.5rem;">Verwijder afbeelding</button>
                                        </div>
                                        ${initial.image_url ? `
                                            <div class="current-image" data-existing-image="${initial.image_url}">
                                                <span class="form-hint">Huidige afbeelding:</span>
                                                <img src="${initial.image_url}" alt="Huidige afbeelding">
                                            </div>
                                        ` : ''}
                                    </div>
                                    <div class="form-group">
                                        <label>PDF-bijlage (optioneel)</label>
                                        <input type="file" id="evPdf" accept="application/pdf,.pdf">
                                        <small class="form-hint">Downloadlink onder het evenement in de app (max 15 MB).</small>
                                        ${this.pdfAttachmentControlsHtml(initial.pdf_url, 'evPdfRemove')}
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
                                            <input type="number" id="evPrice" min="0" step="0.01" value="${initial.price ?? ''}" placeholder="bijv. 12.50">
                                        </div>
                                        <div class="form-group">
                                            <label>Voorverkoop</label>
                                            <input type="number" id="evPresalePrice" min="0" step="0.01" value="${initial.presale_price ?? ''}" placeholder="bijv. 10.00">
                                            <small class="form-hint">Alleen zichtbaar in de app als ingevuld.</small>
                                        </div>
                                    </div>
                                </div>
                                <div class="form-block">
                                    <div class="form-block__head">
                                        <h4 class="form-block__title"><i class="fas fa-ticket-alt" aria-hidden="true"></i> Tickets</h4>
                                        <p class="form-block__intro">Optionele knop in de app voor ticketverkoop (bijv. MGTickets).</p>
                                    </div>
                                    <div class="form-group">
                                        <label>Link</label>
                                        <input type="text" inputmode="url" autocomplete="url" id="evTicketUrl" value="${String(initial.ticket_url || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}" placeholder="https://…">
                                        <small class="form-hint">Mag met of zonder https://.</small>
                                    </div>
                                    <div class="form-group">
                                        <label>Tekst op de knop</label>
                                        <input type="text" id="evTicketLabel" value="${String(initial.ticket_label || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}" placeholder="Koop hier de tickets">
                                    </div>
                                </div>
                                <div class="form-block">
                                    <div class="form-block__head">
                                        <h4 class="form-block__title"><i class="fas fa-external-link-alt" aria-hidden="true"></i> Meer informatie</h4>
                                        <p class="form-block__intro">Apart van tickets: grijze knop in de app, zoals bronvermelding bij nieuws.</p>
                                    </div>
                                    <div class="form-group">
                                        <label>Link</label>
                                        <input type="text" inputmode="url" autocomplete="url" id="evMoreInfoUrl" value="${String(initial.more_info_url || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}" placeholder="https://…">
                                        <small class="form-hint">Mag met of zonder https://.</small>
                                    </div>
                                    <div class="form-group">
                                        <label>Tekst op de knop</label>
                                        <input type="text" id="evMoreInfoLabel" value="${String(initial.more_info_label || '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')}" placeholder="Meer informatie">
                                    </div>
                                </div>
                            </form>
                        </div>
                        <div class="modal-footer">
                            <button type="button" class="btn btn-secondary js-event-modal-close">Annuleren</button>
                            <button type="button" class="btn btn-primary" id="eventFormSaveBtn">Opslaan</button>
                        </div>
                    </div>
                `;
            }
            overlay.style.display = 'flex';
            document.body.appendChild(overlay);
            this.wirePdfRemoveControl(overlay);

            const eventFormEl = overlay.querySelector('#eventForm');
            if (eventFormEl) {
                eventFormEl.addEventListener('submit', (e) => e.preventDefault());
            }

            const closeOverlay = () => overlay.remove();
            overlay.querySelectorAll('.js-event-modal-close').forEach((b) => {
                b.addEventListener('click', () => closeOverlay());
            });
            overlay.addEventListener('click', (e) => {
                if (e.target === overlay) closeOverlay();
            });

            if (mode !== 'view') {
                const saveId =
                    mode === 'create' || mode === 'duplicate'
                        ? null
                        : eventId != null && eventId !== ''
                          ? parseInt(eventId, 10)
                          : null;
                const saveBtn = overlay.querySelector('#eventFormSaveBtn');
                if (saveBtn) {
                    saveBtn.addEventListener('click', () => {
                        this.saveEvent(Number.isNaN(saveId) ? null : saveId);
                    });
                }
                const evImageInput = overlay.querySelector('#evImage');
                if (evImageInput) {
                    evImageInput.addEventListener('change', () => this.previewEventImage(evImageInput));
                }
                const evImageClearBtn = overlay.querySelector('#evImageClearBtn');
                if (evImageClearBtn) {
                    evImageClearBtn.addEventListener('click', () => this.clearEventImagePreview());
                }
                const startEl = overlay.querySelector('#evStart');
                const endEl = overlay.querySelector('#evEnd');
                const syncEnd = () => {
                    if (startEl && endEl && startEl.value) {
                        endEl.min = startEl.value;
                        if (!endEl.value || endEl.value < startEl.value) {
                            endEl.value = startEl.value;
                        }
                    }
                };
                if (startEl && endEl) {
                    startEl.addEventListener('change', syncEnd);
                    syncEnd();
                }
                if (mode === 'duplicate') {
                    setTimeout(() => startEl?.focus(), 150);
                }
            }
        } catch (e) {
            console.error('openEventModal error:', e);
            this.showNotification('Fout bij openen event-modal', 'error');
        }
    }

    async saveEvent(eventId) {
        try {
            // Parse eventId correct (kan 'null' string zijn) - MOET AAN HET BEGIN
            const actualEventId = eventId && eventId !== 'null' && eventId !== null ? parseInt(eventId) : null;
            
            // Verzamel formulier waarden
            const title = (document.getElementById('evTitle').value || '').trim();
            const description = (document.getElementById('evDesc').value || '').trim();
            const event_date_raw = document.getElementById('evStart').value;
            const event_end_date_raw = document.getElementById('evEnd').value;
            const location = (document.getElementById('evLocation').value || '').trim();
            const organization_id_val = document.getElementById('evOrg')?.value;
            const organization_id = (organization_id_val && organization_id_val !== '' && organization_id_val !== '0') 
              ? parseInt(organization_id_val) 
              : null;
            
            console.log('saveEvent - organization_id:', organization_id, 'from value:', organization_id_val);

            // Handle image upload
            const uploadedFile = document.getElementById('evImage')?.files[0];
            let imageUrl = null;
            
            if (uploadedFile) {
                try {
                    const compressed = await this.compressPhotoImage(uploadedFile, { maxSize: 1600, quality: 0.72 });
                    console.log('Event image compressed (temp base64), length:', compressed.dataUrl.length, compressed.mime);
                    
                    if (compressed.dataUrl.length > 4 * 1024 * 1024) {
                        this.showNotification('Afbeelding is te groot. Kies een kleinere afbeelding.', 'error');
                        return;
                    }

                    // Upload to backend (folder uploads/YYYY/MM/<orgNum>/)
                    const uploadRes = await fetch(`${this.apiBaseUrl}/upload/image`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${this.token}`
                        },
                        body: JSON.stringify({
                            imageData: compressed.dataUrl,
                            filename: `event-image-${Date.now()}.${compressed.ext}`,
                            organizationId: organization_id != null ? organization_id : undefined
                        })
                    });
                    if (!uploadRes.ok) {
                        let msg = `HTTP ${uploadRes.status}`;
                        try { const j = await uploadRes.json(); msg = j.message || j.error || msg; } catch {}
                        throw new Error(msg);
                    }
                    const uploadJson = await uploadRes.json();
                    imageUrl = uploadJson.imageUrl || null;
                } catch (error) {
                    console.error('Error processing image:', error);
                    this.showNotification('Fout bij verwerken van afbeelding', 'error');
                    return;
                }
            } else {
                const existingImage = document.querySelector('#evImagePreviewImg')?.src;
                if (existingImage && existingImage.startsWith('data:image')) {
                    const previewExt = this.extFromImageMime(this.mimeFromDataUrl(existingImage));
                    const uploadRes = await fetch(`${this.apiBaseUrl}/upload/image`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            'Authorization': `Bearer ${this.token}`
                        },
                        body: JSON.stringify({
                            imageData: existingImage,
                            filename: `event-image-${Date.now()}.${previewExt}`,
                            organizationId: organization_id != null ? organization_id : undefined
                        })
                    });
                    if (!uploadRes.ok) {
                        let msg = `HTTP ${uploadRes.status}`;
                        try { const j = await uploadRes.json(); msg = j.message || j.error || msg; } catch {}
                        throw new Error(msg);
                    }
                    const uploadJson = await uploadRes.json();
                    imageUrl = uploadJson.imageUrl || null;
                } else {
                    const existingImageUrl = document.querySelector('[data-existing-image]')?.getAttribute('data-existing-image');
                    if (existingImageUrl) {
                        imageUrl = existingImageUrl;
                    } else if (actualEventId) {
                        imageUrl = undefined;
                    }
                }
            }

            // Validatie
            if (!title || !description || !event_date_raw || !location) {
                this.showNotification('Vul alle verplichte velden in', 'error');
                return;
            }

            const body = {
                title,
                description,
                event_date: event_date_raw,
                event_end_date: event_end_date_raw || null,
                location,
                organization_id,
                is_published: true
            };
            
            // Voeg image_url alleen toe als het gedefinieerd is
            if (imageUrl !== undefined) {
                body.image_url = imageUrl;
            }

            const pdfFile = document.getElementById('evPdf')?.files?.[0];
            const removePdf = document.getElementById('evPdfRemove')?.value === '1';
            if (pdfFile) {
                try {
                    body.pdf_url = await this.uploadPdfFile(pdfFile, organization_id);
                } catch (error) {
                    console.error('PDF upload error:', error);
                    this.showNotification(error.message || 'PDF upload mislukt', 'error');
                    return;
                }
            } else if (removePdf) {
                body.pdf_url = null;
            } else {
                const existingPdf = document.getElementById('evExistingPdf')?.value;
                if (existingPdf) {
                    body.pdf_url = existingPdf;
                }
            }

            body.ticket_url = (() => {
                let s = (document.getElementById('evTicketUrl')?.value || '').trim();
                if (!s) return null;
                if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
                return s;
            })();
            body.ticket_label = (document.getElementById('evTicketLabel')?.value || '').trim() || null;
            body.more_info_url = (() => {
                let s = (document.getElementById('evMoreInfoUrl')?.value || '').trim();
                if (!s) return null;
                if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
                return s;
            })();
            body.more_info_label = (document.getElementById('evMoreInfoLabel')?.value || '').trim() || null;
            const rawPrice = document.getElementById('evPrice')?.value || '';
            const rawPresale = document.getElementById('evPresalePrice')?.value || '';
            body.price = rawPrice !== '' ? parseFloat(rawPrice) : null;
            body.presale_price = rawPresale !== '' ? parseFloat(rawPresale) : null;

            // Bepaal URL en method op basis van actualEventId (al gedeclareerd aan het begin)
            const url = actualEventId ? `${this.apiBaseUrl}/admin/events/${actualEventId}` : `${this.apiBaseUrl}/admin/events`;
            const method = actualEventId ? 'PUT' : 'POST';

            const res = await fetch(url, {
                method,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${this.token}`
                },
                body: JSON.stringify(body)
            });

            if (!res.ok) {
                let msg = `HTTP ${res.status}`;
                let errorDetails = '';
                try { 
                    const j = await res.json(); 
                    msg = j.message || j.error || msg;
                    errorDetails = j.details ? `\nDetails: ${j.details}` : '';
                } catch {}
                console.error('Save event failed:', res.status, msg, errorDetails);
                this.showNotification(`Opslaan mislukt: ${msg}${errorDetails}`, 'error');
                return;
            }

            this.showNotification('Event opgeslagen', 'success');
            document.getElementById('evTitle')?.closest('.modal-overlay')?.remove();
            // Refresh events lijst
            this.loadEvents();
            // Refresh organisatie lijst als we in een organisatie zitten
            if (typeof this.loadOrganizations === 'function') {
                this.loadOrganizations();
            }
        } catch (e) {
            console.error('saveEvent error:', e);
            const errorMsg = e?.message || e?.toString() || 'Onbekende fout';
            console.error('Full error details:', e);
            this.showNotification(`Fout bij opslaan event: ${errorMsg}`, 'error');
        }
    }
}


// Mobile menu toggle function
window.toggleSidebar = function() {
    const sidebar = document.querySelector('.sidebar');
    sidebar.classList.toggle('open');
};

// Close sidebar when clicking outside on mobile
document.addEventListener('click', function(event) {
    const sidebar = document.querySelector('.sidebar');
    const mobileMenuBtn = document.querySelector('.mobile-menu-btn');
    
    if (window.innerWidth <= 768 && 
        !sidebar.contains(event.target) && 
        !mobileMenuBtn.contains(event.target) && 
        sidebar.classList.contains('open')) {
        sidebar.classList.remove('open');
    }
});

// Close sidebar when window is resized to desktop
window.addEventListener('resize', function() {
    const sidebar = document.querySelector('.sidebar');
    if (window.innerWidth > 768) {
        sidebar.classList.remove('open');
    }
});

// Initialize admin when DOM is loaded
// Test API function
window.testAPI = async function() {
    try {
        console.log('Testing API connection...');
        const response = await fetch('https://holwert-backend.vercel.app/api/health');
        const data = await response.json();
        console.log('API Test Result:', data);
        alert('API Test: ' + JSON.stringify(data, null, 2));
    } catch (error) {
        console.error('API Test Error:', error);
        alert('API Test Error: ' + error.message);
    }
};

document.addEventListener('DOMContentLoaded', () => {
    console.log('=== DOM LOADED ===');
    console.log('Creating HolwertAdmin instance...');
    console.log('HolwertAdmin class exists:', typeof HolwertAdmin);
    try {
        window.admin = new HolwertAdmin();
        console.log('HolwertAdmin created successfully');
    } catch (error) {
        console.error('Error creating HolwertAdmin:', error);
        console.error('Error stack:', error.stack);
    }
});

// Add notification styles
const notificationStyles = `
    .notification {
        position: fixed;
        top: 20px;
        right: 20px;
        z-index: 10000;
        min-width: 300px;
        max-width: 500px;
        padding: 16px;
        border-radius: 8px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
        animation: slideIn 0.3s ease-out;
    }

    .notification-success {
        background: #d4edda;
        border: 1px solid #c3e6cb;
        color: #155724;
    }

    .notification-error {
        background: #f8d7da;
        border: 1px solid #f5c6cb;
        color: #721c24;
    }

    .notification-info {
        background: #d1ecf1;
        border: 1px solid #bee5eb;
        color: #0c5460;
    }

    .notification-content {
        display: flex;
        justify-content: space-between;
        align-items: center;
    }

    .notification-close {
        background: none;
        border: none;
        font-size: 18px;
        cursor: pointer;
        padding: 0;
        margin-left: 10px;
    }

    @keyframes slideIn {
        from {
            transform: translateX(100%);
            opacity: 0;
        }
        to {
            transform: translateX(0);
            opacity: 1;
        }
    }
`;

// Add styles to head
const styleSheet = document.createElement('style');
styleSheet.textContent = notificationStyles;
document.head.appendChild(styleSheet);

/**
 * Opmaak-toolbar: wraps de geselecteerde tekst in de opgegeven textarea met HTML-tags.
 * @param {string} textareaId - id van de textarea
 * @param {'bold'|'italic'|'link'} format
 */
function adminFormatText(textareaId, format) {
    const ta = document.getElementById(textareaId);
    if (!ta) return;

    const start = ta.selectionStart;
    const end   = ta.selectionEnd;
    const selected = ta.value.substring(start, end);

    let before, after, newCursor;

    if (format === 'bold') {
        before = '<strong>'; after = '</strong>';
    } else if (format === 'italic') {
        before = '<em>'; after = '</em>';
    } else if (format === 'link') {
        const url = prompt('URL van de link:', 'https://');
        if (!url) return;
        before = `<a href="${url}">`; after = '</a>';
    } else {
        return;
    }

    const replacement = before + (selected || 'tekst') + after;
    ta.value = ta.value.substring(0, start) + replacement + ta.value.substring(end);

    // Cursor na de ingevoegde tag zetten (of selectie herstellen)
    if (selected) {
        ta.setSelectionRange(start, start + replacement.length);
    } else {
        newCursor = start + before.length;
        ta.setSelectionRange(newCursor, newCursor + (format === 'link' ? 5 : 5));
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
