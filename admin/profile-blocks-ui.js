/**
 * Gedeelde UI voor profielblokken (admin + optioneel hergebruik).
 */
(function (global) {
    function esc(s) {
        return String(s ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/"/g, '&quot;');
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
            return `<option value="${w}" ${Number(it?.weekday) === w ? 'selected' : ''}>${esc(label)}</option>`;
        }).join('');
        return `<div class="profile-block-item" data-item-idx="${i}">
            <div class="form-row">
                <div class="form-group"><label>Dag</label><select class="pb-weekday">${opts}</select></div>
                <div class="form-group"><label>Tijd</label><input type="time" class="pb-time" value="${esc(it?.time || '')}"></div>
            </div>
            <div class="form-group"><label>Titel</label><input type="text" class="pb-title" value="${esc(it?.title || '')}"></div>
            <div class="form-row">
                <div class="form-group"><label>Locatie</label><input type="text" class="pb-location" value="${esc(it?.location || '')}"></div>
                <div class="form-group"><label>Notitie</label><input type="text" class="pb-note" value="${esc(it?.note || '')}"></div>
            </div>
            ${profileBlockItemActionsHtml()}
        </div>`;
    }

    function profileBlockMatchItemHtml(it, i) {
        return `<div class="profile-block-item" data-item-idx="${i}">
            <div class="form-row">
                <div class="form-group"><label>Datum</label><input type="date" class="pb-date" value="${esc(it?.date || '')}"></div>
                <div class="form-group"><label>Tijd</label><input type="time" class="pb-time" value="${esc(it?.time || '')}"></div>
            </div>
            <div class="form-group"><label>Tegenstander</label><input type="text" class="pb-opponent" value="${esc(it?.opponent || '')}"></div>
            <div class="form-row">
                <div class="form-group"><label>Locatie</label><input type="text" class="pb-location" value="${esc(it?.location || '')}"></div>
                <div class="form-group"><label>Competitie</label><input type="text" class="pb-competition" value="${esc(it?.competition || '')}"></div>
            </div>
            <div class="form-group checkbox-field"><label class="checkbox-label"><input type="checkbox" class="pb-is-home" ${it?.is_home !== false ? 'checked' : ''}><span>Thuiswedstrijd</span></label></div>
            ${profileBlockItemActionsHtml()}
        </div>`;
    }

    function profileBlockKvItemHtml(it, i) {
        return `<div class="profile-block-item" data-item-idx="${i}">
            <div class="form-row">
                <div class="form-group"><label>Label</label><input type="text" class="pb-label" value="${esc(it?.label || '')}"></div>
                <div class="form-group"><label>Waarde</label><input type="text" class="pb-value" value="${esc(it?.value || '')}"></div>
            </div>
            ${profileBlockItemActionsHtml()}
        </div>`;
    }

    function profileBlockFacilityItemHtml(it, i) {
        return `<div class="profile-block-item" data-item-idx="${i}">
            <div class="form-group"><label>Naam</label><input type="text" class="pb-label" value="${esc(it?.label || '')}"></div>
            <div class="form-group"><label>Toelichting</label><input type="text" class="pb-text" value="${esc(it?.text || '')}"></div>
            ${profileBlockItemActionsHtml()}
        </div>`;
    }

    function profileBlockTeamItemHtml(it, i) {
        return `<div class="profile-block-item" data-item-idx="${i}">
            <div class="form-row">
                <div class="form-group"><label>Naam</label><input type="text" class="pb-name" value="${esc(it?.name || '')}"></div>
                <div class="form-group"><label>Rol</label><input type="text" class="pb-role" value="${esc(it?.role || '')}"></div>
            </div>
            <div class="form-group"><label>Notitie</label><input type="text" class="pb-note" value="${esc(it?.note || '')}"></div>
            ${profileBlockItemActionsHtml()}
        </div>`;
    }

    function profileBlockLinkItemHtml(it, i) {
        return `<div class="profile-block-item" data-item-idx="${i}">
            <div class="form-row">
                <div class="form-group"><label>Label</label><input type="text" class="pb-label" value="${esc(it?.label || '')}"></div>
                <div class="form-group"><label>URL</label><input type="url" class="pb-url" value="${esc(it?.url || '')}"></div>
            </div>
            ${profileBlockItemActionsHtml()}
        </div>`;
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
                            <input type="radio" name="pb_header_icon" value="${esc(p.id)}" ${p.id === selected ? 'checked' : ''}>
                            <span class="pb-header-icon-chip"><i class="fas ${esc(p.fa || 'fa-circle')}" aria-hidden="true"></i> ${esc(p.label)}</span>
                        </label>
                    `).join('')}
                </div>
                <p class="form-hint">Kies welk symbool bij dit blok in de app komt. Later uitbreidbaar met meer sporten.</p>
            </div>`;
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
            return `<div class="holiday-row pb-holiday" data-date="${esc(holiday.date)}" data-label="${esc(holiday.label)}">
                <span class="holiday-row__name">${esc(holiday.label)} <span class="form-hint">${esc(shown)}</span></span>
                <select class="pb-holiday-mode">
                    <option value="normal" ${mode === 'normal' ? 'selected' : ''}>Zoals gewoonlijk</option>
                    <option value="closed" ${mode === 'closed' ? 'selected' : ''}>Gesloten</option>
                    <option value="custom" ${mode === 'custom' ? 'selected' : ''}>Andere tijden</option>
                </select>
                <input type="time" class="pb-holiday-open" value="${esc(ex?.open || '09:00')}" ${mode === 'custom' ? '' : 'disabled'}>
                <span>–</span>
                <input type="time" class="pb-holiday-close" value="${esc(ex?.close || '17:00')}" ${mode === 'custom' ? '' : 'disabled'}>
            </div>`;
        }).join('');
        const hidden = kept.map((ex) =>
            `<input type="hidden" class="pb-holiday-keep" data-date="${esc(String(ex.date).slice(0, 10))}" data-label="${esc(ex.label || '')}" data-closed="${ex.closed ? '1' : '0'}" data-open="${esc(ex.open || '')}" data-close="${esc(ex.close || '')}">`
        ).join('');
        return `<div id="pb_holidays" class="form-group" style="${data?.always_open ? 'display:none;' : ''}">
            <label>Bijzondere dagen</label>
            <p class="form-hint">Zijn ze met feestdagen open? Kies per dag of de gewone tijden gelden. Zonder keuze waarschuwt de app dat de tijden kunnen afwijken.</p>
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
                return profileBlockContentShell('fa-clock', 'Openingstijden', 'Wanneer de organisatie open is, plus een optionele notitie.', `
                    <div class="form-group">
                        <label>Notitie (optioneel)</label>
                        <input type="text" id="pb_note" value="${esc(data?.note || '')}" maxlength="500" placeholder="Bijv. alleen op afspraak">
                    </div>
                    <div class="form-group checkbox-field">
                        <label class="checkbox-label" for="pb_always_open">
                            <input type="checkbox" id="pb_always_open" ${data?.always_open ? 'checked' : ''}>
                            <span>Altijd open (24/7)</span>
                        </label>
                        <span class="form-hint">Handig voor een mini-bieb, automaat of andere locatie die altijd toegankelijk is.</span>
                    </div>
                    <div id="pb_week_schedule" class="form-group" style="${data?.always_open ? 'display:none;' : ''}">
                        <label>Weekschema</label>
                        ${[1, 2, 3, 4, 5, 6, 0].map((day) => {
                            const label = (weekdayLabels || [])[day] || `Dag ${day}`;
                            const d = days.find((x) => Number(x.day) === day) || { day, closed: true };
                            const isOpen = !d.closed;
                            return `<div class="form-row" style="align-items:center;margin-bottom:8px;gap:8px;">
                                <span style="min-width:100px;font-weight:500;">${esc(label)}</span>
                                <label class="checkbox-label" style="margin:0;white-space:nowrap;">
                                    <input type="checkbox" class="pb-day-open" data-day="${day}" ${isOpen ? 'checked' : ''}> Open
                                </label>
                                <input type="time" class="pb-day-start" data-day="${day}" value="${esc(d.open || '09:00')}" ${isOpen ? '' : 'disabled'} style="flex:1;">
                                <span style="padding:0 2px;">–</span>
                                <input type="time" class="pb-day-end" data-day="${day}" value="${esc(d.close || '17:00')}" ${isOpen ? '' : 'disabled'} style="flex:1;">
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
                    <div class="form-group"><label>Intro</label><textarea id="pb_intro" rows="3">${esc(data?.intro || '')}</textarea></div>
                    <div class="form-row">
                        <div class="form-group"><label>Contributie / tarief</label><input type="text" id="pb_fee" value="${esc(data?.fee || '')}" placeholder="Bijv. 25 per jaar"></div>
                        <div class="form-group"><label>Contact</label><input type="text" id="pb_contact" value="${esc(data?.contact || '')}"></div>
                    </div>
                    <div class="form-group"><label>Aanmeld-URL</label><input type="url" id="pb_signup_url" value="${esc(data?.signup_url || '')}" placeholder="https://…"></div>
                    <div id="pb_items_wrap">${(data?.items || []).map((it, i) => profileBlockKvItemHtml(it, i)).join('')}</div>
                    <button type="button" class="btn btn-secondary" id="pb_add_item"><i class="fas fa-plus"></i> Regel toevoegen</button>`);
            case 'facilities':
                return profileBlockContentShell('fa-door-open', 'Voorzieningen', 'Wat de organisatie te bieden heeft.', `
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
                    <div class="form-group"><label>Mededeling</label><textarea id="pb_text" rows="4" maxlength="500">${esc(data?.text || '')}</textarea></div>
                    <div class="form-group"><label>Tot en met (optioneel)</label><input type="date" id="pb_until" value="${esc(data?.until || '')}"><p class="form-hint">Na deze datum verdwijnt de mededeling automatisch uit de app.</p></div>`);
            case 'download':
                return profileBlockContentShell('fa-file-pdf', 'Download', 'Een PDF die bezoekers in de app kunnen openen, bijvoorbeeld een programmaboekje of folder.', `
                    <div class="form-group">
                        <label for="pb_pdf">PDF-bestand</label>
                        <input type="file" id="pb_pdf" accept="application/pdf,.pdf">
                        <p class="form-hint">Alleen PDF, maximaal 15 MB. De titel hierboven is de naam van het blok in de app.</p>
                        ${data?.pdf_url ? `<p class="form-hint">Huidige PDF: <a href="${esc(data.pdf_url)}" target="_blank" rel="noopener">bekijken</a></p>` : ''}
                        <input type="hidden" id="pb_pdf_url" value="${esc(data?.pdf_url || '')}">
                    </div>`);
            default:
                return '<p class="form-hint">Onbekend bloktype.</p>';
        }
    }

    function wireProfileBlockForm(overlay, blockType, meta) {
        const alwaysOpenCb = overlay.querySelector('#pb_always_open');
        const weekSchedule = overlay.querySelector('#pb_week_schedule');
        const holidayBox = overlay.querySelector('#pb_holidays');
        const syncAlwaysOpen = () => {
            const hidden = alwaysOpenCb?.checked ? 'none' : '';
            if (weekSchedule) weekSchedule.style.display = hidden;
            if (holidayBox) holidayBox.style.display = hidden;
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
            if (blockType === 'service_schedule') html = profileBlockServiceItemHtml({}, idx, meta?.weekday_labels);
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

    /**
     * @param {{ meta: object, existingBlock?: object|null, onSave: (payload: object) => Promise<void> }} options
     */
    function openBlockEditorModal(options) {
        const { meta: rawMeta, existingBlock, onSave } = options;
        const fallbackTypes = [
            { id: 'opening_hours', label: 'Openingstijden' },
            { id: 'service_schedule', label: 'Diensten / vieringen' },
            { id: 'match_schedule', label: 'Speelschema' },
            { id: 'membership', label: 'Lidmaatschap' },
            { id: 'facilities', label: 'Voorzieningen' },
            { id: 'team', label: 'Team / bestuur' },
            { id: 'links', label: 'Handige links' },
            { id: 'notice', label: 'Mededeling' },
            { id: 'download', label: 'Download' },
        ];
        const meta = {
            block_types: Array.isArray(rawMeta?.block_types) && rawMeta.block_types.length ? rawMeta.block_types : fallbackTypes,
            weekday_labels: Array.isArray(rawMeta?.weekday_labels) && rawMeta.weekday_labels.length
                ? rawMeta.weekday_labels
                : ['Zondag', 'Maandag', 'Dinsdag', 'Woensdag', 'Donderdag', 'Vrijdag', 'Zaterdag'],
            suggested_types: Array.isArray(rawMeta?.suggested_types) && rawMeta.suggested_types.length
                ? rawMeta.suggested_types
                : ['notice', 'links', 'facilities'],
            header_icons: Array.isArray(rawMeta?.header_icons) ? rawMeta.header_icons : [],
            upcoming_holidays: Array.isArray(rawMeta?.upcoming_holidays) ? rawMeta.upcoming_holidays : [],
        };
        const existing = existingBlock || null;
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay show modal-stack-top';
        overlay.style.display = 'flex';
        const typeOptions = (meta.block_types || []).map((t) =>
            `<option value="${esc(t.id)}" ${existing?.block_type === t.id ? 'selected' : ''}>${esc(t.label)}</option>`
        ).join('');
        const initialType = existing?.block_type || meta.suggested_types?.[0] || meta.block_types?.[0]?.id || 'notice';
        overlay.innerHTML = `
            <div class="modal-content" style="max-width:640px;">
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
                            <input type="text" id="pb_title" maxlength="255" value="${esc(existing?.title || '')}">
                        </div>
                        <div class="form-group">
                            <label for="pb_block_type">Type</label>
                            <select id="pb_block_type" ${existing ? 'disabled' : ''}>${typeOptions}</select>
                            ${existing ? '<p class="form-hint">Het type kan na aanmaken niet meer worden gewijzigd.</p>' : ''}
                        </div>
                        <div class="form-group checkbox-field">
                            <label class="checkbox-label" for="pb_visible">
                                <input type="checkbox" id="pb_visible" ${existing?.is_visible === false ? '' : 'checked'}>
                                <span>Zichtbaar in de app</span>
                            </label>
                        </div>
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
                body.innerHTML = profileBlockFormHtml(type, data, meta.weekday_labels, meta.header_icons, meta.upcoming_holidays);
                wireProfileBlockForm(overlay, type, meta);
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
            if (!title) {
                alert('Titel is verplicht');
                return;
            }
            const blockType = existing?.block_type || overlay.querySelector('#pb_block_type')?.value;
            const saveBtn = overlay.querySelector('#pb_save_btn');
            if (saveBtn) saveBtn.disabled = true;
            try {
                let data = collectProfileBlockData(overlay, blockType);
                if (blockType === 'download') {
                    const file = overlay.querySelector('#pb_pdf')?.files?.[0];
                    if (file) {
                        if (file.type && file.type !== 'application/pdf') {
                            throw new Error('Alleen PDF-bestanden zijn toegestaan.');
                        }
                        if (typeof options.uploadPdf !== 'function') {
                            throw new Error('PDF-upload is niet beschikbaar');
                        }
                        const uploaded = await options.uploadPdf(file);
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
                if (!existing) payload.block_type = blockType;
                await onSave(payload);
                close();
            } catch (err) {
                alert(err.message || 'Opslaan mislukt');
            } finally {
                if (saveBtn) saveBtn.disabled = false;
            }
        });
    }

    global.HolwertProfileBlocksUi = {
        esc,
        openBlockEditorModal,
    };
})(typeof window !== 'undefined' ? window : globalThis);
