const TABLE = 'public.tests';
const REG_TABLE = 'public.test_batch_subject_test_registrations';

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
      ADD COLUMN IF NOT EXISTS subject_id INTEGER NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS test_date DATE NOT NULL DEFAULT CURRENT_DATE,
      ADD COLUMN IF NOT EXISTS total_marks NUMERIC(8,2) NOT NULL DEFAULT 1,
      ADD COLUMN IF NOT EXISTS portion TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS chapter TEXT NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS class VARCHAR(32) NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS board VARCHAR(64) NOT NULL DEFAULT '',
      ADD COLUMN IF NOT EXISTS duration_minutes INTEGER NOT NULL DEFAULT 60,
      ADD COLUMN IF NOT EXISTS test_date_from DATE,
      ADD COLUMN IF NOT EXISTS test_date_to DATE,
      ADD COLUMN IF NOT EXISTS duration_hours NUMERIC(5,2),
      ADD COLUMN IF NOT EXISTS subject_based_flow BOOLEAN NOT NULL DEFAULT FALSE,
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${REG_TABLE} (
      id BIGSERIAL PRIMARY KEY,
      roll_no VARCHAR(64) NOT NULL,
      test_code VARCHAR(64) NOT NULL REFERENCES ${TABLE}(test_code) ON DELETE CASCADE,
      test_date DATE NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_test_batch_subject_reg_student_test
      ON ${REG_TABLE} (UPPER(TRIM(roll_no)), UPPER(TRIM(test_code)))
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_test_batch_subject_reg_student_date
      ON ${REG_TABLE} (UPPER(TRIM(roll_no)), test_date)
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.test_batch_attendance (
      id BIGSERIAL PRIMARY KEY, roll_no VARCHAR(64) NOT NULL,
      attendance_date DATE NOT NULL, test_code VARCHAR(64) NOT NULL,
      status VARCHAR(10) NOT NULL CHECK (status IN ('Present', 'Absent')),
      marked_by_name VARCHAR(128), updated_by_name VARCHAR(128),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    ALTER TABLE public.test_batch_attendance
      ADD COLUMN IF NOT EXISTS roll_no VARCHAR(64),
      ADD COLUMN IF NOT EXISTS attendance_date DATE,
      ADD COLUMN IF NOT EXISTS test_code VARCHAR(64),
      ADD COLUMN IF NOT EXISTS status VARCHAR(10),
      ADD COLUMN IF NOT EXISTS marked_by_name VARCHAR(128),
      ADD COLUMN IF NOT EXISTS updated_by_name VARCHAR(128),
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  `);
  await pool.query(`
    CREATE UNIQUE INDEX IF NOT EXISTS uq_test_batch_attendance_roll_date_test
      ON public.test_batch_attendance (roll_no, attendance_date, test_code)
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


  // Student-facing list: only subject-based tests matching the student's class and board.
  app.get('/test-batch/subject-tests/student/:rollNo', async (req, res) => {
    const rollNo = String(req.params.rollNo || '').trim().toUpperCase();
    if (!/^IA[0-9]{3,}$/.test(rollNo)) {
      return res.status(400).json({ error: 'Invalid student roll number.' });
    }

    try {
      const studentResult = await pool.query(
        `SELECT roll_no, class, board
         FROM public.students
         WHERE UPPER(TRIM(roll_no)) = $1
         LIMIT 1`,
        [rollNo]
      );
      if (!studentResult.rows.length) {
        return res.status(404).json({ error: 'Student not found.' });
      }
      const student = studentResult.rows[0];

      const result = await pool.query(
        `SELECT t.test_code,
                CASE WHEN t.subject_id = 1 THEN 'Mathematics'
                     WHEN t.subject_id = 2 THEN 'Physics'
                     ELSE 'Subject ' || t.subject_id::TEXT END AS subject_name,
                t.total_marks, t.class, t.board, t.portion, t.chapter,
                t.duration_minutes,
                COALESCE(t.duration_hours, t.duration_minutes / 60.0) AS duration_hours,
                TO_CHAR(t.test_date, 'YYYY-MM-DD') AS test_date,
                TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from,
                TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to,
                (r.id IS NOT NULL) AS is_registered,
                TO_CHAR(r.test_date, 'YYYY-MM-DD') AS registered_test_date,
                TO_CHAR(r.created_at, 'YYYY-MM-DD') AS registered_at,
                COALESCE((
                  SELECT JSON_AGG(TO_CHAR(booked.test_date, 'YYYY-MM-DD')
                                 ORDER BY booked.test_date)
                  FROM ${REG_TABLE} booked
                  WHERE UPPER(TRIM(booked.roll_no)) = $1
                ), '[]'::json) AS booked_dates
         FROM ${TABLE} t
         LEFT JOIN ${REG_TABLE} r
           ON UPPER(TRIM(r.roll_no)) = $1
          AND UPPER(TRIM(r.test_code)) = UPPER(TRIM(t.test_code))
         WHERE t.subject_based_flow = TRUE
           AND TRIM(t.class) = TRIM($2)
           AND UPPER(TRIM(t.board)) = UPPER(TRIM($3))
         ORDER BY t.created_at DESC, t.test_code ASC`,
        [rollNo, student.class, student.board]
      );
      return res.json({ tests: result.rows });
    } catch (error) {
      console.error('GET /test-batch/subject-tests/student/:rollNo error:', error);
      return res.status(500).json({ error: 'Unable to load available subject-based tests.' });
    }
  });

  // Student registration for a single subject test/date.
  app.post('/test-batch/subject-tests/:testCode/register', async (req, res) => {
    const rollNo = String(req.body?.roll_no || '').trim().toUpperCase();
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    const testDate = String(req.body?.test_date || '').trim();

    if (!/^IA[0-9]{3,}$/.test(rollNo)) {
      return res.status(400).json({ error: 'Invalid student roll number.' });
    }
    if (!testCode) {
      return res.status(400).json({ error: 'Test code is required.' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(testDate)) {
      return res.status(400).json({ error: 'A valid test date is required (YYYY-MM-DD).' });
    }
    const parsedDate = new Date(`${testDate}T00:00:00.000Z`);
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== testDate) {
      return res.status(400).json({ error: 'The selected test date is invalid.' });
    }

    try {
      const studentResult = await pool.query(
        `SELECT roll_no, class, board
         FROM public.students
         WHERE UPPER(TRIM(roll_no)) = $1
         LIMIT 1`,
        [rollNo]
      );
      if (!studentResult.rows.length) {
        return res.status(404).json({ error: 'Student not found.' });
      }
      const student = studentResult.rows[0];

      const testResult = await pool.query(
        `SELECT t.test_code, t.class, t.board, t.subject_id,
                TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from,
                TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to,
                CASE WHEN t.subject_id = 1 THEN 'Mathematics'
                     WHEN t.subject_id = 2 THEN 'Physics'
                     ELSE 'Subject ' || t.subject_id::TEXT END AS subject_name
         FROM ${TABLE} t
         WHERE UPPER(TRIM(t.test_code)) = $1
           AND t.subject_based_flow = TRUE
           AND TRIM(t.class) = TRIM($2)
           AND UPPER(TRIM(t.board)) = UPPER(TRIM($3))
         LIMIT 1`,
        [testCode, student.class, student.board]
      );
      if (!testResult.rows.length) {
        return res.status(404).json({ error: 'This test is not available for your class and board.' });
      }
      const test = testResult.rows[0];
      const subject = normalizeSubject(test.subject_name);

      if (subject === 'Mathematics') {
        const from = String(test.test_date_from || '').trim();
        const to = String(test.test_date_to || '').trim();
        // Compare canonical YYYY-MM-DD values returned by PostgreSQL, not
        // driver-dependent Date string representations.
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) ||
            !/^\d{4}-\d{2}-\d{2}$/.test(to) ||
            testDate < from || testDate > to) {
          return res.status(400).json({
            error: 'Choose a date within the Mathematics test date range.',
            allowed_from: from || null,
            allowed_to: to || null,
            selected_date: testDate
          });
        }
      } else if (subject === 'Physics') {
        const dateCheck = await pool.query(
          `SELECT $1::date < CURRENT_DATE AS is_past`,
          [testDate]
        );
        if (dateCheck.rows[0]?.is_past) {
          return res.status(400).json({ error: 'Physics test date cannot be in the past.' });
        }
      } else {
        return res.status(400).json({ error: 'Only Mathematics and Physics subject tests can be registered.' });
      }

      const duplicateTest = await pool.query(
        `SELECT 1 FROM ${REG_TABLE}
         WHERE UPPER(TRIM(roll_no)) = $1
           AND UPPER(TRIM(test_code)) = $2
         LIMIT 1`,
        [rollNo, testCode]
      );
      if (duplicateTest.rows.length) {
        return res.status(409).json({ error: 'You are already registered for this test.' });
      }

      const duplicateDate = await pool.query(
        `SELECT 1 FROM ${REG_TABLE}
         WHERE UPPER(TRIM(roll_no)) = $1 AND test_date = $2::date
         LIMIT 1`,
        [rollNo, testDate]
      );
      if (duplicateDate.rows.length) {
        return res.status(409).json({ error: 'You already have another test registered on this date. Please choose another date.' });
      }

      const registration = await pool.query(
        `INSERT INTO ${REG_TABLE} (roll_no, test_code, test_date)
         VALUES ($1, $2, $3::date)
         RETURNING id, roll_no, test_code, TO_CHAR(test_date, 'YYYY-MM-DD') AS test_date, created_at`,
        [rollNo, testCode, testDate]
      );
      return res.status(201).json({
        message: 'Test registration completed successfully.',
        registration: registration.rows[0]
      });
    } catch (error) {
      if (error.code === '23505') {
        return res.status(409).json({ error: 'You already have a registration for this test or date.' });
      }
      console.error('POST /test-batch/subject-tests/:testCode/register error:', error);
      return res.status(500).json({ error: 'Unable to register for this test.' });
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

  async function authorizeMarkEntry(req, res) {
    const facultyId = String(req.query.adminId ?? req.body?.adminId ?? '').trim().toUpperCase();
    if (!/^IG\d{3,}$/.test(facultyId)) {
      res.status(403).json({ error: 'Faculty/admin access is required.' });
      return null;
    }
    try {
      const result = await pool.query("SELECT faculty_id FROM public.faculty WHERE UPPER(TRIM(faculty_id)) = $1 LIMIT 1", [facultyId]);
      if (!result.rows.length) {
        res.status(403).json({ error: 'Faculty/admin access is required.' });
        return null;
      }
      return facultyId;
    } catch (error) {
      console.error('Test Batch marks authorization error:', error);
      res.status(500).json({ error: 'Unable to verify faculty access.' });
      return null;
    }
  }

  app.get('/test-batch/student-status', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    try {
      const tests = await pool.query(`
        SELECT t.test_code, t.subject_id,
          CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name,
          t.total_marks, t.class, t.board,
          TO_CHAR(t.test_date, 'YYYY-MM-DD') AS test_date,
          TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from,
          TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to, t.created_at
        FROM public.tests t
        WHERE t.subject_based_flow = TRUE AND t.subject_id IN (1,2)
        ORDER BY t.created_at DESC, t.test_code
      `);
      const students = await pool.query(`
        SELECT DISTINCT s.roll_no, s.name, s.class, s.board, ''::TEXT AS subjects
        FROM public.students s
        JOIN public.test_batch_subject_test_registrations r ON UPPER(TRIM(r.roll_no)) = UPPER(TRIM(s.roll_no))
        JOIN public.tests t ON UPPER(TRIM(t.test_code)) = UPPER(TRIM(r.test_code))
        WHERE t.subject_based_flow = TRUE AND t.subject_id IN (1,2)
          AND UPPER(TRIM(s.roll_no)) ~ '^IA[0-9]+
    if (!await authorizeMarkEntry(req, res)) return;
    try {
      const result = await pool.query("SELECT DISTINCT CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name FROM public.tests t JOIN public.test_batch_subject_test_registrations r ON UPPER(TRIM(r.test_code)) = UPPER(TRIM(t.test_code)) WHERE t.subject_based_flow = TRUE AND t.subject_id IN (1,2) ORDER BY subject_name");
      return res.json({ subjects: result.rows.filter(row => row.subject_name) });
    } catch (error) {
      console.error('GET Test Batch mark-entry subjects error:', error);
      return res.status(500).json({ error: 'Unable to load registered test subjects.' });
    }
  });

  app.get('/test-batch/mark-entry/tests', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    const subject = String(req.query.subject || '').trim().toLowerCase();
    const subjectId = subject.includes('math') ? 1 : subject.includes('phys') ? 2 : null;
    if (!subjectId) return res.status(400).json({ error: 'Choose Mathematics or Physics.' });
    try {
      const result = await pool.query("SELECT t.test_code, t.subject_id, CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name, t.total_marks, t.class, t.board, TO_CHAR(t.test_date, 'YYYY-MM-DD') AS test_date, TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from, TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to, COUNT(DISTINCT UPPER(TRIM(r.roll_no)))::INTEGER AS registration_count FROM public.tests t JOIN public.test_batch_subject_test_registrations r ON UPPER(TRIM(r.test_code)) = UPPER(TRIM(t.test_code)) WHERE t.subject_based_flow = TRUE AND t.subject_id = $1 GROUP BY t.test_code, t.subject_id, t.total_marks, t.class, t.board, t.test_date, t.test_date_from, t.test_date_to, t.created_at HAVING COUNT(DISTINCT UPPER(TRIM(r.roll_no))) > 0 ORDER BY t.created_at DESC, t.test_code", [subjectId]);
      return res.json({ tests: result.rows });
    } catch (error) {
      console.error('GET Test Batch mark-entry tests error:', error);
      return res.status(500).json({ error: 'Unable to load tests with student registrations.' });
    }
  });

  app.get('/test-batch/tests/:testCode/mark-entry', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    try {
      const testResult = await pool.query("SELECT t.test_code, t.subject_id, CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name, t.total_marks, t.class, t.board, TO_CHAR(t.test_date, 'YYYY-MM-DD') AS test_date, TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from, TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to FROM public.tests t WHERE UPPER(TRIM(t.test_code)) = $1 AND t.subject_based_flow = TRUE AND t.subject_id IN (1,2) LIMIT 1", [testCode]);
      if (!testResult.rows.length) return res.status(404).json({ error: 'Posted subject test not found.' });
      const studentsResult = await pool.query("SELECT DISTINCT UPPER(TRIM(r.roll_no)) AS roll_no, s.name FROM public.test_batch_subject_test_registrations r JOIN public.students s ON UPPER(TRIM(s.roll_no)) = UPPER(TRIM(r.roll_no)) WHERE UPPER(TRIM(r.test_code)) = $1 ORDER BY UPPER(TRIM(r.roll_no))", [testCode]);
      if (!studentsResult.rows.length) return res.status(404).json({ error: 'No registered students for this test.' });
      const marksResult = await pool.query("SELECT UPPER(TRIM(roll_no)) AS roll_no, marks_obtained, total_marks FROM public.marks WHERE UPPER(TRIM(test_code)) = $1", [testCode]);
      return res.json({ test: testResult.rows[0], students: studentsResult.rows, marks: marksResult.rows });
    } catch (error) {
      console.error('GET Test Batch mark-entry students error:', error);
      return res.status(500).json({ error: 'Unable to load registered students for marks entry.' });
    }
  });

  app.post('/test-batch/tests/:testCode/marks/submit', async (req, res) => {
    const facultyId = await authorizeMarkEntry(req, res);
    if (!facultyId) return;
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    const raw = Array.isArray(req.body?.records) ? req.body.records : [];
    const records = raw.map(row => ({ rollNo: String(row?.roll_no || '').trim().toUpperCase(), value: String(row?.marks ?? '').trim().toUpperCase() }));
    if (!records.length || records.some(row => !row.rollNo || !row.value) || new Set(records.map(row => row.rollNo)).size !== records.length) {
      return res.status(400).json({ error: 'Enter one valid marks value for each selected registered student.' });
    }
    try {
      const testResult = await pool.query("SELECT total_marks FROM public.tests WHERE UPPER(TRIM(test_code)) = $1 AND subject_based_flow = TRUE LIMIT 1", [testCode]);
      if (!testResult.rows.length) return res.status(404).json({ error: 'Subject-based test not found.' });
      const maxMarks = Number(testResult.rows[0].total_marks);
      for (const row of records) {
        if (row.value !== 'A') {
          const mark = Number(row.value);
          if (!Number.isInteger(mark) || mark < 0 || mark > maxMarks) return res.status(400).json({ error: 'Marks for ' + row.rollNo + ' must be a whole number from 0 to ' + maxMarks + ', or A.' });
        }
      }
      const registeredResult = await pool.query("SELECT DISTINCT UPPER(TRIM(r.roll_no)) AS roll_no, s.name FROM public.test_batch_subject_test_registrations r JOIN public.students s ON UPPER(TRIM(s.roll_no)) = UPPER(TRIM(r.roll_no)) WHERE UPPER(TRIM(r.test_code)) = $1", [testCode]);
      const registered = new Map(registeredResult.rows.map(row => [String(row.roll_no).toUpperCase(), String(row.name || '')]));
      const unregistered = records.find(row => !registered.has(row.rollNo));
      if (unregistered) return res.status(403).json({ error: unregistered.rollNo + ' is not registered for this test.' });

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let savedCount = 0;
        for (const row of records) {
          const existing = await client.query("SELECT roll_no FROM public.marks WHERE UPPER(TRIM(roll_no)) = $1 AND UPPER(TRIM(test_code)) = $2 LIMIT 1 FOR UPDATE", [row.rollNo, testCode]);
          if (existing.rows.length) {
            if (!['IG001', 'IG002'].includes(facultyId)) throw Object.assign(new Error('Marks already saved for ' + row.rollNo + '; admin approval is required to edit.'), { statusCode: 409 });
            await client.query("UPDATE public.marks SET marks_obtained = $1, total_marks = $2, comments = $3 WHERE UPPER(TRIM(roll_no)) = $4 AND UPPER(TRIM(test_code)) = $5", [row.value, maxMarks, row.value === 'A' ? 'Absent' : null, row.rollNo, testCode]);
          } else {
            await client.query("INSERT INTO public.marks (roll_no, test_code, marks_obtained, comments, total_marks) VALUES ($1, $2, $3, $4, $5)", [row.rollNo, testCode, row.value, row.value === 'A' ? 'Absent' : null, maxMarks]);
          }
          savedCount++;
        }
        await client.query('COMMIT');
        return res.json({ message: 'Marks saved for registered students.', saved_count: savedCount });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.statusCode === 409) return res.status(409).json({ error: error.message });
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('POST Test Batch marks submit error:', error);
      return res.status(500).json({ error: 'Unable to save marks for registered students.' });
    }
  });

}

module.exports = { ensureTestBatchSubjectTestsTable, registerTestBatchSubjectTestRoutes };

        ORDER BY s.roll_no
      `);
      const registrations = await pool.query(`
        SELECT UPPER(TRIM(r.roll_no)) AS roll_no, UPPER(TRIM(r.test_code)) AS test_code,
          TO_CHAR(r.test_date, 'YYYY-MM-DD') AS registered_writing_date,
          TO_CHAR(r.created_at, 'YYYY-MM-DD') AS registered_at,
          a.status AS attendance_status,
          NULL::TEXT AS registered_slot_start, NULL::TEXT AS registered_slot_end
        FROM public.test_batch_subject_test_registrations r
        JOIN public.tests t ON UPPER(TRIM(t.test_code)) = UPPER(TRIM(r.test_code))
        LEFT JOIN public.test_batch_attendance a
          ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(r.roll_no))
          AND a.attendance_date = r.test_date
          AND UPPER(TRIM(a.test_code)) = UPPER(TRIM(r.test_code))
        WHERE t.subject_based_flow = TRUE AND t.subject_id IN (1,2)
      `);
      return res.json({ tests: tests.rows, series: [], students: students.rows, registrations: registrations.rows });
    } catch (error) {
      console.error('GET /test-batch/student-status error:', error);
      return res.status(500).json({ error: 'Unable to load subject-test student status.' });
    }
  });

  app.get('/test-batch/attendance', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    const date = String(req.query.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'A valid writing date is required.' });
    try {
      const result = await pool.query(`
        SELECT UPPER(TRIM(r.roll_no)) AS roll_no, s.name, s.class, s.board,
          UPPER(TRIM(r.test_code)) AS test_code,
          CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name,
          TO_CHAR(r.test_date, 'YYYY-MM-DD') AS attendance_date,
          a.status, a.marked_by_name, a.updated_by_name
        FROM public.test_batch_subject_test_registrations r
        JOIN public.students s ON UPPER(TRIM(s.roll_no)) = UPPER(TRIM(r.roll_no))
        JOIN public.tests t ON UPPER(TRIM(t.test_code)) = UPPER(TRIM(r.test_code))
        LEFT JOIN public.test_batch_attendance a
          ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(r.roll_no))
          AND a.attendance_date = r.test_date
          AND UPPER(TRIM(a.test_code)) = UPPER(TRIM(r.test_code))
        WHERE r.test_date = $1::date AND t.subject_based_flow = TRUE
          AND t.subject_id IN (1,2) AND UPPER(TRIM(s.roll_no)) ~ '^IA[0-9]+
    if (!await authorizeMarkEntry(req, res)) return;
    try {
      const result = await pool.query("SELECT DISTINCT CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name FROM public.tests t JOIN public.test_batch_subject_test_registrations r ON UPPER(TRIM(r.test_code)) = UPPER(TRIM(t.test_code)) WHERE t.subject_based_flow = TRUE AND t.subject_id IN (1,2) ORDER BY subject_name");
      return res.json({ subjects: result.rows.filter(row => row.subject_name) });
    } catch (error) {
      console.error('GET Test Batch mark-entry subjects error:', error);
      return res.status(500).json({ error: 'Unable to load registered test subjects.' });
    }
  });

  app.get('/test-batch/mark-entry/tests', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    const subject = String(req.query.subject || '').trim().toLowerCase();
    const subjectId = subject.includes('math') ? 1 : subject.includes('phys') ? 2 : null;
    if (!subjectId) return res.status(400).json({ error: 'Choose Mathematics or Physics.' });
    try {
      const result = await pool.query("SELECT t.test_code, t.subject_id, CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name, t.total_marks, t.class, t.board, TO_CHAR(t.test_date, 'YYYY-MM-DD') AS test_date, TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from, TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to, COUNT(DISTINCT UPPER(TRIM(r.roll_no)))::INTEGER AS registration_count FROM public.tests t JOIN public.test_batch_subject_test_registrations r ON UPPER(TRIM(r.test_code)) = UPPER(TRIM(t.test_code)) WHERE t.subject_based_flow = TRUE AND t.subject_id = $1 GROUP BY t.test_code, t.subject_id, t.total_marks, t.class, t.board, t.test_date, t.test_date_from, t.test_date_to, t.created_at HAVING COUNT(DISTINCT UPPER(TRIM(r.roll_no))) > 0 ORDER BY t.created_at DESC, t.test_code", [subjectId]);
      return res.json({ tests: result.rows });
    } catch (error) {
      console.error('GET Test Batch mark-entry tests error:', error);
      return res.status(500).json({ error: 'Unable to load tests with student registrations.' });
    }
  });

  app.get('/test-batch/tests/:testCode/mark-entry', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    try {
      const testResult = await pool.query("SELECT t.test_code, t.subject_id, CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name, t.total_marks, t.class, t.board, TO_CHAR(t.test_date, 'YYYY-MM-DD') AS test_date, TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from, TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to FROM public.tests t WHERE UPPER(TRIM(t.test_code)) = $1 AND t.subject_based_flow = TRUE AND t.subject_id IN (1,2) LIMIT 1", [testCode]);
      if (!testResult.rows.length) return res.status(404).json({ error: 'Posted subject test not found.' });
      const studentsResult = await pool.query("SELECT DISTINCT UPPER(TRIM(r.roll_no)) AS roll_no, s.name FROM public.test_batch_subject_test_registrations r JOIN public.students s ON UPPER(TRIM(s.roll_no)) = UPPER(TRIM(r.roll_no)) WHERE UPPER(TRIM(r.test_code)) = $1 ORDER BY UPPER(TRIM(r.roll_no))", [testCode]);
      if (!studentsResult.rows.length) return res.status(404).json({ error: 'No registered students for this test.' });
      const marksResult = await pool.query("SELECT UPPER(TRIM(roll_no)) AS roll_no, marks_obtained, total_marks FROM public.marks WHERE UPPER(TRIM(test_code)) = $1", [testCode]);
      return res.json({ test: testResult.rows[0], students: studentsResult.rows, marks: marksResult.rows });
    } catch (error) {
      console.error('GET Test Batch mark-entry students error:', error);
      return res.status(500).json({ error: 'Unable to load registered students for marks entry.' });
    }
  });

  app.post('/test-batch/tests/:testCode/marks/submit', async (req, res) => {
    const facultyId = await authorizeMarkEntry(req, res);
    if (!facultyId) return;
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    const raw = Array.isArray(req.body?.records) ? req.body.records : [];
    const records = raw.map(row => ({ rollNo: String(row?.roll_no || '').trim().toUpperCase(), value: String(row?.marks ?? '').trim().toUpperCase() }));
    if (!records.length || records.some(row => !row.rollNo || !row.value) || new Set(records.map(row => row.rollNo)).size !== records.length) {
      return res.status(400).json({ error: 'Enter one valid marks value for each selected registered student.' });
    }
    try {
      const testResult = await pool.query("SELECT total_marks FROM public.tests WHERE UPPER(TRIM(test_code)) = $1 AND subject_based_flow = TRUE LIMIT 1", [testCode]);
      if (!testResult.rows.length) return res.status(404).json({ error: 'Subject-based test not found.' });
      const maxMarks = Number(testResult.rows[0].total_marks);
      for (const row of records) {
        if (row.value !== 'A') {
          const mark = Number(row.value);
          if (!Number.isInteger(mark) || mark < 0 || mark > maxMarks) return res.status(400).json({ error: 'Marks for ' + row.rollNo + ' must be a whole number from 0 to ' + maxMarks + ', or A.' });
        }
      }
      const registeredResult = await pool.query("SELECT DISTINCT UPPER(TRIM(r.roll_no)) AS roll_no, s.name FROM public.test_batch_subject_test_registrations r JOIN public.students s ON UPPER(TRIM(s.roll_no)) = UPPER(TRIM(r.roll_no)) WHERE UPPER(TRIM(r.test_code)) = $1", [testCode]);
      const registered = new Map(registeredResult.rows.map(row => [String(row.roll_no).toUpperCase(), String(row.name || '')]));
      const unregistered = records.find(row => !registered.has(row.rollNo));
      if (unregistered) return res.status(403).json({ error: unregistered.rollNo + ' is not registered for this test.' });

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let savedCount = 0;
        for (const row of records) {
          const existing = await client.query("SELECT roll_no FROM public.marks WHERE UPPER(TRIM(roll_no)) = $1 AND UPPER(TRIM(test_code)) = $2 LIMIT 1 FOR UPDATE", [row.rollNo, testCode]);
          if (existing.rows.length) {
            if (!['IG001', 'IG002'].includes(facultyId)) throw Object.assign(new Error('Marks already saved for ' + row.rollNo + '; admin approval is required to edit.'), { statusCode: 409 });
            await client.query("UPDATE public.marks SET marks_obtained = $1, total_marks = $2, comments = $3 WHERE UPPER(TRIM(roll_no)) = $4 AND UPPER(TRIM(test_code)) = $5", [row.value, maxMarks, row.value === 'A' ? 'Absent' : null, row.rollNo, testCode]);
          } else {
            await client.query("INSERT INTO public.marks (roll_no, student_name, test_code, marks_obtained, comments, total_marks) VALUES ($1, $2, $3, $4, $5, $6)", [row.rollNo, registered.get(row.rollNo), testCode, row.value, row.value === 'A' ? 'Absent' : null, maxMarks]);
          }
          savedCount++;
        }
        await client.query('COMMIT');
        return res.json({ message: 'Marks saved for registered students.', saved_count: savedCount });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.statusCode === 409) return res.status(409).json({ error: error.message });
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('POST Test Batch marks submit error:', error);
      return res.status(500).json({ error: 'Unable to save marks for registered students.' });
    }
  });

}

module.exports = { ensureTestBatchSubjectTestsTable, registerTestBatchSubjectTestRoutes };

        ORDER BY s.roll_no, r.test_code
      `, [date]);
      return res.json({ attendance: result.rows });
    } catch (error) {
      console.error('GET /test-batch/attendance error:', error);
      return res.status(500).json({ error: 'Unable to load registered students for attendance.' });
    }
  });

  app.post('/test-batch/attendance', async (req, res) => {
    const facultyId = await authorizeMarkEntry(req, res);
    if (!facultyId) return;
    const date = String(req.body?.attendanceDate || '').trim();
    const raw = Array.isArray(req.body?.records) ? req.body.records : [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !raw.length) {
      return res.status(400).json({ error: 'Writing date and attendance records are required.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      let saved = 0;
      for (const item of raw) {
        const roll = String(item?.roll_no || '').trim().toUpperCase();
        const testCode = String(item?.test_code || '').trim().toUpperCase();
        const status = String(item?.status || '').trim();
        if (!roll || !testCode || !['Present', 'Absent'].includes(status)) {
          throw Object.assign(new Error('Each attendance record needs a student, test code, and Present/Absent status.'), { statusCode: 400 });
        }
        const registered = await client.query(
          `SELECT 1 FROM public.test_batch_subject_test_registrations r JOIN public.tests t ON UPPER(TRIM(t.test_code)) = UPPER(TRIM(r.test_code))
           WHERE UPPER(TRIM(r.roll_no)) = $1 AND UPPER(TRIM(r.test_code)) = $2
             AND r.test_date = $3::date AND t.subject_based_flow = TRUE LIMIT 1`,
          [roll, testCode, date]
        );
        if (!registered.rows.length) throw Object.assign(new Error(roll + ' is not registered for ' + testCode + ' on ' + date + '.'), { statusCode: 403 });
        await client.query(
          `INSERT INTO public.test_batch_attendance (roll_no, attendance_date, test_code, status, marked_by_name, updated_by_name, updated_at)
           VALUES ($1, $2::date, $3, $4, $5, $5, CURRENT_TIMESTAMP)
           ON CONFLICT (roll_no, attendance_date, test_code)
           DO UPDATE SET status = EXCLUDED.status, updated_by_name = EXCLUDED.updated_by_name, updated_at = CURRENT_TIMESTAMP`,
          [roll, date, testCode, status, facultyId]
        );
        saved++;
      }
      await client.query('COMMIT');
      return res.json({ message: 'Attendance saved for registered students.', saved_count: saved });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      console.error('POST /test-batch/attendance error:', error);
      return res.status(500).json({ error: 'Unable to save attendance.' });
    } finally {
      client.release();
    }
  });

  app.get('/test-batch/mark-entry/subjects', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    try {
      const result = await pool.query("SELECT DISTINCT CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name FROM public.tests t JOIN public.test_batch_subject_test_registrations r ON UPPER(TRIM(r.test_code)) = UPPER(TRIM(t.test_code)) WHERE t.subject_based_flow = TRUE AND t.subject_id IN (1,2) ORDER BY subject_name");
      return res.json({ subjects: result.rows.filter(row => row.subject_name) });
    } catch (error) {
      console.error('GET Test Batch mark-entry subjects error:', error);
      return res.status(500).json({ error: 'Unable to load registered test subjects.' });
    }
  });

  app.get('/test-batch/mark-entry/tests', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    const subject = String(req.query.subject || '').trim().toLowerCase();
    const subjectId = subject.includes('math') ? 1 : subject.includes('phys') ? 2 : null;
    if (!subjectId) return res.status(400).json({ error: 'Choose Mathematics or Physics.' });
    try {
      const result = await pool.query("SELECT t.test_code, t.subject_id, CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name, t.total_marks, t.class, t.board, TO_CHAR(t.test_date, 'YYYY-MM-DD') AS test_date, TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from, TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to, COUNT(DISTINCT UPPER(TRIM(r.roll_no)))::INTEGER AS registration_count FROM public.tests t JOIN public.test_batch_subject_test_registrations r ON UPPER(TRIM(r.test_code)) = UPPER(TRIM(t.test_code)) WHERE t.subject_based_flow = TRUE AND t.subject_id = $1 GROUP BY t.test_code, t.subject_id, t.total_marks, t.class, t.board, t.test_date, t.test_date_from, t.test_date_to, t.created_at HAVING COUNT(DISTINCT UPPER(TRIM(r.roll_no))) > 0 ORDER BY t.created_at DESC, t.test_code", [subjectId]);
      return res.json({ tests: result.rows });
    } catch (error) {
      console.error('GET Test Batch mark-entry tests error:', error);
      return res.status(500).json({ error: 'Unable to load tests with student registrations.' });
    }
  });

  app.get('/test-batch/tests/:testCode/mark-entry', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    try {
      const testResult = await pool.query("SELECT t.test_code, t.subject_id, CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name, t.total_marks, t.class, t.board, TO_CHAR(t.test_date, 'YYYY-MM-DD') AS test_date, TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from, TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to FROM public.tests t WHERE UPPER(TRIM(t.test_code)) = $1 AND t.subject_based_flow = TRUE AND t.subject_id IN (1,2) LIMIT 1", [testCode]);
      if (!testResult.rows.length) return res.status(404).json({ error: 'Posted subject test not found.' });
      const studentsResult = await pool.query("SELECT DISTINCT UPPER(TRIM(r.roll_no)) AS roll_no, s.name FROM public.test_batch_subject_test_registrations r JOIN public.students s ON UPPER(TRIM(s.roll_no)) = UPPER(TRIM(r.roll_no)) WHERE UPPER(TRIM(r.test_code)) = $1 ORDER BY UPPER(TRIM(r.roll_no))", [testCode]);
      if (!studentsResult.rows.length) return res.status(404).json({ error: 'No registered students for this test.' });
      const marksResult = await pool.query("SELECT UPPER(TRIM(roll_no)) AS roll_no, marks_obtained, total_marks FROM public.marks WHERE UPPER(TRIM(test_code)) = $1", [testCode]);
      return res.json({ test: testResult.rows[0], students: studentsResult.rows, marks: marksResult.rows });
    } catch (error) {
      console.error('GET Test Batch mark-entry students error:', error);
      return res.status(500).json({ error: 'Unable to load registered students for marks entry.' });
    }
  });

  app.post('/test-batch/tests/:testCode/marks/submit', async (req, res) => {
    const facultyId = await authorizeMarkEntry(req, res);
    if (!facultyId) return;
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    const raw = Array.isArray(req.body?.records) ? req.body.records : [];
    const records = raw.map(row => ({ rollNo: String(row?.roll_no || '').trim().toUpperCase(), value: String(row?.marks ?? '').trim().toUpperCase() }));
    if (!records.length || records.some(row => !row.rollNo || !row.value) || new Set(records.map(row => row.rollNo)).size !== records.length) {
      return res.status(400).json({ error: 'Enter one valid marks value for each selected registered student.' });
    }
    try {
      const testResult = await pool.query("SELECT total_marks FROM public.tests WHERE UPPER(TRIM(test_code)) = $1 AND subject_based_flow = TRUE LIMIT 1", [testCode]);
      if (!testResult.rows.length) return res.status(404).json({ error: 'Subject-based test not found.' });
      const maxMarks = Number(testResult.rows[0].total_marks);
      for (const row of records) {
        if (row.value !== 'A') {
          const mark = Number(row.value);
          if (!Number.isInteger(mark) || mark < 0 || mark > maxMarks) return res.status(400).json({ error: 'Marks for ' + row.rollNo + ' must be a whole number from 0 to ' + maxMarks + ', or A.' });
        }
      }
      const registeredResult = await pool.query("SELECT DISTINCT UPPER(TRIM(r.roll_no)) AS roll_no, s.name FROM public.test_batch_subject_test_registrations r JOIN public.students s ON UPPER(TRIM(s.roll_no)) = UPPER(TRIM(r.roll_no)) WHERE UPPER(TRIM(r.test_code)) = $1", [testCode]);
      const registered = new Map(registeredResult.rows.map(row => [String(row.roll_no).toUpperCase(), String(row.name || '')]));
      const unregistered = records.find(row => !registered.has(row.rollNo));
      if (unregistered) return res.status(403).json({ error: unregistered.rollNo + ' is not registered for this test.' });

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let savedCount = 0;
        for (const row of records) {
          const existing = await client.query("SELECT roll_no FROM public.marks WHERE UPPER(TRIM(roll_no)) = $1 AND UPPER(TRIM(test_code)) = $2 LIMIT 1 FOR UPDATE", [row.rollNo, testCode]);
          if (existing.rows.length) {
            if (!['IG001', 'IG002'].includes(facultyId)) throw Object.assign(new Error('Marks already saved for ' + row.rollNo + '; admin approval is required to edit.'), { statusCode: 409 });
            await client.query("UPDATE public.marks SET marks_obtained = $1, total_marks = $2, comments = $3 WHERE UPPER(TRIM(roll_no)) = $4 AND UPPER(TRIM(test_code)) = $5", [row.value, maxMarks, row.value === 'A' ? 'Absent' : null, row.rollNo, testCode]);
          } else {
            await client.query("INSERT INTO public.marks (roll_no, student_name, test_code, marks_obtained, comments, total_marks) VALUES ($1, $2, $3, $4, $5, $6)", [row.rollNo, registered.get(row.rollNo), testCode, row.value, row.value === 'A' ? 'Absent' : null, maxMarks]);
          }
          savedCount++;
        }
        await client.query('COMMIT');
        return res.json({ message: 'Marks saved for registered students.', saved_count: savedCount });
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        if (error.statusCode === 409) return res.status(409).json({ error: error.message });
        throw error;
      } finally {
        client.release();
      }
    } catch (error) {
      console.error('POST Test Batch marks submit error:', error);
      return res.status(500).json({ error: 'Unable to save marks for registered students.' });
    }
  });

}

module.exports = { ensureTestBatchSubjectTestsTable, registerTestBatchSubjectTestRoutes };
