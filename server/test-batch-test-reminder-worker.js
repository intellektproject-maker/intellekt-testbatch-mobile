'use strict';

const DEFAULT_INTERVAL_MS = 15000;
const TIME_ZONE = process.env.TEST_BATCH_NOTIFICATION_TIMEZONE || 'Asia/Kolkata';

function getLocalParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  return Object.fromEntries(parts.filter(p => p.type !== 'literal').map(p => [p.type, p.value]));
}

function addDays(dateText, days) {
  const date = new Date(dateText + 'T00:00:00.000Z');
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function createTestBatchReminderWorker({
  pool,
  sendPushToStudent,
  createFacultyNotification,
  intervalMs = Number(process.env.TEST_BATCH_NOTIFICATION_INTERVAL_MS) || DEFAULT_INTERVAL_MS
}) {
  if (!pool || typeof pool.query !== 'function') throw new Error('Test Batch reminder worker requires a PostgreSQL pool');
  if (typeof sendPushToStudent !== 'function') throw new Error('Test Batch reminder worker requires student push delivery');
  if (typeof createFacultyNotification !== 'function') throw new Error('Test Batch reminder worker requires faculty push delivery');

  let timer = null;
  let running = false;
  let stopped = true;
  let lastProcessedMinute = '';

  async function ensureDispatchTable() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS public.test_batch_notification_dispatches (
        id BIGSERIAL PRIMARY KEY,
        notification_date DATE NOT NULL,
        reminder_type VARCHAR(40) NOT NULL,
        recipient_id VARCHAR(100) NOT NULL,
        test_code VARCHAR(64) NOT NULL,
        status VARCHAR(20) NOT NULL DEFAULT 'processing',
        attempts INTEGER NOT NULL DEFAULT 1,
        last_error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (notification_date, reminder_type, recipient_id, test_code)
      )
    `);
  }

  async function claimDispatch(date, type, recipient, testCode) {
    const result = await pool.query(`
      INSERT INTO public.test_batch_notification_dispatches
        (notification_date, reminder_type, recipient_id, test_code, status, attempts)
      VALUES ($1::date, $2, $3, $4, 'processing', 1)
      ON CONFLICT (notification_date, reminder_type, recipient_id, test_code)
      DO UPDATE SET status='processing', attempts=test_batch_notification_dispatches.attempts + 1,
                    last_error=NULL, updated_at=CURRENT_TIMESTAMP
      WHERE test_batch_notification_dispatches.status='failed'
        AND test_batch_notification_dispatches.attempts < 3
      RETURNING id
    `, [date, type, recipient, testCode]);
    return result.rows.length > 0;
  }

  async function finishDispatch(date, type, recipient, testCode, error = null) {
    await pool.query(`
      UPDATE public.test_batch_notification_dispatches
      SET status=$5, last_error=$6, updated_at=CURRENT_TIMESTAMP
      WHERE notification_date=$1::date AND reminder_type=$2
        AND recipient_id=$3 AND test_code=$4
    `, [date, type, recipient, testCode, error ? 'failed' : 'sent',
        error ? String(error.message || error).slice(0, 1500) : null]);
  }

  async function sendStudentReminder(notificationDate, tomorrow) {
    const result = await pool.query(`
      SELECT DISTINCT UPPER(TRIM(r.roll_no)) AS roll_no,
             UPPER(TRIM(t.test_code)) AS test_code,
             CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics'
                  ELSE 'your' END AS subject_name
      FROM public.test_batch_subject_test_registrations r
      JOIN public.tests t ON UPPER(TRIM(t.test_code)) = UPPER(TRIM(r.test_code))
      WHERE r.test_date = $1::date
        AND t.subject_based_flow = TRUE
        AND UPPER(TRIM(r.roll_no)) ~ '^IA[0-9]+$'
      ORDER BY UPPER(TRIM(r.roll_no)), UPPER(TRIM(t.test_code))
    `, [tomorrow]);

    let delivered = 0;
    for (const row of result.rows) {
      const rollNo = String(row.roll_no || '').trim().toUpperCase();
      const testCode = String(row.test_code || '').trim().toUpperCase();
      if (!rollNo || !testCode || !(await claimDispatch(notificationDate, 'student_tomorrow', rollNo, testCode))) continue;
      try {
        await sendPushToStudent(
          rollNo,
          'Test Reminder for Tomorrow',
          'Reminder: your ' + row.subject_name + ' test (' + testCode + ') is scheduled for tomorrow.',
          { module_name: 'test-batch-test-reminder', notification_type: 'student_1_day', reminder_type: 'student_1_day', roll_no: rollNo, test_code: testCode, test_date: tomorrow }
        );
        await finishDispatch(notificationDate, 'student_tomorrow', rollNo, testCode);
        delivered++;
      } catch (error) {
        await finishDispatch(notificationDate, 'student_tomorrow', rollNo, testCode, error);
        console.error('[Test Batch Reminder] Student reminder failed for ' + rollNo + '/' + testCode, error);
      }
    }
    console.log('[Test Batch Reminder] Tomorrow reminders processed: ' + result.rows.length + ' registrations; ' + delivered + ' sent');
  }

  async function sendStudentTestDayReminder(notificationDate, today) {
    const result = await pool.query(`
      SELECT DISTINCT UPPER(TRIM(r.roll_no)) AS roll_no,
             UPPER(TRIM(t.test_code)) AS test_code,
             CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics'
                  ELSE 'your' END AS subject_name
      FROM public.test_batch_subject_test_registrations r
      JOIN public.tests t ON UPPER(TRIM(t.test_code)) = UPPER(TRIM(r.test_code))
      WHERE r.test_date = $1::date
        AND t.subject_based_flow = TRUE
        AND UPPER(TRIM(r.roll_no)) ~ '^IA[0-9]+
    const tests = await pool.query(`
      SELECT DISTINCT UPPER(TRIM(r.test_code)) AS test_code,
             CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics'
                  ELSE 'Subject test' END AS subject_name,
             t.class, t.board, COUNT(DISTINCT UPPER(TRIM(r.roll_no)))::INTEGER AS student_count
      FROM public.test_batch_subject_test_registrations r
      JOIN public.tests t ON UPPER(TRIM(t.test_code)) = UPPER(TRIM(r.test_code))
      WHERE r.test_date = $1::date AND t.subject_based_flow = TRUE
      GROUP BY UPPER(TRIM(r.test_code)), t.subject_id, t.class, t.board
      ORDER BY UPPER(TRIM(r.test_code))
    `, [today]);

    const facultyResult = await pool.query(`
      SELECT DISTINCT UPPER(TRIM(faculty_id)) AS faculty_id
      FROM public.faculty
      WHERE faculty_id IS NOT NULL AND TRIM(faculty_id) <> ''
    `);
    const recipients = [...new Set([
      'IG001', 'IG002',
      ...facultyResult.rows.map(row => String(row.faculty_id || '').trim().toUpperCase()).filter(Boolean)
    ])];

    let delivered = 0;
    for (const test of tests.rows) {
      const testCode = String(test.test_code || '').trim().toUpperCase();
      const message = test.subject_name + ' test ' + testCode + ' is scheduled today for Class ' +
        test.class + ' (' + test.board + '). Registered students: ' + Number(test.student_count || 0) + '.';
      for (const facultyId of recipients) {
        if (!(await claimDispatch(notificationDate, 'faculty_test_today', facultyId, testCode))) continue;
        try {
          await createFacultyNotification(pool, {
            facultyId,
            moduleName: 'test-batch-test-reminder',
            title: 'Test Scheduled Today',
            message,
            data: { module_name: 'test-batch-test-reminder', notification_type: 'faculty_test_today', test_code: testCode, test_date: today, class: test.class, board: test.board }
          });
          await finishDispatch(notificationDate, 'faculty_test_today', facultyId, testCode);
          delivered++;
        } catch (error) {
          await finishDispatch(notificationDate, 'faculty_test_today', facultyId, testCode, error);
          console.error('[Test Batch Reminder] Faculty reminder failed for ' + facultyId + '/' + testCode, error);
        }
      }
    }
    console.log('[Test Batch Reminder] Test-day faculty reminders processed: ' + tests.rows.length + ' tests; ' + delivered + ' recipient notifications sent');
  }

  async function tick(now = new Date()) {
    if (running || stopped) return;
    const local = getLocalParts(now);
    if (local.hour !== '09' || Number(local.minute) > 4) return;
    const minuteKey = local.year + '-' + local.month + '-' + local.day + 'T' + local.hour + ':' + local.minute;
    if (lastProcessedMinute === minuteKey) return;
    running = true;
    lastProcessedMinute = minuteKey;
    const today = local.year + '-' + local.month + '-' + local.day;
    try {
      await ensureDispatchTable();
      await sendStudentReminder(today, addDays(today, 1));
      await sendStudentTestDayReminder(today, today);
      await sendFacultyTestDayReminder(today, today);
    } catch (error) {
      console.error('[Test Batch Reminder] Scheduled notification cycle failed:', error);
      // Permit a retry during this minute if initialization/querying failed.
      lastProcessedMinute = '';
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    stopped = false;
    console.log('[Test Batch Reminder] Worker started; daily delivery window 09:00-09:04 ' + TIME_ZONE);
    void tick();
    timer = setInterval(() => void tick(), intervalMs);
    if (timer.unref) timer.unref();
  }

  function stop() {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { start, stop, tick };
}

module.exports = { createTestBatchReminderWorker };

      ORDER BY UPPER(TRIM(r.roll_no)), UPPER(TRIM(t.test_code))
    `, [today]);

    let delivered = 0;
    for (const row of result.rows) {
      const rollNo = String(row.roll_no || '').trim().toUpperCase();
      const testCode = String(row.test_code || '').trim().toUpperCase();
      if (!rollNo || !testCode || !(await claimDispatch(notificationDate, 'student_test_today', rollNo, testCode))) continue;
      try {
        await sendPushToStudent(
          rollNo,
          'Your Test Is Today',
          'Your ' + row.subject_name + ' test (' + testCode + ') is scheduled for today. Please be ready for your test.',
          { module_name: 'test-batch-test-reminder', notification_type: 'student_test_today', reminder_type: 'student_test_today', roll_no: rollNo, test_code: testCode, test_date: today }
        );
        await finishDispatch(notificationDate, 'student_test_today', rollNo, testCode);
        delivered++;
      } catch (error) {
        await finishDispatch(notificationDate, 'student_test_today', rollNo, testCode, error);
        console.error('[Test Batch Reminder] Student test-day reminder failed for ' + rollNo + '/' + testCode, error);
      }
    }
    console.log('[Test Batch Reminder] Student test-day reminders processed: ' + result.rows.length + ' registrations; ' + delivered + ' sent');
  }

  async function sendFacultyTestDayReminder(notificationDate, today) {
    const tests = await pool.query(`
      SELECT DISTINCT UPPER(TRIM(r.test_code)) AS test_code,
             CASE t.subject_id WHEN 1 THEN 'Mathematics' WHEN 2 THEN 'Physics'
                  ELSE 'Subject test' END AS subject_name,
             t.class, t.board, COUNT(DISTINCT UPPER(TRIM(r.roll_no)))::INTEGER AS student_count
      FROM public.test_batch_subject_test_registrations r
      JOIN public.tests t ON UPPER(TRIM(t.test_code)) = UPPER(TRIM(r.test_code))
      WHERE r.test_date = $1::date AND t.subject_based_flow = TRUE
      GROUP BY UPPER(TRIM(r.test_code)), t.subject_id, t.class, t.board
      ORDER BY UPPER(TRIM(r.test_code))
    `, [today]);

    const facultyResult = await pool.query(`
      SELECT DISTINCT UPPER(TRIM(faculty_id)) AS faculty_id
      FROM public.faculty
      WHERE faculty_id IS NOT NULL AND TRIM(faculty_id) <> ''
    `);
    const recipients = [...new Set([
      'IG001', 'IG002',
      ...facultyResult.rows.map(row => String(row.faculty_id || '').trim().toUpperCase()).filter(Boolean)
    ])];

    let delivered = 0;
    for (const test of tests.rows) {
      const testCode = String(test.test_code || '').trim().toUpperCase();
      const message = test.subject_name + ' test ' + testCode + ' is scheduled today for Class ' +
        test.class + ' (' + test.board + '). Registered students: ' + Number(test.student_count || 0) + '.';
      for (const facultyId of recipients) {
        if (!(await claimDispatch(notificationDate, 'faculty_test_today', facultyId, testCode))) continue;
        try {
          await createFacultyNotification(pool, {
            facultyId,
            moduleName: 'test-batch-test-reminder',
            title: 'Test Scheduled Today',
            message,
            data: { module_name: 'test-batch-test-reminder', notification_type: 'faculty_test_today', test_code: testCode, test_date: today, class: test.class, board: test.board }
          });
          await finishDispatch(notificationDate, 'faculty_test_today', facultyId, testCode);
          delivered++;
        } catch (error) {
          await finishDispatch(notificationDate, 'faculty_test_today', facultyId, testCode, error);
          console.error('[Test Batch Reminder] Faculty reminder failed for ' + facultyId + '/' + testCode, error);
        }
      }
    }
    console.log('[Test Batch Reminder] Test-day faculty reminders processed: ' + tests.rows.length + ' tests; ' + delivered + ' recipient notifications sent');
  }

  async function tick(now = new Date()) {
    if (running || stopped) return;
    const local = getLocalParts(now);
    if (local.hour !== '09' || Number(local.minute) > 4) return;
    const minuteKey = local.year + '-' + local.month + '-' + local.day + 'T' + local.hour + ':' + local.minute;
    if (lastProcessedMinute === minuteKey) return;
    running = true;
    lastProcessedMinute = minuteKey;
    const today = local.year + '-' + local.month + '-' + local.day;
    try {
      await ensureDispatchTable();
      await sendStudentReminder(today, addDays(today, 1));
      await sendFacultyTestDayReminder(today, today);
    } catch (error) {
      console.error('[Test Batch Reminder] Scheduled notification cycle failed:', error);
      // Permit a retry during this minute if initialization/querying failed.
      lastProcessedMinute = '';
    } finally {
      running = false;
    }
  }

  function start() {
    if (timer) return;
    stopped = false;
    console.log('[Test Batch Reminder] Worker started; daily delivery window 09:00-09:04 ' + TIME_ZONE);
    void tick();
    timer = setInterval(() => void tick(), intervalMs);
    if (timer.unref) timer.unref();
  }

  function stop() {
    stopped = true;
    if (timer) clearInterval(timer);
    timer = null;
  }

  return { start, stop, tick };
}

module.exports = { createTestBatchReminderWorker };
