/**
 * Peiling-formulier voor het organisatiedashboard en het beheer.
 * Welk paneel het is, volgt uit het pad.
 */
(function () {
    const host = window.location.hostname;
    const isLocal = host === 'localhost' || host === '127.0.0.1';
    const apiBase = isLocal ? 'http://localhost:3000/api' : 'https://holwert-backend.vercel.app/api';
    const isAdmin = /\/admin(\/|$)/.test(window.location.pathname);
    const endpoint = isAdmin ? `${apiBase}/admin/polls` : `${apiBase}/org/polls`;

    const editor = document.getElementById('pollEditor');
    const list = document.getElementById('pollList');
    const addBtn = document.getElementById('addPollBtn');
    if (!editor || !list) return;

    let questions = [];
    let savedQuestions = null;
    let imageUrl = '';
    let editingId = null;
    let locked = false;
    let organizations = [];
    let formRoot = null;

    function qs(selector) {
        return (formRoot || document).querySelector(selector);
    }

    function qsa(selector) {
        return (formRoot || document).querySelectorAll(selector);
    }

    function closeForm() {
        if (formRoot) formRoot.remove();
        formRoot = null;
    }

    function token() {
        if (isAdmin) return localStorage.getItem('authToken') || '';
        return localStorage.getItem('holwertDashboardToken') || localStorage.getItem('orgPortalToken') || '';
    }

    function esc(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function headers(json) {
        const result = { Authorization: `Bearer ${token()}` };
        if (json) result['Content-Type'] = 'application/json';
        return result;
    }

    function blankQuestion() {
        return { prompt: '', allow_multiple: false, options: ['', ''] };
    }

    function toLocalInput(value) {
        if (!value) return '';
        const text = String(value).replace(' ', 'T');
        return text.slice(0, 16);
    }

    async function api(path, options) {
        const response = await fetch(path, options);
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || data.message || 'Er ging iets mis');
        return data;
    }

    async function loadOrganizations() {
        if (!isAdmin) return;
        const data = await api(`${apiBase}/admin/organizations?limit=200&lite=1&page=1`, { headers: headers() });
        organizations = (data.organizations || []).slice().sort((a, b) =>
            String(a.name || '').localeCompare(String(b.name || ''), 'nl', { sensitivity: 'base' })
        );
    }

    function readQuestionsFromDom() {
        return [...qsa('[data-question]')].map((block) => ({
            prompt: block.querySelector('[data-prompt]').value.trim(),
            allow_multiple: block.querySelector('[data-multiple]').checked,
            options: [...block.querySelectorAll('[data-option]')].map((input) => input.value.trim()).filter(Boolean),
        }));
    }

    function renderQuestions() {
        const mount = qs('#pollQuestions');
        if (!mount) return;
        mount.innerHTML = questions.map((question, index) => `
            <div class="poll-question" data-question>
                <div class="form-group">
                    <label>Vraag ${index + 1}</label>
                    <input type="text" data-prompt value="${esc(question.prompt)}" placeholder="Bijvoorbeeld: Kom je naar de opruimdag?" maxlength="500" ${locked ? 'disabled' : ''}>
                </div>
                <div class="form-group checkbox-field">
                    <label class="checkbox-label">
                        <input type="checkbox" data-multiple ${question.allow_multiple ? 'checked' : ''} ${locked ? 'disabled' : ''}>
                        <span>Meerdere antwoorden toegestaan</span>
                    </label>
                </div>
                <div>
                    ${question.options.map((label) => `
                        <div class="poll-option-row">
                            <input type="text" data-option value="${esc(label)}" placeholder="Antwoord" maxlength="255" ${locked ? 'disabled' : ''}>
                            <button type="button" class="btn btn-secondary btn-sm" data-remove-option ${locked ? 'disabled' : ''} title="Antwoord weghalen" aria-label="Antwoord weghalen"><i class="fas fa-minus"></i></button>
                        </div>
                    `).join('')}
                </div>
                <div class="poll-question__actions">
                    <button type="button" class="btn btn-secondary btn-sm" data-add-option ${locked ? 'disabled' : ''}><i class="fas fa-plus"></i> Antwoord</button>
                    ${questions.length > 1 ? `<button type="button" class="btn btn-secondary btn-sm" data-remove-question ${locked ? 'disabled' : ''}><i class="fas fa-trash"></i> Vraag weg</button>` : ''}
                </div>
            </div>
        `).join('');
        bindQuestionEvents();
    }

    function captureQuestions() {
        const current = readQuestionsFromDom();
        if (current.length) questions = current.map((question) => ({
            ...question,
            options: question.options.length ? question.options : [''],
        }));
    }

    function bindQuestionEvents() {
        qsa('[data-add-option]').forEach((button) => {
            button.addEventListener('click', () => {
                captureQuestions();
                const index = [...qsa('[data-question]')].indexOf(button.closest('[data-question]'));
                questions[index].options.push('');
                renderQuestions();
            });
        });
        qsa('[data-remove-option]').forEach((button) => {
            button.addEventListener('click', () => {
                captureQuestions();
                const block = button.closest('[data-question]');
                const qIndex = [...qsa('[data-question]')].indexOf(block);
                const oIndex = [...block.querySelectorAll('[data-option]')].indexOf(button.parentElement.querySelector('[data-option]'));
                if (questions[qIndex].options.length <= 2) return;
                questions[qIndex].options.splice(oIndex, 1);
                renderQuestions();
            });
        });
        qsa('[data-remove-question]').forEach((button) => {
            button.addEventListener('click', () => {
                captureQuestions();
                const index = [...qsa('[data-question]')].indexOf(button.closest('[data-question]'));
                questions.splice(index, 1);
                renderQuestions();
            });
        });
    }

    function resultHtml(poll) {
        if (!poll || !poll.questions) return '';
        const people = poll.visibility === 'visible' && poll.question_count > 1 && Array.isArray(poll.respondents)
            ? `<h4>Deelnemers</h4>${poll.respondents.map((person) => {
                const lines = (person.answers || []).map((answer) => {
                    const question = (poll.questions || []).find((item) => item.id === answer.question_id);
                    const labels = (question?.options || [])
                        .filter((option) => (answer.option_ids || []).includes(option.id))
                        .map((option) => option.label);
                    return `<p class="poll-names"><strong>${esc(question?.prompt || '')}</strong> ${esc(labels.join(', '))}</p>`;
                }).join('');
                return `<div class="poll-question"><strong>${esc(person.name)}</strong>${lines}</div>`;
            }).join('') || '<p class="form-hint">Nog niemand</p>'}`
            : '';
        return `
            <div class="form-block">
                <div class="form-block__head">
                    <h4 class="form-block__title"><i class="fas fa-chart-bar" aria-hidden="true"></i> Uitslag</h4>
                    <p class="form-block__intro">${poll.voter_count || 0} ${poll.voter_count === 1 ? 'deelnemer' : 'deelnemers'}. ${poll.visibility === 'visible' ? 'Namen zijn zichtbaar.' : 'Alleen de aantallen, zonder namen.'}</p>
                </div>
                ${poll.questions.map((question) => `
                    <div class="poll-question">
                        <strong>${esc(question.prompt)}</strong>
                        ${question.options.map((option) => `
                            <div>
                                <span>${esc(option.label)} · ${option.votes || 0} · ${option.percent || 0}%</span>
                                <div class="poll-bar"><span style="width:${option.percent || 0}%"></span></div>
                                ${(option.voter_names || []).length ? `<p class="poll-names">${option.voter_names.map(esc).join(', ')}</p>` : ''}
                            </div>
                        `).join('')}
                    </div>
                `).join('')}
                ${people}
            </div>
        `;
    }

    function renderEditor(poll) {
        editingId = poll?.id || null;
        locked = (poll?.voter_count || 0) > 0;
        imageUrl = poll?.image_url || '';
        questions = (poll?.questions || []).map((question) => ({
            prompt: question.prompt,
            allow_multiple: !!question.allow_multiple,
            options: (question.options || []).map((option) => option.label),
        }));
        if (!questions.length) questions = [blankQuestion()];
        savedQuestions = locked
            ? questions.map((question) => ({
                prompt: question.prompt,
                allow_multiple: question.allow_multiple,
                options: question.options.filter(Boolean).map((label) => ({ label })),
            }))
            : null;
        const orgOptions = organizations.map((org) => `<option value="${org.id}" ${Number(poll?.organization_id) === Number(org.id) ? 'selected' : ''}>${esc(org.name)}</option>`).join('');
        closeForm();
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay show';
        overlay.innerHTML = `
            <div class="modal-content modal-content--wide">
                <div class="modal-header">
                    <h3><i class="fas fa-list-check" aria-hidden="true"></i> ${editingId ? 'Peiling bewerken' : 'Nieuwe peiling'}</h3>
                    <button type="button" class="modal-close" id="pollCancel" aria-label="Sluiten">&times;</button>
                </div>
                <form class="modal-body" id="pollForm">
                    <div class="form-block">
                        <div class="form-block__head">
                            <h4 class="form-block__title"><i class="fas fa-align-left" aria-hidden="true"></i> Basis</h4>
                            <p class="form-block__intro">Titel en korte toelichting zoals die in de app verschijnen.</p>
                        </div>
                        ${isAdmin ? `<div class="form-group"><label for="pollOrg">Organisatie</label><select id="pollOrg" ${locked ? 'disabled' : ''}>${orgOptions}</select></div>` : ''}
                        <div class="form-group"><label for="pollTitle">Titel</label><input id="pollTitle" required maxlength="255" value="${esc(poll?.title || '')}"></div>
                        <div class="form-group"><label for="pollIntro">Toelichting</label><textarea id="pollIntro" rows="3">${esc(poll?.intro || '')}</textarea></div>
                    </div>
                    <div class="form-block">
                        <div class="form-block__head">
                            <h4 class="form-block__title"><i class="fas fa-list-check" aria-hidden="true"></i> Vragen</h4>
                            <p class="form-block__intro">Eén vraag is een poll. Meer vragen maken er een enquête van.</p>
                        </div>
                        <div id="pollQuestions"></div>
                        <button type="button" class="btn btn-secondary btn-sm" id="pollAddQuestion" ${locked ? 'disabled' : ''}><i class="fas fa-plus"></i> Vraag toevoegen</button>
                        ${locked ? '<p class="form-hint">Er is al gestemd. De vragen blijven zoals ze zijn. Titel, foto, namen en sluitdatum kun je nog aanpassen.</p>' : ''}
                    </div>
                    <div class="form-block">
                        <div class="form-block__head">
                            <h4 class="form-block__title"><i class="fas fa-image" aria-hidden="true"></i> Media</h4>
                            <p class="form-block__intro">Zonder foto toont de app een vragenlijst.</p>
                        </div>
                        <div class="form-group">
                            <label for="pollImage">Afbeelding</label>
                            <input type="file" id="pollImage" accept="image/*">
                            <p class="form-hint">JPG, PNG of WebP, max. 9 MB.</p>
                            ${imageUrl ? `<img class="poll-preview" src="${esc(imageUrl)}" alt="">` : ''}
                            ${imageUrl ? '<button type="button" class="btn btn-secondary btn-sm" id="pollClearImage">Foto weghalen</button>' : ''}
                        </div>
                    </div>
                    <div class="form-block">
                        <div class="form-block__head">
                            <h4 class="form-block__title"><i class="fas fa-user-secret" aria-hidden="true"></i> Namen</h4>
                            <p class="form-block__intro">Anoniem toont alleen aantallen. Zichtbaar toont bij één vraag de namen in de app, en bij een enquête de namen hier.</p>
                        </div>
                        <div class="poll-choice">
                            <label class="checkbox-label"><input type="radio" name="pollVisibility" value="anonymous" ${poll?.visibility !== 'visible' ? 'checked' : ''}> Anoniem</label>
                            <label class="checkbox-label"><input type="radio" name="pollVisibility" value="visible" ${poll?.visibility === 'visible' ? 'checked' : ''}> Zichtbaar</label>
                        </div>
                    </div>
                    <div class="form-block">
                        <div class="form-block__head">
                            <h4 class="form-block__title"><i class="fas fa-clock" aria-hidden="true"></i> Publicatie</h4>
                            <p class="form-block__intro">Wanneer de peiling sluit, en of volgers een melding krijgen.</p>
                        </div>
                        <div class="form-group">
                            <label for="pollCloses">Sluit op</label>
                            <input type="datetime-local" id="pollCloses" value="${esc(toLocalInput(poll?.closes_at))}">
                            <p class="form-hint">Leeg laten betekent dat de peiling open blijft.</p>
                        </div>
                        <div class="form-group checkbox-field">
                            <label class="checkbox-label" for="pollPublish">
                                <input type="checkbox" id="pollPublish" ${poll?.is_published ? 'checked' : ''}>
                                <span>Publiceren en volgers een melding sturen</span>
                            </label>
                            <span class="form-hint">Een tweede keer opslaan stuurt niet opnieuw een melding.</span>
                        </div>
                    </div>
                    ${poll ? resultHtml(poll) : ''}
                </form>
                <div class="modal-footer">
                    <button type="button" class="btn btn-secondary" id="pollCancelFooter">Annuleren</button>
                    <button type="submit" form="pollForm" class="btn btn-primary">Opslaan</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);
        formRoot = overlay;
        renderQuestions();
        qs('#pollAddQuestion').addEventListener('click', () => {
            captureQuestions();
            questions.push(blankQuestion());
            renderQuestions();
        });
        const clear = qs('#pollClearImage');
        if (clear) {
            clear.addEventListener('click', () => {
                imageUrl = '';
                qs('.poll-preview')?.remove();
                clear.remove();
            });
        }
        qs('#pollImage').addEventListener('change', async (event) => {
            const file = event.target.files && event.target.files[0];
            if (!file) return;
            try {
                imageUrl = await uploadImage(file);
                let preview = qs('.poll-preview');
                if (!preview) {
                    preview = document.createElement('img');
                    preview.className = 'poll-preview';
                    event.target.insertAdjacentElement('afterend', preview);
                }
                preview.src = imageUrl;
            } catch (error) {
                alert(error.message);
            }
        });
        const cancel = () => closeForm();
        qs('#pollCancel').addEventListener('click', cancel);
        qs('#pollCancelFooter').addEventListener('click', cancel);
        overlay.addEventListener('click', (event) => { if (event.target === overlay) closeForm(); });
        qs('#pollForm').addEventListener('submit', savePoll);
    }

    async function uploadImage(file) {
        if (!file.type.startsWith('image/')) throw new Error('Kies een afbeelding.');
        if (file.size > 9 * 1024 * 1024) throw new Error('De afbeelding is te groot (max. 9 MB).');
        const body = new FormData();
        body.append('image', file, file.name);
        const data = await api(`${apiBase}/upload`, { method: 'POST', headers: { Authorization: `Bearer ${token()}` }, body });
        const url = data.imageUrl || data.url;
        if (!url) throw new Error('Upload gaf geen adres terug.');
        return url;
    }

    async function savePoll(event) {
        event.preventDefault();
        captureQuestions();
        const payload = {
            title: qs('#pollTitle').value.trim(),
            intro: qs('#pollIntro').value.trim(),
            image_url: imageUrl,
            visibility: qs('input[name="pollVisibility"]:checked')?.value || 'anonymous',
            closes_at: qs('#pollCloses').value || null,
            is_published: qs('#pollPublish').checked,
            questions: locked && savedQuestions ? savedQuestions : questions.map((question) => ({
                prompt: question.prompt,
                allow_multiple: question.allow_multiple,
                options: question.options.filter(Boolean).map((label) => ({ label })),
            })),
        };
        if (isAdmin) payload.organization_id = qs('#pollOrg')?.value;
        try {
            const path = editingId ? `${endpoint}/${editingId}` : endpoint;
            await api(path, {
                method: editingId ? 'PUT' : 'POST',
                headers: headers(true),
                body: JSON.stringify(payload),
            });
            closeForm();
            await loadPolls();
        } catch (error) {
            alert(error.message);
        }
    }

    function renderList(polls) {
        if (!polls.length) {
            list.innerHTML = '<p class="empty-message">Nog geen peiling.</p>';
            return;
        }
        const statusOf = (poll) => {
            if (!poll.is_published) return { label: 'Concept', className: 'status-draft' };
            if (poll.closed) return { label: 'Gesloten', className: 'status-draft' };
            return { label: 'Gepubliceerd', className: 'status-published' };
        };
        const actions = (poll) => `
            <div class="action-buttons">
                <button type="button" class="btn-icon btn-edit" data-edit="${poll.id}" title="Bewerken" aria-label="Bewerken"><i class="fas fa-edit"></i></button>
                <button type="button" class="btn-icon btn-delete" data-delete="${poll.id}" title="Verwijderen" aria-label="Verwijderen"><i class="fas fa-trash"></i></button>
            </div>`;
        list.innerHTML = `<div class="desktop-view"><table class="data-table"><thead><tr><th>Titel</th>${isAdmin ? '<th>Organisatie</th>' : ''}<th>Soort</th><th>Namen</th><th>Status</th><th>Stemmen</th><th class="cell-actions">Acties</th></tr></thead><tbody>
            ${polls.map((poll) => {
                const status = statusOf(poll);
                return `<tr>
                    <td>${esc(poll.title)}</td>
                    ${isAdmin ? `<td>${esc(poll.organization_name || '')}</td>` : ''}
                    <td>${poll.question_count > 1 ? 'Enquête' : 'Poll'}</td>
                    <td>${poll.visibility === 'visible' ? 'Zichtbaar' : 'Anoniem'}</td>
                    <td><span class="list-card-status ${status.className}">${status.label}</span></td>
                    <td>${poll.voter_count || 0}</td>
                    <td class="cell-actions">${actions(poll)}</td>
                </tr>`;
            }).join('')}
        </tbody></table></div>
        <div class="mobile-cards-container mobile-view">${polls.map((poll) => {
            const status = statusOf(poll);
            return `<div class="list-card">
                <div class="list-card-title">${esc(poll.title)}</div>
                <div class="list-card-meta">
                    <span>${poll.question_count > 1 ? 'Enquête' : 'Poll'}</span>
                    <span class="list-card-meta-sep" aria-hidden="true">·</span>
                    <span>${poll.visibility === 'visible' ? 'Zichtbaar' : 'Anoniem'}</span>
                    <span class="list-card-meta-sep" aria-hidden="true">·</span>
                    <span class="list-card-status ${status.className}">${status.label}</span>
                </div>
                <div class="list-card-actions">${actions(poll)}</div>
            </div>`;
        }).join('')}</div>`;
        list.querySelectorAll('[data-edit]').forEach((button) => {
            button.addEventListener('click', () => openPoll(button.getAttribute('data-edit')));
        });
        list.querySelectorAll('[data-delete]').forEach((button) => {
            button.addEventListener('click', () => removePoll(button.getAttribute('data-delete')));
        });
    }

    async function loadPolls() {
        list.innerHTML = '<p class="form-hint">Peilingen laden…</p>';
        try {
            if (isAdmin && !organizations.length) await loadOrganizations();
            const data = await api(endpoint, { headers: headers() });
            renderList(data.polls || []);
        } catch (error) {
            list.innerHTML = `<p class="empty-message">${esc(error.message)}</p>`;
        }
    }

    async function openPoll(id) {
        try {
            if (isAdmin && !organizations.length) await loadOrganizations();
            const data = await api(`${endpoint}/${id}`, { headers: headers() });
            renderEditor(data.poll);
        } catch (error) {
            alert(error.message);
        }
    }

    async function removePoll(id) {
        if (!window.confirm('Deze peiling en alle stemmen verwijderen?')) return;
        try {
            await api(`${endpoint}/${id}`, { method: 'DELETE', headers: headers() });
            if (String(editingId) === String(id)) closeForm();
            await loadPolls();
        } catch (error) {
            alert(error.message);
        }
    }

    if (addBtn) {
        addBtn.addEventListener('click', async () => {
            try {
                if (isAdmin && !organizations.length) await loadOrganizations();
                renderEditor(null);
            } catch (error) {
                alert(error.message);
            }
        });
    }

    document.querySelectorAll('.nav-item[data-section="polls"]').forEach((item) => {
        item.addEventListener('click', () => loadPolls());
    });
    if (document.getElementById('polls')?.classList.contains('active')) loadPolls();
})();
