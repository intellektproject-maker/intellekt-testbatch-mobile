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
      registration_open_date DATE,
      registration_close_date DATE,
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
      ADD COLUMN IF NOT EXISTS registration_open_date DATE,
      ADD COLUMN IF NOT EXISTS registration_close_date DATE,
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
      slot_start TIME,
      slot_end TIME,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    ALTER TABLE ${REG_TABLE}
      ADD COLUMN IF NOT EXISTS slot_start TIME,
      ADD COLUMN IF NOT EXISTS slot_end TIME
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
    CREATE TABLE IF NOT EXISTS public.test_batch_subject_test_attendance (
      id BIGSERIAL PRIMARY KEY, roll_no VARCHAR(64) NOT NULL,
      attendance_date DATE NOT NULL, test_code VARCHAR(64) NOT NULL,
      status VARCHAR(10) NOT NULL CHECK (status IN ('Present', 'Absent')),
      marked_by_name VARCHAR(128), updated_by_name VARCHAR(128),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await pool.query(`
    ALTER TABLE public.test_batch_subject_test_attendance
      ADD COLUMN IF NOT EXISTS roll_no VARCHAR(64),
      ADD COLUMN IF NOT EXISTS attendance_date DATE,
      ADD COLUMN IF NOT EXISTS test_code VARCHAR(64),
      ADD COLUMN IF NOT EXISTS status VARCHAR(10),
      ADD COLUMN IF NOT EXISTS marked_by_name VARCHAR(128),
      ADD COLUMN IF NOT EXISTS updated_by_name VARCHAR(128),
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  `);
  // Repair a possibly stale index left by earlier attendance schema versions.
  // PostgreSQL ON CONFLICT needs a unique index on these exact columns.
  await pool.query(`
    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'uq_test_batch_attendance_roll_date_test'
          AND conrelid = 'public.test_batch_subject_test_attendance'::regclass
      ) THEN
        ALTER TABLE public.test_batch_subject_test_attendance
          DROP CONSTRAINT uq_test_batch_attendance_roll_date_test;
      END IF;
    END
    $$;
    DROP INDEX IF EXISTS public.uq_test_batch_attendance_roll_date_test
  `);
  // If earlier versions saved duplicate attendance rows, keep the most recently
  // updated row before rebuilding the unique index.
  await pool.query(`
    WITH ranked AS (
      SELECT id,
             ROW_NUMBER() OVER (
               PARTITION BY roll_no, attendance_date, test_code
               ORDER BY updated_at DESC NULLS LAST, id DESC
             ) AS row_num
      FROM public.test_batch_subject_test_attendance
    )
    DELETE FROM public.test_batch_subject_test_attendance a
    USING ranked r
    WHERE a.id = r.id AND r.row_num > 1
  `);
  await pool.query(`
    CREATE UNIQUE INDEX uq_test_batch_attendance_roll_date_test
      ON public.test_batch_subject_test_attendance (roll_no, attendance_date, test_code)
  `);

  // Subject-based Test Batch marks are stored in this isolated test database.
  // Keep the table independent of the legacy Regular Batch schema.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.marks (
      id BIGSERIAL PRIMARY KEY,
      roll_no VARCHAR(64) NOT NULL,
      test_code VARCHAR(64) NOT NULL,
      marks_obtained VARCHAR(20) NOT NULL,
      comments TEXT,
      total_marks NUMERIC(10,2) NOT NULL,
      subject_name VARCHAR(150),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT uq_subject_test_batch_mark UNIQUE (roll_no, test_code)
    )
  `);
  await pool.query(`
    ALTER TABLE public.marks
      ADD COLUMN IF NOT EXISTS subject_name VARCHAR(150),
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
  `);
  // Isolated Test Batch faculty edit approvals; does not use Regular Batch tables.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS public.test_batch_record_edit_requests (
      id BIGSERIAL PRIMARY KEY,
      record_type VARCHAR(20) NOT NULL CHECK (record_type IN ('marks','attendance')),
      roll_no VARCHAR(64) NOT NULL,
      student_name VARCHAR(200),
      test_code VARCHAR(64),
      attendance_date DATE,
      original_value TEXT,
      requested_value TEXT NOT NULL,
      requested_by VARCHAR(64) NOT NULL,
      requested_by_name VARCHAR(200),
      status VARCHAR(20) NOT NULL DEFAULT 'Pending'
        CHECK (status IN ('Pending','Approved','Declined','Applied')),
      review_note TEXT,
      reviewed_by VARCHAR(64),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      reviewed_at TIMESTAMPTZ,
      applied_at TIMESTAMPTZ
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_test_batch_edit_requests_status
      ON public.test_batch_record_edit_requests(status, created_at DESC)
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_test_batch_edit_requests_requester
      ON public.test_batch_record_edit_requests(requested_by, status)
  `);
}

