const express = require('express');

const TABLE = 'public.test_batch_subject_tests';

async function ensureTestBatchSubjectTestsTable(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      id BIGSERIAL PRIMARY KEY,
      test_code VARCHAR(100) NOT NULL UNIQUE,
      subject_name VARCHAR(40) NOT NULL CHECK (subject_name IN ('Mathematics', 'Physics')),
      total_marks NUMERIC(8,2) NOT NULL CHECK (total_marks > 0),
      class_name VARCHAR(40) NOT NULL,
      board VARCHAR(100) NOT NULL,
      portion TEXT NOT NULL,
      duration_hours NUMERIC(5,2) NOT NULL CHECK (duration_hours > 0),
      test_date_from DATE,
      test_date_to DATE,
      created_by VARCHAR(100),
      status VARCHAR(30) NOT NULL DEFAULT 'Scheduled',
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (
        (subject_name = 'Mathematics' AND test_date_from IS NOT NULL AND test_date_to IS NOT NULL AND test_date_to >= test_date_from)
        OR
        (subject_name = 'Physics' AND test_date_from IS NULL AND test_date_to IS NULL)
      )
    )
  `);
  await pool.query(`
    CREATE INDEX IF NOT EXISTS idx_test_batch_subject_tests_class_board
    ON ${TABLE} (class_name, board)
  `);
}

function registerTestBatchSubjectTestRoutes(app, pool) {
  app.get('/test-batch/subject-tests', async (req, res) => {
    try {
      const result = await pool.query(`
        SELECT id, test_code, subject_name, total_marks,
               class_name AS class, board, portion,
               duration_hours, test_date_from, test_date_to,
               status, created_at, updated_at,
               0::INTEGER AS registration_count
        FROM ${TABLE}
        ORDER BY created_at DESC, test_code ASC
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
    const subject = String(body.subject || body.subject_name || '').trim();
    const className = String(body.class || body.class_name || '').trim();
    const board = String(body.board || '').trim();
    const portion = String(body.portions ?? body.portion ?? '').trim();
    const marks = Number(body.total_marks);
    const hours = Number(body.duration_hours);
    const from = body.test_date_from ? String(body.test_date_from).trim() : null;
    const to = body.test_date_to ? String(body.test_date_to).trim() : null;
    const createdBy = String(body.adminId || body.created_by || '').trim() || null;

    if (!testCode || !['Mathematics', 'Physics'].includes(subject) ||
        !className || !board || !portion ||
        !Number.isFinite(marks) || marks <= 0 ||
        !Number.isFinite(hours) || hours <= 0) {
      return res.status(400).json({
        error: 'Test code, subject, total marks, class, board, portions and duration are required.'
      });
    }
    if (subject === 'Mathematics') {
      if (!from || !to || !/^\\d{4}-\\d{2}-\\d{2}$/.test(from) ||
          !/^\\d{4}-\\d{2}-\\d{2}$/.test(to) || to < from) {
        return res.status(400).json({ error: 'Mathematics requires a valid date range (from and to).' });
      }
    } else if (from || to) {
      return res.status(400).json({ error: 'Physics does not use a test date range.' });
    }

    try {
      const result = await pool.query(`
        INSERT INTO ${TABLE}
          (test_code, subject_name, total_marks, class_name, board, portion,
           duration_hours, test_date_from, test_date_to, created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
        RETURNING id, test_code, subject_name, total_marks,
                  class_name AS class, board, portion, duration_hours,
                  test_date_from, test_date_to, status, created_at, updated_at,
                  0::INTEGER AS registration_count
      `, [testCode, subject, marks, className, board, portion, hours, from, to, createdBy]);
      res.status(201).json({ message: 'Test posted successfully.', test: result.rows[0] });
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Test code already exists.' });
      console.error('POST /test-batch/subject-tests error:', error);
      res.status(500).json({ error: 'Unable to post test.' });
    }
  });

  app.put('/test-batch/subject-tests/:testCode', async (req, res) => {
    const oldCode = String(req.params.testCode || '').trim().toUpperCase();
    const body = req.body || {};
    const testCode = String(body.test_code || oldCode).trim().toUpperCase();
    const subject = String(body.subject || body.subject_name || '').trim();
    const className = String(body.class || body.class_name || '').trim();
    const board = String(body.board || '').trim();
    const portion = String(body.portions ?? body.portion ?? '').trim();
    const marks = Number(body.total_marks);
    const hours = Number(body.duration_hours);
    const from = body.test_date_from ? String(body.test_date_from).trim() : null;
    const to = body.test_date_to ? String(body.test_date_to).trim() : null;

    if (!testCode || !['Mathematics', 'Physics'].includes(subject) ||
        !className || !board || !portion ||
        !Number.isFinite(marks) || marks <= 0 ||
        !Number.isFinite(hours) || hours <= 0) {
      return res.status(400).json({ error: 'Required test details are missing or invalid.' });
    }
    if (subject === 'Mathematics') {
      if (!from || !to || !/^\\d{4}-\\d{2}-\\d{2}$/.test(from) ||
          !/^\\d{4}-\\d{2}-\\d{2}$/.test(to) || to < from) {
        return res.status(400).json({ error: 'Mathematics requires a valid date range (from and to).' });
      }
    } else if (from || to) {
      return res.status(400).json({ error: 'Physics does not use a test date range.' });
    }

    try {
      const result = await pool.query(`
        UPDATE ${TABLE}
        SET test_code=$1, subject_name=$2, total_marks=$3, class_name=$4,
            board=$5, portion=$6, duration_hours=$7,
            test_date_from=$8, test_date_to=$9, updated_at=CURRENT_TIMESTAMP
        WHERE UPPER(TRIM(test_code))=UPPER(TRIM($10))
        RETURNING id, test_code, subject_name, total_marks,
                  class_name AS class, board, portion, duration_hours,
                  test_date_from, test_date_to, status, created_at, updated_at,
                  0::INTEGER AS registration_count
      `, [testCode, subject, marks, className, board, portion, hours, from, to, oldCode]);
      if (!result.rows.length) return res.status(404).json({ error: 'Posted test not found.' });
      res.json({ message: 'Test updated successfully.', test: result.rows[0] });
    } catch (error) {
      if (error.code === '23505') return res.status(409).json({ error: 'Test code already exists.' });
      console.error('PUT /test-batch/subject-tests error:', error);
      res.status(500).json({ error: 'Unable to update test.' });
    }
  });

  app.delete('/test-batch/subject-tests/:testCode', async (req, res) => {
    try {
      const result = await pool.query(
        `DELETE FROM ${TABLE} WHERE UPPER(TRIM(test_code))=UPPER(TRIM($1)) RETURNING test_code`,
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
