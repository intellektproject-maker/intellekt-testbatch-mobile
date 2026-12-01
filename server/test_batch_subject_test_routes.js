const TABLE = 'public.tests';

function normalizeSubject(value) {
  const raw = String(value ?? '').trim();
  const normalized = raw.toLowerCase().replace(/[._-]/g, ' ').replace(/\s+/g, ' ');
  if (['math', 'maths', 'mathematics'].includes(normalized)) return 'Mathematics';
  if (['physics', 'phys'].includes(normalized)) return 'Physics';
  return raw;
}

async function ensureTestBatchSubjectTestsTable(pool) {
  // This is an independent Test Batch backend. Create its own canonical tests
  // table when deploying to a fresh database; do not rely on the legacy
  // dashboard/production schema being present.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      test_code VARCHAR(64) PRIMARY KEY,
      subject_id INTEGER NOT NULL,
      test_date DATE NOT NULL DEFAULT CURRENT_DATE,
      total_marks NUMERIC(8,2) NOT NULL CHECK (total_marks > 0),
      portion TEXT NOT NULL DEFAULT '',
      chapter TEXT NOT NULL DEFAULT '',
      created_by VARCHAR(128),
      class VARCHAR(32) NOT NULL,
      board VARCHAR(64) NOT NULL,
      duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
      test_date_from DATE,
      test_date_to DATE,
      duration_hours NUMERIC(5,2),
      subject_based_flow BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    ALTER TABLE ${TABLE}
      ADD COLUMN IF NOT EXISTS test_date_from DATE,
      ADD COLUMN IF NOT EXISTS test_date_to DATE,
      ADD COLUMN IF NOT EXISTS duration_hours NUMERIC(5,2),
      ADD COLUMN IF NOT EXISTS subject_based_flow BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  `);
}

function registerTestBatchSubjectTestRoutes(app, pool) {
  app.get('/test-batch/subject-tests', async (req, res) => {
    try {
      // Keep this listing independent from the legacy subjects join. The POST
      // endpoint already resolves the subject ID; use it to label records.
      const result = await pool.query(`
        SELECT t.test_code,
               CASE WHEN t.subject_id = 1 THEN 'Mathematics'
                    WHEN t.subject_id = 2 THEN 'Physics'
                    ELSE 'Subject ' || t.subject_id::TEXT END AS subject_name,
               t.total_marks, t.class AS class, t.board, t.portion,
               COALESCE(t.duration_hours, t.duration_minutes / 60.0) AS duration_hours,
               t.test_date_from, t.test_date_to,
               'Scheduled' AS status, t.created_at, t.updated_at,
               0::INTEGER AS registration_count
        FROM ${TABLE} t
        WHERE t.subject_based_flow = TRUE
        ORDER BY t.created_at DESC, t.test_code ASC
      `);
      res.json({ tests: result.rows });
    } catch (error) {
      console.error('GET /test-batch/subject-tests error:', error);
      res.status(500).json({ error: 'Unable to load posted subject tests.' });
    }
  });

  app.post('/test-batch/subject-tests', async (req, res) => {
    const body = req.body || {};
    const testCode = String(body.test_code || '').trim().toUpperCase();
    const subject = normalizeSubject(body.subject ?? body.subject_name ?? body.selected_subject ?? body.subjectName);
    const className = String(body.class ?? body.class_name ?? body.className ?? '').trim();
    const board = String(body.board || '').trim();
    const portion = String(body.portions ?? body.portion ?? body.portion_name ?? '').trim();
    const marks = Number(body.total_marks ?? body.totalMarks);
    const hours = Number(body.duration_hours ?? body.durationHours);
    const from = body.test_date_from ? String(body.test_date_from).trim() : null;
    const to = body.test_date_to ? String(body.test_date_to).trim() : null;
    const createdBy = String(body.adminId || body.created_by || '').trim() || null;

    const missing = [];
    if (!testCode) missing.push('test code');
    if (!['Mathematics', 'Physics'].includes(subject)) missing.push('subject');
    if (!className) missing.push('class');
    if (!board) missing.push('board');
    if (!portion) missing.push('portions');
    if (!Number.isFinite(marks) || marks <= 0) missing.push('total marks');
    if (!Number.isFinite(hours) || hours <= 0) missing.push('duration');
    if (missing.length) {
      return res.status(400).json({
        error: `Required test details are missing or invalid: ${missing.join(', ')}.`,
        missing_fields: missing
      });
    }
    if (subject === 'Mathematics') {
      if (!from || !to || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(from) ||
          !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(to) || to < from) {
        return res.status(400).json({ error: 'Mathematics requires a valid date range (from and to).' });
      }
    } else if (from || to) {
      return res.status(400).json({ error: 'Physics does not use a test date range.' });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const subjectResult = await client.query(
        `SELECT subject_id FROM public.subjects
         WHERE LOWER(TRIM(subject_name)) LIKE $1
         ORDER BY CASE WHEN LOWER(TRIM(subject_name)) = $2 THEN 0 ELSE 1 END
         LIMIT 1`,
        [subject === 'Mathematics' ? '%math%' : '%phys%', subject.toLowerCase()]
      );
      if (!subjectResult.rows.length) {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'The selected subject is not configured in the subjects table.' });
      }
      const subjectId = subjectResult.rows[0].subject_id;
      const result = await client.query(`
        INSERT INTO ${TABLE}
          (test_code, subject_id, test_date, total_marks, portion, chapter,
           created_by, class, board, duration_minutes,
           test_date_from, test_date_to, duration_hours, subject_based_flow)
        VALUES
          ($1, $2, COALESCE($3::date, CURRENT_DATE), $4, $5, '',
           $6, $7, $8, $9, $3, $10, $11, TRUE)
        RETURNING test_code, subject_id, total_marks, class AS class,
                  board, portion, duration_hours, test_date_from, test_date_to,
                  created_at, updated_at
      `, [testCode, subjectId, from, marks, portion, createdBy, className, board,
          Math.round(hours * 60), to, hours]);
      await client.query('COMMIT');
      res.status(201).json({ message: 'Test posted successfully.', test: { ...result.rows[0], subject_name: subject, status: 'Scheduled', registration_count: 0 } });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error.code === '23505') return res.status(409).json({ error: 'Test code already exists.' });
      console.error('POST /test-batch/subject-tests error:', error);
      res.status(500).json({ error: 'Unable to post test.' });
    } finally {
      client.release();
    }
  });

  app.put('/test-batch/subject-tests/:testCode', async (req, res) => {
    const oldCode = String(req.params.testCode || '').trim().toUpperCase();
    const body = req.body || {};
    const testCode = String(body.test_code || oldCode).trim().toUpperCase();
    const subject = normalizeSubject(body.subject ?? body.subject_name ?? body.selected_subject ?? body.subjectName);
    const className = String(body.class ?? body.class_name ?? body.className ?? '').trim();
    const board = String(body.board || '').trim();
    const portion = String(body.portions ?? body.portion ?? body.portion_name ?? '').trim();
    const marks = Number(body.total_marks ?? body.totalMarks);
    const hours = Number(body.duration_hours ?? body.durationHours);
    const from = body.test_date_from ? String(body.test_date_from).trim() : null;
    const to = body.test_date_to ? String(body.test_date_to).trim() : null;
    const missing = [];
    if (!testCode) missing.push('test code');
    if (!['Mathematics', 'Physics'].includes(subject)) missing.push('subject');
    if (!className) missing.push('class');
    if (!board) missing.push('board');
    if (!portion) missing.push('portions');
    if (!Number.isFinite(marks) || marks <= 0) missing.push('total marks');
    if (!Number.isFinite(hours) || hours <= 0) missing.push('duration');
    if (missing.length) {
      return res.status(400).json({
        error: `Required test details are missing or invalid: ${missing.join(', ')}.`,
        missing_fields: missing
      });
    }
    if (subject === 'Mathematics') {
      if (!from || !to || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(from) ||
          !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(to) || to < from) {
        return res.status(400).json({ error: 'Mathematics requires a valid date range (from and to).' });
      }
    } else if (from || to) {
      return res.status(400).json({ error: 'Physics does not use a test date range.' });
    }
    try {
      const subjectResult = await pool.query(
        `SELECT subject_id FROM public.subjects
         WHERE LOWER(TRIM(subject_name)) LIKE $1
         ORDER BY CASE WHEN LOWER(TRIM(subject_name)) = $2 THEN 0 ELSE 1 END
         LIMIT 1`,
        [subject === 'Mathematics' ? '%math%' : '%phys%', subject.toLowerCase()]
      );
      if (!subjectResult.rows.length) return res.status(400).json({ error: 'The selected subject is not configured in the subjects table.' });
      const result = await pool.query(`
        UPDATE ${TABLE}
        SET test_code=$1, subject_id=$2, test_date=COALESCE($3::date, CURRENT_DATE),
            total_marks=$4, portion=$5, class=$6, board=$7, duration_minutes=$8,
            test_date_from=$3, test_date_to=$9, duration_hours=$10,
            updated_at=CURRENT_TIMESTAMP
        WHERE UPPER(TRIM(test_code))=UPPER(TRIM($11)) AND subject_based_flow=TRUE
        RETURNING test_code, total_marks, class AS class, board, portion,
                  duration_hours, test_date_from, test_date_to, created_at, updated_at
      `, [testCode, subjectResult.rows[0].subject_id, from, marks, portion, className,
          board, Math.round(hours * 60), to, hours, oldCode]);
      if (!result.rows.length) return res.status(404).json({ error: 'Posted test not found.' });
      res.json({ message: 'Test updated successfully.', test: { ...result.rows[0], subject_name: subject, status: 'Scheduled', registration_count: 0 } });
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Test code already exists.' });
      console.error('PUT /test-batch/subject-tests error:', error);
      res.status(500).json({ error: 'Unable to update test.' });
    }
  });

  app.delete('/test-batch/subject-tests/:testCode', async (req, res) => {
    try {
      const result = await pool.query(
        `DELETE FROM ${TABLE} WHERE UPPER(TRIM(test_code))=UPPER(TRIM($1)) AND subject_based_flow=TRUE RETURNING test_code`,
        [String(req.params.testCode || '').trim()]
      );
      if (!result.rows.length) return res.status(404).json({ error: 'Posted test not found.' });
      res.json({ message: 'Test deleted successfully.' });
    } catch (error) {
      console.error('DELETE /test-batch/subject-tests error:', error);
      res.status(500).json({ error: 'Unable to delete test.' });
    }
  });
}

module.exports = { ensureTestBatchSubjectTestsTable, registerTestBatchSubjectTestRoutes };