function registerTestBatchSubjectTestRoutes(app, pool, notificationServices = {}) {
  const sendPushToStudent = notificationServices.sendPushToStudent || (async () => ({ disabled: true }));
  const createFacultyNotification = notificationServices.createFacultyNotification || (async () => ({ inserted: false }));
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
               t.registration_open_date, t.registration_close_date,
               'Scheduled' AS status, t.created_at, t.updated_at,
               (SELECT COUNT(DISTINCT UPPER(TRIM(r_count.roll_no)))::INTEGER
                FROM ${REG_TABLE} r_count
                WHERE UPPER(TRIM(r_count.test_code)) = UPPER(TRIM(t.test_code))
                  AND (r_count.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN t.registration_open_date AND t.registration_close_date) AS registration_count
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
                TO_CHAR(t.registration_open_date, 'YYYY-MM-DD') AS registration_open_date,
                TO_CHAR(
                  CASE WHEN t.subject_id = 1 AND t.test_date_from IS NOT NULL
                    THEN LEAST(t.registration_close_date, t.test_date_from - 1)
                    ELSE t.registration_close_date END,
                  'YYYY-MM-DD'
                ) AS registration_close_date,
                ((NOW() AT TIME ZONE 'Asia/Kolkata')::date BETWEEN t.registration_open_date AND
                  CASE WHEN t.subject_id = 1 AND t.test_date_from IS NOT NULL
                    THEN LEAST(t.registration_close_date, t.test_date_from - 1)
                    ELSE t.registration_close_date END) AS registration_open,
                (r.id IS NOT NULL) AS is_registered,
                (r.id IS NULL AND t.subject_id = 1 AND t.test_date_from IS NOT NULL
                  AND (NOW() AT TIME ZONE 'Asia/Kolkata')::date >= t.test_date_from) AS is_lapsed,
                TO_CHAR(r.test_date, 'YYYY-MM-DD') AS registered_test_date,
                TO_CHAR(r.created_at, 'YYYY-MM-DD') AS registered_at,
                TO_CHAR(r.slot_start, 'HH24:MI') AS registered_slot_start,
                TO_CHAR(r.slot_end, 'HH24:MI') AS registered_slot_end,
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
          AND (r.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN t.registration_open_date AND
              CASE WHEN t.subject_id = 1 AND t.test_date_from IS NOT NULL
                THEN LEAST(t.registration_close_date, t.test_date_from - 1)
                ELSE t.registration_close_date END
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

  // Student registration: one test per calendar day, with fixed slots.
  // Maths students may register for at most two Maths tests in a Monday-Sunday week.
  app.post('/test-batch/subject-tests/:testCode/register', async (req, res) => {
    const rollNo = String(req.body?.roll_no || '').trim().toUpperCase();
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    const testDate = String(req.body?.test_date || '').trim();
    const slotStart = String(req.body?.slot_start || '').trim();
    const slotEnd = String(req.body?.slot_end || '').trim();

    if (!/^IA[0-9]{3,}$/.test(rollNo)) return res.status(400).json({ error: 'Invalid student roll number.' });
    if (!testCode) return res.status(400).json({ error: 'Test code is required.' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(testDate)) return res.status(400).json({ error: 'A valid test date is required (YYYY-MM-DD).' });
    const parsedDate = new Date(`${testDate}T00:00:00.000Z`);
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== testDate) {
      return res.status(400).json({ error: 'The selected test date is invalid.' });
    }

    const day = parsedDate.getUTCDay(); // 0 Sunday; 1-6 Monday-Saturday
    const validSlot = day === 0
      ? ((slotStart === '07:00' && slotEnd === '10:00') || (slotStart === '10:00' && slotEnd === '13:00'))
      : (slotStart === '17:30' && slotEnd === '20:30');
    if (!validSlot) {
      return res.status(400).json({
        error: day === 0
          ? 'Sunday slots are 7:00 AM-10:00 AM or 10:00 AM-1:00 PM.'
          : 'Monday-Saturday test slot is 5:30 PM-8:30 PM.'
      });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      // Serialize a student's registrations to prevent two simultaneous requests
      // from bypassing the one-per-day or weekly Maths limit.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [rollNo]);

      const studentResult = await client.query(
        `SELECT roll_no, name, class, board FROM public.students
         WHERE UPPER(TRIM(roll_no)) = $1 LIMIT 1`, [rollNo]
      );
      if (!studentResult.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Student not found.' });
      }
      const student = studentResult.rows[0];

      const testResult = await client.query(
        `SELECT t.test_code, t.class, t.board, t.subject_id,
                TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from,
                TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to,
                TO_CHAR(t.registration_open_date, 'YYYY-MM-DD') AS registration_open_date,
                TO_CHAR(t.registration_close_date, 'YYYY-MM-DD') AS registration_close_date,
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
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'This test is not available for your class and board.' });
      }
      const test = testResult.rows[0];
      const subject = normalizeSubject(test.subject_name);
      const registrationOpen = String(test.registration_open_date || '').trim();
      const registrationClose = String(test.registration_close_date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(registrationOpen) || !/^\d{4}-\d{2}-\d{2}$/.test(registrationClose)) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'Registration is not configured for this test. Please contact the academy.' });
      }
      const registrationWindow = await client.query(
        `SELECT (NOW() AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND
          CASE WHEN $3::date IS NOT NULL THEN LEAST($2::date, $3::date - 1)
               ELSE $2::date END AS is_open`,
        [registrationOpen, registrationClose, subject === 'Mathematics' ? test.test_date_from : null]
      );
      if (!registrationWindow.rows[0]?.is_open) {
        await client.query('ROLLBACK');
        return res.status(403).json({ error: 'Registration is closed. Registration period: ' + registrationOpen + ' to ' + registrationClose + '.' });
      }
      if (subject === 'Mathematics') {
        const from = String(test.test_date_from || '').trim();
        const to = String(test.test_date_to || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || testDate < from || testDate > to) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Choose a date within the Mathematics test date range.' });
        }
      } else if (subject === 'Physics') {
        const dateCheck = await client.query('SELECT $1::date < CURRENT_DATE AS is_past', [testDate]);
        if (dateCheck.rows[0]?.is_past) {
          await client.query('ROLLBACK');
          return res.status(400).json({ error: 'Physics test date cannot be in the past.' });
        }
      } else {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Only Mathematics and Physics subject tests can be registered.' });
      }

      const duplicateTest = await client.query(
        `SELECT 1 FROM ${REG_TABLE}
         WHERE UPPER(TRIM(roll_no))=$1 AND UPPER(TRIM(test_code))=$2 LIMIT 1`,
        [rollNo, testCode]
      );
      if (duplicateTest.rows.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'You are already registered for this test.' });
      }
      const duplicateDate = await client.query(
        `SELECT 1 FROM ${REG_TABLE}
         WHERE UPPER(TRIM(roll_no))=$1 AND test_date=$2::date LIMIT 1`,
        [rollNo, testDate]
      );
      if (duplicateDate.rows.length) {
        await client.query('ROLLBACK');
        return res.status(409).json({ error: 'You already have another test registered on this date. Please choose another date.' });
      }

      if (subject === 'Mathematics') {
        const weekly = await client.query(
          `SELECT COUNT(*)::INTEGER AS count
           FROM ${REG_TABLE} r
           JOIN ${TABLE} t ON UPPER(TRIM(t.test_code))=UPPER(TRIM(r.test_code))
           WHERE UPPER(TRIM(r.roll_no))=$1
             AND t.subject_based_flow=TRUE AND t.subject_id=1
             AND r.test_date >= date_trunc('week', $2::date)::date
             AND r.test_date < (date_trunc('week', $2::date)::date + INTERVAL '7 days')`,
          [rollNo, testDate]
        );
        if (Number(weekly.rows[0]?.count || 0) >= 2) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'You can’t register because you have already registered 2 Maths tests this week.' });
        }
      }

      const registration = await client.query(
        `INSERT INTO ${REG_TABLE} (roll_no, test_code, test_date, slot_start, slot_end)
         VALUES ($1,$2,$3::date,$4::time,$5::time)
         RETURNING id, roll_no, test_code, TO_CHAR(test_date,'YYYY-MM-DD') AS test_date,
                   TO_CHAR(slot_start,'HH24:MI') AS slot_start,
                   TO_CHAR(slot_end,'HH24:MI') AS slot_end, created_at`,
        [rollNo, testCode, testDate, slotStart, slotEnd]
      );
      await client.query('COMMIT');

      // Notify Test Batch faculty/admins after the registration is safely saved.
      try {
        const facultyResult = await pool.query(
          'SELECT faculty_id FROM public.faculty WHERE faculty_id IS NOT NULL'
        );
        const facultyIds = [...new Set([
          'IG001',
          'IG002',
          ...facultyResult.rows
            .map(row => String(row.faculty_id || '').trim().toUpperCase())
            .filter(Boolean)
        ])];
        await Promise.allSettled(facultyIds.map(facultyId =>
          createFacultyNotification(pool, {
            facultyId,
            moduleName: 'test-batch-registration-status',
            title: 'New Test Registration',
            message: `${student.name || 'Student'} (${rollNo}) registered for test ${testCode} on ${testDate}.`,
            data: {
              module_name: 'test-batch-registration-status',
              roll_no: rollNo,
              test_code: testCode,
              test_date: testDate
            }
          })
        ));
      } catch (notificationError) {
        console.error('Test Batch registration faculty notification failed:', notificationError);
      }

      return res.status(201).json({ message: 'Test registration completed successfully.', registration: registration.rows[0] });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      if (error.code === '23505') return res.status(409).json({ error: 'You already have a registration for this test or date.' });
      console.error('POST /test-batch/subject-tests/:testCode/register error:', error);
      return res.status(500).json({ error: 'Unable to register for this test.' });
    } finally {
      client.release();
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
    const registrationOpen = body.registration_open_date ? String(body.registration_open_date).trim() : null;
    const registrationClose = body.registration_close_date ? String(body.registration_close_date).trim() : null;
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
    if (!registrationOpen || !registrationClose || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(registrationOpen) || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(registrationClose) || registrationClose < registrationOpen) {
      return res.status(400).json({ error: 'A valid registration opening and closing date range is required.' });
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
           test_date_from, test_date_to, registration_open_date, registration_close_date,
           duration_hours, subject_based_flow)
        VALUES
          ($1, $2, COALESCE($3::date, CURRENT_DATE), $4, $5, '',
           $6, $7, $8, $9, $3, $10, $11, $12, $13, TRUE)
        RETURNING test_code, subject_id, total_marks, class AS class,
                  board, portion, duration_hours, test_date_from, test_date_to,
                  registration_open_date, registration_close_date, created_at, updated_at
      `, [testCode, subjectId, from, marks, portion, createdBy, className, board,
          Math.round(hours * 60), to, registrationOpen, registrationClose, hours]);
      await client.query('COMMIT');

      // Notify Test Batch students matching the posted test's class and board.
      try {
        const studentsResult = await pool.query(
          `SELECT UPPER(TRIM(roll_no)) AS roll_no
           FROM public.students
           WHERE TRIM(class::TEXT) = TRIM($1)
             AND UPPER(TRIM(board::TEXT)) = UPPER(TRIM($2))
             AND UPPER(TRIM(roll_no)) ~ '^IA[0-9]+$'`,
          [className, board]
        );

        await Promise.allSettled(studentsResult.rows.map(student =>
          sendPushToStudent(
            student.roll_no,
            'New Test Posted',
            `${subject} test ${testCode} is now available for registration.`,
            {
              module_name: 'test-batch-test',
              roll_no: student.roll_no,
              test_code: testCode,
              subject_name: subject
            }
          )
        ));
      } catch (notificationError) {
        console.error('Test Batch posted-test student notification failed:', notificationError);
      }

      res.status(201).json({
        message: 'Test posted successfully.',
        test: {
          ...result.rows[0],
          subject_name: subject,
          status: 'Scheduled',
          registration_count: 0
        }
      });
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
    const registrationOpen = body.registration_open_date ? String(body.registration_open_date).trim() : null;
    const registrationClose = body.registration_close_date ? String(body.registration_close_date).trim() : null;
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
            test_date_from=$3, test_date_to=$9, registration_open_date=$10,
            registration_close_date=$11, duration_hours=$12,
            updated_at=CURRENT_TIMESTAMP
        WHERE UPPER(TRIM(test_code))=UPPER(TRIM($13)) AND subject_based_flow=TRUE
        RETURNING test_code, total_marks, class AS class, board, portion,
                  duration_hours, test_date_from, test_date_to,
                  registration_open_date, registration_close_date, created_at, updated_at
      `, [testCode, subjectResult.rows[0].subject_id, from, marks, portion, className,
          board, Math.round(hours * 60), to, registrationOpen, registrationClose, hours, oldCode]);
      if (!result.rows.length) return res.status(404).json({ error: 'Posted test not found.' });
      res.json({ message: 'Test updated successfully.', test: { ...result.rows[0], subject_name: subject, status: 'Scheduled', registration_count: 0 } });
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Test code already exists.' });
      console.error('PUT /test-batch/subject-tests error:', error);
      res.status(500).json({ error: 'Unable to update test.' });
    }
  });

  app.delete('/test-batch/subject-tests/:testCode', async (req, res) => {
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    if (!testCode) return res.status(400).json({ error: 'Test code is required.' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const existing = await client.query(
        `SELECT test_code FROM ${TABLE}
         WHERE UPPER(TRIM(test_code)) = $1 AND subject_based_flow = TRUE
         FOR UPDATE`,
        [testCode]
      );
      if (!existing.rows.length) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Posted test not found.' });
      }

      // Remove all records belonging only to this isolated Test Batch subject test.
      const marks = await client.query(
        'DELETE FROM public.marks WHERE UPPER(TRIM(test_code)) = $1', [testCode]
      );
      const attendance = await client.query(
        'DELETE FROM public.test_batch_subject_test_attendance WHERE UPPER(TRIM(test_code)) = $1', [testCode]
      );
      const editRequests = await client.query(
        'DELETE FROM public.test_batch_record_edit_requests WHERE UPPER(TRIM(test_code)) = $1', [testCode]
      );
      // Registrations are removed by the test_code foreign key ON DELETE CASCADE.
      await client.query(
        `DELETE FROM ${TABLE}
         WHERE UPPER(TRIM(test_code)) = $1 AND subject_based_flow = TRUE`,
        [testCode]
      );
      await client.query('COMMIT');
      res.json({
        message: 'Test and its related records deleted successfully.',
        deleted: {
          marks: marks.rowCount || 0,
          attendance: attendance.rowCount || 0,
          edit_requests: editRequests.rowCount || 0
        }
      });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('DELETE /test-batch/subject-tests error:', error);
      res.status(500).json({ error: 'Unable to delete test and its related records.' });
    } finally {
      client.release();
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

  // Test Batch edit requests: faculty requests, admins review, faculty applies.
  const editRequestTable = 'public.test_batch_record_edit_requests';
  const isTestBatchAdmin = id => ['IG001', 'IG002'].includes(String(id || '').trim().toUpperCase());

  // The isolated Test Batch Railway database may not have this table yet.
  // Create/repair it on demand so the Requests screen never depends on legacy
  // Regular Batch migrations or tables.
  async function ensureTestBatchRecordEditRequestsTable() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ${editRequestTable} (
        id BIGSERIAL PRIMARY KEY,
        record_type VARCHAR(20) NOT NULL,
        roll_no VARCHAR(64) NOT NULL,
        student_name TEXT,
        test_code VARCHAR(64),
        attendance_date DATE,
        original_value TEXT,
        requested_value TEXT NOT NULL,
        requested_by VARCHAR(64) NOT NULL,
        requested_by_name TEXT,
        status VARCHAR(20) NOT NULL DEFAULT 'Pending',
        reviewed_by VARCHAR(64),
        review_note TEXT,
        reviewed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        applied_at TIMESTAMPTZ
      )
    `);
    await pool.query(`
      ALTER TABLE ${editRequestTable}
        ADD COLUMN IF NOT EXISTS record_type VARCHAR(20),
        ADD COLUMN IF NOT EXISTS roll_no VARCHAR(64),
        ADD COLUMN IF NOT EXISTS student_name TEXT,
        ADD COLUMN IF NOT EXISTS test_code VARCHAR(64),
        ADD COLUMN IF NOT EXISTS attendance_date DATE,
        ADD COLUMN IF NOT EXISTS original_value TEXT,
        ADD COLUMN IF NOT EXISTS requested_value TEXT,
        ADD COLUMN IF NOT EXISTS requested_by VARCHAR(64),
        ADD COLUMN IF NOT EXISTS requested_by_name TEXT,
        ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'Pending',
        ADD COLUMN IF NOT EXISTS reviewed_by VARCHAR(64),
        ADD COLUMN IF NOT EXISTS review_note TEXT,
        ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        ADD COLUMN IF NOT EXISTS applied_at TIMESTAMPTZ
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_test_batch_edit_requests_status_created
        ON ${editRequestTable} (status, created_at DESC)
    `);
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_test_batch_edit_requests_faculty
        ON ${editRequestTable} (UPPER(TRIM(requested_by)), created_at DESC)
    `);
  }

  app.post('/test-batch/record-edit-requests', async (req, res) => {
    const facultyId = String(req.body?.facultyId || '').trim().toUpperCase();
    const type = String(req.body?.recordType || '').trim().toLowerCase();
    const rollNo = String(req.body?.roll_no || '').trim().toUpperCase();
    const requestedValue = String(req.body?.requested_value ?? '').trim();
    const testCode = String(req.body?.test_code || '').trim().toUpperCase();
    const attendanceDate = String(req.body?.attendance_date || '').trim();
    if (!/^IG\d{3,}$/.test(facultyId) || isTestBatchAdmin(facultyId)) {
      return res.status(403).json({ error: 'Only faculty can request edit approval.' });
    }
    if (!['marks','attendance'].includes(type) || !/^IA\d{3,}$/.test(rollNo) || !requestedValue) {
      return res.status(400).json({ error: 'A valid record type, student roll number and requested value are required.' });
    }
    if (type === 'marks' && !testCode) return res.status(400).json({ error: 'Test code is required for marks edit requests.' });
    if (type === 'attendance' && !/^\d{4}-\d{2}-\d{2}$/.test(attendanceDate)) {
      return res.status(400).json({ error: 'Attendance date must use YYYY-MM-DD.' });
    }
    try {
      await ensureTestBatchRecordEditRequestsTable();
      const faculty = await pool.query('SELECT name FROM public.faculty WHERE UPPER(TRIM(faculty_id))=$1 LIMIT 1', [facultyId]);
      if (!faculty.rows.length) return res.status(403).json({ error: 'Faculty account not found.' });
      const student = await pool.query('SELECT name FROM public.students WHERE UPPER(TRIM(roll_no))=$1 LIMIT 1', [rollNo]);
      if (!student.rows.length) return res.status(404).json({ error: 'Test Batch student not found.' });
      let original = null;
      if (type === 'marks') {
        const existing = await pool.query('SELECT marks_obtained FROM public.marks WHERE UPPER(TRIM(roll_no))=$1 AND UPPER(TRIM(test_code))=$2 LIMIT 1', [rollNo, testCode]);
        if (!existing.rows.length) return res.status(404).json({ error: 'Saved marks record not found.' });
        original = String(existing.rows[0].marks_obtained ?? '');
      } else {
        const existing = await pool.query("SELECT status FROM public.test_batch_subject_test_attendance WHERE UPPER(TRIM(roll_no))=$1 AND attendance_date=$2::date AND ($3 = '' OR UPPER(TRIM(test_code))=$3) LIMIT 1", [rollNo, attendanceDate, testCode]);
        if (!existing.rows.length) return res.status(404).json({ error: 'Saved attendance record not found for this date.' });
        original = String(existing.rows[0].status ?? '');
      }
      const pending = await pool.query(`SELECT id FROM ${editRequestTable}
        WHERE record_type=$1 AND UPPER(TRIM(roll_no))=$2
          AND COALESCE(UPPER(TRIM(test_code)),'')=$3
          AND COALESCE(attendance_date,DATE '1900-01-01')=COALESCE($4::date,DATE '1900-01-01')
          AND status IN ('Pending','Approved') LIMIT 1`,
        [type, rollNo, testCode, attendanceDate || null]);
      if (pending.rows.length) return res.status(409).json({ error: 'An edit request for this record is already pending or approved.' });
      const inserted = await pool.query(`INSERT INTO ${editRequestTable}
        (record_type,roll_no,student_name,test_code,attendance_date,original_value,requested_value,requested_by,requested_by_name)
        VALUES ($1,$2,$3,$4,$5::date,$6,$7,$8,$9) RETURNING *`,
        [type, rollNo, student.rows[0].name, testCode || null, attendanceDate || null, original, requestedValue, facultyId, faculty.rows[0].name]);
      // Notify both admins in the app and through Firebase push.
      const notice = faculty.rows[0].name + ' requested edit approval for ' + rollNo +
        ' (' + type + (testCode ? ', test ' + testCode : ', date ' + attendanceDate) + ').';
      await Promise.allSettled(['IG001', 'IG002'].map(adminId =>
        createFacultyNotification(pool, {
          facultyId: adminId,
          moduleName: 'record-edit-request',
          title: 'Test Batch Edit Approval Requested',
          message: notice,
          data: {
            module_name: 'record-edit-request',
            notification_type: 'test_batch_edit_request',
            record_type: type,
            roll_no: rollNo,
            test_code: testCode,
            attendance_date: attendanceDate
          }
        })
      ));
      return res.status(201).json({ message: 'Edit request sent to admins.', request: inserted.rows[0] });
    } catch (error) {
      console.error('POST Test Batch edit request error:', error);
      return res.status(500).json({ error: 'Unable to submit Test Batch edit request.' });
    }
  });

  app.get('/test-batch/record-edit-requests', async (req, res) => {
    const adminId = String(req.query.adminId || '').trim().toUpperCase();
    if (!isTestBatchAdmin(adminId)) return res.status(403).json({ error: 'Only IG001 and IG002 can review edit requests.' });
    try {
      await ensureTestBatchRecordEditRequestsTable();
      const result = await pool.query(`SELECT * FROM ${editRequestTable}
        ORDER BY CASE WHEN status='Pending' THEN 0 ELSE 1 END, created_at DESC`);
      return res.json({ requests: result.rows });
    } catch (error) {
      console.error('GET Test Batch edit requests error:', error.stack || error);
      return res.status(500).json({
        error: 'Unable to load Test Batch edit requests.',
        detail: String(error.message || error),
      });
    }
  });

  app.get('/test-batch/record-edit-requests/mine', async (req, res) => {
    const facultyId = String(req.query.facultyId || '').trim().toUpperCase();
    if (!/^IG\d{3,}$/.test(facultyId) || isTestBatchAdmin(facultyId)) return res.status(403).json({ error: 'Faculty access is required.' });
    try {
      await ensureTestBatchRecordEditRequestsTable();
      const result = await pool.query(`SELECT * FROM ${editRequestTable}
        WHERE UPPER(TRIM(requested_by))=$1 ORDER BY created_at DESC`, [facultyId]);
      return res.json({ requests: result.rows });
    } catch (error) {
      console.error('GET my Test Batch edit requests error:', error.stack || error);
      return res.status(500).json({
        error: 'Unable to load your Test Batch edit requests.',
        detail: String(error.message || error),
      });
    }
  });

  app.get('/test-batch/record-edit-requests/approved', async (req, res) => {
    const facultyId = String(req.query.facultyId || '').trim().toUpperCase();
    if (!/^IG\d{3,}$/.test(facultyId) || isTestBatchAdmin(facultyId)) return res.status(403).json({ error: 'Faculty access is required.' });
    try {
      await ensureTestBatchRecordEditRequestsTable();
      const result = await pool.query(`SELECT * FROM ${editRequestTable}
        WHERE UPPER(TRIM(requested_by))=$1 AND status='Approved' ORDER BY created_at DESC`, [facultyId]);
      return res.json(result.rows);
    } catch (error) {
      console.error('GET approved Test Batch edit requests error:', error);
      return res.status(500).json({ error: 'Unable to load approved Test Batch edit requests.' });
    }
  });

  app.put('/test-batch/record-edit-requests/:id/review', async (req, res) => {
    const adminId = String(req.body?.adminId || '').trim().toUpperCase();
    const decision = String(req.body?.decision || '').trim().toLowerCase();
    if (!isTestBatchAdmin(adminId)) return res.status(403).json({ error: 'Only IG001 and IG002 can review edit requests.' });
    if (!['approve','decline'].includes(decision)) return res.status(400).json({ error: 'Decision must be approve or decline.' });
    try {
      await ensureTestBatchRecordEditRequestsTable();
      const result = await pool.query(`UPDATE ${editRequestTable}
        SET status=$1, reviewed_by=$2, review_note=$3, reviewed_at=CURRENT_TIMESTAMP
        WHERE id=$4 AND status='Pending' RETURNING *`,
        [decision === 'approve' ? 'Approved' : 'Declined', adminId, String(req.body?.note || ''), req.params.id]);
      if (!result.rows.length) return res.status(404).json({ error: 'Pending edit request not found.' });

      const reviewedRequest = result.rows[0];
      const approved = decision === 'approve';
      const facultyNotice = 'Your edit request for ' + reviewedRequest.roll_no +
        (reviewedRequest.test_code ? ' (test ' + reviewedRequest.test_code + ')' : '') +
        ' was ' + (approved ? 'approved' : 'declined') + ' by ' + adminId + '.' +
        (reviewedRequest.review_note ? ' Review note: ' + reviewedRequest.review_note : '');

      // Notify the requesting faculty member immediately by push and in-app history.
      // This is sent only after the request status has been successfully updated.
      try {
        await createFacultyNotification(pool, {
          facultyId: reviewedRequest.requested_by,
          moduleName: 'record-edit-request',
          title: approved ? 'Edit Request Approved' : 'Edit Request Declined',
          message: facultyNotice,
          data: {
            module_name: 'record-edit-request',
            notification_type: approved ? 'test_batch_edit_approved' : 'test_batch_edit_declined',
            request_id: reviewedRequest.id,
            record_type: reviewedRequest.record_type,
            roll_no: reviewedRequest.roll_no,
            test_code: reviewedRequest.test_code || '',
            attendance_date: reviewedRequest.attendance_date || '',
            decision: approved ? 'approved' : 'declined'
          }
        });
      } catch (notificationError) {
        console.error('Test Batch edit decision faculty notification failed:', notificationError);
      }

      return res.json({ message: 'Request ' + decision + 'd.', request: reviewedRequest });
    } catch (error) {
      console.error('Review Test Batch edit request error:', error);
      return res.status(500).json({ error: 'Unable to review Test Batch edit request.' });
    }
  });

  app.post('/test-batch/record-edit-requests/:id/apply', async (req, res) => {
    const facultyId = String(req.body?.facultyId || '').trim().toUpperCase();
    if (!/^IG\d{3,}$/.test(facultyId) || isTestBatchAdmin(facultyId)) return res.status(403).json({ error: 'Faculty access is required.' });
    const client = await pool.connect();
    try {
      await ensureTestBatchRecordEditRequestsTable();
      await client.query('BEGIN');
      const result = await client.query(`SELECT * FROM ${editRequestTable}
        WHERE id=$1 AND UPPER(TRIM(requested_by))=$2 AND status='Approved' FOR UPDATE`, [req.params.id, facultyId]);
      if (!result.rows.length) { await client.query('ROLLBACK'); return res.status(403).json({ error: 'No approved edit request exists for this record.' }); }
      const request = result.rows[0];
      if (String(request.record_type) === 'marks') {
        const value = String(req.body?.newValue ?? request.requested_value).trim().toUpperCase();
        const test = await client.query('SELECT total_marks FROM public.tests WHERE UPPER(TRIM(test_code))=$1 LIMIT 1', [request.test_code]);
        if (!test.rows.length) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Test not found.' }); }
        const total = Number(test.rows[0].total_marks);
        const n = Number(value);
        if (value !== 'A' && (!Number.isInteger(n) || n < 0 || n > total)) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Marks must be from 0 to ' + total + ', or A for absent.' }); }
        const updated = await client.query(`UPDATE public.marks SET marks_obtained=$1, comments=$2, updated_at=CURRENT_TIMESTAMP
          WHERE UPPER(TRIM(roll_no))=$3 AND UPPER(TRIM(test_code))=$4
            AND COALESCE(marks_obtained,'')=$5 RETURNING roll_no`,
          [value, value === 'A' ? 'Absent' : null, request.roll_no, request.test_code, request.original_value]);
        if (!updated.rows.length) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Saved marks changed since the request. Refresh and request again.' }); }
      } else {
        const value = String(req.body?.newValue ?? request.requested_value).trim();
        if (!['Present','Absent'].includes(value)) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Attendance must be Present or Absent.' }); }
        const updated = await client.query(`UPDATE public.test_batch_subject_test_attendance SET status=$1, updated_by_name=$2, updated_at=CURRENT_TIMESTAMP
          WHERE UPPER(TRIM(roll_no))=$3 AND attendance_date=$4::date
            AND ($5='' OR UPPER(TRIM(test_code))=$5)
            AND COALESCE(status,'')=$6 RETURNING roll_no`,
          [value, facultyId, request.roll_no, request.attendance_date, String(request.test_code || '').toUpperCase(), request.original_value]);
        if (!updated.rows.length) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Saved attendance changed since the request. Refresh and request again.' }); }
      }
      await client.query(`UPDATE ${editRequestTable} SET status='Applied', applied_at=CURRENT_TIMESTAMP WHERE id=$1`, [request.id]);
      await client.query('COMMIT');

      // Tell the student immediately when an approved marks/attendance edit is applied.
      try {
        const newValue = String(req.body?.newValue ?? request.requested_value).trim();
        if (String(request.record_type) === 'marks') {
          await sendPushToStudent(
            request.roll_no,
            'Test Marks Updated',
            'Your marks for test ' + request.test_code + ' have been updated.',
            { module_name: 'test-batch-marks', notification_type: 'marks_edited', roll_no: request.roll_no, test_code: request.test_code }
          );
        } else if (String(request.record_type) === 'attendance') {
          await sendPushToStudent(
            request.roll_no,
            'Test Attendance Updated',
            'Your attendance for test ' + (request.test_code || '') + ' has been updated to ' + newValue + '.',
            { module_name: 'test-batch-attendance', notification_type: 'attendance_edited', roll_no: request.roll_no, test_code: request.test_code || '', attendance_date: request.attendance_date, attendance_status: newValue }
          );
        }
      } catch (notificationError) {
        console.error('Approved Test Batch edit push failed:', notificationError);
      }
      return res.json({ message: 'Approved edit applied successfully.' });
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      console.error('Apply Test Batch edit request error:', error);
      return res.status(500).json({ error: 'Unable to apply approved Test Batch edit.' });
    } finally {
      client.release();
    }
  });

  app.get('/test-batch/student-status', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    try {
      const tests = await pool.query(`
        SELECT t.test_code, t.subject_id,
          CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name,
          t.total_marks, t.class, t.board,
          TO_CHAR(t.registration_open_date, 'YYYY-MM-DD') AS registration_open_date,
          TO_CHAR(t.registration_close_date, 'YYYY-MM-DD') AS registration_close_date,
          TO_CHAR(t.test_date, 'YYYY-MM-DD') AS test_date,
          TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from,
          TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to, t.created_at
        FROM ${TABLE} t
        WHERE t.subject_based_flow = TRUE AND t.subject_id IN (1,2)
        ORDER BY t.created_at DESC, t.test_code
      `);
      const students = await pool.query(`
        SELECT DISTINCT s.roll_no, s.name, s.class, s.board, ''::TEXT AS subjects
        FROM public.students s
        JOIN ${REG_TABLE} r ON UPPER(TRIM(r.roll_no)) = UPPER(TRIM(s.roll_no))
        JOIN ${TABLE} t ON UPPER(TRIM(t.test_code)) = UPPER(TRIM(r.test_code))
        WHERE t.subject_based_flow = TRUE AND t.subject_id IN (1,2)
          AND UPPER(TRIM(s.roll_no)) ~ '^IA[0-9]+$'
        ORDER BY s.roll_no
      `);
      const registrations = await pool.query(`
        SELECT UPPER(TRIM(r.roll_no)) AS roll_no, UPPER(TRIM(r.test_code)) AS test_code,
          TO_CHAR(r.test_date, 'YYYY-MM-DD') AS registered_writing_date,
          TO_CHAR(r.created_at, 'YYYY-MM-DD') AS registered_at,
          a.status AS attendance_status,
          m.marks_obtained,
          t.total_marks,
          NULL::TEXT AS registered_slot_start, NULL::TEXT AS registered_slot_end
        FROM ${REG_TABLE} r
        JOIN ${TABLE} t ON UPPER(TRIM(t.test_code)) = UPPER(TRIM(r.test_code))
        LEFT JOIN public.test_batch_subject_test_attendance a
          ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(r.roll_no))
          AND a.attendance_date = r.test_date
          AND UPPER(TRIM(a.test_code)) = UPPER(TRIM(r.test_code))
        LEFT JOIN public.marks m
          ON UPPER(TRIM(m.roll_no)) = UPPER(TRIM(r.roll_no))
          AND UPPER(TRIM(m.test_code)) = UPPER(TRIM(r.test_code))
        WHERE t.subject_based_flow = TRUE AND t.subject_id IN (1,2)
          AND (r.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN t.registration_open_date AND t.registration_close_date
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
      // Ensure the isolated Test Batch schema is ready before attendance
      // reads, including when a fresh Railway database is used.
      await ensureTestBatchSubjectTestsTable(pool);
      const result = await pool.query(`
        SELECT UPPER(TRIM(r.roll_no)) AS roll_no, s.name, s.class, s.board,
          UPPER(TRIM(r.test_code)) AS test_code, UPPER(TRIM(r.test_code)) AS test_codes,
          CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name,
          TO_CHAR(r.test_date, 'YYYY-MM-DD') AS attendance_date,
          a.status, a.marked_by_name, a.updated_by_name
        FROM ${REG_TABLE} r
        JOIN public.students s ON UPPER(TRIM(s.roll_no)) = UPPER(TRIM(r.roll_no))
        JOIN ${TABLE} t ON UPPER(TRIM(t.test_code)) = UPPER(TRIM(r.test_code))
        LEFT JOIN public.test_batch_subject_test_attendance a
          ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(r.roll_no))
          AND a.attendance_date = r.test_date
          AND UPPER(TRIM(a.test_code)) = UPPER(TRIM(r.test_code))
        WHERE r.test_date = $1::date AND t.subject_based_flow = TRUE
          AND t.subject_id IN (1,2) AND UPPER(TRIM(s.roll_no)) ~ '^IA[0-9]+$'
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
    const records = Array.isArray(req.body?.records) ? req.body.records : [];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !records.length) {
      return res.status(400).json({ error: 'Writing date and attendance records are required.' });
    }
    const client = await pool.connect();
    try {
      // Make sure attendance table/indexes exist before starting the save.
      await ensureTestBatchSubjectTestsTable(pool);
      await client.query('BEGIN');
      let saved = 0;
      for (const item of records) {
        const roll = String(item?.roll_no || '').trim().toUpperCase();
        const testCode = String(item?.test_code || '').trim().toUpperCase();
        const status = String(item?.status || '').trim();
        if (!roll || !testCode || !['Present', 'Absent'].includes(status)) {
          throw Object.assign(new Error('Each record needs a student, test code, and Present/Absent status.'), { statusCode: 400 });
        }
        const registered = await client.query(
          `SELECT 1 FROM ${REG_TABLE} r JOIN ${TABLE} t ON UPPER(TRIM(t.test_code)) = UPPER(TRIM(r.test_code))
           WHERE UPPER(TRIM(r.roll_no)) = $1 AND UPPER(TRIM(r.test_code)) = $2
             AND r.test_date = $3::date AND t.subject_based_flow = TRUE LIMIT 1`,
          [roll, testCode, date]
        );
        if (!registered.rows.length) throw Object.assign(new Error(roll + ' is not registered for this test on the selected date.'), { statusCode: 403 });
        // Update an existing attendance row first. This avoids relying on a
        // possibly stale/mismatched ON CONFLICT index in previously initialized
        // Test Batch databases.
        const updated = await client.query(
          `UPDATE public.test_batch_subject_test_attendance
           SET status = $4, updated_by_name = $5, updated_at = CURRENT_TIMESTAMP
           WHERE UPPER(TRIM(roll_no)) = $1
             AND attendance_date = $2::date
             AND UPPER(TRIM(test_code)) = $3`,
          [roll, date, testCode, status, facultyId]
        );
        if (updated.rowCount === 0) {
          await client.query(
            `INSERT INTO public.test_batch_subject_test_attendance
              (roll_no, attendance_date, test_code, status, marked_by_name, updated_by_name, updated_at)
             VALUES ($1, $2::date, $3, $4, $5, $5, CURRENT_TIMESTAMP)`,
            [roll, date, testCode, status, facultyId]
          );
        }
        saved++;
      }
      await client.query('COMMIT');

      // Send each student their attendance result only after the batch is committed.
      await Promise.allSettled(records.map(item => {
        const roll = String(item?.roll_no || '').trim().toUpperCase();
        const testCode = String(item?.test_code || '').trim().toUpperCase();
        const status = String(item?.status || '').trim();
        return sendPushToStudent(
          roll,
          'Test Attendance Updated',
          `Your attendance for test ${testCode} is marked ${status}.`,
          {
            module_name: 'test-batch-attendance',
            roll_no: roll,
            test_code: testCode,
            attendance_status: status,
            attendance_date: date
          }
        );
      }));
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

  app.get('/test-batch/mark-entry/filters', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    const subject = String(req.query.subject || '').trim().toLowerCase();
    const subjectId = subject.includes('math') ? 1 : subject.includes('phys') ? 2 : null;
    if (!subjectId) return res.status(400).json({ error: 'Choose Mathematics or Physics.' });
    try {
      // Filter choices come from the Test Batch student records so every
      // class and board represented in the student database is available.
      // The test-code list itself remains limited to registered tests.
      const result = await pool.query(
        "SELECT DISTINCT NULLIF(TRIM(class::TEXT), '') AS class, NULLIF(TRIM(board::TEXT), '') AS board FROM public.students ORDER BY class, board"
      );
      return res.json({
        classes: [...new Set(result.rows.map(row => row.class).filter(Boolean))],
        boards: [...new Set(result.rows.map(row => row.board).filter(Boolean))],
      });
    } catch (error) {
      console.error('GET Test Batch mark-entry filters error:', error);
      return res.status(500).json({ error: 'Unable to load class and board filters.' });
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
      const studentsResult = await pool.query(`SELECT DISTINCT UPPER(TRIM(r.roll_no)) AS roll_no, s.name,
        a.status AS attendance_status, TO_CHAR(r.test_date, 'YYYY-MM-DD') AS attendance_date
      FROM public.test_batch_subject_test_registrations r
      JOIN public.students s ON UPPER(TRIM(s.roll_no)) = UPPER(TRIM(r.roll_no))
      LEFT JOIN public.test_batch_subject_test_attendance a
        ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(r.roll_no))
       AND UPPER(TRIM(a.test_code)) = UPPER(TRIM(r.test_code))
       AND a.attendance_date = r.test_date
      WHERE UPPER(TRIM(r.test_code)) = $1
      ORDER BY UPPER(TRIM(r.roll_no))`, [testCode]);
      if (!studentsResult.rows.length) return res.status(404).json({ error: 'No registered students for this test.' });
      const marksResult = await pool.query("SELECT UPPER(TRIM(roll_no)) AS roll_no, marks_obtained, total_marks FROM public.marks WHERE UPPER(TRIM(test_code)) = $1", [testCode]);
      return res.json({ test: testResult.rows[0], students: studentsResult.rows, marks: marksResult.rows });
    } catch (error) {
      console.error('GET Test Batch mark-entry students error:', error);
      return res.status(500).json({ error: 'Unable to load registered students for marks entry.' });
    }
  });

  // Export support: filter posted Test Batch tests by class, board,
  // subject and date range, then return the full Test Batch roster for a code.
  app.get('/test-batch/mark-entry/export-options', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    const className = String(req.query.class || '').trim();
    const board = String(req.query.board || '').trim();
    const subject = String(req.query.subject || '').trim().toLowerCase();
    const subjectId = subject.includes('math') ? 1 : subject.includes('phys') ? 2 : null;
    const fromDate = String(req.query.fromDate || '').trim();
    const toDate = String(req.query.toDate || '').trim();
    const validDate = value => !value || /^\\d{4}-\\d{2}-\\d{2}$/.test(value);
    if (!validDate(fromDate) || !validDate(toDate)) {
      return res.status(400).json({ error: 'Use valid YYYY-MM-DD dates for the date range.' });
    }
    if (fromDate && toDate && fromDate > toDate) {
      return res.status(400).json({ error: 'The date range start must be before its end.' });
    }
    try {
      const params = [];
      const conditions = ['t.subject_based_flow = TRUE', 't.subject_id IN (1,2)'];
      if (className) { params.push(className); conditions.push('TRIM(t.class) = 
    const facultyId = await authorizeMarkEntry(req, res);
    if (!facultyId) return;
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    const raw = Array.isArray(req.body?.records) ? req.body.records : [];
    const records = raw.map(row => ({ rollNo: String(row?.roll_no || '').trim().toUpperCase(), value: String(row?.marks ?? '').trim().toUpperCase() }));
    if (!records.length || records.some(row => !row.rollNo || !row.value) || new Set(records.map(row => row.rollNo)).size !== records.length) {
      return res.status(400).json({ error: 'Enter one valid marks value for each selected registered student.' });
    }
    try {
      const testResult = await pool.query("SELECT total_marks, CASE subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name FROM public.tests WHERE UPPER(TRIM(test_code)) = $1 AND subject_based_flow = TRUE LIMIT 1", [testCode]);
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

      // Faculty must follow saved attendance. Admins have direct override
      // authority for marks entry and correction, including when attendance
      // needs to be corrected separately.
      const isAdmin = ['IG001', 'IG002'].includes(facultyId);
      for (const row of records) {
        if (isAdmin) continue;
        const attendanceCheck = await pool.query(
          `SELECT a.status, TO_CHAR(r.test_date, 'YYYY-MM-DD') AS test_date
           FROM public.test_batch_subject_test_registrations r
           LEFT JOIN public.test_batch_subject_test_attendance a
             ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(r.roll_no))
            AND UPPER(TRIM(a.test_code)) = UPPER(TRIM(r.test_code))
            AND a.attendance_date = r.test_date
           WHERE UPPER(TRIM(r.roll_no)) = $1
             AND UPPER(TRIM(r.test_code)) = $2
           ORDER BY r.test_date DESC
           LIMIT 1`,
          [row.rollNo, testCode]
        );
        const attendanceStatus = String(attendanceCheck.rows[0]?.status || '').toLowerCase();
        if (attendanceStatus === 'absent' && row.value === 'A') {
          // Correctly allow absent students to be recorded as A in marks.
          continue;
        }
        if (attendanceStatus !== 'present') {
          const reason = attendanceStatus === 'absent'
            ? 'is marked Absent. Enter A for absent, or correct attendance to Present before entering numeric marks.'
            : 'has no saved attendance for this test. Save attendance before entering marks.';
          return res.status(409).json({ error: row.rollNo + ' ' + reason });
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let savedCount = 0;
        for (const row of records) {
          const existing = await client.query("SELECT roll_no FROM public.marks WHERE UPPER(TRIM(roll_no)) = $1 AND UPPER(TRIM(test_code)) = $2 LIMIT 1 FOR UPDATE", [row.rollNo, testCode]);
          if (existing.rows.length) {
            if (!['IG001', 'IG002'].includes(facultyId)) throw Object.assign(new Error('Marks already saved for ' + row.rollNo + '; admin approval is required to edit.'), { statusCode: 409 });
            await client.query("UPDATE public.marks SET marks_obtained = $1, total_marks = $2, comments = $3, subject_name = $4, updated_at = CURRENT_TIMESTAMP WHERE UPPER(TRIM(roll_no)) = $5 AND UPPER(TRIM(test_code)) = $6", [row.value, maxMarks, row.value === 'A' ? 'Absent' : null, testResult.rows[0].subject_name, row.rollNo, testCode]);
          } else {
            await client.query("INSERT INTO public.marks (roll_no, test_code, marks_obtained, comments, total_marks, subject_name) VALUES ($1, $2, $3, $4, $5, $6)", [row.rollNo, testCode, row.value, row.value === 'A' ? 'Absent' : null, maxMarks, testResult.rows[0].subject_name]);
          }
          savedCount++;
        }
        await client.query('COMMIT');

        // Notify each student that their marks have been published/updated.
        await Promise.allSettled(records.map(row =>
          sendPushToStudent(
            row.rollNo,
            'Test Marks Published',
            `Your marks for test ${testCode} are now available.`,
            {
              module_name: 'test-batch-marks',
              roll_no: row.rollNo,
              test_code: testCode
            }
          )
        ));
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
 + params.length); }
      if (board) { params.push(board); conditions.push('UPPER(TRIM(t.board)) = UPPER(
    const facultyId = await authorizeMarkEntry(req, res);
    if (!facultyId) return;
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    const raw = Array.isArray(req.body?.records) ? req.body.records : [];
    const records = raw.map(row => ({ rollNo: String(row?.roll_no || '').trim().toUpperCase(), value: String(row?.marks ?? '').trim().toUpperCase() }));
    if (!records.length || records.some(row => !row.rollNo || !row.value) || new Set(records.map(row => row.rollNo)).size !== records.length) {
      return res.status(400).json({ error: 'Enter one valid marks value for each selected registered student.' });
    }
    try {
      const testResult = await pool.query("SELECT total_marks, CASE subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name FROM public.tests WHERE UPPER(TRIM(test_code)) = $1 AND subject_based_flow = TRUE LIMIT 1", [testCode]);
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

      // Faculty must follow saved attendance. Admins have direct override
      // authority for marks entry and correction, including when attendance
      // needs to be corrected separately.
      const isAdmin = ['IG001', 'IG002'].includes(facultyId);
      for (const row of records) {
        if (isAdmin) continue;
        const attendanceCheck = await pool.query(
          `SELECT a.status, TO_CHAR(r.test_date, 'YYYY-MM-DD') AS test_date
           FROM public.test_batch_subject_test_registrations r
           LEFT JOIN public.test_batch_subject_test_attendance a
             ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(r.roll_no))
            AND UPPER(TRIM(a.test_code)) = UPPER(TRIM(r.test_code))
            AND a.attendance_date = r.test_date
           WHERE UPPER(TRIM(r.roll_no)) = $1
             AND UPPER(TRIM(r.test_code)) = $2
           ORDER BY r.test_date DESC
           LIMIT 1`,
          [row.rollNo, testCode]
        );
        const attendanceStatus = String(attendanceCheck.rows[0]?.status || '').toLowerCase();
        if (attendanceStatus === 'absent' && row.value === 'A') {
          // Correctly allow absent students to be recorded as A in marks.
          continue;
        }
        if (attendanceStatus !== 'present') {
          const reason = attendanceStatus === 'absent'
            ? 'is marked Absent. Enter A for absent, or correct attendance to Present before entering numeric marks.'
            : 'has no saved attendance for this test. Save attendance before entering marks.';
          return res.status(409).json({ error: row.rollNo + ' ' + reason });
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let savedCount = 0;
        for (const row of records) {
          const existing = await client.query("SELECT roll_no FROM public.marks WHERE UPPER(TRIM(roll_no)) = $1 AND UPPER(TRIM(test_code)) = $2 LIMIT 1 FOR UPDATE", [row.rollNo, testCode]);
          if (existing.rows.length) {
            if (!['IG001', 'IG002'].includes(facultyId)) throw Object.assign(new Error('Marks already saved for ' + row.rollNo + '; admin approval is required to edit.'), { statusCode: 409 });
            await client.query("UPDATE public.marks SET marks_obtained = $1, total_marks = $2, comments = $3, subject_name = $4, updated_at = CURRENT_TIMESTAMP WHERE UPPER(TRIM(roll_no)) = $5 AND UPPER(TRIM(test_code)) = $6", [row.value, maxMarks, row.value === 'A' ? 'Absent' : null, testResult.rows[0].subject_name, row.rollNo, testCode]);
          } else {
            await client.query("INSERT INTO public.marks (roll_no, test_code, marks_obtained, comments, total_marks, subject_name) VALUES ($1, $2, $3, $4, $5, $6)", [row.rollNo, testCode, row.value, row.value === 'A' ? 'Absent' : null, maxMarks, testResult.rows[0].subject_name]);
          }
          savedCount++;
        }
        await client.query('COMMIT');

        // Notify each student that their marks have been published/updated.
        await Promise.allSettled(records.map(row =>
          sendPushToStudent(
            row.rollNo,
            'Test Marks Published',
            `Your marks for test ${testCode} are now available.`,
            {
              module_name: 'test-batch-marks',
              roll_no: row.rollNo,
              test_code: testCode
            }
          )
        ));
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
 + params.length + ')'); }
      if (subjectId) { params.push(subjectId); conditions.push('t.subject_id = 
    const facultyId = await authorizeMarkEntry(req, res);
    if (!facultyId) return;
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    const raw = Array.isArray(req.body?.records) ? req.body.records : [];
    const records = raw.map(row => ({ rollNo: String(row?.roll_no || '').trim().toUpperCase(), value: String(row?.marks ?? '').trim().toUpperCase() }));
    if (!records.length || records.some(row => !row.rollNo || !row.value) || new Set(records.map(row => row.rollNo)).size !== records.length) {
      return res.status(400).json({ error: 'Enter one valid marks value for each selected registered student.' });
    }
    try {
      const testResult = await pool.query("SELECT total_marks, CASE subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name FROM public.tests WHERE UPPER(TRIM(test_code)) = $1 AND subject_based_flow = TRUE LIMIT 1", [testCode]);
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

      // Faculty must follow saved attendance. Admins have direct override
      // authority for marks entry and correction, including when attendance
      // needs to be corrected separately.
      const isAdmin = ['IG001', 'IG002'].includes(facultyId);
      for (const row of records) {
        if (isAdmin) continue;
        const attendanceCheck = await pool.query(
          `SELECT a.status, TO_CHAR(r.test_date, 'YYYY-MM-DD') AS test_date
           FROM public.test_batch_subject_test_registrations r
           LEFT JOIN public.test_batch_subject_test_attendance a
             ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(r.roll_no))
            AND UPPER(TRIM(a.test_code)) = UPPER(TRIM(r.test_code))
            AND a.attendance_date = r.test_date
           WHERE UPPER(TRIM(r.roll_no)) = $1
             AND UPPER(TRIM(r.test_code)) = $2
           ORDER BY r.test_date DESC
           LIMIT 1`,
          [row.rollNo, testCode]
        );
        const attendanceStatus = String(attendanceCheck.rows[0]?.status || '').toLowerCase();
        if (attendanceStatus === 'absent' && row.value === 'A') {
          // Correctly allow absent students to be recorded as A in marks.
          continue;
        }
        if (attendanceStatus !== 'present') {
          const reason = attendanceStatus === 'absent'
            ? 'is marked Absent. Enter A for absent, or correct attendance to Present before entering numeric marks.'
            : 'has no saved attendance for this test. Save attendance before entering marks.';
          return res.status(409).json({ error: row.rollNo + ' ' + reason });
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let savedCount = 0;
        for (const row of records) {
          const existing = await client.query("SELECT roll_no FROM public.marks WHERE UPPER(TRIM(roll_no)) = $1 AND UPPER(TRIM(test_code)) = $2 LIMIT 1 FOR UPDATE", [row.rollNo, testCode]);
          if (existing.rows.length) {
            if (!['IG001', 'IG002'].includes(facultyId)) throw Object.assign(new Error('Marks already saved for ' + row.rollNo + '; admin approval is required to edit.'), { statusCode: 409 });
            await client.query("UPDATE public.marks SET marks_obtained = $1, total_marks = $2, comments = $3, subject_name = $4, updated_at = CURRENT_TIMESTAMP WHERE UPPER(TRIM(roll_no)) = $5 AND UPPER(TRIM(test_code)) = $6", [row.value, maxMarks, row.value === 'A' ? 'Absent' : null, testResult.rows[0].subject_name, row.rollNo, testCode]);
          } else {
            await client.query("INSERT INTO public.marks (roll_no, test_code, marks_obtained, comments, total_marks, subject_name) VALUES ($1, $2, $3, $4, $5, $6)", [row.rollNo, testCode, row.value, row.value === 'A' ? 'Absent' : null, maxMarks, testResult.rows[0].subject_name]);
          }
          savedCount++;
        }
        await client.query('COMMIT');

        // Notify each student that their marks have been published/updated.
        await Promise.allSettled(records.map(row =>
          sendPushToStudent(
            row.rollNo,
            'Test Marks Published',
            `Your marks for test ${testCode} are now available.`,
            {
              module_name: 'test-batch-marks',
              roll_no: row.rollNo,
              test_code: testCode
            }
          )
        ));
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
 + params.length); }
      if (fromDate) {
        params.push(fromDate);
        conditions.push('COALESCE(t.test_date_to, t.test_date) >= 
    const facultyId = await authorizeMarkEntry(req, res);
    if (!facultyId) return;
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    const raw = Array.isArray(req.body?.records) ? req.body.records : [];
    const records = raw.map(row => ({ rollNo: String(row?.roll_no || '').trim().toUpperCase(), value: String(row?.marks ?? '').trim().toUpperCase() }));
    if (!records.length || records.some(row => !row.rollNo || !row.value) || new Set(records.map(row => row.rollNo)).size !== records.length) {
      return res.status(400).json({ error: 'Enter one valid marks value for each selected registered student.' });
    }
    try {
      const testResult = await pool.query("SELECT total_marks, CASE subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name FROM public.tests WHERE UPPER(TRIM(test_code)) = $1 AND subject_based_flow = TRUE LIMIT 1", [testCode]);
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

      // Faculty must follow saved attendance. Admins have direct override
      // authority for marks entry and correction, including when attendance
      // needs to be corrected separately.
      const isAdmin = ['IG001', 'IG002'].includes(facultyId);
      for (const row of records) {
        if (isAdmin) continue;
        const attendanceCheck = await pool.query(
          `SELECT a.status, TO_CHAR(r.test_date, 'YYYY-MM-DD') AS test_date
           FROM public.test_batch_subject_test_registrations r
           LEFT JOIN public.test_batch_subject_test_attendance a
             ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(r.roll_no))
            AND UPPER(TRIM(a.test_code)) = UPPER(TRIM(r.test_code))
            AND a.attendance_date = r.test_date
           WHERE UPPER(TRIM(r.roll_no)) = $1
             AND UPPER(TRIM(r.test_code)) = $2
           ORDER BY r.test_date DESC
           LIMIT 1`,
          [row.rollNo, testCode]
        );
        const attendanceStatus = String(attendanceCheck.rows[0]?.status || '').toLowerCase();
        if (attendanceStatus === 'absent' && row.value === 'A') {
          // Correctly allow absent students to be recorded as A in marks.
          continue;
        }
        if (attendanceStatus !== 'present') {
          const reason = attendanceStatus === 'absent'
            ? 'is marked Absent. Enter A for absent, or correct attendance to Present before entering numeric marks.'
            : 'has no saved attendance for this test. Save attendance before entering marks.';
          return res.status(409).json({ error: row.rollNo + ' ' + reason });
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let savedCount = 0;
        for (const row of records) {
          const existing = await client.query("SELECT roll_no FROM public.marks WHERE UPPER(TRIM(roll_no)) = $1 AND UPPER(TRIM(test_code)) = $2 LIMIT 1 FOR UPDATE", [row.rollNo, testCode]);
          if (existing.rows.length) {
            if (!['IG001', 'IG002'].includes(facultyId)) throw Object.assign(new Error('Marks already saved for ' + row.rollNo + '; admin approval is required to edit.'), { statusCode: 409 });
            await client.query("UPDATE public.marks SET marks_obtained = $1, total_marks = $2, comments = $3, subject_name = $4, updated_at = CURRENT_TIMESTAMP WHERE UPPER(TRIM(roll_no)) = $5 AND UPPER(TRIM(test_code)) = $6", [row.value, maxMarks, row.value === 'A' ? 'Absent' : null, testResult.rows[0].subject_name, row.rollNo, testCode]);
          } else {
            await client.query("INSERT INTO public.marks (roll_no, test_code, marks_obtained, comments, total_marks, subject_name) VALUES ($1, $2, $3, $4, $5, $6)", [row.rollNo, testCode, row.value, row.value === 'A' ? 'Absent' : null, maxMarks, testResult.rows[0].subject_name]);
          }
          savedCount++;
        }
        await client.query('COMMIT');

        // Notify each student that their marks have been published/updated.
        await Promise.allSettled(records.map(row =>
          sendPushToStudent(
            row.rollNo,
            'Test Marks Published',
            `Your marks for test ${testCode} are now available.`,
            {
              module_name: 'test-batch-marks',
              roll_no: row.rollNo,
              test_code: testCode
            }
          )
        ));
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
 + params.length + '::date');
      }
      if (toDate) {
        params.push(toDate);
        conditions.push('COALESCE(t.test_date_from, t.test_date) <= 
    const facultyId = await authorizeMarkEntry(req, res);
    if (!facultyId) return;
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    const raw = Array.isArray(req.body?.records) ? req.body.records : [];
    const records = raw.map(row => ({ rollNo: String(row?.roll_no || '').trim().toUpperCase(), value: String(row?.marks ?? '').trim().toUpperCase() }));
    if (!records.length || records.some(row => !row.rollNo || !row.value) || new Set(records.map(row => row.rollNo)).size !== records.length) {
      return res.status(400).json({ error: 'Enter one valid marks value for each selected registered student.' });
    }
    try {
      const testResult = await pool.query("SELECT total_marks, CASE subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name FROM public.tests WHERE UPPER(TRIM(test_code)) = $1 AND subject_based_flow = TRUE LIMIT 1", [testCode]);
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

      // Faculty must follow saved attendance. Admins have direct override
      // authority for marks entry and correction, including when attendance
      // needs to be corrected separately.
      const isAdmin = ['IG001', 'IG002'].includes(facultyId);
      for (const row of records) {
        if (isAdmin) continue;
        const attendanceCheck = await pool.query(
          `SELECT a.status, TO_CHAR(r.test_date, 'YYYY-MM-DD') AS test_date
           FROM public.test_batch_subject_test_registrations r
           LEFT JOIN public.test_batch_subject_test_attendance a
             ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(r.roll_no))
            AND UPPER(TRIM(a.test_code)) = UPPER(TRIM(r.test_code))
            AND a.attendance_date = r.test_date
           WHERE UPPER(TRIM(r.roll_no)) = $1
             AND UPPER(TRIM(r.test_code)) = $2
           ORDER BY r.test_date DESC
           LIMIT 1`,
          [row.rollNo, testCode]
        );
        const attendanceStatus = String(attendanceCheck.rows[0]?.status || '').toLowerCase();
        if (attendanceStatus === 'absent' && row.value === 'A') {
          // Correctly allow absent students to be recorded as A in marks.
          continue;
        }
        if (attendanceStatus !== 'present') {
          const reason = attendanceStatus === 'absent'
            ? 'is marked Absent. Enter A for absent, or correct attendance to Present before entering numeric marks.'
            : 'has no saved attendance for this test. Save attendance before entering marks.';
          return res.status(409).json({ error: row.rollNo + ' ' + reason });
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let savedCount = 0;
        for (const row of records) {
          const existing = await client.query("SELECT roll_no FROM public.marks WHERE UPPER(TRIM(roll_no)) = $1 AND UPPER(TRIM(test_code)) = $2 LIMIT 1 FOR UPDATE", [row.rollNo, testCode]);
          if (existing.rows.length) {
            if (!['IG001', 'IG002'].includes(facultyId)) throw Object.assign(new Error('Marks already saved for ' + row.rollNo + '; admin approval is required to edit.'), { statusCode: 409 });
            await client.query("UPDATE public.marks SET marks_obtained = $1, total_marks = $2, comments = $3, subject_name = $4, updated_at = CURRENT_TIMESTAMP WHERE UPPER(TRIM(roll_no)) = $5 AND UPPER(TRIM(test_code)) = $6", [row.value, maxMarks, row.value === 'A' ? 'Absent' : null, testResult.rows[0].subject_name, row.rollNo, testCode]);
          } else {
            await client.query("INSERT INTO public.marks (roll_no, test_code, marks_obtained, comments, total_marks, subject_name) VALUES ($1, $2, $3, $4, $5, $6)", [row.rollNo, testCode, row.value, row.value === 'A' ? 'Absent' : null, maxMarks, testResult.rows[0].subject_name]);
          }
          savedCount++;
        }
        await client.query('COMMIT');

        // Notify each student that their marks have been published/updated.
        await Promise.allSettled(records.map(row =>
          sendPushToStudent(
            row.rollNo,
            'Test Marks Published',
            `Your marks for test ${testCode} are now available.`,
            {
              module_name: 'test-batch-marks',
              roll_no: row.rollNo,
              test_code: testCode
            }
          )
        ));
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
 + params.length + '::date');
      }
      const [filterRows, tests] = await Promise.all([
        pool.query(`
          SELECT
            ARRAY(SELECT DISTINCT TRIM(class) FROM test_batch_students
              WHERE NULLIF(TRIM(class), '') IS NOT NULL ORDER BY 1) AS classes,
            ARRAY(SELECT DISTINCT TRIM(board) FROM test_batch_students
              WHERE NULLIF(TRIM(board), '') IS NOT NULL ORDER BY 1) AS boards
        `),
        pool.query(`
          SELECT t.test_code, t.subject_id,
            CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name,
            t.total_marks, TRIM(t.class) AS class, TRIM(t.board) AS board,
            TO_CHAR(t.test_date, 'YYYY-MM-DD') AS test_date,
            TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from,
            TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to,
            (SELECT COUNT(DISTINCT UPPER(TRIM(r.roll_no)))::INTEGER
             FROM ${REG_TABLE} r
             WHERE UPPER(TRIM(r.test_code)) = UPPER(TRIM(t.test_code))) AS registration_count
          FROM ${TABLE} t
          WHERE ${conditions.join(' AND ')}
          ORDER BY COALESCE(t.test_date_from, t.test_date), t.test_code
        `, params)
      ]);
      return res.json({
        classes: filterRows.rows[0]?.classes || [],
        boards: filterRows.rows[0]?.boards || [],
        tests: tests.rows
      });
    } catch (error) {
      console.error('GET Test Batch mark-entry export-options error:', error);
      return res.status(500).json({ error: 'Unable to load export filters and test codes.' });
    }
  });

  app.get('/test-batch/mark-entry/export/:testCode', async (req, res) => {
    if (!await authorizeMarkEntry(req, res)) return;
    const testCode = String(req.params.testCode || '').trim().toUpperCase();
    try {
      const testResult = await pool.query(`
        SELECT t.test_code, t.subject_id,
          CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name,
          t.total_marks, TRIM(t.class) AS class, TRIM(t.board) AS board,
          TO_CHAR(t.test_date, 'YYYY-MM-DD') AS test_date,
          TO_CHAR(t.test_date_from, 'YYYY-MM-DD') AS test_date_from,
          TO_CHAR(t.test_date_to, 'YYYY-MM-DD') AS test_date_to
        FROM ${TABLE} t
        WHERE UPPER(TRIM(t.test_code)) = $1
          AND t.subject_based_flow = TRUE AND t.subject_id IN (1,2)
        LIMIT 1
      `, [testCode]);
      if (!testResult.rows.length) return res.status(404).json({ error: 'Posted Test Batch test not found.' });
      const studentsResult = await pool.query(`
        SELECT s.roll_no, s.name, TRIM(s.class) AS class, TRIM(s.board) AS board,
          (r.roll_no IS NOT NULL) AS is_registered,
          TO_CHAR(r.test_date, 'YYYY-MM-DD') AS registered_date,
          a.status AS attendance_status,
          m.marks_obtained,
          m.total_marks AS recorded_total_marks,
          CASE
            WHEN r.roll_no IS NULL THEN 'Not Registered'
            WHEN UPPER(TRIM(COALESCE(m.marks_obtained, ''))) = 'A' THEN 'Absent'
            WHEN NULLIF(TRIM(COALESCE(m.marks_obtained, '')), '') IS NOT NULL THEN 'Present'
            WHEN LOWER(TRIM(COALESCE(a.status, ''))) = 'absent' THEN 'Absent'
            ELSE 'Lapsed'
          END AS export_status
        FROM test_batch_students s
        LEFT JOIN ${REG_TABLE} r
          ON UPPER(TRIM(r.roll_no)) = UPPER(TRIM(s.roll_no))
         AND UPPER(TRIM(r.test_code)) = $1
        LEFT JOIN public.test_batch_subject_test_attendance a
          ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(s.roll_no))
         AND UPPER(TRIM(a.test_code)) = $1
         AND a.attendance_date = r.test_date
        LEFT JOIN public.marks m
          ON UPPER(TRIM(m.roll_no)) = UPPER(TRIM(s.roll_no))
         AND UPPER(TRIM(m.test_code)) = $1
        WHERE UPPER(TRIM(COALESCE(s.class, ''))) = UPPER(TRIM($2))
          AND UPPER(TRIM(COALESCE(s.board, ''))) = UPPER(TRIM($3))
        ORDER BY UPPER(TRIM(s.roll_no))
      `, [testCode, testResult.rows[0].class, testResult.rows[0].board]);
      return res.json({ test: testResult.rows[0], students: studentsResult.rows });
    } catch (error) {
      console.error('GET Test Batch marks JPG export data error:', error);
      return res.status(500).json({ error: 'Unable to load the full student report for this test.' });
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
      const testResult = await pool.query("SELECT total_marks, CASE subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics' END AS subject_name FROM public.tests WHERE UPPER(TRIM(test_code)) = $1 AND subject_based_flow = TRUE LIMIT 1", [testCode]);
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

      // Faculty must follow saved attendance. Admins have direct override
      // authority for marks entry and correction, including when attendance
      // needs to be corrected separately.
      const isAdmin = ['IG001', 'IG002'].includes(facultyId);
      for (const row of records) {
        if (isAdmin) continue;
        const attendanceCheck = await pool.query(
          `SELECT a.status, TO_CHAR(r.test_date, 'YYYY-MM-DD') AS test_date
           FROM public.test_batch_subject_test_registrations r
           LEFT JOIN public.test_batch_subject_test_attendance a
             ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(r.roll_no))
            AND UPPER(TRIM(a.test_code)) = UPPER(TRIM(r.test_code))
            AND a.attendance_date = r.test_date
           WHERE UPPER(TRIM(r.roll_no)) = $1
             AND UPPER(TRIM(r.test_code)) = $2
           ORDER BY r.test_date DESC
           LIMIT 1`,
          [row.rollNo, testCode]
        );
        const attendanceStatus = String(attendanceCheck.rows[0]?.status || '').toLowerCase();
        if (attendanceStatus === 'absent' && row.value === 'A') {
          // Correctly allow absent students to be recorded as A in marks.
          continue;
        }
        if (attendanceStatus !== 'present') {
          const reason = attendanceStatus === 'absent'
            ? 'is marked Absent. Enter A for absent, or correct attendance to Present before entering numeric marks.'
            : 'has no saved attendance for this test. Save attendance before entering marks.';
          return res.status(409).json({ error: row.rollNo + ' ' + reason });
        }
      }

      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let savedCount = 0;
        for (const row of records) {
          const existing = await client.query("SELECT roll_no FROM public.marks WHERE UPPER(TRIM(roll_no)) = $1 AND UPPER(TRIM(test_code)) = $2 LIMIT 1 FOR UPDATE", [row.rollNo, testCode]);
          if (existing.rows.length) {
            if (!['IG001', 'IG002'].includes(facultyId)) throw Object.assign(new Error('Marks already saved for ' + row.rollNo + '; admin approval is required to edit.'), { statusCode: 409 });
            await client.query("UPDATE public.marks SET marks_obtained = $1, total_marks = $2, comments = $3, subject_name = $4, updated_at = CURRENT_TIMESTAMP WHERE UPPER(TRIM(roll_no)) = $5 AND UPPER(TRIM(test_code)) = $6", [row.value, maxMarks, row.value === 'A' ? 'Absent' : null, testResult.rows[0].subject_name, row.rollNo, testCode]);
          } else {
            await client.query("INSERT INTO public.marks (roll_no, test_code, marks_obtained, comments, total_marks, subject_name) VALUES ($1, $2, $3, $4, $5, $6)", [row.rollNo, testCode, row.value, row.value === 'A' ? 'Absent' : null, maxMarks, testResult.rows[0].subject_name]);
          }
          savedCount++;
        }
        await client.query('COMMIT');

        // Notify each student that their marks have been published/updated.
        await Promise.allSettled(records.map(row =>
          sendPushToStudent(
            row.rollNo,
            'Test Marks Published',
            `Your marks for test ${testCode} are now available.`,
            {
              module_name: 'test-batch-marks',
              roll_no: row.rollNo,
              test_code: testCode
            }
          )
        ));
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
