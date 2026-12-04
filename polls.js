/**
 * Peilingen: één vraag is een poll, meer vragen een enquête.
 * Zichtbaar toont namen (bij één vraag ook in de app). Anoniem bewaart de stem
 * alleen om dubbel stemmen te voorkomen en geeft nooit een naam terug.
 */

let tablesReady = false;

function registerPollRoutes(app, deps) {
  const {
    executeQuery,
    executeInsert,
    authenticateToken,
    requireOrgPortal,
    requireAdmin,
    toMysqlDateTime,
    invalidateCache,
    sendNotificationToFollowers,
    pushRichImageUrl,
  } = deps;

  async function ensurePollTables() {
    if (tablesReady) return;
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS polls (
        id INT AUTO_INCREMENT PRIMARY KEY,
        title VARCHAR(255) NOT NULL,
        intro TEXT NULL,
        image_url TEXT NULL,
        organization_id INT NULL,
        author_id INT NOT NULL,
        visibility VARCHAR(20) NOT NULL DEFAULT 'anonymous',
        closes_at DATETIME NULL,
        is_published TINYINT(1) NOT NULL DEFAULT 0,
        published_at DATETIME NULL,
        followers_notified_at DATETIME NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_polls_org (organization_id),
        INDEX idx_polls_published (is_published, published_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS poll_questions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        poll_id INT NOT NULL,
        position INT NOT NULL DEFAULT 0,
        prompt VARCHAR(500) NOT NULL,
        allow_multiple TINYINT(1) NOT NULL DEFAULT 0,
        INDEX idx_poll_questions_poll (poll_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS poll_options (
        id INT AUTO_INCREMENT PRIMARY KEY,
        question_id INT NOT NULL,
        position INT NOT NULL DEFAULT 0,
        label VARCHAR(255) NOT NULL,
        INDEX idx_poll_options_question (question_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    await executeQuery(`
      CREATE TABLE IF NOT EXISTS poll_votes (
        id INT AUTO_INCREMENT PRIMARY KEY,
        poll_id INT NOT NULL,
        question_id INT NOT NULL,
        option_id INT NOT NULL,
        user_id INT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uniq_poll_vote_option (user_id, option_id),
        INDEX idx_poll_votes_poll (poll_id),
        INDEX idx_poll_votes_question_user (question_id, user_id)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    tablesReady = true;
  }

  function displayName(row) {
    const name = `${row.first_name || ''} ${row.last_name || ''}`.trim();
    return name || 'Inwoner';
  }

  function isClosed(closesAt) {
    if (!closesAt) return false;
    const parsed = new Date(String(closesAt).replace(' ', 'T'));
    return !Number.isNaN(parsed.getTime()) && Date.now() >= parsed.getTime();
  }

  function asBool(value) {
    return value === true || value === 1 || value === '1' || value === 'true';
  }

  function readUserId(req) {
    const header = req.headers.authorization;
    if (!header || !header.startsWith('Bearer ')) return null;
    try {
      const jwt = require('jsonwebtoken');
      const decoded = jwt.verify(header.substring(7), process.env.JWT_SECRET);
      return decoded.userId || decoded.id || null;
    } catch {
      return null;
    }
  }

  function normalizeQuestions(input) {
    if (!Array.isArray(input) || input.length === 0) {
      const err = new Error('Voeg minstens één vraag toe.');
      err.statusCode = 400;
      throw err;
    }
    if (input.length > 20) {
      const err = new Error('Een peiling heeft maximaal 20 vragen.');
      err.statusCode = 400;
      throw err;
    }
    return input.map((question, index) => {
      const prompt = String(question?.prompt || '').trim();
      if (!prompt) {
        const err = new Error(`Vraag ${index + 1} heeft nog geen tekst.`);
        err.statusCode = 400;
        throw err;
      }
      if (prompt.length > 500) {
        const err = new Error(`Vraag ${index + 1} is te lang.`);
        err.statusCode = 400;
        throw err;
      }
      const labels = (Array.isArray(question.options) ? question.options : [])
        .map((option) => String(option?.label || '').trim())
        .filter(Boolean);
      if (labels.length < 2) {
        const err = new Error(`Vraag ${index + 1} heeft minstens twee antwoorden nodig.`);
        err.statusCode = 400;
        throw err;
      }
      if (labels.length > 12) {
        const err = new Error(`Vraag ${index + 1} heeft maximaal 12 antwoorden.`);
        err.statusCode = 400;
        throw err;
      }
      if (labels.some((label) => label.length > 255)) {
        const err = new Error(`Een antwoord bij vraag ${index + 1} is te lang.`);
        err.statusCode = 400;
        throw err;
      }
      return {
        prompt,
        allowMultiple: asBool(question.allow_multiple),
        labels,
      };
    });
  }

  function normalizePayload(body, { requireOrg }) {
    const title = String(body?.title || '').trim();
    if (!title) {
      const err = new Error('Vul een titel in.');
      err.statusCode = 400;
      throw err;
    }
    if (title.length > 255) {
      const err = new Error('De titel is te lang.');
      err.statusCode = 400;
      throw err;
    }
    const visibility = body?.visibility === 'visible' ? 'visible' : 'anonymous';
    const intro = body?.intro != null ? String(body.intro).trim() : '';
    const imageUrl = body?.image_url != null && String(body.image_url).trim()
      ? String(body.image_url).trim()
      : null;
    let organizationId = body?.organization_id != null ? parseInt(body.organization_id, 10) : null;
    if (requireOrg) {
      if (!organizationId || Number.isNaN(organizationId)) {
        const err = new Error('Kies een organisatie.');
        err.statusCode = 400;
        throw err;
      }
    } else {
      organizationId = null;
    }
    const questions = normalizeQuestions(body?.questions);
    const closesAt = toMysqlDateTime(body?.closes_at);
    const isPublished = asBool(body?.is_published);
    return { title, intro: intro || null, imageUrl, visibility, organizationId, questions, closesAt, isPublished };
  }

  async function voteCount(pollId) {
    const result = await executeQuery(
      'SELECT COUNT(DISTINCT user_id) AS voters FROM poll_votes WHERE poll_id = ?',
      [pollId]
    );
    return Number(result.rows?.[0]?.voters || 0);
  }

  async function replaceQuestions(pollId, questions) {
    const voters = await voteCount(pollId);
    if (voters > 0) {
      const err = new Error('Er is al gestemd. De vragen kunnen niet meer worden aangepast.');
      err.statusCode = 400;
      throw err;
    }
    const existing = await executeQuery('SELECT id FROM poll_questions WHERE poll_id = ?', [pollId]);
    const ids = (existing.rows || []).map((row) => row.id);
    if (ids.length) {
      const marks = ids.map(() => '?').join(',');
      await executeQuery(`DELETE FROM poll_options WHERE question_id IN (${marks})`, ids);
      await executeQuery('DELETE FROM poll_questions WHERE poll_id = ?', [pollId]);
    }
    for (let q = 0; q < questions.length; q += 1) {
      const question = questions[q];
      const inserted = await executeInsert(
        'INSERT INTO poll_questions (poll_id, position, prompt, allow_multiple) VALUES (?, ?, ?, ?)',
        [pollId, q, question.prompt, question.allowMultiple ? 1 : 0]
      );
      const questionId = inserted.insertId || inserted.rows?.[0]?.id;
      for (let o = 0; o < question.labels.length; o += 1) {
        await executeInsert(
          'INSERT INTO poll_options (question_id, position, label) VALUES (?, ?, ?)',
          [questionId, o, question.labels[o]]
        );
      }
    }
  }

  async function loadStructure(pollId) {
    const questions = await executeQuery(
      'SELECT id, prompt, allow_multiple, position FROM poll_questions WHERE poll_id = ? ORDER BY position ASC, id ASC',
      [pollId]
    );
    const rows = questions.rows || [];
    if (!rows.length) return [];
    const ids = rows.map((row) => row.id);
    const marks = ids.map(() => '?').join(',');
    const options = await executeQuery(
      `SELECT id, question_id, label, position FROM poll_options WHERE question_id IN (${marks}) ORDER BY position ASC, id ASC`,
      ids
    );
    const counts = await executeQuery(
      `SELECT option_id, COUNT(*) AS votes FROM poll_votes WHERE poll_id = ? GROUP BY option_id`,
      [pollId]
    );
    const countMap = new Map((counts.rows || []).map((row) => [Number(row.option_id), Number(row.votes)]));
    const byQuestion = new Map();
    for (const option of options.rows || []) {
      const list = byQuestion.get(option.question_id) || [];
      list.push(option);
      byQuestion.set(option.question_id, list);
    }
    return rows.map((question) => {
      const opts = byQuestion.get(question.id) || [];
      const total = opts.reduce((sum, option) => sum + (countMap.get(Number(option.id)) || 0), 0);
      return {
        id: question.id,
        prompt: question.prompt,
        allow_multiple: asBool(question.allow_multiple),
        options: opts.map((option) => {
          const votes = countMap.get(Number(option.id)) || 0;
          return {
            id: option.id,
            label: option.label,
            votes,
            percent: total > 0 ? Math.round((votes / total) * 100) : 0,
          };
        }),
      };
    });
  }

  async function attachNames(pollId, questions, { optionNames, respondents }) {
    if (!optionNames && !respondents) return { questions, respondents: [] };
    const result = await executeQuery(
      `SELECT v.question_id, v.option_id, v.user_id, u.first_name, u.last_name
       FROM poll_votes v
       JOIN users u ON u.id = v.user_id
       WHERE v.poll_id = ?
       ORDER BY u.first_name ASC, u.last_name ASC, v.id ASC`,
      [pollId]
    );
    const votes = result.rows || [];
    if (optionNames) {
      const byOption = new Map();
      for (const vote of votes) {
        const list = byOption.get(Number(vote.option_id)) || [];
        list.push(displayName(vote));
        byOption.set(Number(vote.option_id), list);
      }
      questions = questions.map((question) => ({
        ...question,
        options: question.options.map((option) => ({
          ...option,
          voter_names: byOption.get(Number(option.id)) || [],
        })),
      }));
    }
    let people = [];
    if (respondents) {
      const byUser = new Map();
      for (const vote of votes) {
        if (!byUser.has(vote.user_id)) {
          byUser.set(vote.user_id, { name: displayName(vote), answers: [] });
        }
        const person = byUser.get(vote.user_id);
        let answer = person.answers.find((item) => item.question_id === vote.question_id);
        if (!answer) {
          answer = { question_id: vote.question_id, option_ids: [] };
          person.answers.push(answer);
        }
        answer.option_ids.push(vote.option_id);
      }
      people = [...byUser.values()];
    }
    return { questions, respondents: people };
  }

  async function myVotes(pollId, userId) {
    if (!userId) return new Map();
    const result = await executeQuery(
      'SELECT question_id, option_id FROM poll_votes WHERE poll_id = ? AND user_id = ?',
      [pollId, userId]
    );
    const map = new Map();
    for (const row of result.rows || []) {
      const list = map.get(row.question_id) || [];
      list.push(row.option_id);
      map.set(row.question_id, list);
    }
    return map;
  }

  function shapeQuestions(questions, mine, reveal) {
    return questions.map((question) => ({
      id: question.id,
      prompt: question.prompt,
      allow_multiple: question.allow_multiple,
      my_option_ids: mine.get(question.id) || [],
      options: question.options.map((option) => {
        if (!reveal) return { id: option.id, label: option.label };
        const shaped = {
          id: option.id,
          label: option.label,
          votes: option.votes,
          percent: option.percent,
        };
        if (option.voter_names) shaped.voter_names = option.voter_names;
        return shaped;
      }),
    }));
  }

  async function loadPollRow(id) {
    const result = await executeQuery(
      `SELECT p.*, o.name AS organization_name, o.logo_url AS organization_logo, o.brand_color AS organization_brand_color
       FROM polls p
       LEFT JOIN organizations o ON o.id = p.organization_id
       WHERE p.id = ?`,
      [id]
    );
    return result.rows?.[0] || null;
  }

  function summary(row, voters, questionCount) {
    return {
      id: row.id,
      title: row.title,
      intro: row.intro || '',
      image_url: row.image_url || null,
      organization_id: row.organization_id,
      organization_name: row.organization_name || null,
      organization_logo: row.organization_logo || null,
      organization_brand_color: row.organization_brand_color || null,
      visibility: row.visibility === 'visible' ? 'visible' : 'anonymous',
      closes_at: row.closes_at || null,
      is_published: asBool(row.is_published),
      published_at: row.published_at || row.created_at,
      created_at: row.created_at,
      closed: isClosed(row.closes_at),
      voter_count: voters,
      question_count: questionCount,
    };
  }

  async function presentPoll(row, { userId, audience }) {
    const questions = await loadStructure(row.id);
    const voters = await voteCount(row.id);
    const closed = isClosed(row.closes_at);
    const mine = await myVotes(row.id, userId);
    const hasVoted = mine.size > 0;
    const visible = row.visibility === 'visible';
    const single = questions.length === 1;
    const reveal = audience !== 'public' || hasVoted || closed;
    const optionNames = visible && single && (audience !== 'public' || reveal);
    const respondents = visible && audience !== 'public';
    const named = await attachNames(row.id, questions, { optionNames, respondents });
    const base = summary(row, voters, questions.length);
    return {
      ...base,
      has_voted: hasVoted,
      questions: shapeQuestions(named.questions, mine, reveal || audience !== 'public'),
      respondents: respondents ? named.respondents : [],
    };
  }

  async function notifyFollowers(row) {
    if (!row?.organization_id || !row?.id || !row?.title) return;
    try {
      const claim = await executeQuery(
        'UPDATE polls SET followers_notified_at = NOW() WHERE id = ? AND followers_notified_at IS NULL',
        [row.id]
      );
      if (!claim.rowCount) return;
    } catch (error) {
      console.warn('[poll] push-claim mislukt:', error.message);
    }
    const org = await executeQuery('SELECT name, logo_url FROM organizations WHERE id = ?', [row.organization_id]);
    if (!org.rows?.length) return;
    const imageUrl = pushRichImageUrl(row.image_url, org.rows[0].logo_url);
    const payload = {
      title: `📣 ${org.rows[0].name}`,
      body: row.title,
      data: {
        type: 'poll',
        pollId: Number(row.id),
        organizationId: Number(row.organization_id),
      },
    };
    if (imageUrl) payload.imageUrl = imageUrl;
    try {
      await sendNotificationToFollowers(row.organization_id, payload, 'news');
    } catch (error) {
      try {
        await executeQuery('UPDATE polls SET followers_notified_at = NULL WHERE id = ?', [row.id]);
      } catch { /* ignore */ }
      console.warn('[poll] push mislukt:', error.message);
    }
  }

  async function insertPoll(authorId, organizationId, payload) {
    const inserted = await executeInsert(
      `INSERT INTO polls (title, intro, image_url, organization_id, author_id, visibility, closes_at, is_published, published_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${payload.isPublished ? 'NOW()' : 'NULL'})`,
      [
        payload.title,
        payload.intro,
        payload.imageUrl,
        organizationId,
        authorId,
        payload.visibility,
        payload.closesAt,
        payload.isPublished ? 1 : 0,
      ]
    );
    const id = inserted.insertId || inserted.rows?.[0]?.id;
    await replaceQuestions(id, payload.questions);
    return id;
  }

  async function updatePoll(existing, payload, { allowOrgChange }) {
    const voters = await voteCount(existing.id);
    const questionsChanged = JSON.stringify(payload.questions) !== JSON.stringify(await questionsSnapshot(existing.id));
    if (voters > 0 && questionsChanged) {
      const err = new Error('Er is al gestemd. De vragen kunnen niet meer worden aangepast.');
      err.statusCode = 400;
      throw err;
    }
    const orgId = allowOrgChange ? payload.organizationId : existing.organization_id;
    const publishing = payload.isPublished && !asBool(existing.is_published);
    const unpublishing = !payload.isPublished && asBool(existing.is_published);
    await executeQuery(
      `UPDATE polls
       SET title = ?, intro = ?, image_url = ?, organization_id = ?, visibility = ?, closes_at = ?,
           is_published = ?, published_at = CASE WHEN ? = 1 AND published_at IS NULL THEN NOW() ELSE published_at END,
           followers_notified_at = CASE WHEN ? = 1 THEN NULL ELSE followers_notified_at END,
           updated_at = NOW()
       WHERE id = ?`,
      [
        payload.title,
        payload.intro,
        payload.imageUrl,
        orgId,
        payload.visibility,
        payload.closesAt,
        payload.isPublished ? 1 : 0,
        publishing ? 1 : 0,
        unpublishing ? 1 : 0,
        existing.id,
      ]
    );
    if (voters === 0) await replaceQuestions(existing.id, payload.questions);
    return publishing;
  }

  async function questionsSnapshot(pollId) {
    const questions = await loadStructure(pollId);
    return questions.map((question) => ({
      prompt: question.prompt,
      allowMultiple: question.allow_multiple,
      labels: question.options.map((option) => option.label),
    }));
  }

  function bustCache() {
    invalidateCache('/api/polls');
  }

  app.get('/api/polls', async (req, res) => {
    try {
      await ensurePollTables();
      const params = [];
      let where = 'WHERE p.is_published = 1 AND (p.published_at IS NULL OR p.published_at <= NOW())';
      if (req.query.organization_id) {
        where += ' AND p.organization_id = ?';
        params.push(parseInt(req.query.organization_id, 10));
      }
      if (req.query.search) {
        where += ' AND (p.title LIKE ? OR p.intro LIKE ?)';
        const term = `%${String(req.query.search).trim()}%`;
        params.push(term, term);
      }
      const result = await executeQuery(
        `SELECT p.id, p.title, p.intro, p.image_url, p.organization_id, p.visibility, p.closes_at,
                p.is_published, p.published_at, p.created_at,
                o.name AS organization_name, o.logo_url AS organization_logo, o.brand_color AS organization_brand_color,
                (SELECT COUNT(*) FROM poll_questions q WHERE q.poll_id = p.id) AS question_count,
                (SELECT COUNT(DISTINCT v.user_id) FROM poll_votes v WHERE v.poll_id = p.id) AS voter_count
         FROM polls p
         LEFT JOIN organizations o ON o.id = p.organization_id
         ${where}
         ORDER BY COALESCE(p.published_at, p.created_at) DESC
         LIMIT 50`,
        params
      );
      const polls = (result.rows || []).map((row) => summary(row, Number(row.voter_count || 0), Number(row.question_count || 0)));
      res.json({ polls });
    } catch (error) {
      console.error('GET /api/polls', error);
      res.status(500).json({ error: 'Peilingen laden mislukt', message: error.message });
    }
  });

  app.get('/api/polls/:id', async (req, res) => {
    try {
      await ensurePollTables();
      const row = await loadPollRow(req.params.id);
      if (!row || !asBool(row.is_published)) return res.status(404).json({ error: 'Peiling niet gevonden' });
      const poll = await presentPoll(row, { userId: readUserId(req), audience: 'public' });
      res.json({ poll });
    } catch (error) {
      console.error('GET /api/polls/:id', error);
      res.status(500).json({ error: 'Peiling laden mislukt', message: error.message });
    }
  });

  app.post('/api/polls/:id/vote', authenticateToken, async (req, res) => {
    try {
      await ensurePollTables();
      const row = await loadPollRow(req.params.id);
      if (!row || !asBool(row.is_published)) return res.status(404).json({ error: 'Peiling niet gevonden' });
      if (isClosed(row.closes_at)) return res.status(400).json({ error: 'Deze peiling is gesloten.' });
      const userId = req.user.userId;
      const questions = await loadStructure(row.id);
      const answers = Array.isArray(req.body?.answers) ? req.body.answers : [];
      const byQuestion = new Map(answers.map((answer) => [Number(answer.question_id), answer]));
      const planned = [];
      for (const question of questions) {
        const answer = byQuestion.get(Number(question.id));
        const optionIds = [...new Set((answer?.option_ids || []).map((id) => Number(id)).filter(Boolean))];
        if (!optionIds.length) return res.status(400).json({ error: 'Beantwoord alle vragen.' });
        if (!question.allow_multiple && optionIds.length !== 1) {
          return res.status(400).json({ error: 'Kies één antwoord per vraag.' });
        }
        const allowed = new Set(question.options.map((option) => Number(option.id)));
        if (optionIds.some((id) => !allowed.has(id))) {
          return res.status(400).json({ error: 'Een gekozen antwoord hoort niet bij deze vraag.' });
        }
        planned.push({ questionId: question.id, optionIds });
      }
      for (const item of planned) {
        await executeQuery('DELETE FROM poll_votes WHERE user_id = ? AND question_id = ?', [userId, item.questionId]);
        for (const optionId of item.optionIds) {
          await executeInsert(
            'INSERT INTO poll_votes (poll_id, question_id, option_id, user_id) VALUES (?, ?, ?, ?)',
            [row.id, item.questionId, optionId, userId]
          );
        }
      }
      bustCache();
      const poll = await presentPoll(row, { userId, audience: 'public' });
      res.json({ poll });
    } catch (error) {
      console.error('POST /api/polls/:id/vote', error);
      res.status(error.statusCode || 500).json({ error: error.message || 'Stemmen mislukt' });
    }
  });

  function orgRoutes(base, { admin }) {
    const guard = admin
      ? [authenticateToken, requireAdmin]
      : [authenticateToken, requireOrgPortal];

    app.get(base, ...guard, async (req, res) => {
      try {
        await ensurePollTables();
        const params = [];
        let where = 'WHERE 1=1';
        if (!admin) {
          where += ' AND p.organization_id = ?';
          params.push(req.organizationId);
        }
        const result = await executeQuery(
          `SELECT p.*, o.name AS organization_name, o.logo_url AS organization_logo, o.brand_color AS organization_brand_color,
                  (SELECT COUNT(*) FROM poll_questions q WHERE q.poll_id = p.id) AS question_count,
                  (SELECT COUNT(DISTINCT v.user_id) FROM poll_votes v WHERE v.poll_id = p.id) AS voter_count
           FROM polls p
           LEFT JOIN organizations o ON o.id = p.organization_id
           ${where}
           ORDER BY p.created_at DESC
           LIMIT 100`,
          params
        );
        const polls = (result.rows || []).map((row) => summary(row, Number(row.voter_count || 0), Number(row.question_count || 0)));
        res.json({ polls });
      } catch (error) {
        console.error(`GET ${base}`, error);
        res.status(500).json({ error: 'Peilingen laden mislukt', message: error.message });
      }
    });

    app.get(`${base}/:id`, ...guard, async (req, res) => {
      try {
        await ensurePollTables();
        const row = await loadPollRow(req.params.id);
        if (!row) return res.status(404).json({ error: 'Peiling niet gevonden' });
        if (!admin && Number(row.organization_id) !== Number(req.organizationId)) {
          return res.status(404).json({ error: 'Peiling niet gevonden' });
        }
        const poll = await presentPoll(row, { userId: null, audience: admin ? 'admin' : 'org' });
        res.json({ poll });
      } catch (error) {
        console.error(`GET ${base}/:id`, error);
        res.status(500).json({ error: 'Peiling laden mislukt', message: error.message });
      }
    });

    app.post(base, ...guard, async (req, res) => {
      try {
        await ensurePollTables();
        const payload = normalizePayload(req.body, { requireOrg: admin });
        const organizationId = admin ? payload.organizationId : req.organizationId;
        const id = await insertPoll(req.user.userId, organizationId, payload);
        bustCache();
        const row = await loadPollRow(id);
        if (payload.isPublished) await notifyFollowers(row);
        const poll = await presentPoll(row, { userId: null, audience: admin ? 'admin' : 'org' });
        res.status(201).json({ poll });
      } catch (error) {
        console.error(`POST ${base}`, error);
        res.status(error.statusCode || 500).json({ error: error.message || 'Peiling opslaan mislukt' });
      }
    });

    app.put(`${base}/:id`, ...guard, async (req, res) => {
      try {
        await ensurePollTables();
        const existing = await loadPollRow(req.params.id);
        if (!existing) return res.status(404).json({ error: 'Peiling niet gevonden' });
        if (!admin && Number(existing.organization_id) !== Number(req.organizationId)) {
          return res.status(404).json({ error: 'Peiling niet gevonden' });
        }
        const payload = normalizePayload(req.body, { requireOrg: admin });
        const publishing = await updatePoll(existing, payload, { allowOrgChange: admin });
        bustCache();
        const row = await loadPollRow(existing.id);
        if (publishing || (payload.isPublished && !existing.followers_notified_at)) await notifyFollowers(row);
        const poll = await presentPoll(row, { userId: null, audience: admin ? 'admin' : 'org' });
        res.json({ poll });
      } catch (error) {
        console.error(`PUT ${base}/:id`, error);
        res.status(error.statusCode || 500).json({ error: error.message || 'Peiling opslaan mislukt' });
      }
    });

    app.delete(`${base}/:id`, ...guard, async (req, res) => {
      try {
        await ensurePollTables();
        const existing = await loadPollRow(req.params.id);
        if (!existing) return res.status(404).json({ error: 'Peiling niet gevonden' });
        if (!admin && Number(existing.organization_id) !== Number(req.organizationId)) {
          return res.status(404).json({ error: 'Peiling niet gevonden' });
        }
        const questions = await executeQuery('SELECT id FROM poll_questions WHERE poll_id = ?', [existing.id]);
        const ids = (questions.rows || []).map((row) => row.id);
        await executeQuery('DELETE FROM poll_votes WHERE poll_id = ?', [existing.id]);
        if (ids.length) {
          const marks = ids.map(() => '?').join(',');
          await executeQuery(`DELETE FROM poll_options WHERE question_id IN (${marks})`, ids);
        }
        await executeQuery('DELETE FROM poll_questions WHERE poll_id = ?', [existing.id]);
        await executeQuery('DELETE FROM polls WHERE id = ?', [existing.id]);
        bustCache();
        res.json({ ok: true });
      } catch (error) {
        console.error(`DELETE ${base}/:id`, error);
        res.status(500).json({ error: 'Verwijderen mislukt', message: error.message });
      }
    });
  }

  orgRoutes('/api/org/polls', { admin: false });
  orgRoutes('/api/admin/polls', { admin: true });
}

module.exports = { registerPollRoutes };
