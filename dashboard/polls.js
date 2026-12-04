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
        organizations = data.organizations || [];
    }

    function readQuestionsFromDom() {
        return [...editor.querySelectorAll('[data-question]')].map((block) => ({
            prompt: block.querySelector('[data-prompt]').value.trim(),
            allow_multiple: block.querySelector('[data-multiple]').checked,
            options: [...block.querySelectorAll('[data-option]')].map((input) => input.value.trim()).filter(Boolean),
        }));
    }

    function renderQuestions() {
        const mount = editor.querySelector('#pollQuestions');
        if (!mount) return;
        mount.innerHTML = questions.map((question, index) => `
            <div class="poll-question" data-question>
                <label>Vraag ${index + 1}</label>
                <input type="text" data-prompt value="${esc(question.prompt)}" placeholder="Bijvoorbeeld: Kom je naar de opruimdag?" maxlength="500">
                <label class="checkbox-label"><input type="checkbox" data-multiple ${question.allow_multiple ? 'checked' : ''}> Meerdere antwoorden toegestaan</label>
                <div>
                    ${question.options.map((label) => `
                        <div class="poll-option-row">
                            <input type="text" data-option value="${esc(label)}" placeholder="Antwoord" maxlength="255">
                            <button type="button" class="btn btn-secondary" data-remove-option>−</button>
                        </div>
                    `).join('')}
                </div>
                <button type="button" class="btn btn-secondary" data-add-option>Antwoord toevoegen</button>
                ${questions.length > 1 ? '<button type="button" class="btn btn-secondary" data-remove-question>Vraag verwijderen</button>' : ''}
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
        editor.querySelectorAll('[data-add-option]').forEach((button) => {
            button.addEventListener('click', () => {
                captureQuestions();
                const index = [...editor.querySelectorAll('[data-question]')].indexOf(button.closest('[data-question]'));
                questions[index].options.push('');
                renderQuestions();
            });
        });
        editor.querySelectorAll('[data-remove-option]').forEach((button) => {
            button.addEventListener('click', () => {
                captureQuestions();
                const block = button.closest('[data-question]');
                const qIndex = [...editor.querySelectorAll('[data-question]')].indexOf(block);
                const oIndex = [...block.querySelectorAll('[data-option]')].indexOf(button.parentElement.querySelector('[data-option]'));
                if (questions[qIndex].options.length <= 2) return;
                questions[qIndex].options.splice(oIndex, 1);
                renderQuestions();
            });
        });
        editor.querySelectorAll('[data-remove-question]').forEach((button) => {
            button.addEventListener('click', () => {
                captureQuestions();
                const index = [...editor.querySelectorAll('[data-question]')].indexOf(button.closest('[data-question]'));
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
            <div class="poll-result">
                <h3>Uitslag · ${poll.voter_count || 0} ${poll.voter_count === 1 ? 'deelnemer' : 'deelnemers'}</h3>
                <p class="form-hint">${poll.visibility === 'visible' ? 'Zichtbaar: namen zijn te zien.' : 'Anoniem: alleen de aantallen.'}</p>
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
        editor.hidden = false;
        editor.innerHTML = `
            <form class="poll-editor" id="pollForm">
                <h3>${editingId ? 'Peiling bewerken' : 'Nieuwe peiling'}</h3>
                ${isAdmin ? `<div class="form-group"><label>Organisatie</label><select id="pollOrg" ${locked ? 'disabled' : ''}>${orgOptions}</select></div>` : ''}
                <div class="form-group"><label>Titel</label><input id="pollTitle" required maxlength="255" value="${esc(poll?.title || '')}"></div>
                <div class="form-group"><label>Toelichting</label><textarea id="pollIntro" rows="3">${esc(poll?.intro || '')}</textarea></div>
                <div class="form-group">
                    <label>Afbeelding</label>
                    <input type="file" id="pollImage" accept="image/*">
                    <p class="form-hint">Zonder foto gebruikt de app een vragenlijst als afbeelding.</p>
                    ${imageUrl ? `<img class="poll-preview" src="${esc(imageUrl)}" alt="">` : ''}
                    ${imageUrl ? '<button type="button" class="btn btn-secondary" id="pollClearImage">Foto weghalen</button>' : ''}
                </div>
                <div class="form-group">
                    <label>Namen</label>
                    <div class="poll-choice">
                        <label><input type="radio" name="pollVisibility" value="anonymous" ${poll?.visibility !== 'visible' ? 'checked' : ''}> Anoniem</label>
                        <label><input type="radio" name="pollVisibility" value="visible" ${poll?.visibility === 'visible' ? 'checked' : ''}> Zichtbaar</label>
                    </div>
                    <p class="form-hint">Anoniem toont alleen aantallen. Zichtbaar toont bij één vraag de namen in de app, en bij een enquête de namen in dit overzicht.</p>
                </div>
                <div class="form-group"><label>Sluit op</label><input type="datetime-local" id="pollCloses" value="${esc(toLocalInput(poll?.closes_at))}"><p class="form-hint">Leeg laten betekent dat de peiling open blijft.</p></div>
                <div id="pollQuestions"></div>
                <button type="button" class="btn btn-secondary" id="pollAddQuestion" ${locked ? 'disabled' : ''}>Vraag toevoegen</button>
                ${locked ? '<p class="form-hint">Er is al gestemd. De vragen blijven zoals ze zijn. Titel, foto, namen en sluitdatum kun je nog aanpassen.</p>' : ''}
                <label class="checkbox-label"><input type="checkbox" id="pollPublish" ${poll?.is_published ? 'checked' : ''}> Publiceren en volgers een melding sturen</label>
                <div style="display:flex;gap:8px;margin-top:12px;">
                    <button type="submit" class="btn btn-primary">Opslaan</button>
                    <button type="button" class="btn btn-secondary" id="pollCancel">Annuleren</button>
                </div>
                ${poll ? resultHtml(poll) : ''}
            </form>
        `;
        renderQuestions();
        editor.querySelector('#pollAddQuestion').addEventListener('click', () => {
            captureQuestions();
            questions.push(blankQuestion());
            renderQuestions();
        });
        const clear = editor.querySelector('#pollClearImage');
        if (clear) clear.addEventListener('click', () => { imageUrl = ''; clear.previousElementSibling?.remove(); clear.remove(); });
        editor.querySelector('#pollImage').addEventListener('change', async (event) => {
            const file = event.target.files && event.target.files[0];
            if (!file) return;
            try {
                imageUrl = await uploadImage(file);
                let preview = editor.querySelector('.poll-preview');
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
        editor.querySelector('#pollCancel').addEventListener('click', () => { editor.hidden = true; editor.innerHTML = ''; });
        editor.querySelector('#pollForm').addEventListener('submit', savePoll);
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
            title: editor.querySelector('#pollTitle').value.trim(),
            intro: editor.querySelector('#pollIntro').value.trim(),
            image_url: imageUrl,
            visibility: editor.querySelector('input[name="pollVisibility"]:checked')?.value || 'anonymous',
            closes_at: editor.querySelector('#pollCloses').value || null,
            is_published: editor.querySelector('#pollPublish').checked,
            questions: locked && savedQuestions ? savedQuestions : questions.map((question) => ({
                prompt: question.prompt,
                allow_multiple: question.allow_multiple,
                options: question.options.filter(Boolean).map((label) => ({ label })),
            })),
        };
        if (isAdmin) payload.organization_id = editor.querySelector('#pollOrg')?.value;
        try {
            const path = editingId ? `${endpoint}/${editingId}` : endpoint;
            await api(path, {
                method: editingId ? 'PUT' : 'POST',
                headers: headers(true),
                body: JSON.stringify(payload),
            });
            editor.hidden = true;
            editor.innerHTML = '';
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
        list.innerHTML = `<table><thead><tr><th>Titel</th>${isAdmin ? '<th>Organisatie</th>' : ''}<th>Soort</th><th>Namen</th><th>Status</th><th>Stemmen</th><th></th></tr></thead><tbody>
            ${polls.map((poll) => `
                <tr>
                    <td>${esc(poll.title)}</td>
                    ${isAdmin ? `<td>${esc(poll.organization_name || '')}</td>` : ''}
                    <td>${poll.question_count > 1 ? 'Enquête' : 'Poll'}</td>
                    <td>${poll.visibility === 'visible' ? 'Zichtbaar' : 'Anoniem'}</td>
                    <td>${poll.is_published ? (poll.closed ? 'Gesloten' : 'Gepubliceerd') : 'Concept'}</td>
                    <td>${poll.voter_count || 0}</td>
                    <td>
                        <button type="button" class="btn btn-secondary" data-edit="${poll.id}">Openen</button>
                        <button type="button" class="btn btn-secondary" data-delete="${poll.id}">Verwijderen</button>
                    </td>
                </tr>
            `).join('')}
        </tbody></table>`;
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
            editor.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } catch (error) {
            alert(error.message);
        }
    }

    async function removePoll(id) {
        if (!window.confirm('Deze peiling en alle stemmen verwijderen?')) return;
        try {
            await api(`${endpoint}/${id}`, { method: 'DELETE', headers: headers() });
            if (String(editingId) === String(id)) {
                editor.hidden = true;
                editor.innerHTML = '';
            }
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
