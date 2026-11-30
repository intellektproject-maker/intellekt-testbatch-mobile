const express = require('express');
require('./faculty-device-token-routes');
const cors = require('cors');
const pool = require('./db');
const registerRecordEditRoutes = require('./record_edit_requests');
const crypto = require("node:crypto");
const admin = require('firebase-admin');
const { createNotificationWorker } = require('./app-notification-worker');
const { createFacultyNotification } = require('./faculty-notification-service');
const app = express();

let firebaseMessaging = null;

if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
  try {
    const serviceAccount = JSON.parse(
      process.env.FIREBASE_SERVICE_ACCOUNT_JSON
    );

    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount)
    });

    firebaseMessaging = admin.messaging();

    console.log('Firebase Cloud Messaging initialized');
  } catch (error) {
    console.error(
      'Firebase initialization failed:',
      error.message
    );
  }
} else {
  console.warn(
    'Push notifications disabled: FIREBASE_SERVICE_ACCOUNT_JSON is not configured'
  );
}

app.use(cors());
app.use(express.json());

/* =========================================================
	HELPERS
========================================================= */
function formatTimeFromMinutes(totalMinutes) {
	const hours24 = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	const suffix = hours24 >= 12 ? 'PM' : 'AM';
	const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;

	return `${hours12}:${String(minutes).padStart(2, '0')} ${suffix}`;
}

function timeStringToMinutes(timeString) {
	const [ hours, minutes ] = String(timeString).split(':').map(Number);
	return hours * 60 + minutes;
}

function getFixedSlots(durationMinutes) {
	const duration = Number(durationMinutes);

	if (duration === 90) {
		return [
			{ start: '07:00', end: '08:30' },
			{ start: '08:30', end: '10:00' },
			{ start: '10:00', end: '11:30' },
			{ start: '11:30', end: '13:00' }
		];
	}

	if (duration === 180) {
		return [ { start: '07:00', end: '10:00' }, { start: '10:00', end: '13:00' } ];
	}

	return [];
}

function isSunday(dateStr) {
	return new Date(dateStr).getDay() === 0;
}

function getNextMonday(dateValue) {
	const date = new Date(dateValue);
	date.setHours(0, 0, 0, 0);

	const day = date.getDay();
	let daysToAdd;

	if (day === 1) daysToAdd = 7;
	else if (day === 0) daysToAdd = 1;
	else daysToAdd = 8 - day;

	date.setDate(date.getDate() + daysToAdd);
	return date;
}

async function cleanupCompletedTasks() {
	const result = await pool.query(`
		SELECT id, completed_at
		FROM faculty_tasks
		WHERE is_completed = TRUE
		AND completed_at IS NOT NULL
	`);

	const today = new Date();
	today.setHours(0, 0, 0, 0);

	for (const row of result.rows) {
		const deleteOn = getNextMonday(row.completed_at);

		if (today >= deleteOn) {
			await pool.query(`DELETE FROM faculty_tasks WHERE id = $1`, [ row.id ]);
		}
	}
}

/* =========================================================
	REQUEST LOGGER
	========================================================= */
app.use((req, res, next) => {
	console.log('API CALL:', req.method, req.url);
	next();
});

/* =========================================================
	TEST ROUTE
	========================================================= */
app.get('/', (req, res) => {
	res.send('API is working');
});

app.get('/health', async (req, res) => {
	try {
		await pool.query('SELECT 1');
		res.json({ status: 'ok', database: 'connected' });
	} catch (err) {
		res.status(503).json({ status: 'degraded', database: 'unavailable' });
	}
});

app.get('/_debug/student-answer-sheet-data/:rollNo', (req, res) => {
	res.json({
		ok: true,
		route: '/student-answer-sheet-data/:rollNo',
		params: req.params
	});
});

/* =========================================================
	LOGIN / AUTH
	========================================================= */
app.post('/login', async (req, res) => {
	const { id, password } = req.body || {};

	if (!id || !password) {
		return res.status(400).json({ error: 'id and password are required' });
	}

	const idUpper = String(id).toUpperCase().trim();
	const prefix = idUpper.substring(0, 2);

	try {
		if (prefix === 'IG' || prefix === 'IP') {
			const result = await pool.query(
				`SELECT faculty_id, password, must_reset_password FROM faculty WHERE faculty_id = $1`,
				[ idUpper ]
			);

			if (result.rows.length === 0) {
				return res.status(401).json({ error: 'Invalid credentials' });
			}

			const user = result.rows[0];

			if (String(user.password) !== String(password)) {
				return res.status(401).json({ error: 'Invalid credentials' });
			}

			return res.json({
				success: true,
				role: prefix === 'IG' ? 'faculty' : 'admin',
				id: idUpper,
				mustResetPassword: user.must_reset_password === true
			});
		}

		if (idUpper.startsWith('IAT')) {
			const result = await pool.query(
				`SELECT roll_no, name, password, must_reset_password FROM test_batch_students WHERE roll_no = $1`,
				[ idUpper ]
			);

			if (result.rows.length === 0) {
				return res.status(401).json({ error: 'Invalid credentials' });
			}

			const user = result.rows[0];

			if (String(user.password) !== String(password)) {
				return res.status(401).json({ error: 'Invalid credentials' });
			}

			return res.json({
				success: true,
				role: 'student',
				studentType: 'test_batch',
				id: idUpper,
				name: user.name || '',
				mustResetPassword: user.must_reset_password === true
			});
		}

		if (prefix === 'IA') {
			const result = await pool.query(
				`SELECT roll_no, password_hash, must_reset_password FROM public.students WHERE roll_no = $1`,
				[ idUpper ]
			);

			if (result.rows.length === 0) {
				return res.status(401).json({ error: 'Invalid credentials' });
			}

			const user = result.rows[0];

			if (String(user.password_hash) !== String(password)) {
				return res.status(401).json({ error: 'Invalid credentials' });
			}

			return res.json({
				success: true,
				role: 'student',
				studentType: 'test_batch',
				id: idUpper,
				mustResetPassword: user.must_reset_password === true
			});
		}

		return res.status(400).json({ error: 'Invalid id format' });
	} catch (err) {
		console.error('POST /login error:', err);
		res.status(500).json({ error: 'Server error' });
	}
});

/* Student-only authentication endpoint for the mobile app. */
app.post('/mobile/login', async (req, res) => {
	const { id, password } = req.body || {};
	const rollNo = String(id || '').toUpperCase().trim();

	if (!rollNo || !password) return res.status(400).json({ error: 'Student ID and password are required' });
	if (!rollNo.startsWith('IA')) return res.status(403).json({ error: 'Only student accounts can use the mobile app' });

	try {
		const result = await pool.query(
			`SELECT roll_no, password_hash, must_reset_password FROM public.students WHERE roll_no = $1`,
			[ rollNo ]
		);
		if (result.rows.length === 0 || String(result.rows[0].password_hash) !== String(password)) {
			return res.status(401).json({ error: 'Invalid student ID or password' });
		}
		return res.json({ success: true, role: 'student', id: rollNo, mustResetPassword: result.rows[0].must_reset_password === true });
	} catch (err) {
		console.error('POST /mobile/login error:', err);
		return res.status(500).json({ error: 'Server error' });
	}
});
app.post('/mobile/device-token', async (req, res) => {
	const { roll_no, token, platform = 'android' } = req.body || {};

	if (!roll_no || !token) {
		return res.status(400).json({
			error: 'roll_no and token are required'
		});
	}

	try {
		await pool.query(
			`INSERT INTO student_device_tokens (
				student_id,
				device_token,
				platform
			)
			VALUES ($1, $2, $3)
			ON CONFLICT (device_token) DO UPDATE SET
				student_id = EXCLUDED.student_id,
				platform = EXCLUDED.platform,
				updated_at = CURRENT_TIMESTAMP`,
			[
				String(roll_no).toUpperCase().trim(),
				token,
				platform
			]
		);

		return res.json({ success: true });
	} catch (error) {
		console.error('POST /mobile/device-token error:', error);

		return res.status(500).json({
			error: 'Failed to register notification device'
		});
	}
});

app.delete('/mobile/device-token', async (req, res) => {
	const { roll_no, token } = req.body || {};

	if (!roll_no || !token) {
		return res.status(400).json({
			error: 'roll_no and token are required'
		});
	}

	try {
		await pool.query(
			`DELETE FROM student_device_tokens
			 WHERE UPPER(TRIM(student_id)) = UPPER(TRIM($1))
			   AND device_token = $2`,
			[String(roll_no).trim(), token]
		);

		return res.json({ success: true });
	} catch (error) {
		console.error('DELETE /mobile/device-token error:', error);
		return res.status(500).json({
			error: 'Failed to unregister notification device'
		});
	}
});


app.post('/mobile/push/send', async (req, res) => {
	const { roll_no, title, body, module_name = 'general' } = req.body || {};
	if (!roll_no || !title || !body) {
		return res.status(400).json({ error: 'roll_no, title and body are required' });
	}
	try {
		const result = await sendPushToStudent(roll_no, title, body, {
			module_name,
			roll_no
		});
		return res.json({ success: true, ...result });
	} catch (error) {
		console.error('POST /mobile/push/send error:', error);
		return res.status(500).json({ error: 'Failed to send push notification' });
	}
});

/* =========================================================
   RESET PASSWORD
========================================================= */
app.put('/reset-password', async (req, res) => {
	const { id, role, newPassword } = req.body;

	try {
		if (!id || !role || !newPassword) {
			return res.status(400).json({
				error: 'Missing required fields'
			});
		}

		if (role === 'student') {
			await pool.query(
				`
				UPDATE students
				SET
					password = $1,
					must_reset_password = false
				WHERE roll_no = $2
				`,
				[ newPassword, id ]
			);
		} else {
			await pool.query(
				`
				UPDATE faculty
				SET
					password = $1,
					must_reset_password = false
				WHERE faculty_id = $2
				`,
				[ newPassword, id ]
			);
		}

		res.json({
			success: true,
			message: 'Password updated successfully'
		});
	} catch (err) {
		console.error('RESET PASSWORD ERROR:', err);

		res.status(500).json({
			error: 'Failed to reset password'
		});
	}
});
app.put('/mobile/reset-password', async (req, res) => {
	const { id, newPassword } = req.body || {};
	const rollNo = String(id || '').toUpperCase().trim();

	if (!rollNo || !newPassword || String(newPassword).length < 6) {
		return res.status(400).json({ error: 'Valid student ID and a 6-character password are required' });
	}

	try {
		const isTestBatch = rollNo.startsWith('IAT');
		const table = isTestBatch ? 'test_batch_students' : 'students';

		const result = await pool.query(
			`UPDATE ${table} SET password = $1, must_reset_password = false WHERE roll_no = $2 RETURNING roll_no`,
			[ newPassword, rollNo ]
		);
		if (result.rowCount === 0) return res.status(404).json({ error: 'Student not found' });
		return res.json({ success: true, message: 'Password updated successfully' });
	} catch (err) {
		console.error('PUT /mobile/reset-password error:', err);
		res.status(500).json({ error: 'Failed to reset password' });
	}
});

/* =========================================================
	TEST BATCH STUDENT PROFILE / MARKS / ATTENDANCE
	Supports existing IA student records in public.students.
========================================================= */
app.get('/test-batch/student/:rollNo', async (req, res) => {
  const rollNo = String(req.params.rollNo || '').toUpperCase().trim();
  if (!/^IA[0-9]{3,}$/.test(rollNo)) {
    return res.status(400).json({ error: 'Invalid student roll number' });
  }

  try {
    // Existing IA students are stored in public.students; do not require
    // a separate test_batch_students row for their mobile dashboard.
    const studentResult = await pool.query(
      `SELECT roll_no, name, class, board
       FROM public.students
       WHERE UPPER(TRIM(roll_no)) = $1
       LIMIT 1`,
      [rollNo]
    );
    if (studentResult.rows.length === 0) {
      return res.status(404).json({ error: 'Student not found' });
    }

    const student = { ...studentResult.rows[0], subjects: '' };
    let marks = [];
    let attendance = [];
    let attendancePercentage = 0;

    // The profile must still load if optional academic tables are not
    // present in this newly isolated Test Batch database.
    try {
      const subjectsResult = await pool.query(
        `SELECT DISTINCT LOWER(TRIM(sub.subject_name)) AS subject_name
         FROM public.student_subjects ss
         JOIN public.subjects sub ON sub.subject_id = ss.subject_id
         WHERE UPPER(TRIM(ss.roll_no)) = $1`,
        [rollNo]
      );
      const names = [...new Set(subjectsResult.rows
        .map(row => String(row.subject_name || '').toLowerCase())
        .filter(name => name.includes('math') || name.includes('physics'))
        .map(name => name.includes('math') ? 'mathematics' : 'physics'))];
      student.subjects = names.length > 1 ? 'both' : (names[0] || '');
    } catch (error) {
      console.warn('Optional student subjects unavailable:', error.code || error.message);
    }

    try {
      const result = await pool.query(
        `SELECT m.test_code, m.marks_obtained, m.comments,
                COALESCE(m.total_marks, t.total_marks) AS total_marks,
                t.test_date, t.subject_id, t.chapter,
                COALESCE(sub.subject_name,
                  CASE WHEN t.subject_id = 1 THEN 'Maths'
                       WHEN t.subject_id = 2 THEN 'Physics'
                       ELSE 'Archived Test' END) AS subject_name
         FROM public.marks m
         LEFT JOIN public.tests t
           ON UPPER(TRIM(m.test_code)) = UPPER(TRIM(t.test_code))
         LEFT JOIN public.subjects sub ON sub.subject_id = t.subject_id
         WHERE UPPER(TRIM(m.roll_no)) = $1
         ORDER BY COALESCE(t.test_date, CURRENT_DATE) DESC, m.test_code ASC`,
        [rollNo]
      );
      marks = result.rows;
    } catch (error) {
      console.warn('Optional student marks unavailable:', error.code || error.message);
    }

    try {
      const result = await pool.query(
        `SELECT a.attendance_date, a.status,
                a.updated_by AS marked_by_name, r.test_code,
                COALESCE(sub.subject_name,
                  CASE WHEN a.subject_id = 1 THEN 'Maths'
                       WHEN a.subject_id = 2 THEN 'Physics'
                       ELSE 'Subject' END) AS subject_name
         FROM public.attendance a
         JOIN public.test_registrations r
           ON UPPER(TRIM(r.roll_no)) = UPPER(TRIM(a.roll_no))
          AND r.writing_date::date = a.attendance_date::date
          AND r.subject_id = a.subject_id
         LEFT JOIN public.subjects sub ON sub.subject_id = a.subject_id
         WHERE UPPER(TRIM(a.roll_no)) = $1
         ORDER BY a.attendance_date DESC`,
        [rollNo]
      );
      attendance = result.rows;
      const present = attendance.filter(row =>
        String(row.status).toLowerCase() === 'present').length;
      attendancePercentage = attendance.length ? present / attendance.length * 100 : 0;
    } catch (error) {
      console.warn('Optional student attendance unavailable:', error.code || error.message);
    }

    return res.json({ student, marks, attendance, attendancePercentage });
  } catch (err) {
    console.error('GET /test-batch/student/:rollNo error:', err);
    return res.status(500).json({ error: 'Failed to load student Test Batch data' });
  }
});

app.get('/test-batch/marks/:rollNo', async (req, res) => {
	const rollNo = String(req.params.rollNo || '').toUpperCase().trim();
	if (!/^IA[0-9]{3,}$/.test(rollNo)) return res.status(400).json({ error: 'Invalid student roll number' });
	try {
		const result = await pool.query(
			`SELECT m.test_code, m.marks_obtained, m.comments,
					COALESCE(m.total_marks, t.total_marks) AS total_marks,
					t.test_date, t.subject_id,
					COALESCE(sub.subject_name, CASE WHEN t.subject_id = 1 THEN 'Maths' WHEN t.subject_id = 2 THEN 'Physics' ELSE 'Archived Test' END) AS subject_name
			 FROM public.marks m
			 LEFT JOIN public.tests t ON UPPER(TRIM(m.test_code)) = UPPER(TRIM(t.test_code))
			 LEFT JOIN public.subjects sub ON sub.subject_id = t.subject_id
			 WHERE UPPER(TRIM(m.roll_no)) = $1
			 ORDER BY COALESCE(t.test_date, CURRENT_DATE) DESC, m.test_code ASC`,
			[rollNo]
		);
		res.json(result.rows);
	} catch (err) {
		console.error('GET /test-batch/marks/:rollNo error:', err);
		res.status(500).json({ error: 'Failed to load student Test Batch marks' });
	}
});

app.get('/test-batch/attendance/:rollNo', async (req, res) => {
	const rollNo = String(req.params.rollNo || '').toUpperCase().trim();
	if (!/^IA[0-9]{3,}$/.test(rollNo)) return res.status(400).json({ error: 'Invalid student roll number' });
	try {
		const result = await pool.query(
			`SELECT a.attendance_date, a.status, a.updated_by AS marked_by_name,
					r.test_code,
					COALESCE(sub.subject_name, CASE WHEN a.subject_id = 1 THEN 'Maths' WHEN a.subject_id = 2 THEN 'Physics' ELSE 'Subject' END) AS subject_name
			 FROM public.attendance a
			 JOIN public.test_registrations r
			   ON UPPER(TRIM(r.roll_no)) = UPPER(TRIM(a.roll_no))
			  AND r.writing_date::date = a.attendance_date::date
			 LEFT JOIN public.subjects sub ON sub.subject_id = a.subject_id
			 WHERE UPPER(TRIM(a.roll_no)) = $1
			 ORDER BY a.attendance_date DESC`,
			[rollNo]
		);
		const total = result.rows.length;
		const present = result.rows.filter((row) => String(row.status).toLowerCase() === 'present').length;
		res.json({ attendance: result.rows, attendancePercentage: total ? (present / total) * 100 : 0 });
	} catch (err) {
		console.error('GET /test-batch/attendance/:rollNo error:', err);
		res.status(500).json({ error: 'Failed to load student Test Batch attendance' });
	}
});


/* =========================================================
	TEST BATCH REGISTRATION (IA STUDENTS)
	Uses the existing tests and test_registrations tables.
========================================================= */
app.post('/test-batch/register-test-slot', async (req, res) => {
	const client = await pool.connect();
	try {
		const rollNo = String(req.body?.roll_no || '').toUpperCase().trim();
		const testCode = String(req.body?.test_code || '').toUpperCase().trim();
		const writingDate = String(req.body?.writing_date || '').trim();
		const slotStart = String(req.body?.slot_start || '').slice(0, 5);
		const slotEnd = String(req.body?.slot_end || '').slice(0, 5);

		if (!/^IA[0-9]{3,}$/.test(rollNo) || !testCode || !writingDate || !slotStart || !slotEnd) {
			return res.status(400).json({ error: 'Student ID, test code, writing date and slot are required' });
		}

		const date = new Date(writingDate + 'T00:00:00Z');
		if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== writingDate) {
			return res.status(400).json({ error: 'Invalid writing date' });
		}
		const today = new Date();
		today.setUTCHours(0, 0, 0, 0);
		const minimumDate = new Date(today);
		minimumDate.setUTCDate(minimumDate.getUTCDate() + 3);
		if (date < minimumDate) {
			return res.status(400).json({ error: 'Please choose a writing date at least 3 days from today' });
		}

		await client.query('BEGIN');
		const testResult = await client.query(
			`SELECT test_code, subject_id, test_date, total_marks, duration_minutes,
					class, board, registration_end_date, writing_allowed_till
			 FROM public.tests
			 WHERE UPPER(TRIM(test_code)) = $1
			 LIMIT 1`,
			[testCode]
		);
		if (!testResult.rows.length) {
			await client.query('ROLLBACK');
			return res.status(404).json({ error: 'Test not found' });
		}
		const test = testResult.rows[0];

		const studentResult = await client.query(
			`SELECT roll_no, name, class, board
			 FROM public.students
			 WHERE UPPER(TRIM(roll_no)) = $1
			 LIMIT 1`,
			[rollNo]
		);
		if (!studentResult.rows.length) {
			await client.query('ROLLBACK');
			return res.status(404).json({ error: 'Student not found' });
		}
		const student = studentResult.rows[0];

		if (String(student.class || '').trim() !== String(test.class || '').trim() ||
			String(student.board || '').trim().toUpperCase() !== String(test.board || '').trim().toUpperCase()) {
			await client.query('ROLLBACK');
			return res.status(403).json({ error: 'This test does not match the student class and board' });
		}

		const registrationEnd = test.registration_end_date ? new Date(test.registration_end_date) : null;
		if (registrationEnd) {
			registrationEnd.setUTCHours(0, 0, 0, 0);
			if (today > registrationEnd) {
				await client.query('ROLLBACK');
				return res.status(400).json({ error: 'Registration period has ended for this test' });
			}
		}
		const testDate = test.test_date ? new Date(test.test_date) : null;
		const allowedTill = test.writing_allowed_till ? new Date(test.writing_allowed_till) : testDate;
		if (!testDate || !allowedTill || Number.isNaN(testDate.getTime()) || Number.isNaN(allowedTill.getTime()) ||
			date < new Date(testDate.toISOString().slice(0, 10) + 'T00:00:00Z') ||
			date > new Date(allowedTill.toISOString().slice(0, 10) + 'T00:00:00Z')) {
			await client.query('ROLLBACK');
			return res.status(400).json({ error: 'Selected writing date is outside the allowed test date range' });
		}

		const duration = Number(test.duration_minutes);
		const isSunday = date.getUTCDay() === 0;
		let validSlots = [];
		if (duration === 90) {
			validSlots = isSunday
				? [['07:00', '08:30'], ['08:30', '10:00'], ['10:00', '11:30'], ['11:30', '13:00']]
				: [['17:30', '19:00'], ['19:00', '20:30']];
		} else if (duration === 180) {
			validSlots = isSunday
				? [['07:00', '10:00'], ['10:00', '13:00']]
				: [['17:30', '20:30']];
		}
		if (!validSlots.some(([start, end]) => start === slotStart && end === slotEnd)) {
			await client.query('ROLLBACK');
			return res.status(400).json({ error: 'Selected slot is not valid for this test duration and day' });
		}

		const duplicateTest = await client.query(
			`SELECT id FROM public.test_registrations
			 WHERE UPPER(TRIM(roll_no)) = $1 AND UPPER(TRIM(test_code)) = $2 LIMIT 1`,
			[rollNo, testCode]
		);
		if (duplicateTest.rows.length) {
			await client.query('ROLLBACK');
			return res.status(400).json({ error: 'You are already registered for this test' });
		}

		const sameDate = await client.query(
			`SELECT slot_start, slot_end FROM public.test_registrations
			 WHERE UPPER(TRIM(roll_no)) = $1 AND writing_date::date = $2::date
			   AND slot_start IS NOT NULL AND slot_end IS NOT NULL`,
			[rollNo, writingDate]
		);
		const toMinutes = (value) => {
			const parts = String(value).slice(0, 5).split(':').map(Number);
			return parts[0] * 60 + parts[1];
		};
		const startMinute = toMinutes(slotStart);
		const endMinute = toMinutes(slotEnd);
		const overlaps = sameDate.rows.some((row) =>
			startMinute < toMinutes(row.slot_end) && endMinute > toMinutes(row.slot_start)
		);
		if (overlaps) {
			await client.query('ROLLBACK');
			return res.status(400).json({ error: 'You have already registered for another test in this time slot' });
		}

		const insertResult = await client.query(
			`INSERT INTO public.test_registrations (
				roll_no, student_name, class, board, test_code, subject_id,
				test_date, writing_date, slot_start, slot_end, duration_minutes
			 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
			[student.roll_no, student.name, student.class, student.board, test.test_code,
			 test.subject_id, test.test_date, writingDate, slotStart, slotEnd, duration]
		);
		await client.query('COMMIT');
		return res.status(201).json({ success: true, message: 'Test registration completed successfully', registration: insertResult.rows[0] });
	} catch (error) {
		await client.query('ROLLBACK');
		console.error('POST /test-batch/register-test-slot error:', error);
		if (error.code === '23505') return res.status(400).json({ error: 'You are already registered for this test or slot' });
		return res.status(500).json({ error: 'Failed to register for this test' });
	} finally {
		client.release();
	}
});

/* =========================================================
	STUDENT PROFILE
========================================================= */
app.get('/student/:rollNo', async (req, res) => {
	const { rollNo } = req.params;

	try {
		const result = await pool.query(`SELECT * FROM students WHERE roll_no = $1`, [ rollNo ]);

		if (result.rows.length === 0) {
			return res.status(404).json({ error: 'Student not found' });
		}

		res.json(result.rows[0]);
	} catch (err) {
		console.error('GET /student/:rollNo error:', err);
		res.status(500).json({ error: 'Server error' });
	}
});

/* =========================================================
	STUDENT ATTENDANCE
	========================================================= */
app.get('/attendance/:rollNo', async (req, res) => {
	const { rollNo } = req.params;

	try {
		const result = await pool.query(
			`
				SELECT roll_no, subject_id, attendance_date, status, updated_by
				FROM attendance
				WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))
				ORDER BY attendance_date DESC
				`,
			[ rollNo ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /attendance/:rollNo error:', err);
		res.status(500).json({ error: 'Server error' });
	}
});
/* =========================================================
	STUDENT MARKS
	========================================================= */

app.get('/marks/:roll', async (req, res) => {
	const { roll } = req.params;

	try {
		const result = await pool.query(
			`
			SELECT
				m.test_code,
				m.marks_obtained,
				m.comments,
				COALESCE(m.total_marks, t.total_marks) AS total_marks,
				t.test_date,
				t.subject_id,
				TRIM(t.class) AS class,
				TRIM(t.board) AS board,
				t.chapter,
				CASE
					WHEN t.subject_id = 1 THEN 'Maths'
					WHEN t.subject_id = 2 THEN 'Physics'
					ELSE 'Archived Test'
				END AS subject_name
			FROM marks m
			LEFT JOIN tests t
				ON UPPER(TRIM(m.test_code)) = UPPER(TRIM(t.test_code))
			WHERE UPPER(TRIM(m.roll_no)) = UPPER(TRIM($1))
			ORDER BY COALESCE(t.test_date, CURRENT_DATE) DESC, m.test_code ASC
			`,
			[ roll ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /marks/:roll error:', err);
		res.status(500).json({ error: 'Database error' });
	}
});



/* =========================================================
	TEST SCHEDULE WITH REGISTRATION DETAILS
	========================================================= */
app.get('/test-schedule/:roll', async (req, res) => {
	const { roll } = req.params;

	try {
		const result = await pool.query(
			`
			SELECT
	t.test_code,
	t.subject_id,
	COALESCE(sub.subject_name, 'Unknown') AS subject_name,
	t.test_date,
	t.total_marks,
	t.portion,
	t.duration_minutes,
	t.registration_end_date,
	t.writing_allowed_till,
	r.slot_start,
	r.slot_end,
	r.writing_date
			FROM students s
			JOIN tests t
				ON TRIM(t.class) = TRIM(s.class)
				AND UPPER(TRIM(t.board)) = UPPER(TRIM(s.board))
			LEFT JOIN subjects sub
				ON sub.subject_id = t.subject_id
			LEFT JOIN test_registrations r
				ON UPPER(TRIM(r.test_code)) = UPPER(TRIM(t.test_code))
				AND UPPER(TRIM(r.roll_no)) = UPPER(TRIM(s.roll_no))
			WHERE UPPER(TRIM(s.roll_no)) = UPPER(TRIM($1))
			ORDER BY t.test_date ASC, t.test_code ASC
			`,
			[roll]
		);

		const formatted = result.rows.map((row) => ({
			test_code: row.test_code,
			subject_id: row.subject_id,
			subject_name: row.subject_name,
			test_date: row.test_date,
			total_marks: row.total_marks,
			portion: row.portion,
			duration_minutes: row.duration_minutes,
			registration_end_date: row.registration_end_date,
			writing_allowed_till: row.writing_allowed_till,
			is_registered: !!row.writing_date,
			writing_date: row.writing_date || null,
			registered_slot_label:
				row.slot_start && row.slot_end
					? `${String(row.slot_start).slice(0, 5)} - ${String(row.slot_end).slice(0, 5)}`
					: null
		}));

		res.json(formatted);
	} catch (err) {
		console.error('GET /test-schedule/:roll error:', err);
		res.status(500).json({ error: 'Failed to fetch schedule' });
	}
});
/* =========================================================
	TEST SLOTS
	========================================================= */
app.get('/test-slots/:testCode/:rollNo', async (req, res) => {
	const { testCode, rollNo } = req.params;
	const { writing_date } = req.query;

	try {
		const testResult = await pool.query(
			`
		SELECT test_code, subject_id, test_date, duration_minutes, class, board,
				registration_end_date, writing_allowed_till
		FROM tests
		WHERE test_code = $1
		`,
			[ testCode ]
		);

		if (testResult.rows.length === 0) {
			return res.status(404).json({ error: 'Test not found' });
		}

		const test = testResult.rows[0];

		const studentResult = await pool.query(`SELECT roll_no, name, class, board FROM students WHERE roll_no = $1`, [
			rollNo
		]);

		if (studentResult.rows.length === 0) {
			return res.status(404).json({ error: 'Student not found' });
		}

		const student = studentResult.rows[0];

		if (
	String(student.class).trim() !== String(test.class).trim() ||
	String(student.board).trim().toUpperCase() !== String(test.board).trim().toUpperCase()
) {
	return res.status(403).json({
		error: "This test does not belong to the student's class/board"
	});
}

const subjectCheck = await pool.query(
	`
	SELECT 1
	FROM student_subjects
	WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))
	AND subject_id = $2
	LIMIT 1
	`,
	[rollNo, test.subject_id]
);

if (subjectCheck.rows.length === 0) {
	return res.status(403).json({
		error: 'This student is not enrolled for this test subject'
	});
}

		const today = new Date();
		today.setHours(0, 0, 0, 0);

		const registrationEndDate = new Date(test.registration_end_date);
		registrationEndDate.setHours(0, 0, 0, 0);

		if (today > registrationEndDate) {
			return res.status(400).json({
				error: 'Registration period has ended for this test'
			});
		}

		const selectedWritingDate = writing_date || test.test_date;

		const selectedDateObj = new Date(selectedWritingDate);
		selectedDateObj.setHours(0, 0, 0, 0);

		const testDateObj = new Date(test.test_date);
		testDateObj.setHours(0, 0, 0, 0);

		const writingAllowedTillObj = new Date(test.writing_allowed_till);
		writingAllowedTillObj.setHours(0, 0, 0, 0);

		if (selectedDateObj < testDateObj || selectedDateObj > writingAllowedTillObj) {
			return res.status(400).json({
				error: 'Selected writing date is outside the allowed range'
			});
		}

		const existingSameTest = await pool.query(
			`
		SELECT id
		FROM test_registrations
		WHERE roll_no = $1 AND test_code = $2
		LIMIT 1
		`,
			[ rollNo, testCode ]
		);

		if (existingSameTest.rows.length > 0) {
			return res.status(400).json({
				error: 'Student already registered for this test'
			});
		}

		if (!isSunday(selectedWritingDate)) {
			return res.json({
				requires_slot: false,
				slots: []
			});
		}

		const existingRegistrations = await pool.query(
			`
		SELECT slot_start, slot_end
		FROM test_registrations
		WHERE roll_no = $1
			AND writing_date = $2
			AND slot_start IS NOT NULL
		`,
			[ rollNo, selectedWritingDate ]
		);

		const bookedIntervals = existingRegistrations.rows.map((row) => ({
			start: String(row.slot_start).slice(0, 5),
			end: String(row.slot_end).slice(0, 5)
		}));

		const allSlots = getFixedSlots(test.duration_minutes);

		const availableSlots = allSlots.filter(
			(slot) => !bookedIntervals.some((booked) => booked.start === slot.start && booked.end === slot.end)
		);

		res.json({
			requires_slot: true,
			slots: availableSlots
		});
	} catch (error) {
		console.error('GET /test-slots/:testCode/:rollNo error:', error);
		res.status(500).json({ error: 'Failed to fetch available slots' });
	}
});

/* =========================================================
	REGISTER TEST SLOT
	========================================================= */
app.post('/register-test-slot', async (req, res) => {
	const client = await pool.connect();

	try {
		const { roll_no, test_code, slot_start, slot_end, writing_date } = req.body;

		if (!roll_no || !test_code || !writing_date) {
			return res.status(400).json({
				error: 'roll_no, test_code and writing_date are required'
			});
		}

		const isWritingOnSunday = isSunday(writing_date);

		if (isWritingOnSunday && (!slot_start || !slot_end)) {
			return res.status(400).json({
				error: 'slot_start and slot_end are required for Sunday writing dates'
			});
		}

		await client.query('BEGIN');

		const testResult = await client.query(
			`
		SELECT test_code, subject_id, test_date, duration_minutes, class, board,
				registration_end_date, writing_allowed_till
		FROM tests
		WHERE test_code = $1
		`,
			[ test_code ]
		);

		if (testResult.rows.length === 0) {
			await client.query('ROLLBACK');
			return res.status(404).json({ error: 'Test not found' });
		}

		const test = testResult.rows[0];

		const studentResult = await client.query(
			`SELECT roll_no, name, class, board FROM students WHERE roll_no = $1`,
			[ roll_no ]
		);

		if (studentResult.rows.length === 0) {
			await client.query('ROLLBACK');
			return res.status(404).json({ error: 'Student not found' });
		}

		const student = studentResult.rows[0];

		if (
	String(student.class).trim() !== String(test.class).trim() ||
	String(student.board).trim().toUpperCase() !== String(test.board).trim().toUpperCase()
) {
	await client.query('ROLLBACK');
	return res.status(403).json({
		error: "This test does not belong to the student's class/board"
	});
}

const subjectCheck = await client.query(
	`
	SELECT 1
	FROM student_subjects
	WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))
	AND subject_id = $2
	LIMIT 1
	`,
	[roll_no, test.subject_id]
);

if (subjectCheck.rows.length === 0) {
	await client.query('ROLLBACK');
	return res.status(403).json({
		error: 'This student is not enrolled for this test subject'
	});
}

		const today = new Date();
		today.setHours(0, 0, 0, 0);

		const registrationEndDate = new Date(test.registration_end_date);
		registrationEndDate.setHours(0, 0, 0, 0);

		if (today > registrationEndDate) {
			await client.query('ROLLBACK');
			return res.status(400).json({
				error: 'Registration period has ended for this test'
			});
		}

		const selectedWritingDate = new Date(writing_date);
		selectedWritingDate.setHours(0, 0, 0, 0);

		const testDateObj = new Date(test.test_date);
		testDateObj.setHours(0, 0, 0, 0);

		const writingAllowedTillObj = new Date(test.writing_allowed_till);
		writingAllowedTillObj.setHours(0, 0, 0, 0);

		if (selectedWritingDate < testDateObj || selectedWritingDate > writingAllowedTillObj) {
			await client.query('ROLLBACK');
			return res.status(400).json({
				error: 'Selected writing date is outside the allowed range'
			});
		}

		const duplicateResult = await client.query(
			`
		SELECT id
		FROM test_registrations
		WHERE roll_no = $1 AND test_code = $2
		LIMIT 1
		`,
			[ roll_no, test_code ]
		);

		if (duplicateResult.rows.length > 0) {
			await client.query('ROLLBACK');
			return res.status(400).json({
				error: 'Student already registered for this test'
			});
		}

		if (isWritingOnSunday) {
			const validSlots = getFixedSlots(test.duration_minutes);
			const isValidSlot = validSlots.some((slot) => slot.start === slot_start && slot.end === slot_end);

			if (!isValidSlot) {
				await client.query('ROLLBACK');
				return res.status(400).json({
					error: 'Invalid slot selected for this test duration'
				});
			}

			const existingRegistrations = await client.query(
				`
			SELECT slot_start, slot_end
			FROM test_registrations
			WHERE roll_no = $1
			AND writing_date = $2
			AND slot_start IS NOT NULL
			`,
				[ roll_no, writing_date ]
			);

			const alreadyBooked = existingRegistrations.rows.some(
				(row) =>
					String(row.slot_start).slice(0, 5) === slot_start && String(row.slot_end).slice(0, 5) === slot_end
			);

			if (alreadyBooked) {
				await client.query('ROLLBACK');
				return res.status(400).json({
					error: 'Selected slot is already booked'
				});
			}
		}

		const insertResult = await client.query(
			`
		INSERT INTO test_registrations (
			roll_no,
			student_name,
			class,
			board,
			test_code,
			subject_id,
			test_date,
			writing_date,
			slot_start,
			slot_end,
			duration_minutes
		)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
		RETURNING *
		`,
			[
				student.roll_no,
				student.name,
				student.class,
				student.board,
				test.test_code,
				test.subject_id,
				test.test_date,
				writing_date,
				isWritingOnSunday ? slot_start : null,
				isWritingOnSunday ? slot_end : null,
				test.duration_minutes
			]
		);

		await client.query('COMMIT');

		res.status(201).json({
			message: 'Test slot registered successfully',
			registration: insertResult.rows[0]
		});
	} catch (error) {
		await client.query('ROLLBACK');
		console.error('POST /register-test-slot error:', error);

		if (error.code === '23505') {
			return res.status(400).json({
				error: 'Student already registered for this test'
			});
		}

		res.status(500).json({
			error: 'Failed to register test slot',
			details: error.message
		});
	} finally {
		client.release();
	}
});

app.get('/student-notifications/:roll', async (req, res) => {
	const { roll } = req.params;

	try {
		const result = await pool.query(
			`
		SELECT *
		FROM student_notifications
		WHERE roll_no = $1
		AND is_read = FALSE
		ORDER BY created_at DESC
		`,
			[ roll ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET notifications error:', err);
		res.status(500).json({
			error: 'Failed to fetch notifications'
		});
	}
});

app.put('/student-notifications/read', async (req, res) => {
	const { roll_no, module_name } = req.body;

	try {
		await pool.query(
			`
				UPDATE student_notifications
				SET is_read = TRUE
				WHERE roll_no = $1
				AND module_name = $2
				`,
			[ roll_no, module_name ]
		);

		res.json({ message: 'Notifications marked as read' });
	} catch (err) {
		console.error('PUT /student-notifications/read error:', err);
		res.status(500).json({ error: 'Failed to update notifications' });
	}
});
app.get('/faculty-notifications/:facultyId', async (req, res) => {
	const { facultyId } = req.params;

	try {
		const result = await pool.query(
			`
				SELECT *
				FROM faculty_notifications
				WHERE faculty_id = $1
				AND is_read = FALSE
				ORDER BY created_at DESC
				`,
			[ facultyId ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET faculty notifications error:', err);

		res.status(500).json({
			error: 'Failed to fetch faculty notifications'
		});
	}
});

app.put('/faculty-notifications/mark-read/:facultyId/:moduleName', async (req, res) => {
	try {
		const { facultyId, moduleName } = req.params;

		await pool.query(
			`
			UPDATE faculty_notifications
			SET is_read = TRUE
			WHERE faculty_id = $1
			  AND module_name = $2
			`,
			[facultyId, moduleName]
		);

		res.json({ message: 'Notifications marked as read' });
	} catch (err) {
		console.error('PUT /faculty-notifications/mark-read error:', err);

		res.status(500).json({
			error: 'Failed to mark notifications as read'
		});
	}
});

/* =========================================================
	FEES
	========================================================= */
app.get('/fees/:roll', async (req, res) => {
	const { roll } = req.params;

	try {
		const result = await pool.query(
			`
		SELECT total_fee, fee_paid, next_due
		FROM fees
		WHERE roll_no = $1
		`,
			[ roll ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /fees/:roll error:', err);
		res.status(500).json({ error: 'Database error' });
	}
});

/* =========================================================
	FACULTY PROFILE
	========================================================= */
app.get('/faculty/:id', async (req, res) => {
	const { id } = req.params;

	try {
		const result = await pool.query(
			`
		SELECT
			f.faculty_id,
			f.name,
			f.phone,
			f.email,
			f.subject_id,
			s.subject_name
		FROM faculty f
		LEFT JOIN subjects s
			ON f.subject_id = s.subject_id
		WHERE f.faculty_id = $1
		`,
			[ id ]
		);

		if (result.rows.length === 0) {
			return res.status(404).json({ error: 'Faculty not found' });
		}

		res.json(result.rows[0]);
	} catch (err) {
		console.error('GET /faculty/:id error:', err);
		res.status(500).json({ error: 'Server error' });
	}
});
/* =========================================================
	MARKS SAVE / MANAGE / UPDATE
	========================================================= */
app.post('/marks', async (req, res) => {
	const { records } = req.body;

	if (!records || !Array.isArray(records) || records.length === 0) {
		return res.status(400).json({ error: 'records are required' });
	}

	try {
		for (const record of records) {
			if (record.marks === undefined || record.marks === null || record.marks === '') {
				continue;
			}

			const testResult = await pool.query(
				`
				SELECT test_code, subject_id, total_marks
				FROM tests
				WHERE UPPER(TRIM(test_code)) = UPPER(TRIM($1))
				`,
				[record.test_code]
			);

			if (testResult.rows.length === 0) {
				return res.status(400).json({
					error: `Invalid test code: ${record.test_code}`
				});
			}

			const test = testResult.rows[0];

			const studentResult = await pool.query(
				`
				SELECT s.roll_no, s.name
				FROM students s
				JOIN student_subjects ss
					ON UPPER(TRIM(ss.roll_no)) = UPPER(TRIM(s.roll_no))
				WHERE UPPER(TRIM(s.roll_no)) = UPPER(TRIM($1))
				AND ss.subject_id = $2
				`,
				[record.roll_no, test.subject_id]
			);

			if (studentResult.rows.length === 0) {
				return res.status(400).json({
					error: `${record.roll_no} is not eligible for this test subject`
				});
			}

			const cleanMarks = String(record.marks).trim().toUpperCase();
			const totalMarks = Number(test.total_marks);

			if (cleanMarks !== 'A') {
				const obtainedMarks = Number(cleanMarks);

				if (!Number.isInteger(obtainedMarks) || obtainedMarks < 0) {
					return res.status(400).json({
						error: `Invalid marks for ${record.roll_no}`
					});
				}

				if (obtainedMarks > totalMarks) {
					return res.status(400).json({
						error: `Marks for ${record.roll_no} cannot be greater than total marks (${totalMarks})`
					});
				}
			}

					await pool.query(
				`
				INSERT INTO marks (
					roll_no,
					student_name,
					test_code,
					marks_obtained,
					comments,
					total_marks
				)
				VALUES ($1, $2, $3, $4, $5, $6)
				ON CONFLICT (roll_no, test_code) DO NOTHING
				`,
				[
					studentResult.rows[0].roll_no,
					studentResult.rows[0].name,
					String(test.test_code).toUpperCase().trim(),
					cleanMarks,
					cleanMarks === 'A' ? 'Absent' : record.comments || null,
					totalMarks
				]
			);

			await pool.query(
				`
				DELETE FROM student_notifications
				WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))
				  AND module_name = 'marks'
				`,
				[studentResult.rows[0].roll_no]
			);

			await pool.query(
				`
				INSERT INTO student_notifications
				(roll_no, module_name, message, is_read)
				VALUES ($1, 'marks', 'New marks have been uploaded', FALSE)
				`,
				[studentResult.rows[0].roll_no]
			);

			await sendPushToStudent(
				studentResult.rows[0].roll_no,
				'New marks available',
				'New marks have been uploaded',
				{ module_name: 'marks', roll_no: studentResult.rows[0].roll_no }
			);
		}

		res.json({ message: 'Marks saved successfully' });
	} catch (err) {
		console.error('POST /marks error:', err);
		res.status(500).json({
			error: 'Marks save failed',
			details: err.message
		});
	}
});
app.get('/marks', async (req, res) => {
	let { name, className, board, testCode } = req.query;

	try {
		if (className && String(className).includes('-') && !board) {
			const value = String(className).trim();
			const lastDash = value.lastIndexOf('-');

			board = value.slice(0, lastDash).trim();
			className = value.slice(lastDash + 1).trim();
		}

		let query = `
			SELECT
				s.roll_no,
				s.name,
				TRIM(s.class) AS class,
				TRIM(s.board) AS board,
				m.test_code,
				m.marks_obtained,
				m.comments,
				COALESCE(m.total_marks, t.total_marks) AS total_marks
			FROM marks m
			JOIN students s
				ON UPPER(TRIM(m.roll_no)) = UPPER(TRIM(s.roll_no))
			LEFT JOIN tests t
	            ON UPPER(TRIM(m.test_code)) = UPPER(TRIM(t.test_code))
			WHERE 1=1
		`;

		const values = [];

		if (name) {
			values.push(`%${String(name).trim()}%`);
			query += ` AND s.name ILIKE $${values.length}`;
		}

		if (className) {
			values.push(String(className).trim());
			query += ` AND TRIM(s.class) = TRIM($${values.length})`;
		}

		if (board) {
			values.push(String(board).trim());
			query += ` AND TRIM(s.board) = TRIM($${values.length})`;
		}

		if (testCode) {
			values.push(String(testCode).trim());
			query += ` AND UPPER(TRIM(m.test_code)) = UPPER(TRIM($${values.length}))`;
		}

		query += ` ORDER BY s.roll_no ASC`;

		const result = await pool.query(query, values);
		res.json(result.rows);
	} catch (err) {
		console.error('GET /marks error:', err);
		res.status(500).json({
			error: 'Failed to fetch marks',
			details: err.message
		});
	}
});
app.put('/marks/:roll_no/:test_code', async (req, res) => {
	const editorId = String(req.get('x-admin-id') || req.body?.adminId || req.body?.facultyId || '').trim().toUpperCase();
	if (!['IG001', 'IG002'].includes(editorId)) {
		return res.status(403).json({ error: 'Faculty must request admin edit approval before changing saved marks.' });
	}
	const { roll_no, test_code } = req.params;
	const { marks, comments } = req.body;

	try {
		const markResult = await pool.query(
			`
			SELECT total_marks
			FROM marks
			WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))
			AND UPPER(TRIM(test_code)) = UPPER(TRIM($2))
			`,
			[ roll_no, test_code ]
		);

		if (markResult.rows.length === 0) {
			return res.status(404).json({ error: 'Mark record not found' });
		}

		const totalMarks = Number(markResult.rows[0].total_marks);

const cleanMarks = String(marks).trim().toUpperCase();

if (cleanMarks !== 'A') {
	const obtainedMarks = Number(cleanMarks);

	if (!Number.isInteger(obtainedMarks) || obtainedMarks < 0) {
		return res.status(400).json({
			error: 'Invalid marks entered'
		});
	}

	if (obtainedMarks > totalMarks) {
		return res.status(400).json({
			error: `Marks cannot be greater than total marks (${totalMarks})`
		});
	}
}
const newComment = (() => {
			if (cleanMarks === 'A') return 'Absent';
			const percentage = (Number(cleanMarks) / totalMarks) * 100;
			if (percentage >= 90) return 'Excellent';
			if (percentage >= 75) return 'Very Good';
			if (percentage >= 60) return 'Good';
			if (percentage >= 40) return 'Average';
			return 'Needs Improvement';
		})();

		await pool.query(
			`
			UPDATE marks
			SET marks_obtained = $1,
				comments = $2
			WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($3))
			AND UPPER(TRIM(test_code)) = UPPER(TRIM($4))
			`,
			[
				cleanMarks,
				newComment,
				roll_no,
				test_code
			]
		);

		res.json({ message: 'Marks updated successfully' });
	} catch (err) {
		console.error('PUT /marks/:roll_no/:test_code error:', err);
		res.status(500).json({ error: 'Failed to update marks' });
	}
});
app.put('/update-marks', async (req, res) => {
	const { name, test_code, marks_obtained } = req.body;

	try {
		const markResult = await pool.query(
			`
			SELECT m.total_marks
			FROM marks m
			JOIN students s
				ON UPPER(TRIM(m.roll_no)) = UPPER(TRIM(s.roll_no))
			WHERE s.name = $1
			AND UPPER(TRIM(m.test_code)) = UPPER(TRIM($2))
			`,
			[ name, test_code ]
		);

		if (markResult.rows.length === 0) {
			return res.status(404).json({ error: 'Mark record not found' });
		}

		const totalMarks = Number(markResult.rows[0].total_marks);
		const obtainedMarks = Number(marks_obtained);

		if (obtainedMarks > totalMarks) {
			return res.status(400).json({
				error: `Marks cannot be greater than total marks (${totalMarks})`
			});
		}

		await pool.query(
			`
			UPDATE marks
			SET marks_obtained = $1
			FROM students
			WHERE marks.roll_no = students.roll_no
			AND students.name = $2
			AND UPPER(TRIM(marks.test_code)) = UPPER(TRIM($3))
			`,
			[ obtainedMarks, name, test_code ]
		);

		res.json({ message: 'Marks updated' });
	} catch (err) {
		console.error('PUT /update-marks error:', err);
		res.status(500).json({ error: 'Update failed' });
	}
});

/* =========================================================
	ATTENDANCE FETCH / SAVE / UPDATE
	========================================================= */

function splitClassBoard(classBoard) {
	if (!classBoard) return { board: null, classOnly: null };

	const value = String(classBoard).trim();
	const lastDash = value.lastIndexOf('-');

	if (lastDash === -1) {
		return { board: null, classOnly: value };
	}

	return {
		board: value.slice(0, lastDash).trim(),
		classOnly: value.slice(lastDash + 1).trim()
	};
}

app.get('/classes', async (req, res) => {
	try {
		const result = await pool.query(`
				SELECT DISTINCT
					TRIM(class) AS class,
					TRIM(board) AS board
				FROM students
				WHERE class IS NOT NULL
				AND board IS NOT NULL
				AND TRIM(class) <> ''
				AND TRIM(board) <> ''
				ORDER BY TRIM(board) ASC, TRIM(class) ASC
			`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /classes error:', err);
		res.status(500).json({ error: 'Failed to fetch classes' });
	}
});
/* =========================================================
	STUDENT RECORD REPORT - IG001 / IG002
	========================================================= */

app.get('/student-records', async (req, res) => {
	const { className, board } = req.query;

	if (!className || !board) {
		return res.status(400).json({
			error: 'className and board are required'
		});
	}

	try {
		const result = await pool.query(
			`
				SELECT
					roll_no,
					name,
					TRIM(class) AS class,
					TRIM(board) AS board,
					phone,
					email,
					school_name,
					academic_year_from,
					academic_year_to
				FROM students
				WHERE TRIM(class) = TRIM($1)
				AND TRIM(board) = TRIM($2)
				ORDER BY roll_no ASC
				`,
			[ className, board ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /student-records error:', err);
		res.status(500).json({
			error: 'Failed to fetch student records',
			details: err.message
		});
	}
});

app.get('/student-record-report/:rollNo', async (req, res) => {
	const { rollNo } = req.params;

	try {
		const studentResult = await pool.query(
			`
				SELECT
					roll_no,
					name,
					TRIM(class) AS class,
					TRIM(board) AS board,
					mode_of_education,
					phone,
					email,
					school_name
				FROM students
				WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))
				`,
			[ rollNo ]
		);

		if (studentResult.rows.length === 0) {
			return res.status(404).json({ error: 'Student not found' });
		}

	    const marksResult = await pool.query(
	`
		SELECT
			m.test_code,
			m.marks_obtained,
			COALESCE(m.total_marks, t.total_marks) AS total_marks,
			t.test_date,
			COALESCE(sub.subject_name,
				CASE
					WHEN t.subject_id = 1 THEN 'Maths'
					WHEN t.subject_id = 2 THEN 'Physics'
					ELSE 'Archived Test'
				END
			) AS subject_name
		FROM marks m
		LEFT JOIN tests t
			ON UPPER(TRIM(m.test_code)) = UPPER(TRIM(t.test_code))
		LEFT JOIN subjects sub
			ON t.subject_id = sub.subject_id
		WHERE UPPER(TRIM(m.roll_no)) = UPPER(TRIM($1))
		ORDER BY COALESCE(t.test_date, CURRENT_DATE) DESC, m.test_code DESC
		LIMIT 5
		`,
	[ rollNo ]
);

		const attendanceResult = await pool.query(
			`
				SELECT
					COUNT(*) FILTER (WHERE LOWER(TRIM(status)) = 'present') AS present_days,
					COUNT(*) FILTER (WHERE LOWER(TRIM(status)) = 'absent') AS absent_days
				FROM attendance
				WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))
				`,
			[ rollNo ]
		);

		res.json({
			student: studentResult.rows[0],
			marks: marksResult.rows,
			attendance: {
				present_days: Number(attendanceResult.rows[0].present_days || 0),
				absent_days: Number(attendanceResult.rows[0].absent_days || 0)
			}
		});
	} catch (err) {
		console.error('GET /student-record-report/:rollNo error:', err);
		res.status(500).json({
			error: 'Failed to generate student report',
			details: err.message
		});
	}
});

app.get('/attendance', async (req, res) => {
	const { mode, class: classBoard, from, to, subject } = req.query;

	if (!mode) {
		return res.status(400).json({ error: 'mode is required' });
	}

	try {
		if (mode === 'report') {
			if (!classBoard || !from || !to) {
				return res.status(400).json({
					error: 'class, from and to are required'
				});
			}

			const { board, classOnly } = splitClassBoard(classBoard);

			if (!classOnly) {
				return res.status(400).json({ error: 'Invalid class selected' });
			}

			let query = `
					SELECT
						a.roll_no,
						s.name,
						TRIM(s.class) AS class,
						TRIM(s.board) AS board,
						s.academic_year_from,
						s.academic_year_to,
						a.subject_id,
						a.attendance_date,
						a.attendance_time,
						a.status,
						a.updated_by,
						a.marked_at,
						a.edited_by,
						a.edited_at
					FROM attendance a
					JOIN students s
					ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(s.roll_no))
					WHERE TRIM(s.class) = TRIM($1)
					AND a.attendance_date BETWEEN $2 AND $3
				`;

			const values = [ classOnly, from, to ];

			if (board) {
				values.push(board);
				query += ` AND TRIM(s.board) = TRIM($${values.length})`;
			}

			if (subject) {
				values.push(subject);
				query += ` AND a.subject_id = $${values.length}`;
			}

			query += `
					ORDER BY a.attendance_date DESC, a.attendance_time DESC, a.roll_no ASC
				`;

			const result = await pool.query(query, values);
			return res.json(result.rows);
		}

		if (mode === 'markedToday') {
			let query = `
					SELECT
						a.roll_no,
						s.name,
						TRIM(s.class) AS class,
						TRIM(s.board) AS board,
						s.academic_year_from,
						s.academic_year_to,
						a.subject_id,
						a.attendance_date,
						a.attendance_time,
						a.status,
						a.updated_by,
						a.marked_at,
						a.edited_by,
						a.edited_at
					FROM attendance a
					JOIN students s
					ON UPPER(TRIM(a.roll_no)) = UPPER(TRIM(s.roll_no))
					WHERE a.attendance_date = CURRENT_DATE
				`;

			const values = [];

			if (classBoard) {
				const { board, classOnly } = splitClassBoard(classBoard);

				if (classOnly) {
					values.push(classOnly);
					query += ` AND TRIM(s.class) = TRIM($${values.length})`;
				}

				if (board) {
					values.push(board);
					query += ` AND TRIM(s.board) = TRIM($${values.length})`;
				}
			}

			if (subject) {
				values.push(subject);
				query += ` AND a.subject_id = $${values.length}`;
			}

			query += `
					ORDER BY a.marked_at DESC, a.attendance_time DESC, a.roll_no ASC
				`;

			const result = await pool.query(query, values);
			return res.json(result.rows);
		}

		return res.status(400).json({ error: 'Invalid attendance mode' });
	} catch (err) {
		console.error('GET /attendance error:', err);
		res.status(500).json({
			error: 'Failed to fetch attendance',
			details: err.message
		});
	}
});

app.get('/attendance/:rollNo', async (req, res) => {
	const { rollNo } = req.params;

	try {
		const result = await pool.query(
			`
				SELECT
					roll_no,
					subject_id,
					attendance_date,
					attendance_time,
					status,
					updated_by,
					marked_at,
					edited_by,
					edited_at
				FROM attendance
				WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))
				ORDER BY attendance_date DESC, attendance_time DESC
				`,
			[ rollNo ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /attendance/:rollNo error:', err);
		res.status(500).json({ error: 'Server error' });
	}
});

app.post('/attendance', async (req, res) => {
	const { records, subject, facultyId, overwrite = false } = req.body;
	const selectedDate = req.body.date || req.body.attendanceDate;

	if (!records || !Array.isArray(records) || records.length === 0) {
		return res.status(400).json({ error: 'records are required' });
	}

	const isSundayMode =
	!subject &&
	records.some((record) => record.subject_id);

if (!subject && !isSundayMode) {
	return res.status(400).json({ error: 'subject is required' });
}

	if (!facultyId) {
		return res.status(400).json({ error: 'facultyId is required' });
	}
	if (overwrite && !['IG001', 'IG002'].includes(String(facultyId).trim().toUpperCase())) {
		return res.status(403).json({ error: 'Faculty must request admin edit approval before overwriting attendance.' });
	}

	if (!selectedDate) {
		return res.status(400).json({ error: 'date is required' });
	}

	const client = await pool.connect();

	try {
		await client.query('BEGIN');

		let duplicateFound = false;
		const existingStudents = [];

		for (const record of records) {
			const actualSubject = subject || record.subject_id;
			const enrolledCheck = await client.query(
				`
				SELECT 1
				FROM student_subjects
				WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))
				AND subject_id = $2
				LIMIT 1
				`,
				[record.roll_no, subject]
			);

			if (enrolledCheck.rows.length === 0) {
				await client.query('ROLLBACK');
				return res.status(400).json({
					error: `${record.roll_no} is not enrolled for selected subject`
				});
			}

			const exists = await client.query(
				`
				SELECT 1
				FROM attendance
				WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))
				AND subject_id = $2
				AND attendance_date = $3
				`,
				[record.roll_no, subject, selectedDate]
			);

			if (exists.rows.length > 0) {
				duplicateFound = true;
				existingStudents.push(record.roll_no);

				if (overwrite) {
					await client.query(
						`
						UPDATE attendance
						SET status = $1,
							updated_by = $2,
							attendance_time = CURRENT_TIME,
							marked_at = COALESCE(marked_at, CURRENT_TIMESTAMP),
							edited_by = $2,
							edited_at = CURRENT_TIMESTAMP
						WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($3))
						AND subject_id = $4
						AND attendance_date = $5
						`,
						[record.status, facultyId, record.roll_no, subject, selectedDate]
					);
				}
			} else {
				await client.query(
					`
					INSERT INTO attendance
						(roll_no, subject_id, attendance_date, attendance_time, status, updated_by, marked_at)
					VALUES ($1, $2, $3, CURRENT_TIME, $4, $5, CURRENT_TIMESTAMP)
					`,
					[record.roll_no, subject, selectedDate, record.status, facultyId]
				);
			}
		}

		if (duplicateFound && !overwrite) {
			await client.query('ROLLBACK');

			return res.status(409).json({
				error: 'Attendance already marked for one or more students',
				duplicateFound: true,
				existingStudents
			});
		}


		await client.query('COMMIT');

		res.json({
			message: overwrite ? 'Attendance overwritten successfully' : 'Attendance saved successfully'
		});
	} catch (err) {
		await client.query('ROLLBACK');
		console.error('POST /attendance error:', err);
		res.status(500).json({
			error: 'Failed to save attendance',
			details: err.message
		});
	} finally {
		client.release();
	}
});
app.put('/attendance', async (req, res) => {
	const { records, subject, facultyId } = req.body;
	const selectedDate = req.body.date || req.body.attendanceDate;
	if (!['IG001', 'IG002'].includes(String(facultyId || '').trim().toUpperCase())) {
		return res.status(403).json({ error: 'Faculty must request admin edit approval before changing saved attendance.' });
	}

	if (!records || !Array.isArray(records) || records.length === 0) {
		return res.status(400).json({ error: 'records are required' });
	}

	if (!subject || !facultyId || !selectedDate) {
		return res.status(400).json({
			error: 'subject, facultyId and date are required'
		});
	}

	const client = await pool.connect();

	try {
		await client.query('BEGIN');

		for (const record of records) {
			const enrolledCheck = await client.query(
				`
				SELECT 1
				FROM student_subjects
				WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))
				AND subject_id = $2
				LIMIT 1
				`,
				[record.roll_no, subject]
			);

			if (enrolledCheck.rows.length === 0) {
				await client.query('ROLLBACK');

				return res.status(400).json({
					error: `${record.roll_no} is not enrolled for selected subject`
				});
			}

			const result = await client.query(
				`
				UPDATE attendance
				SET status = $1,
					edited_by = $2,
					edited_at = CURRENT_TIMESTAMP
				WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($3))
				AND subject_id = $4
				AND attendance_date = $5
				RETURNING *
				`,
				[record.status, facultyId, record.roll_no, subject, selectedDate]
			);

			if (result.rows.length === 0) {
				await client.query('ROLLBACK');

				return res.status(404).json({
					error: `Attendance record not found for ${record.roll_no}`
				});
			}
		}


		await client.query('COMMIT');
		res.json({ message: 'Attendance updated successfully' });
	} catch (err) {
		await client.query('ROLLBACK');
		console.error('PUT /attendance error:', err);
		res.status(500).json({
			error: 'Failed to update attendance',
			details: err.message
		});
	} finally {
		client.release();
	}
});
/* =========================================================
	POST TEST WITH SLOT LINK + DURATION + REGISTRATION DATES
	========================================================= */
// ================== GET ALL POSTED TESTS ==================
app.get('/tests', async (req, res) => {
	try {
		const result = await pool.query(`
				SELECT
    test_code,
    subject_id,
    CASE
        WHEN subject_id = 1 THEN 'Maths'
        WHEN subject_id = 2 THEN 'Physics'
        ELSE 'Unknown'
    END AS subject_name,
    test_date,
    total_marks,
    portion,
    chapter,
    created_by,
    TRIM(class) AS class,
    TRIM(board) AS board,
    duration_minutes,
    registration_end_date,
    writing_allowed_till
FROM tests
ORDER BY test_date DESC
			`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /tests error:', err);
		res.status(500).json({ error: 'Failed to fetch tests' });
	}
});

app.get('/posted-tests', async (req, res) => {
	try {
		const result = await pool.query(`
				SELECT
    test_code,
    subject_id,
    CASE
        WHEN subject_id = 1 THEN 'Maths'
        WHEN subject_id = 2 THEN 'Physics'
        ELSE 'Unknown'
    END AS subject_name,
    test_date,
    total_marks,
    portion,
    chapter,
    created_by,
    TRIM(class) AS class,
    TRIM(board) AS board,
    duration_minutes,
    registration_end_date,
    writing_allowed_till
FROM tests
ORDER BY test_date DESC
			`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /posted-tests error:', err);
		res.status(500).json({ error: 'Failed to fetch posted tests' });
	}
});

app.delete('/posted-tests/:testCode', async (req, res) => {
	const { testCode } = req.params;

	try {
		const result = await pool.query(
			`
				DELETE FROM tests
				WHERE UPPER(TRIM(test_code)) = UPPER(TRIM($1))
				RETURNING *
				`,
			[ testCode ]
		);

		if (result.rows.length === 0) {
			return res.status(404).json({ error: 'Test not found' });
		}

		res.json({ message: 'Test deleted successfully' });
	} catch (err) {
		console.error('DELETE /posted-tests/:testCode error:', err);
		res.status(500).json({ error: 'Failed to delete test' });
	}
});
app.put('/posted-tests/:testCode', async (req, res) => {
	const { testCode } = req.params;

	try {
		const {
    subject_id,
    test_date,
    total_marks,
    portion,
    chapter,
    class_name,
    board,
    duration_minutes,
    registration_end_date,
    writing_allowed_till
} = req.body;

		if (
			!subject_id ||
			!test_date ||
			!total_marks ||
			!class_name ||
			!board
		) {
			return res.status(400).json({
				error: 'Required fields are missing'
			});
		}

		const existingTest = await pool.query(
			`
			SELECT test_code
			FROM tests
			WHERE UPPER(TRIM(test_code)) = UPPER(TRIM($1))
			`,
			[testCode]
		);

		if (existingTest.rows.length === 0) {
			return res.status(404).json({
				error: 'Test not found'
			});
		}

		if (registration_end_date) {
			const testDateObj = new Date(test_date);
			const regEndObj = new Date(registration_end_date);

			testDateObj.setHours(0, 0, 0, 0);
			regEndObj.setHours(0, 0, 0, 0);

			if (regEndObj >= testDateObj) {
				return res.status(400).json({
					error: 'Registration must end BEFORE test date'
				});
			}
		}

		const result = await pool.query(
			`
			UPDATE tests
			SET
    subject_id = $1,
    test_date = $2,
    total_marks = $3,
    portion = $4,
    chapter = $5,
    class = $6,
    board = $7,
    duration_minutes = $8,
    registration_end_date = $9,
    writing_allowed_till = $10
WHERE UPPER(TRIM(test_code)) = UPPER(TRIM($11))
			RETURNING *
			`,
	[
    subject_id,
    test_date,
    total_marks,
    portion || '',
    chapter || '',
    String(class_name).trim(),
    String(board).trim(),
    duration_minutes || null,
    registration_end_date || null,
    writing_allowed_till || null,
    testCode
]
		);

		res.json({
			message: 'Test updated successfully',
			test: result.rows[0]
		});
	} catch (err) {
		console.error('PUT /posted-tests/:testCode error:', err);

		res.status(500).json({
			error: 'Failed to update test',
			details: err.message
		});
	}
});
app.post('/post-test', async (req, res) => {
	const client = await pool.connect();

	try {
		await client.query('BEGIN');

		const {
			test_code,
			subject_id,
			test_date,
			total_marks,
			portion,
			chapter,
			created_by,
			class_name,
			board,
			duration_minutes,
			registration_end_date,
			writing_allowed_till
		} = req.body;

		console.log('POST /post-test BODY:', req.body);

		if (
			!test_code ||
			!subject_id ||
			!test_date ||
			!total_marks ||
			!created_by ||
			!class_name ||
			!board
		) {
			await client.query('ROLLBACK');

			return res.status(400).json({
				error: 'Required fields are missing'
			});
		}

		if (registration_end_date) {
			const testDateObj = new Date(test_date);
			const regEndObj = new Date(registration_end_date);

			testDateObj.setHours(0, 0, 0, 0);
			regEndObj.setHours(0, 0, 0, 0);

			if (regEndObj >= testDateObj) {
				await client.query('ROLLBACK');

				return res.status(400).json({
					error: 'Registration must end BEFORE test date'
				});
			}
		}

		const cleanTestCode = String(test_code)
			.trim()
			.toUpperCase();

		const cleanClassName = String(class_name).trim();
		const cleanBoard = String(board).trim();

		const existingTest = await client.query(
			`
			SELECT test_code
			FROM tests
			WHERE UPPER(TRIM(test_code)) =
				  UPPER(TRIM($1))
			`,
			[cleanTestCode]
		);

		if (existingTest.rows.length > 0) {
			await client.query('ROLLBACK');

			return res.status(400).json({
				error: 'Test code already exists'
			});
		}

		const insertResult = await client.query(
			`
			INSERT INTO tests (
				test_code,
				subject_id,
				test_date,
				total_marks,
				portion,
				chapter,
				created_by,
				class,
				board,
				duration_minutes,
				registration_end_date,
				writing_allowed_till
			)
			VALUES (
				$1, $2, $3, $4, $5, $6,
				$7, $8, $9, $10, $11, $12
			)
			RETURNING *
			`,
			[
				cleanTestCode,
				subject_id,
				test_date,
				total_marks,
				portion || '',
				chapter || '',
				created_by,
				cleanClassName,
				cleanBoard,
				duration_minutes || null,
				registration_end_date || null,
				writing_allowed_till || null
			]
		);

		const studentsForNotification = await client.query(
			`
			SELECT DISTINCT s.roll_no
			FROM students s
			JOIN student_subjects ss
				ON UPPER(TRIM(ss.roll_no)) =
				   UPPER(TRIM(s.roll_no))
			WHERE TRIM(s.class) = TRIM($1)
			  AND UPPER(TRIM(s.board)) =
				  UPPER(TRIM($2))
			  AND ss.subject_id = $3
			`,
			[
				cleanClassName,
				cleanBoard,
				Number(subject_id)
			]
		);

		const eventKey = [
			'test-schedule',
			cleanTestCode,
			cleanClassName.toUpperCase(),
			cleanBoard.toUpperCase()
		].join(':');

		const notificationTitle = 'New test scheduled';

		const notificationMessage =
			`Test ${cleanTestCode} has been scheduled`;

		const eventResult = await client.query(
			`
			INSERT INTO notification_events (
				event_key,
				module_name,
				class_name,
				board,
				title,
				message
			)
			VALUES ($1, $2, $3, $4, $5, $6)
			ON CONFLICT (event_key) DO NOTHING
			RETURNING id
			`,
			[
				eventKey,
				'test-schedule',
				cleanClassName,
				cleanBoard,
				notificationTitle,
				notificationMessage
			]
		);

		const shouldNotify = eventResult.rowCount > 0;

		if (shouldNotify) {
			for (const student of studentsForNotification.rows) {
				await client.query(
					`
					INSERT INTO student_notifications (
						roll_no,
						module_name,
						message
					)
					VALUES ($1, $2, $3)
					`,
					[
						student.roll_no,
						'test-schedule',
						notificationMessage
					]
				);
			}
		}

		await client.query('COMMIT');

		let pushSuccessCount = 0;
		let pushFailureCount = 0;

		if (shouldNotify) {
			const pushResults = await Promise.allSettled(
				studentsForNotification.rows.map(
					(student) =>
						sendPushToStudent(
							student.roll_no,
							notificationTitle,
							notificationMessage,
							{
								module_name: 'test-schedule',
								roll_no: student.roll_no,
								test_code: cleanTestCode
							}
						)
				)
			);

			for (const result of pushResults) {
				if (result.status === 'fulfilled') {
					pushSuccessCount +=
						result.value.successCount || 0;

					pushFailureCount +=
						result.value.failureCount || 0;
				} else {
					pushFailureCount += 1;

					console.error(
						'Test notification failed:',
						result.reason
					);
				}
			}
		}

		return res.json({
			message: 'Test posted successfully',
			test: insertResult.rows[0],
			notification: {
				sent: shouldNotify,
				targetedStudents:
					studentsForNotification.rows.length,
				successCount: pushSuccessCount,
				failureCount: pushFailureCount
			}
		});
	} catch (err) {
		try {
			await client.query('ROLLBACK');
		} catch (rollbackError) {
			console.error(
				'POST /post-test rollback error:',
				rollbackError
			);
		}

		console.error('POST /post-test error:', err);

		if (err.code === '23505') {
			return res.status(400).json({
				error: 'Test code already exists'
			});
		}

		return res.status(500).json({
			error: 'Failed to create test',
			details: err.message
		});
	} finally {
		client.release();
	}
});
/* =========================================================
	FACULTY MANAGEMENT
	========================================================= */
app.get('/faculty', async (req, res) => {
	try {
		const result = await pool.query(`
			SELECT
				f.faculty_id,
				f.name,
				f.role_id,
				fr.role_name,
				f.phone,
				f.email,
				f.password,
				f.employment_type,
				f.date_of_joining
			FROM faculty f
			LEFT JOIN faculty_roles fr ON f.role_id = fr.role_id
			ORDER BY f.faculty_id ASC
		`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /faculty error:', err);
		res.status(500).json({ error: 'Failed to fetch faculty list' });
	}
});

app.get('/faculty-roles', async (req, res) => {
	try {
		const result = await pool.query(`
			SELECT role_id, role_name
			FROM faculty_roles
			ORDER BY role_id ASC
		`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /faculty-roles error:', err);
		res.status(500).json({ error: 'Failed to fetch faculty roles' });
	}
});
app.get('/subjects', async (req, res) => {
	try {
		const result = await pool.query(`
			SELECT
				subject_id,
				subject_name
			FROM subjects
			ORDER BY subject_id ASC
		`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /subjects error:', err);

		res.status(500).json({
			error: 'Failed to fetch subjects',
			details: err.message
		});
	}
});

app.post('/faculty', async (req, res) => {
	const {
		faculty_id,
		name,
		role_id,
		phone,
		email,
		password,
		employment_type,
		date_of_joining
	} = req.body;

	if (
		!faculty_id ||
		!name ||
		!role_id ||
		!phone ||
		!email ||
		!password ||
		!employment_type ||
		!date_of_joining
	) {
		return res.status(400).json({ error: 'All fields are required' });
	}

	try {
		const existingFaculty = await pool.query(
			`SELECT faculty_id FROM faculty WHERE faculty_id = $1`,
			[faculty_id]
		);

		if (existingFaculty.rows.length > 0) {
			return res.status(400).json({ error: 'Faculty ID already exists' });
		}

		const roleCheck = await pool.query(
			`SELECT role_id FROM faculty_roles WHERE role_id = $1`,
			[role_id]
		);

		if (roleCheck.rows.length === 0) {
			return res.status(400).json({ error: 'Selected role does not exist' });
		}

		const result = await pool.query(
			`
			INSERT INTO faculty (
				faculty_id,
				name,
				role_id,
				phone,
				email,
				password,
				employment_type,
				date_of_joining
			)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
			RETURNING *
			`,
			[
				faculty_id,
				name,
				role_id,
				phone,
				email,
				password,
				employment_type,
				date_of_joining
			]
		);

		res.status(201).json({
			message: 'Faculty added successfully',
			faculty: result.rows[0]
		});
	} catch (err) {
		console.error('POST /faculty error:', err);

		if (err.code === '23505') {
			return res.status(400).json({ error: 'Duplicate faculty entry' });
		}

		res.status(500).json({ error: 'Failed to add faculty' });
	}
});

app.put('/faculty/:faculty_id', async (req, res) => {
	const { faculty_id } = req.params;

	const {
		name,
		role_id,
		phone,
		email,
		password,
		employment_type,
		date_of_joining
	} = req.body;

	if (!name || !role_id || !phone || !email || !employment_type || !date_of_joining) {
		return res.status(400).json({
			error: 'Name, role, phone, email, employment type and date of joining are required'
		});
	}

	try {
		const existingFaculty = await pool.query(
			`SELECT * FROM faculty WHERE faculty_id = $1`,
			[faculty_id]
		);

		if (existingFaculty.rows.length === 0) {
			return res.status(404).json({ error: 'Faculty not found' });
		}

		const roleCheck = await pool.query(
			`SELECT role_id FROM faculty_roles WHERE role_id = $1`,
			[role_id]
		);

		if (roleCheck.rows.length === 0) {
			return res.status(400).json({ error: 'Selected role does not exist' });
		}

		let result;

		if (password && password.trim() !== '') {
			result = await pool.query(
				`
				UPDATE faculty
				SET name = $1,
					role_id = $2,
					phone = $3,
					email = $4,
					password = $5,
					employment_type = $6,
					date_of_joining = $7
				WHERE faculty_id = $8
				RETURNING *
				`,
				[
					name,
					role_id,
					phone,
					email,
					password,
					employment_type,
					date_of_joining,
					faculty_id
				]
			);
		} else {
			result = await pool.query(
				`
				UPDATE faculty
				SET name = $1,
					role_id = $2,
					phone = $3,
					email = $4,
					employment_type = $5,
					date_of_joining = $6
				WHERE faculty_id = $7
				RETURNING *
				`,
				[
					name,
					role_id,
					phone,
					email,
					employment_type,
					date_of_joining,
					faculty_id
				]
			);
		}

		res.json({
			message: 'Faculty updated successfully',
			faculty: result.rows[0]
		});
	} catch (err) {
		console.error('PUT /faculty/:faculty_id error:', err);
		res.status(500).json({ error: 'Failed to update faculty' });
	}
});

app.delete('/faculty/:faculty_id', async (req, res) => {
	const { faculty_id } = req.params;

	const client = await pool.connect();

	try {
		await client.query('BEGIN');

		const existingFaculty = await client.query(
			`SELECT * FROM faculty WHERE faculty_id = $1`,
			[ faculty_id ]
		);

		if (existingFaculty.rows.length === 0) {
			await client.query('ROLLBACK');
			return res.status(404).json({ error: 'Faculty not found' });
		}

		await client.query(
			`DELETE FROM faculty_notifications WHERE faculty_id = $1`,
			[ faculty_id ]
		);

		await client.query(
			`DELETE FROM faculty_tasks WHERE faculty_id = $1 OR assigned_by = $1`,
			[ faculty_id ]
		);

		await client.query(
			`DELETE FROM faculty WHERE faculty_id = $1`,
			[ faculty_id ]
		);

		await client.query('COMMIT');

		res.json({ message: 'Faculty deleted successfully' });
	} catch (err) {
		await client.query('ROLLBACK');
		console.error('DELETE /faculty/:faculty_id error:', err);
		res.status(500).json({
			error: 'Failed to delete faculty',
			details: err.message
		});
	} finally {
		client.release();
	}
});

/* Read-only directory for existing IA students used by the Test Batch mobile screen. */
app.get('/test-batch/students-view', async (req, res) => {
  const search = String(req.query.search || '').trim();
  const values = [];
  let where = "WHERE UPPER(TRIM(s.roll_no)) ~ '^IA[0-9]+$'";
  if (search) {
    values.push(`%${search}%`);
    where += ` AND (s.roll_no ILIKE $1 OR s.name ILIKE $1)`;
  }

  try {
    const result = await pool.query(
      `SELECT
         s.roll_no,
         s.name,
         s.class,
         s.board,
         COALESCE((
           SELECT STRING_AGG(DISTINCT TRIM(sub.subject_name), ', ' ORDER BY TRIM(sub.subject_name))
           FROM public.student_subjects ss
           JOIN public.subjects sub ON sub.subject_id = ss.subject_id
           WHERE UPPER(TRIM(ss.roll_no)) = UPPER(TRIM(s.roll_no))
         ), '') AS subjects
       FROM public.students s
       ${where}
       ORDER BY s.roll_no ASC`,
      values
    );
    return res.json({ students: result.rows });
  } catch (error) {
    console.error('GET /test-batch/students-view error:', error);
    return res.status(500).json({ error: 'Failed to fetch IA students' });
  }
});

app.get('/students', async (req, res) => {
  const { class: className, board, subject_id } = req.query;

  try {
    let query = `
      SELECT DISTINCT
        s.roll_no,
        s.name,
        s.class,
        s.board,
        s.phone,
        s.email,
        s.school_name,
        s.academic_year_from,
        s.academic_year_to,
        s.password,
        s.mode_of_education
      FROM students s
      INNER JOIN student_subjects ss
        ON UPPER(TRIM(ss.roll_no)) = UPPER(TRIM(s.roll_no))
      WHERE 1=1
    `;

    const values = [];

    if (className) {
      values.push(className);
      query += ` AND TRIM(s.class) = TRIM($${values.length})`;
    }

    if (board) {
      values.push(board);
      query += ` AND UPPER(TRIM(s.board)) = UPPER(TRIM($${values.length}))`;
    }

    if (subject_id) {
      values.push(Number(subject_id));
      query += ` AND ss.subject_id = $${values.length}`;
    }

    query += ` ORDER BY s.roll_no ASC`;

    const result = await pool.query(query, values);
    res.json(result.rows);
  } catch (err) {
    console.error('GET /students error:', err);
    res.status(500).json({ error: 'Failed to fetch students' });
  }
});

app.get('/students-by-class/:class', async (req, res) => {
	const studentClass = req.params.class;

	try {
		const result = await pool.query(
			`
		SELECT roll_no, name
		FROM students
		WHERE class = $1
		ORDER BY roll_no ASC
		`,
			[ studentClass ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /students-by-class/:class error:', err);
		res.status(500).json({ error: 'Database error' });
	}
});
app.get('/students/last-roll-number', async (req, res) => {
	try {
		const result = await pool.query(`
			SELECT roll_no
			FROM students
			WHERE UPPER(TRIM(roll_no)) ~ '^IA[0-9]+$'
			ORDER BY CAST(SUBSTRING(UPPER(TRIM(roll_no)) FROM 3) AS BIGINT) DESC
			LIMIT 1
		`);
		return res.json({ last_roll_no: result.rows[0]?.roll_no ?? null });
	} catch (err) {
		console.error('GET /students/last-roll-number error:', err);
		return res.status(500).json({ error: 'Failed to fetch the last student roll number' });
	}
});

app.get('/students/:value', async (req, res) => {
	const { value } = req.params;
	const upperValue = String(value).toUpperCase();

	try {
		if (upperValue.startsWith('IA') || upperValue.startsWith('IG')) {
			const studentResult = await pool.query(
				`
			SELECT
			s.roll_no,
			s.name,
			s.class,
			s.board,
			s.mode_of_education,
			s.phone,
			s.email,
			s.school_name,
			s.password,
			COALESCE(f.total_fee, 0) AS total_fee,
			COALESCE(f.fee_paid, 0) AS fee_paid,
			f.next_due
			FROM students s
			LEFT JOIN fees f ON s.roll_no = f.roll_no
			WHERE UPPER(TRIM(s.roll_no)) = UPPER(TRIM($1))
			`,
				[ upperValue ]
			);

			if (studentResult.rows.length === 0) {
				return res.status(404).json({ error: 'Student not found' });
			}

			const subjectsResult = await pool.query(
				`
			SELECT
			ss.subject_id,
			sub.subject_name
			FROM student_subjects ss
			JOIN subjects sub ON ss.subject_id = sub.subject_id
			WHERE UPPER(TRIM(ss.roll_no)) = UPPER(TRIM($1))
			ORDER BY ss.subject_id ASC
			`,
				[ upperValue ]
			);

			return res.json({
				...studentResult.rows[0],
				subjects: subjectsResult.rows
			});
		}

		const classResult = await pool.query(
			`
		SELECT roll_no, name
		FROM students
		WHERE class = $1
		ORDER BY roll_no ASC
		`,
			[ value ]
		);

		return res.json(classResult.rows);
	} catch (err) {
		console.error('GET /students/:value error:', err);
		res.status(500).json({
			error: 'Failed to fetch student data',
			details: err.message
		});
	}
});
async function generateNextStudentRollNo(client) {
	const result = await client.query(`
		SELECT roll_no
		FROM students
		WHERE UPPER(TRIM(roll_no)) LIKE 'IA%'
		ORDER BY CAST(REGEXP_REPLACE(roll_no, '\\D', '', 'g') AS INTEGER) DESC
		LIMIT 1
	`);

	if (result.rows.length === 0) {
		return 'IA001';
	}

	const lastRoll = String(result.rows[0].roll_no || '').toUpperCase().trim();
	const lastNumber = Number(lastRoll.replace('IA', ''));

	return `IA${String(lastNumber + 1).padStart(3, '0')}`;
}

app.post('/students', async (req, res) => {
	const client = await pool.connect();

	try {
		const {
			roll_no,
			name,
			class: className,
			board,
			mode_of_education,
			phone,
			email,
			school_name,
			password,
			subject_ids,
			total_fee,
			fee_paid,
			next_due,
			test_writing_day
		} = req.body;

		if (!name || !className || !board || !mode_of_education || !phone || !email || !school_name) {
			return res.status(400).json({
				error: 'All basic student fields are required'
			});
		}

		if (!Array.isArray(subject_ids) || subject_ids.length === 0) {
			return res.status(400).json({
				error: 'At least one subject must be selected'
			});
		}

		const normalizedTestWritingDay = test_writing_day == null || String(test_writing_day).trim() === ''
			? null
			: String(test_writing_day).trim();
		if (normalizedTestWritingDay && !['Sunday', 'Monday', 'Tuesday'].includes(normalizedTestWritingDay)) {
			return res.status(400).json({ error: 'test_writing_day must be Sunday, Monday, or Tuesday' });
		}

		await client.query('BEGIN');

		const requestedRollNo = String(roll_no || '').trim().toUpperCase();
		if (requestedRollNo && !/^IA[0-9]+$/.test(requestedRollNo)) {
			return res.status(400).json({ error: 'Student roll number must use the IA prefix followed by digits' });
		}
		const newRoll = requestedRollNo || await generateNextStudentRollNo(client);
		const finalPassword = password && String(password).trim() !== '' ? String(password).trim() : newRoll;

		await client.query(
			`
		INSERT INTO students (
			roll_no,
			name,
			class,
			board,
			mode_of_education,
			phone,
			email,
			school_name,
			password,
			test_writing_day
		)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
		`,
			[
				newRoll,
				String(name).trim(),
				String(className).trim(),
				String(board).trim(),
				String(mode_of_education).trim(),
				String(phone).trim(),
				String(email).trim(),
				String(school_name).trim(),
				finalPassword,
				normalizedTestWritingDay
			]
		);

		for (const subjectId of subject_ids) {
			const subjectCheck = await client.query(`SELECT subject_id FROM subjects WHERE subject_id = $1`, [
				subjectId
			]);

			if (subjectCheck.rows.length === 0) {
				await client.query('ROLLBACK');
				return res.status(400).json({
					error: `Subject ${subjectId} does not exist`
				});
			}

			await client.query(
				`
			INSERT INTO student_subjects (roll_no, subject_id)
			VALUES ($1,$2)
			`,
				[ newRoll, Number(subjectId) ]
			);
		}

		await client.query(
			`
		INSERT INTO fees (
			roll_no,
			total_fee,
			fee_paid,
			next_due
		)
		VALUES ($1,$2,$3,$4)
		`,
			[
				newRoll,
				total_fee === '' || total_fee === undefined || total_fee === null ? 0 : Number(total_fee),
				fee_paid === '' || fee_paid === undefined || fee_paid === null ? 0 : Number(fee_paid),
				next_due || null
			]
		);

		await client.query('COMMIT');

		res.status(201).json({
			message: 'Student added successfully',
			roll_no: newRoll
		});
	} catch (err) {
		await client.query('ROLLBACK');
		console.error('POST /students error:', err);

		if (err.code === '23505') {
			return res.status(400).json({ error: 'Duplicate student entry' });
		}

		res.status(500).json({
			error: 'Failed to add student',
			details: err.message
		});
	} finally {
		client.release();
	}
});
app.put('/students/:roll_no', async (req, res) => {
	const client = await pool.connect();

	try {
		const oldRollNo = String(req.params.roll_no).trim().toUpperCase();

		const {
			roll_no,
			name,
			class: className,
			board,
			mode_of_education,
			phone,
			email,
			school_name,
			password,
			subject_ids,
			total_fee,
			fee_paid,
			next_due
		} = req.body;

		if (
			!roll_no ||
			!name ||
			!className ||
			!board ||
			!mode_of_education ||
			!phone ||
			!email ||
			!school_name ||
			!password
		) {
			return res.status(400).json({
				error: 'All basic student fields are required'
			});
		}

		if (!Array.isArray(subject_ids) || subject_ids.length === 0) {
			return res.status(400).json({
				error: 'At least one subject must be selected'
			});
		}

		await client.query('BEGIN');

		const existingStudent = await client.query(
			`SELECT * FROM students WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`,
			[ oldRollNo ]
		);

		if (existingStudent.rows.length === 0) {
			await client.query('ROLLBACK');
			return res.status(404).json({ error: 'Student not found' });
		}

		const newRollNo = String(roll_no).trim().toUpperCase();

		if (oldRollNo !== newRollNo) {
			const duplicateCheck = await client.query(
				`SELECT roll_no FROM students WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`,
				[ newRollNo ]
			);

			if (duplicateCheck.rows.length > 0) {
				await client.query('ROLLBACK');
				return res.status(400).json({ error: 'New roll number already exists' });
			}

			await client.query(`UPDATE student_subjects SET roll_no = $1 WHERE roll_no = $2`, [ newRollNo, oldRollNo ]);
			await client.query(`UPDATE fees SET roll_no = $1 WHERE roll_no = $2`, [ newRollNo, oldRollNo ]);
			await client.query(`UPDATE attendance SET roll_no = $1 WHERE roll_no = $2`, [ newRollNo, oldRollNo ]);
			await client.query(`UPDATE marks SET roll_no = $1 WHERE roll_no = $2`, [ newRollNo, oldRollNo ]);
		}

		await client.query(
			`
		UPDATE students
		SET
			roll_no = $1,
			name = $2,
			class = $3,
			board = $4,
			mode_of_education = $5,
			phone = $6,
			email = $7,
			school_name = $8,
			password = $9
		WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($10))
		`,
			[
				newRollNo,
				String(name).trim(),
				String(className).trim(),
				String(board).trim(),
				String(mode_of_education).trim(),
				String(phone).trim(),
				String(email).trim(),
				String(school_name).trim(),
				String(password).trim(),
				oldRollNo
			]
		);

		await client.query(`DELETE FROM student_subjects WHERE roll_no = $1`, [ newRollNo ]);

		for (const subjectId of subject_ids) {
			const subjectCheck = await client.query(`SELECT subject_id FROM subjects WHERE subject_id = $1`, [
				subjectId
			]);

			if (subjectCheck.rows.length === 0) {
				await client.query('ROLLBACK');
				return res.status(400).json({
					error: `Subject ${subjectId} does not exist`
				});
			}

			await client.query(
				`
			INSERT INTO student_subjects (roll_no, subject_id)
			VALUES ($1,$2)
			`,
				[ newRollNo, Number(subjectId) ]
			);
		}

		const feeCheck = await client.query(`SELECT roll_no FROM fees WHERE roll_no = $1`, [ newRollNo ]);

		if (feeCheck.rows.length > 0) {
			await client.query(
				`
			UPDATE fees
			SET total_fee = $1,
				fee_paid = $2,
				next_due = $3
			WHERE roll_no = $4
			`,
				[
					total_fee === '' || total_fee === undefined || total_fee === null ? 0 : Number(total_fee),
					fee_paid === '' || fee_paid === undefined || fee_paid === null ? 0 : Number(fee_paid),
					next_due || null,
					newRollNo
				]
			);
		} else {
			await client.query(
				`
			INSERT INTO fees (
			roll_no,
			total_fee,
			fee_paid,
			next_due
			)
			VALUES ($1,$2,$3,$4)
			`,
				[
					newRollNo,
					total_fee === '' || total_fee === undefined || total_fee === null ? 0 : Number(total_fee),
					fee_paid === '' || fee_paid === undefined || fee_paid === null ? 0 : Number(fee_paid),
					next_due || null
				]
			);
		}

		await client.query('COMMIT');

		res.json({ message: 'Student updated successfully' });
	} catch (err) {
		await client.query('ROLLBACK');
		console.error('PUT /students/:roll_no error:', err);
		res.status(500).json({
			error: 'Failed to update student',
			details: err.message
		});
	} finally {
		client.release();
	}
});

app.delete('/students/:roll_no', async (req, res) => {
	const client = await pool.connect();
	const { roll_no } = req.params;

	try {
		await client.query('BEGIN');

		const existingStudent = await client.query(
			`SELECT * FROM students WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`,
			[ roll_no ]
		);

		if (existingStudent.rows.length === 0) {
			await client.query('ROLLBACK');
			return res.status(404).json({ error: 'Student not found' });
		}

		await client.query(`DELETE FROM student_subjects WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`, [ roll_no ]);
		await client.query(`DELETE FROM fees WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`, [ roll_no ]);
		await client.query(`DELETE FROM attendance WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`, [ roll_no ]);
		await client.query(`DELETE FROM marks WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`, [ roll_no ]);
		await client.query(`DELETE FROM students WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`, [ roll_no ]);

		await client.query('COMMIT');

		res.json({ message: 'Student deleted successfully' });
	} catch (err) {
		await client.query('ROLLBACK');
		console.error('DELETE /students/:roll_no error:', err);
		res.status(500).json({
			error: 'Failed to delete student',
			details: err.message
		});
	} finally {
		client.release();
	}
});

app.get('/student-class-board-options', async (req, res) => {
	try {
		const result = await pool.query(`
		SELECT DISTINCT class, board
		FROM students
		ORDER BY board, class
		`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /student-class-board-options error:', err);
		res.status(500).json({ error: 'Failed to fetch class/board options' });
	}
});
/* =========================================================
	FACULTY TASKS
	========================================================= */

async function ensureDailyTasksForToday() {
	const today = new Date().toISOString().slice(0, 10);

	const templates = await pool.query(`
			SELECT *
			FROM faculty_tasks
			WHERE task_type = 'Daily'
			AND parent_daily_task_id IS NULL
		`);

	for (const template of templates.rows) {
		const existing = await pool.query(
			`
				SELECT id
				FROM faculty_tasks
				WHERE parent_daily_task_id = $1
				AND task_date = $2
				LIMIT 1
				`,
			[ template.id, today ]
		);

		if (existing.rows.length === 0) {
			await pool.query(
				`
					INSERT INTO faculty_tasks (
						faculty_id,
						faculty_name,
						class_name,
						subject_name,
						total_test_note,
						other_tasks,
						due_date,
						priority,
						assigned_by,
						task_type,
						parent_daily_task_id,
						task_date,
						is_completed,
						completed_at
					)
					VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Daily',$10,$11,FALSE,NULL)
					`,
				[
					template.faculty_id,
					template.faculty_name,
					template.class_name,
					template.subject_name || '',
					template.total_test_note || '',
					template.other_tasks || '',
					today,
					template.priority || 'Medium',
					template.assigned_by,
					template.id,
					today
				]
			);
		}
	}
}

app.get('/faculty-tasks/:facultyId', async (req, res) => {
	const { facultyId } = req.params;

	try {
		await cleanupCompletedTasks();
		await ensureDailyTasksForToday();

		const result = await pool.query(
			`
				SELECT
					id,
					faculty_id,
					faculty_name,
					class_name,
					subject_name,
					total_test_note,
					other_tasks,
					due_date,
					priority,
					is_completed,
					completed_at,
					assigned_by,
					created_at,
					task_type,
					parent_daily_task_id,
					task_date
				FROM faculty_tasks
				WHERE faculty_id = $1
	AND (
		task_type = 'Weekly'
		OR task_type IS NULL
		OR (
		task_type = 'Daily'
		AND parent_daily_task_id IS NOT NULL
		AND is_completed = FALSE
		)
	)
				ORDER BY created_at DESC
				`,
			[ facultyId ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /faculty-tasks/:facultyId error:', err);
		res.status(500).json({
			error: 'Failed to fetch faculty tasks',
			details: err.message
		});
	}
});

app.get('/faculty-tasks-all', async (req, res) => {
	const loginFacultyId = req.query.loginFacultyId;

	try {
		if (![ 'IG001', 'IG002' ].includes(loginFacultyId)) {
			return res.status(403).json({
				error: 'Only IG001 and IG002 can view all faculty tasks'
			});
		}

		await cleanupCompletedTasks();

		const result = await pool.query(`
				SELECT
					id,
					faculty_id,
					faculty_name,
					class_name,
					subject_name,
					total_test_note,
					other_tasks,
					due_date,
					priority,
					is_completed,
					completed_at,
					assigned_by,
					created_at,
					task_type,
					parent_daily_task_id,
					task_date
				FROM faculty_tasks
				WHERE task_type = 'Weekly'
				OR task_type IS NULL
				ORDER BY created_at DESC
			`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /faculty-tasks-all error:', err);
		res.status(500).json({
			error: 'Failed to fetch all faculty tasks',
			details: err.message
		});
	}
});

app.get('/faculty-daily-tasks-all', async (req, res) => {
	const loginFacultyId = req.query.loginFacultyId;

	try {
		if (![ 'IG001', 'IG002' ].includes(loginFacultyId)) {
			return res.status(403).json({
				error: 'Only IG001 and IG002 can view all faculty daily tasks'
			});
		}

		await ensureDailyTasksForToday();

		const today = new Date().toISOString().slice(0, 10);

		const result = await pool.query(
			`
				SELECT
					id,
					faculty_id,
					faculty_name,
					class_name,
					subject_name,
					total_test_note,
					other_tasks,
					due_date,
					priority,
					is_completed,
					completed_at,
					assigned_by,
					created_at,
					task_type,
					parent_daily_task_id,
					task_date
				FROM faculty_tasks
				WHERE task_type = 'Daily'
				AND parent_daily_task_id IS NOT NULL
				AND task_date = $1
				ORDER BY faculty_id ASC, created_at DESC
				`,
			[ today ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /faculty-daily-tasks-all error:', err);
		res.status(500).json({
			error: 'Failed to fetch daily tasks',
			details: err.message
		});
	}
});

app.post('/faculty-tasks', async (req, res) => {
	const {
		loginFacultyId,
		faculty_id,
		faculty_name,
		class_name,
		subject_name,
		total_test_note,
		other_tasks,
		due_date,
		priority,
		task_type
	} = req.body;

	try {
		if (!faculty_id || !faculty_name || !class_name) {
			return res.status(400).json({
				error: 'Faculty Name and Class are required'
			});
		}

		if (!subject_name && !other_tasks) {
			return res.status(400).json({
				error: 'Please select Test Code or enter Other Tasks'
			});
		}

		if (![ 'IG001', 'IG002' ].includes(loginFacultyId)) {
			return res.status(403).json({
				error: 'Only IG001 and IG002 can assign tasks'
			});
		}

		const finalTaskType = task_type === 'Daily' ? 'Daily' : 'Weekly';
		const today = new Date().toISOString().slice(0, 10);

		if (finalTaskType === 'Daily') {
			const templateResult = await pool.query(
				`
					INSERT INTO faculty_tasks (
						faculty_id,
						faculty_name,
						class_name,
						subject_name,
						total_test_note,
						other_tasks,
						due_date,
						priority,
						assigned_by,
						task_type,
						parent_daily_task_id,
						task_date
					)
					VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,$8,'Daily',NULL,NULL)
					RETURNING *
					`,
				[
					faculty_id,
					faculty_name,
					class_name,
					subject_name || '',
					total_test_note || '',
					other_tasks || '',
					priority || 'Medium',
					loginFacultyId
				]
			);

			const template = templateResult.rows[0];

			const todayTaskResult = await pool.query(
				`
					INSERT INTO faculty_tasks (
						faculty_id,
						faculty_name,
						class_name,
						subject_name,
						total_test_note,
						other_tasks,
						due_date,
						priority,
						assigned_by,
						task_type,
						parent_daily_task_id,
						task_date,
						is_completed,
						completed_at
					)
					VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Daily',$10,$11,FALSE,NULL)
					RETURNING *
					`,
				[
					faculty_id,
					faculty_name,
					class_name,
					subject_name || '',
					total_test_note || '',
					other_tasks || '',
					today,
					priority || 'Medium',
					loginFacultyId,
					template.id,
					today
				]
			);

			await createFacultyNotification(pool, {
				facultyId: faculty_id,
				moduleName: 'tasks',
				message: 'A new daily task has been assigned to you.',
				title: 'New Daily Task Assigned',
				data: { module: 'tasks', task_id: todayTaskResult.rows[0].id }
			});

			return res.json({
				message: 'Daily task assigned successfully',
				task: todayTaskResult.rows[0]
			});
		}

		const result = await pool.query(
			`
				INSERT INTO faculty_tasks (
					faculty_id,
					faculty_name,
					class_name,
					subject_name,
					total_test_note,
					other_tasks,
					due_date,
					priority,
					assigned_by,
					task_type,
					parent_daily_task_id,
					task_date
				)
				VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Weekly',NULL,NULL)
				RETURNING *
				`,
			[
				faculty_id,
				faculty_name,
				class_name,
				subject_name || '',
				total_test_note || '',
				other_tasks || '',
				due_date || null,
				priority || 'Medium',
				loginFacultyId
			]
		);
		await createFacultyNotification(pool, {
			facultyId: faculty_id,
			moduleName: 'tasks',
			message: 'A new weekly task has been assigned to you.',
			title: 'New Weekly Task Assigned',
			data: { module: 'tasks', task_id: result.rows[0].id }
		});
		res.json({
			message: 'Task assigned successfully',
			task: result.rows[0]
		});
	} catch (err) {
		console.error('POST /faculty-tasks error:', err);
		res.status(500).json({
			error: 'Failed to assign task',
			details: err.message
		});
	}
});

app.put('/faculty-tasks/:id', async (req, res) => {
	const { id } = req.params;
	const { is_completed, faculty_id, faculty_name, action } = req.body;

	try {
		let result;

		if (action === 'edit') {
			const loginFacultyId = String(req.body.loginFacultyId || '').trim().toUpperCase();
			const updatedFacultyId = String(faculty_id || '').trim().toUpperCase();
			const updatedFacultyName = String(faculty_name || '').trim();
			const className = String(req.body.class_name || '').trim();
			const taskType = req.body.task_type === 'Daily' ? 'Daily' : 'Weekly';

			if (!['IG001', 'IG002'].includes(loginFacultyId)) {
				return res.status(403).json({ error: 'Only IG001 and IG002 can edit faculty tasks' });
			}

			if (!updatedFacultyId || !updatedFacultyName || !className) {
				return res.status(400).json({ error: 'Faculty Name and Class are required' });
			}

			if (taskType === 'Weekly' && !req.body.due_date) {
				return res.status(400).json({ error: 'Due Date is required for weekly tasks' });
			}

			result = await pool.query(
				`
					UPDATE faculty_tasks
					SET faculty_id = $1,
						faculty_name = $2,
						class_name = $3,
						subject_name = $4,
						total_test_note = $5,
						other_tasks = $6,
						due_date = CASE WHEN $9 = 'Daily' THEN due_date ELSE $7::date END,
						priority = $8
					WHERE id = $10
					RETURNING *
				`,
				[
					updatedFacultyId,
					updatedFacultyName,
					className,
					String(req.body.subject_name || ''),
					String(req.body.total_test_note || ''),
					String(req.body.other_tasks || ''),
					req.body.due_date || null,
					taskType === 'Daily' ? 'High' : (req.body.priority || 'Medium'),
					taskType,
					id
				]
			);
		} else if (faculty_id && faculty_name) {
			result = await pool.query(
				`
					UPDATE faculty_tasks
					SET faculty_id = $1,
						faculty_name = $2,
						is_completed = FALSE,
						completed_at = NULL
					WHERE id = $3
					RETURNING *
					`,
				[ faculty_id, faculty_name, id ]
			);
		} else if (typeof is_completed === 'boolean') {
			result = await pool.query(
				`
					UPDATE faculty_tasks
					SET is_completed = $1,
						completed_at = CASE
						WHEN $1 = TRUE THEN CURRENT_TIMESTAMP
						ELSE NULL
						END
					WHERE id = $2
					RETURNING *
					`,
				[ is_completed, id ]
			);
		} else {
			return res.status(400).json({
				error: 'No valid update data provided'
			});
		}

		if (result.rowCount === 0) {
			return res.status(404).json({ error: 'Task not found' });
		}
		const updatedTask = result.rows[0];

		if (action === 'edit') {
			try {
				await createFacultyNotification(pool, {
					facultyId: updatedTask.faculty_id,
					moduleName: 'tasks',
					message: 'Your assigned task has been updated by admin.',
					title: 'Task Updated',
					data: {
						module: 'tasks',
						taskId: updatedTask.id,
						event: 'task-updated'
					}
				});
			} catch (notificationError) {
				console.error('Faculty task edit notification failed:', notificationError);
			}
		}

		if (action !== 'edit' && updatedTask.is_completed === true) {
			const moduleName = updatedTask.task_type === 'Daily' ? 'daily-tasks' : 'all-tasks';

			const message =
				updatedTask.task_type === 'Daily'
					? `${updatedTask.faculty_name} completed a daily task`
					: `${updatedTask.faculty_name} completed a weekly task`;

			await pool.query(
				`
		INSERT INTO faculty_notifications
		(faculty_id, module_name, message)
		VALUES ($1, $2, $3), ($4, $5, $6)
		`,
				[ 'IG001', moduleName, message, 'IG002', moduleName, message ]
			);
		}
		res.json(updatedTask);
	} catch (err) {
		console.error('PUT /faculty-tasks/:id error:', err);
		res.status(500).json({
			error: 'Failed to update task',
			details: err.message
		});
	}
});

app.delete('/faculty-tasks/:id', async (req, res) => {
	const { id } = req.params;
	const loginFacultyId = req.query.loginFacultyId;

	try {
		if (![ 'IG001', 'IG002' ].includes(loginFacultyId)) {
			return res.status(403).json({
				error: 'Only IG001 and IG002 can delete faculty tasks'
			});
		}

		const taskResult = await pool.query(
			`
			SELECT id, parent_daily_task_id, task_type
			FROM faculty_tasks
			WHERE id = $1
			`,
			[ id ]
		);

		if (taskResult.rows.length === 0) {
			return res.status(404).json({ error: 'Task not found' });
		}

		const task = taskResult.rows[0];

		const deleteId = task.parent_daily_task_id ? task.parent_daily_task_id : task.id;

		const result = await pool.query(
			`
			DELETE FROM faculty_tasks
			WHERE id = $1
			   OR parent_daily_task_id = $1
			RETURNING *
			`,
			[ deleteId ]
		);

		res.json({
			message: 'Task deleted successfully',
			deletedCount: result.rowCount
		});
	} catch (err) {
		console.error('DELETE /faculty-tasks/:id error:', err);
		res.status(500).json({
			error: 'Failed to delete task',
			details: err.message
		});
	}
});

/* =========================================================
	ENQUIRIES
	========================================================= */
app.put('/enquiries/:id', async (req, res) => {
	const { id } = req.params;
	const { status, comment, reason } = req.body;
	const normalizedStatus = String(status || '').trim();
	const normalizedReason = String(reason || '').trim();

	if (normalizedStatus.toLowerCase() === 'pending' && !normalizedReason) {
		return res.status(400).json({
			success: false,
			error: 'A reason is required when marking an enquiry as Pending'
		});
	}

	try {
		const result = await pool.query(
			`
		UPDATE enquiries
		SET status = $1,
			comment = $2,
			reason = $3
		WHERE id = $4
		RETURNING *
		`,
			[ normalizedStatus || 'Pending', comment || null, normalizedReason || null, id ]
		);

		if (result.rowCount === 0) {
			return res.status(404).json({
				success: false,
				error: 'Enquiry not found'
			});
		}

		res.json({
			success: true,
			message: 'Enquiry updated successfully',
			enquiry: result.rows[0]
		});
	} catch (err) {
		console.error('PUT /enquiries/:id error:', err);
		res.status(500).json({
			success: false,
			error: 'Failed to update enquiry'
		});
	}
});

app.delete('/enquiries/:id', async (req, res) => {
	const { id } = req.params;

	try {
		const result = await pool.query(
			`
		DELETE FROM enquiries
		WHERE id = $1
		RETURNING *
		`,
			[ id ]
		);

		if (result.rowCount === 0) {
			return res.status(404).json({
				success: false,
				error: 'Enquiry not found'
			});
		}

		res.json({
			success: true,
			message: 'Enquiry deleted successfully',
			deleted: result.rows[0]
		});
	} catch (err) {
		console.error('DELETE /enquiries/:id error:', err);
		res.status(500).json({
			success: false,
			error: 'Failed to delete enquiry',
			details: err.message
		});
	}
});

app.post('/enquiries', async (req, res) => {
	try {
		const {
			studentName,
			classBoard,
			schoolName,
			subjects,
			academicYearFrom,
			academicYearTo,
			modeOfEducation,
			parentName,
			mobileNumber,
			secondaryContact,
			area,
			reference
		} = req.body;

		const cleanMobile = String(mobileNumber || '').replace(/\D/g, '').trim();
		const cleanSecondary = String(secondaryContact || '').replace(/\D/g, '').trim();
		const cleanAcademicYearFrom = String(academicYearFrom || '').replace(/\D/g, '').trim();
		const cleanAcademicYearTo = String(academicYearTo || '').replace(/\D/g, '').trim();

		if (!/^\d{4}$/.test(cleanAcademicYearFrom)) {
			return res.status(400).json({
				message: 'Academic Year From must contain 4 digits'
			});
		}

		if (!/^\d{4}$/.test(cleanAcademicYearTo)) {
			return res.status(400).json({
				message: 'Academic Year To must contain 4 digits'
			});
		}

		if (Number(cleanAcademicYearTo) <= Number(cleanAcademicYearFrom)) {
			return res.status(400).json({
				message: 'Academic Year To must be greater than From'
			});
		}

		if (!/^\d{10}$/.test(cleanMobile)) {
			return res.status(400).json({
				message: 'Phone number must contain exactly 10 digits'
			});
		}

		if (!cleanSecondary) {
			return res.status(400).json({
				message: 'Secondary contact is required'
			});
		}

		if (!/^\d{10}$/.test(cleanSecondary)) {
			return res.status(400).json({
				message: 'Secondary contact must contain exactly 10 digits'
			});
		}

		if (cleanMobile === cleanSecondary) {
			return res.status(400).json({
				message: 'Primary and Secondary contact numbers cannot be the same'
			});
		}

		const result = await pool.query(
			`
		INSERT INTO enquiries
		(
			student_name,
			mobile_number,
			class_board,
			school_name,
			subjects,
			academic_year_from,
			academic_year_to,
			parent_name,
			secondary_contact,
			area,
			mode_of_education,
			reference
		)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
		RETURNING *
		`,
			[
				studentName,
				cleanMobile,
				classBoard,
				schoolName,
				subjects,
				cleanAcademicYearFrom,
				cleanAcademicYearTo,
				parentName,
				cleanSecondary,
				area,
				modeOfEducation,
				reference || null
			]
		);

		res.status(201).json(result.rows[0]);
	} catch (err) {
		console.error('POST /enquiries error:', err);
		res.status(500).json({ message: 'Failed to submit enquiry' });
	}
});

app.get('/enquiries', async (req, res) => {
	try {
		const result = await pool.query(`
		SELECT
			enq_id,
			id,
			student_name,
			mobile_number,
			class_board,
			school_name,
			subjects,
			academic_year_from,
			academic_year_to,
			mode_of_education,
			parent_name,
			secondary_contact,
			created_at,
			status,
			comment,
			reason,
			area,
			reference
		FROM enquiries
		ORDER BY created_at DESC
		`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /enquiries error:', err);
		res.status(500).json({ error: err.message });
	}
});
/* =========================================================
	ANSWER SHEET REQUESTS
	========================================================= */
app.get('/student-answer-sheet-data/:rollNo', async (req, res) => {
	const { rollNo } = req.params;

	try {
		const studentResult = await pool.query(
			`
		SELECT roll_no, name, class, board
		FROM students
		WHERE roll_no = $1
		`,
			[ rollNo ]
		);

		if (studentResult.rows.length === 0) {
			return res.status(404).json({ error: 'Student not found' });
		}

		const student = studentResult.rows[0];

		const testsResult = await pool.query(
			`
		SELECT test_code, test_date, subject_id, total_marks, portion
		FROM tests
		WHERE class = $1 AND board = $2
		ORDER BY test_date DESC, test_code ASC
		`,
			[ student.class, student.board ]
		);

		res.json({
			student,
			tests: testsResult.rows
		});
	} catch (error) {
		console.error('GET /student-answer-sheet-data/:rollNo error:', error);
		res.status(500).json({
			error: 'Server error while fetching data'
		});
	}
});

app.post('/answer-sheet-requests', async (req, res) => {
	const { roll_no, test_code, requested_phone } = req.body;

	try {
		if (!roll_no || !test_code || !requested_phone) {
			return res.status(400).json({
				error: 'roll_no, test_code and requested_phone are required'
			});
		}

		const cleanPhone = String(requested_phone).replace(/\D/g, '').trim();

		if (!/^\d{10}$/.test(cleanPhone)) {
			return res.status(400).json({
				error: 'Phone number must contain exactly 10 digits'
			});
		}

		const studentResult = await pool.query(
			`
		SELECT roll_no, name, class, board
		FROM students
		WHERE roll_no = $1
		`,
			[ roll_no ]
		);

		if (studentResult.rows.length === 0) {
			return res.status(404).json({ error: 'Student not found' });
		}

		const student = studentResult.rows[0];

		const validTestResult = await pool.query(
			`
		SELECT test_code
		FROM tests
		WHERE test_code = $1
			AND class = $2
			AND board = $3
		`,
			[ test_code, student.class, student.board ]
		);

		if (validTestResult.rows.length === 0) {
			return res.status(400).json({
				error: 'Selected test code is not valid for this student'
			});
		}

		const duplicateResult = await pool.query(
			`
		SELECT id
		FROM answer_sheet_requests
		WHERE roll_no = $1
			AND test_code = $2
			AND status = 'Pending'
		`,
			[ roll_no, test_code ]
		);

		if (duplicateResult.rows.length > 0) {
			return res.status(400).json({
				error: 'You already have a pending request for this test code'
			});
		}

		const insertResult = await pool.query(
			`
		INSERT INTO answer_sheet_requests
		(
			roll_no,
			student_name,
			class_name,
			board,
			test_code,
			requested_phone,
			status
		)
		VALUES ($1,$2,$3,$4,$5,$6,'Pending')
		RETURNING *
		`,
			[ student.roll_no, student.name, student.class, student.board, test_code, cleanPhone ]
		);

		res.status(201).json({
			message: 'Answer sheet request submitted successfully',
			request: insertResult.rows[0]
		});
	} catch (error) {
		console.error('POST /answer-sheet-requests error:', error);
		res.status(500).json({
			error: 'Server error while saving request'
		});
	}
});

app.get('/answer-sheet-requests', async (req, res) => {
	try {
		const result = await pool.query(`
		SELECT *
		FROM answer_sheet_requests
		ORDER BY requested_at DESC
		`);

		res.json(result.rows);
	} catch (error) {
		console.error('GET /answer-sheet-requests error:', error);
		res.status(500).json({
			error: 'Server error while fetching requests',
			details: error.message
		});
	}
});

app.put('/answer-sheet-requests/:id', async (req, res) => {
	const { id } = req.params;
	const { status } = req.body;

	try {
		if (!status) {
			return res.status(400).json({ error: 'status is required' });
		}

		const result = await pool.query(
			`
		UPDATE answer_sheet_requests
		SET status = $1
		WHERE id = $2
		RETURNING *
		`,
			[ status, id ]
		);

		if (result.rows.length === 0) {
			return res.status(404).json({ error: 'Request not found' });
		}

		res.json({
			message: 'Request updated successfully',
			request: result.rows[0]
		});
	} catch (error) {
		console.error('PUT /answer-sheet-requests/:id error:', error);
		res.status(500).json({
			error: 'Server error while updating request'
		});
	}
});

app.delete('/answer-sheet-requests/:id', async (req, res) => {
	const { id } = req.params;

	try {
		const result = await pool.query(
			`
		DELETE FROM answer_sheet_requests
		WHERE id = $1
		RETURNING *
		`,
			[ id ]
		);

		if (result.rows.length === 0) {
			return res.status(404).json({ error: 'Request not found' });
		}

		res.json({
			message: 'Request completed and deleted successfully',
			deletedRequest: result.rows[0]
		});
	} catch (error) {
		console.error('DELETE /answer-sheet-requests/:id error:', error);
		res.status(500).json({
			error: 'Server error while deleting request',
			details: error.message
		});
	}
});

/* =========================================================
	REGISTERED STUDENTS REPORT
	========================================================= */

	app.get('/registered-students', async (req, res) => {
	const { className, board, date } = req.query;

	try {
		await pool.query(`
			DELETE FROM test_registrations
			WHERE test_date < CURRENT_DATE
		`);

		let query = `
			SELECT
				tr.id,
				tr.roll_no,
				tr.student_name,
				TRIM(tr.class) AS class,
				TRIM(tr.board) AS board,
				tr.test_code,
				TO_CHAR(tr.test_date, 'YYYY-MM-DD') AS test_date,
				TO_CHAR(tr.writing_date, 'YYYY-MM-DD') AS writing_date,
				tr.slot_start,
				tr.slot_end,
				tr.duration_minutes,
				COALESCE(s.subject_name, 'Unknown') AS subject_name,
				st.academic_year_from,
				st.academic_year_to
			FROM test_registrations tr
			LEFT JOIN subjects s
				ON tr.subject_id = s.subject_id
			LEFT JOIN students st
				ON UPPER(TRIM(st.roll_no)) = UPPER(TRIM(tr.roll_no))
			WHERE 1=1
		`;

		const values = [];
		let index = 1;

		if (className) {
			query += ` AND TRIM(tr.class) = TRIM($${index})`;
			values.push(className);
			index++;
		}

		if (board) {
			query += ` AND UPPER(TRIM(tr.board)) = UPPER(TRIM($${index}))`;
			values.push(board);
			index++;
		}

		if (date) {
			query += ` AND tr.test_date = $${index}`;
			values.push(date);
			index++;
		}

		query += `
			ORDER BY
				tr.test_date ASC,
				tr.writing_date ASC NULLS LAST,
				tr.class ASC,
				tr.roll_no ASC
		`;

		const result = await pool.query(query, values);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /registered-students error:', err);
		res.status(500).json({
			error: 'Failed to fetch registered students',
			details: err.message
		});
	}
});
app.put('/posted-tests/:testCode', async (req, res) => {
	const { testCode } = req.params;

	const {
		test_code,
		subject_id,
		test_date,
		total_marks,
		portion,
		class_name,
		board,
		duration_minutes,
		registration_end_date,
		writing_allowed_till
	} = req.body;

	try {
		const result = await pool.query(
			`
UPDATE tests
SET
    subject_id = $1,
    test_date = $2,
    total_marks = $3,
    portion = $4,
    chapter = $5,
    class = $6,
    board = $7,
    duration_minutes = $8,
    registration_end_date = $9,
    writing_allowed_till = $10
WHERE UPPER(TRIM(test_code)) = UPPER(TRIM($11))
RETURNING *
      `,
			[
				subject_id,
				test_date,
				total_marks,
				portion,
				class_name,
				board,
				duration_minutes,
				registration_end_date,
				writing_allowed_till,
				testCode
			]
		);

		if (result.rows.length === 0) {
			return res.status(404).json({ error: 'Test not found' });
		}

		res.json({ message: 'Test updated successfully', test: result.rows[0] });
	} catch (err) {
		console.error('PUT /posted-tests/:testCode error:', err);
		res.status(500).json({ error: 'Failed to update test' });
	}
});
app.get('/faculty-roles', async (req, res) => {
	try {
		const result = await pool.query(`
			SELECT role_id, role_name
			FROM faculty_roles
			ORDER BY role_id ASC
		`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /faculty-roles error:', err);
		res.status(500).json({ error: 'Failed to fetch faculty roles' });
	}
});
app.get('/attendance-students', async (req, res) => {
  const {
    date,
    class: className,
    board,
    subject_id
  } = req.query;

  if (!date) {
    return res.status(400).json({
      error: 'date is required'
    });
  }

  try {
    const dayOfWeek = new Date(date).getDay();

    // ==========================
    // SUNDAY MODE
    // ==========================
    if (dayOfWeek === 0) {
      const result = await pool.query(
        `
        SELECT
          roll_no,
          student_name AS name,
          class,
          board,
          subject_id,
          test_code
        FROM test_registrations
        WHERE writing_date = $1
        ORDER BY class, subject_id, roll_no
        `,
        [date]
      );

      return res.json({
        mode: 'sunday',
        students: result.rows
      });
    }

    // ==========================
    // WEEKDAY MODE
    // ==========================
    if (!className || !board || !subject_id) {
      return res.status(400).json({
        error: 'class, board and subject_id are required'
      });
    }

    const testCheck = await pool.query(
      `
      SELECT 1
      FROM tests
      WHERE test_date = $1
        AND TRIM(class) = TRIM($2)
        AND UPPER(TRIM(board)) = UPPER(TRIM($3))
        AND subject_id = $4
      LIMIT 1
      `,
      [date, className, board, Number(subject_id)]
    );

    // ==========================
    // TEST EXISTS
    // ==========================
    if (testCheck.rows.length > 0) {
      const registrations = await pool.query(
        `
        SELECT
          roll_no,
          student_name AS name,
          class,
          board,
          subject_id,
          test_code
        FROM test_registrations
        WHERE writing_date = $1
          AND TRIM(class) = TRIM($2)
          AND UPPER(TRIM(board)) = UPPER(TRIM($3))
          AND subject_id = $4
        ORDER BY roll_no
        `,
        [date, className, board, Number(subject_id)]
      );

      return res.json({
        mode: 'test',
        students: registrations.rows
      });
    }

    // ==========================
    // NORMAL ATTENDANCE
    // ==========================
    const students = await pool.query(
      `
      SELECT DISTINCT
        s.roll_no,
        s.name,
        s.class,
        s.board,
        s.phone,
        s.email,
        s.school_name,
        s.password,
        s.mode_of_education
      FROM students s
      INNER JOIN student_subjects ss
        ON UPPER(TRIM(ss.roll_no)) = UPPER(TRIM(s.roll_no))
      WHERE TRIM(s.class) = TRIM($1)
        AND UPPER(TRIM(s.board)) = UPPER(TRIM($2))
        AND ss.subject_id = $3
      ORDER BY s.roll_no ASC
      `,
      [className, board, Number(subject_id)]
    );

    return res.json({
      mode: 'normal',
      students: students.rows
    });

  } catch (err) {
    console.error('GET /attendance-students error:', err);

    return res.status(500).json({
      error: 'Failed to load attendance students',
      details: err.message
    });
  }
});
registerRecordEditRoutes(app, pool);

/* =========================================================
	SERVER START
	========================================================= */
const PORT = process.env.PORT || 5050;

let server;
let notificationWorker;

async function ensureFacultyNotificationTaskIdColumn() {
	await pool.query(`
		ALTER TABLE faculty_notifications
		ADD COLUMN IF NOT EXISTS task_id BIGINT
	`);
}

async function startServer() {
	await ensureFacultyNotificationTaskIdColumn();
	await ensureStudentDeviceTokensTable();
	notificationWorker = createNotificationWorker({
		pool,
		sendPushToStudent
	});
	notificationWorker.start();
	server = app.listen(PORT, '0.0.0.0', () => {
		console.log(`Server running on port ${PORT}`);
	});
}

startServer().catch((error) => {
	console.error('Server startup failed:', error);
	process.exit(1);
});

async function shutdown(signal) {
	console.log(`${signal} received; shutting down`);
	if (notificationWorker) notificationWorker.stop();
	if (!server) return process.exit(0);
	server.close(async () => {
		await pool.end();
		process.exit(0);
	});
	setTimeout(() => process.exit(1), 10000).unref();
}

async function ensureStudentDeviceTokensTable() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS student_device_tokens (
            id BIGSERIAL PRIMARY KEY,
            student_id VARCHAR(100) NOT NULL,
            device_token TEXT NOT NULL UNIQUE,
            platform VARCHAR(20) NOT NULL DEFAULT 'android',
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    `);

    await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_student_device_tokens_student_id
        ON student_device_tokens (UPPER(TRIM(student_id)))
    `);
}

async function sendPushToStudent(rollNo, title, body, data = {}) {
	if (!firebaseMessaging) return { successCount: 0, failureCount: 0, disabled: true };

	const result = await pool.query(
    	`SELECT device_token AS token
    	FROM student_device_tokens
    	WHERE UPPER(TRIM(student_id)) = UPPER(TRIM($1))`,
    	[rollNo]
    );
	const tokens = result.rows.map((row) => row.token).filter(Boolean);
	if (tokens.length === 0) return { successCount: 0, failureCount: 0 };

	let successCount = 0;
	let failureCount = 0;
	for (let index = 0; index < tokens.length; index += 500) {
		const batchTokens = tokens.slice(index, index + 500);
		const response = await firebaseMessaging.sendEachForMulticast({
			tokens: batchTokens,
			notification: { title, body },
			data: Object.fromEntries(
				Object.entries(data).map(([key, value]) => [key, String(value)])
			),
			android: { priority: 'high' }
		});
		successCount += response.successCount;
		failureCount += response.failureCount;

		const invalidTokens = [];
		response.responses.forEach((item, responseIndex) => {
			if (!item.success && [
				'messaging/registration-token-not-registered',
				'messaging/invalid-registration-token'
			].includes(item.error?.code)) invalidTokens.push(batchTokens[responseIndex]);
		});
		if (invalidTokens.length > 0) {
			await pool.query(
            	`DELETE FROM student_device_tokens
            	WHERE device_token = ANY($1::text[])`,
            	[invalidTokens]
            );
		}
	}
	return { successCount, failureCount };
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
";
  if (search) {
    values.push(`%${search}%`);
    where += ` AND (s.roll_no ILIKE $1 OR s.name ILIKE $1)`;
  }

  try {
    const studentsResult = await pool.query(
      `SELECT s.roll_no, s.name, s.class, s.board
       FROM public.students s
       ${where}
       ORDER BY s.roll_no ASC`,
      values
    );
    const students = studentsResult.rows.map(row => ({ ...row, subjects: '' }));
    if (students.length) {
      try {
        const rolls = students.map(row => row.roll_no);
        const subjectsResult = await pool.query(
          `SELECT UPPER(TRIM(ss.roll_no)) AS roll_no,
                  STRING_AGG(DISTINCT TRIM(sub.subject_name), ', ' ORDER BY TRIM(sub.subject_name)) AS subjects
           FROM public.student_subjects ss
           JOIN public.subjects sub ON sub.subject_id = ss.subject_id
           WHERE UPPER(TRIM(ss.roll_no)) = ANY($1::text[])
           GROUP BY UPPER(TRIM(ss.roll_no))`,
          [rolls]
        );
        const subjectsByRoll = new Map(
          subjectsResult.rows.map(row => [row.roll_no, row.subjects || ''])
        );
        for (const student of students) {
          student.subjects = subjectsByRoll.get(String(student.roll_no).toUpperCase().trim()) || '';
        }
      } catch (subjectError) {
        console.warn('IA student subjects unavailable for directory:', subjectError.code || subjectError.message);
      }
    }
    return res.json({ students });
  } catch (error) {
    console.error('GET /test-batch/students-view error:', error);
    return res.status(500).json({ error: 'Failed to fetch IA students' });
  }
});

app.get('/students', async (req, res) => {
  const { class: className, board, subject_id } = req.query;

  try {
    let query = `
      SELECT DISTINCT
        s.roll_no,
        s.name,
        s.class,
        s.board,
        s.phone,
        s.email,
        s.school_name,
        s.academic_year_from,
        s.academic_year_to,
        s.password,
        s.mode_of_education
      FROM students s
      INNER JOIN student_subjects ss
        ON UPPER(TRIM(ss.roll_no)) = UPPER(TRIM(s.roll_no))
      WHERE 1=1
    `;

    const values = [];

    if (className) {
      values.push(className);
      query += ` AND TRIM(s.class) = TRIM($${values.length})`;
    }

    if (board) {
      values.push(board);
      query += ` AND UPPER(TRIM(s.board)) = UPPER(TRIM($${values.length}))`;
    }

    if (subject_id) {
      values.push(Number(subject_id));
      query += ` AND ss.subject_id = $${values.length}`;
    }

    query += ` ORDER BY s.roll_no ASC`;

    const result = await pool.query(query, values);
    res.json(result.rows);
  } catch (err) {
    console.error('GET /students error:', err);
    res.status(500).json({ error: 'Failed to fetch students' });
  }
});

app.get('/students-by-class/:class', async (req, res) => {
	const studentClass = req.params.class;

	try {
		const result = await pool.query(
			`
		SELECT roll_no, name
		FROM students
		WHERE class = $1
		ORDER BY roll_no ASC
		`,
			[ studentClass ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /students-by-class/:class error:', err);
		res.status(500).json({ error: 'Database error' });
	}
});
app.get('/students/last-roll-number', async (req, res) => {
	try {
		const result = await pool.query(`
			SELECT roll_no
			FROM students
			WHERE UPPER(TRIM(roll_no)) ~ '^IA[0-9]+$'
			ORDER BY CAST(SUBSTRING(UPPER(TRIM(roll_no)) FROM 3) AS BIGINT) DESC
			LIMIT 1
		`);
		return res.json({ last_roll_no: result.rows[0]?.roll_no ?? null });
	} catch (err) {
		console.error('GET /students/last-roll-number error:', err);
		return res.status(500).json({ error: 'Failed to fetch the last student roll number' });
	}
});

app.get('/students/:value', async (req, res) => {
	const { value } = req.params;
	const upperValue = String(value).toUpperCase();

	try {
		if (upperValue.startsWith('IA') || upperValue.startsWith('IG')) {
			const studentResult = await pool.query(
				`
			SELECT
			s.roll_no,
			s.name,
			s.class,
			s.board,
			s.mode_of_education,
			s.phone,
			s.email,
			s.school_name,
			s.password,
			COALESCE(f.total_fee, 0) AS total_fee,
			COALESCE(f.fee_paid, 0) AS fee_paid,
			f.next_due
			FROM students s
			LEFT JOIN fees f ON s.roll_no = f.roll_no
			WHERE UPPER(TRIM(s.roll_no)) = UPPER(TRIM($1))
			`,
				[ upperValue ]
			);

			if (studentResult.rows.length === 0) {
				return res.status(404).json({ error: 'Student not found' });
			}

			const subjectsResult = await pool.query(
				`
			SELECT
			ss.subject_id,
			sub.subject_name
			FROM student_subjects ss
			JOIN subjects sub ON ss.subject_id = sub.subject_id
			WHERE UPPER(TRIM(ss.roll_no)) = UPPER(TRIM($1))
			ORDER BY ss.subject_id ASC
			`,
				[ upperValue ]
			);

			return res.json({
				...studentResult.rows[0],
				subjects: subjectsResult.rows
			});
		}

		const classResult = await pool.query(
			`
		SELECT roll_no, name
		FROM students
		WHERE class = $1
		ORDER BY roll_no ASC
		`,
			[ value ]
		);

		return res.json(classResult.rows);
	} catch (err) {
		console.error('GET /students/:value error:', err);
		res.status(500).json({
			error: 'Failed to fetch student data',
			details: err.message
		});
	}
});
async function generateNextStudentRollNo(client) {
	const result = await client.query(`
		SELECT roll_no
		FROM students
		WHERE UPPER(TRIM(roll_no)) LIKE 'IA%'
		ORDER BY CAST(REGEXP_REPLACE(roll_no, '\\D', '', 'g') AS INTEGER) DESC
		LIMIT 1
	`);

	if (result.rows.length === 0) {
		return 'IA001';
	}

	const lastRoll = String(result.rows[0].roll_no || '').toUpperCase().trim();
	const lastNumber = Number(lastRoll.replace('IA', ''));

	return `IA${String(lastNumber + 1).padStart(3, '0')}`;
}

app.post('/students', async (req, res) => {
	const client = await pool.connect();

	try {
		const {
			roll_no,
			name,
			class: className,
			board,
			mode_of_education,
			phone,
			email,
			school_name,
			password,
			subject_ids,
			total_fee,
			fee_paid,
			next_due,
			test_writing_day
		} = req.body;

		if (!name || !className || !board || !mode_of_education || !phone || !email || !school_name) {
			return res.status(400).json({
				error: 'All basic student fields are required'
			});
		}

		if (!Array.isArray(subject_ids) || subject_ids.length === 0) {
			return res.status(400).json({
				error: 'At least one subject must be selected'
			});
		}

		const normalizedTestWritingDay = test_writing_day == null || String(test_writing_day).trim() === ''
			? null
			: String(test_writing_day).trim();
		if (normalizedTestWritingDay && !['Sunday', 'Monday', 'Tuesday'].includes(normalizedTestWritingDay)) {
			return res.status(400).json({ error: 'test_writing_day must be Sunday, Monday, or Tuesday' });
		}

		await client.query('BEGIN');

		const requestedRollNo = String(roll_no || '').trim().toUpperCase();
		if (requestedRollNo && !/^IA[0-9]+$/.test(requestedRollNo)) {
			return res.status(400).json({ error: 'Student roll number must use the IA prefix followed by digits' });
		}
		const newRoll = requestedRollNo || await generateNextStudentRollNo(client);
		const finalPassword = password && String(password).trim() !== '' ? String(password).trim() : newRoll;

		await client.query(
			`
		INSERT INTO students (
			roll_no,
			name,
			class,
			board,
			mode_of_education,
			phone,
			email,
			school_name,
			password,
			test_writing_day
		)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
		`,
			[
				newRoll,
				String(name).trim(),
				String(className).trim(),
				String(board).trim(),
				String(mode_of_education).trim(),
				String(phone).trim(),
				String(email).trim(),
				String(school_name).trim(),
				finalPassword,
				normalizedTestWritingDay
			]
		);

		for (const subjectId of subject_ids) {
			const subjectCheck = await client.query(`SELECT subject_id FROM subjects WHERE subject_id = $1`, [
				subjectId
			]);

			if (subjectCheck.rows.length === 0) {
				await client.query('ROLLBACK');
				return res.status(400).json({
					error: `Subject ${subjectId} does not exist`
				});
			}

			await client.query(
				`
			INSERT INTO student_subjects (roll_no, subject_id)
			VALUES ($1,$2)
			`,
				[ newRoll, Number(subjectId) ]
			);
		}

		await client.query(
			`
		INSERT INTO fees (
			roll_no,
			total_fee,
			fee_paid,
			next_due
		)
		VALUES ($1,$2,$3,$4)
		`,
			[
				newRoll,
				total_fee === '' || total_fee === undefined || total_fee === null ? 0 : Number(total_fee),
				fee_paid === '' || fee_paid === undefined || fee_paid === null ? 0 : Number(fee_paid),
				next_due || null
			]
		);

		await client.query('COMMIT');

		res.status(201).json({
			message: 'Student added successfully',
			roll_no: newRoll
		});
	} catch (err) {
		await client.query('ROLLBACK');
		console.error('POST /students error:', err);

		if (err.code === '23505') {
			return res.status(400).json({ error: 'Duplicate student entry' });
		}

		res.status(500).json({
			error: 'Failed to add student',
			details: err.message
		});
	} finally {
		client.release();
	}
});
app.put('/students/:roll_no', async (req, res) => {
	const client = await pool.connect();

	try {
		const oldRollNo = String(req.params.roll_no).trim().toUpperCase();

		const {
			roll_no,
			name,
			class: className,
			board,
			mode_of_education,
			phone,
			email,
			school_name,
			password,
			subject_ids,
			total_fee,
			fee_paid,
			next_due
		} = req.body;

		if (
			!roll_no ||
			!name ||
			!className ||
			!board ||
			!mode_of_education ||
			!phone ||
			!email ||
			!school_name ||
			!password
		) {
			return res.status(400).json({
				error: 'All basic student fields are required'
			});
		}

		if (!Array.isArray(subject_ids) || subject_ids.length === 0) {
			return res.status(400).json({
				error: 'At least one subject must be selected'
			});
		}

		await client.query('BEGIN');

		const existingStudent = await client.query(
			`SELECT * FROM students WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`,
			[ oldRollNo ]
		);

		if (existingStudent.rows.length === 0) {
			await client.query('ROLLBACK');
			return res.status(404).json({ error: 'Student not found' });
		}

		const newRollNo = String(roll_no).trim().toUpperCase();

		if (oldRollNo !== newRollNo) {
			const duplicateCheck = await client.query(
				`SELECT roll_no FROM students WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`,
				[ newRollNo ]
			);

			if (duplicateCheck.rows.length > 0) {
				await client.query('ROLLBACK');
				return res.status(400).json({ error: 'New roll number already exists' });
			}

			await client.query(`UPDATE student_subjects SET roll_no = $1 WHERE roll_no = $2`, [ newRollNo, oldRollNo ]);
			await client.query(`UPDATE fees SET roll_no = $1 WHERE roll_no = $2`, [ newRollNo, oldRollNo ]);
			await client.query(`UPDATE attendance SET roll_no = $1 WHERE roll_no = $2`, [ newRollNo, oldRollNo ]);
			await client.query(`UPDATE marks SET roll_no = $1 WHERE roll_no = $2`, [ newRollNo, oldRollNo ]);
		}

		await client.query(
			`
		UPDATE students
		SET
			roll_no = $1,
			name = $2,
			class = $3,
			board = $4,
			mode_of_education = $5,
			phone = $6,
			email = $7,
			school_name = $8,
			password = $9
		WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($10))
		`,
			[
				newRollNo,
				String(name).trim(),
				String(className).trim(),
				String(board).trim(),
				String(mode_of_education).trim(),
				String(phone).trim(),
				String(email).trim(),
				String(school_name).trim(),
				String(password).trim(),
				oldRollNo
			]
		);

		await client.query(`DELETE FROM student_subjects WHERE roll_no = $1`, [ newRollNo ]);

		for (const subjectId of subject_ids) {
			const subjectCheck = await client.query(`SELECT subject_id FROM subjects WHERE subject_id = $1`, [
				subjectId
			]);

			if (subjectCheck.rows.length === 0) {
				await client.query('ROLLBACK');
				return res.status(400).json({
					error: `Subject ${subjectId} does not exist`
				});
			}

			await client.query(
				`
			INSERT INTO student_subjects (roll_no, subject_id)
			VALUES ($1,$2)
			`,
				[ newRollNo, Number(subjectId) ]
			);
		}

		const feeCheck = await client.query(`SELECT roll_no FROM fees WHERE roll_no = $1`, [ newRollNo ]);

		if (feeCheck.rows.length > 0) {
			await client.query(
				`
			UPDATE fees
			SET total_fee = $1,
				fee_paid = $2,
				next_due = $3
			WHERE roll_no = $4
			`,
				[
					total_fee === '' || total_fee === undefined || total_fee === null ? 0 : Number(total_fee),
					fee_paid === '' || fee_paid === undefined || fee_paid === null ? 0 : Number(fee_paid),
					next_due || null,
					newRollNo
				]
			);
		} else {
			await client.query(
				`
			INSERT INTO fees (
			roll_no,
			total_fee,
			fee_paid,
			next_due
			)
			VALUES ($1,$2,$3,$4)
			`,
				[
					newRollNo,
					total_fee === '' || total_fee === undefined || total_fee === null ? 0 : Number(total_fee),
					fee_paid === '' || fee_paid === undefined || fee_paid === null ? 0 : Number(fee_paid),
					next_due || null
				]
			);
		}

		await client.query('COMMIT');

		res.json({ message: 'Student updated successfully' });
	} catch (err) {
		await client.query('ROLLBACK');
		console.error('PUT /students/:roll_no error:', err);
		res.status(500).json({
			error: 'Failed to update student',
			details: err.message
		});
	} finally {
		client.release();
	}
});

app.delete('/students/:roll_no', async (req, res) => {
	const client = await pool.connect();
	const { roll_no } = req.params;

	try {
		await client.query('BEGIN');

		const existingStudent = await client.query(
			`SELECT * FROM students WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`,
			[ roll_no ]
		);

		if (existingStudent.rows.length === 0) {
			await client.query('ROLLBACK');
			return res.status(404).json({ error: 'Student not found' });
		}

		await client.query(`DELETE FROM student_subjects WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`, [ roll_no ]);
		await client.query(`DELETE FROM fees WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`, [ roll_no ]);
		await client.query(`DELETE FROM attendance WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`, [ roll_no ]);
		await client.query(`DELETE FROM marks WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`, [ roll_no ]);
		await client.query(`DELETE FROM students WHERE UPPER(TRIM(roll_no)) = UPPER(TRIM($1))`, [ roll_no ]);

		await client.query('COMMIT');

		res.json({ message: 'Student deleted successfully' });
	} catch (err) {
		await client.query('ROLLBACK');
		console.error('DELETE /students/:roll_no error:', err);
		res.status(500).json({
			error: 'Failed to delete student',
			details: err.message
		});
	} finally {
		client.release();
	}
});

app.get('/student-class-board-options', async (req, res) => {
	try {
		const result = await pool.query(`
		SELECT DISTINCT class, board
		FROM students
		ORDER BY board, class
		`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /student-class-board-options error:', err);
		res.status(500).json({ error: 'Failed to fetch class/board options' });
	}
});
/* =========================================================
	FACULTY TASKS
	========================================================= */

async function ensureDailyTasksForToday() {
	const today = new Date().toISOString().slice(0, 10);

	const templates = await pool.query(`
			SELECT *
			FROM faculty_tasks
			WHERE task_type = 'Daily'
			AND parent_daily_task_id IS NULL
		`);

	for (const template of templates.rows) {
		const existing = await pool.query(
			`
				SELECT id
				FROM faculty_tasks
				WHERE parent_daily_task_id = $1
				AND task_date = $2
				LIMIT 1
				`,
			[ template.id, today ]
		);

		if (existing.rows.length === 0) {
			await pool.query(
				`
					INSERT INTO faculty_tasks (
						faculty_id,
						faculty_name,
						class_name,
						subject_name,
						total_test_note,
						other_tasks,
						due_date,
						priority,
						assigned_by,
						task_type,
						parent_daily_task_id,
						task_date,
						is_completed,
						completed_at
					)
					VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Daily',$10,$11,FALSE,NULL)
					`,
				[
					template.faculty_id,
					template.faculty_name,
					template.class_name,
					template.subject_name || '',
					template.total_test_note || '',
					template.other_tasks || '',
					today,
					template.priority || 'Medium',
					template.assigned_by,
					template.id,
					today
				]
			);
		}
	}
}

app.get('/faculty-tasks/:facultyId', async (req, res) => {
	const { facultyId } = req.params;

	try {
		await cleanupCompletedTasks();
		await ensureDailyTasksForToday();

		const result = await pool.query(
			`
				SELECT
					id,
					faculty_id,
					faculty_name,
					class_name,
					subject_name,
					total_test_note,
					other_tasks,
					due_date,
					priority,
					is_completed,
					completed_at,
					assigned_by,
					created_at,
					task_type,
					parent_daily_task_id,
					task_date
				FROM faculty_tasks
				WHERE faculty_id = $1
	AND (
		task_type = 'Weekly'
		OR task_type IS NULL
		OR (
		task_type = 'Daily'
		AND parent_daily_task_id IS NOT NULL
		AND is_completed = FALSE
		)
	)
				ORDER BY created_at DESC
				`,
			[ facultyId ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /faculty-tasks/:facultyId error:', err);
		res.status(500).json({
			error: 'Failed to fetch faculty tasks',
			details: err.message
		});
	}
});

app.get('/faculty-tasks-all', async (req, res) => {
	const loginFacultyId = req.query.loginFacultyId;

	try {
		if (![ 'IG001', 'IG002' ].includes(loginFacultyId)) {
			return res.status(403).json({
				error: 'Only IG001 and IG002 can view all faculty tasks'
			});
		}

		await cleanupCompletedTasks();

		const result = await pool.query(`
				SELECT
					id,
					faculty_id,
					faculty_name,
					class_name,
					subject_name,
					total_test_note,
					other_tasks,
					due_date,
					priority,
					is_completed,
					completed_at,
					assigned_by,
					created_at,
					task_type,
					parent_daily_task_id,
					task_date
				FROM faculty_tasks
				WHERE task_type = 'Weekly'
				OR task_type IS NULL
				ORDER BY created_at DESC
			`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /faculty-tasks-all error:', err);
		res.status(500).json({
			error: 'Failed to fetch all faculty tasks',
			details: err.message
		});
	}
});

app.get('/faculty-daily-tasks-all', async (req, res) => {
	const loginFacultyId = req.query.loginFacultyId;

	try {
		if (![ 'IG001', 'IG002' ].includes(loginFacultyId)) {
			return res.status(403).json({
				error: 'Only IG001 and IG002 can view all faculty daily tasks'
			});
		}

		await ensureDailyTasksForToday();

		const today = new Date().toISOString().slice(0, 10);

		const result = await pool.query(
			`
				SELECT
					id,
					faculty_id,
					faculty_name,
					class_name,
					subject_name,
					total_test_note,
					other_tasks,
					due_date,
					priority,
					is_completed,
					completed_at,
					assigned_by,
					created_at,
					task_type,
					parent_daily_task_id,
					task_date
				FROM faculty_tasks
				WHERE task_type = 'Daily'
				AND parent_daily_task_id IS NOT NULL
				AND task_date = $1
				ORDER BY faculty_id ASC, created_at DESC
				`,
			[ today ]
		);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /faculty-daily-tasks-all error:', err);
		res.status(500).json({
			error: 'Failed to fetch daily tasks',
			details: err.message
		});
	}
});

app.post('/faculty-tasks', async (req, res) => {
	const {
		loginFacultyId,
		faculty_id,
		faculty_name,
		class_name,
		subject_name,
		total_test_note,
		other_tasks,
		due_date,
		priority,
		task_type
	} = req.body;

	try {
		if (!faculty_id || !faculty_name || !class_name) {
			return res.status(400).json({
				error: 'Faculty Name and Class are required'
			});
		}

		if (!subject_name && !other_tasks) {
			return res.status(400).json({
				error: 'Please select Test Code or enter Other Tasks'
			});
		}

		if (![ 'IG001', 'IG002' ].includes(loginFacultyId)) {
			return res.status(403).json({
				error: 'Only IG001 and IG002 can assign tasks'
			});
		}

		const finalTaskType = task_type === 'Daily' ? 'Daily' : 'Weekly';
		const today = new Date().toISOString().slice(0, 10);

		if (finalTaskType === 'Daily') {
			const templateResult = await pool.query(
				`
					INSERT INTO faculty_tasks (
						faculty_id,
						faculty_name,
						class_name,
						subject_name,
						total_test_note,
						other_tasks,
						due_date,
						priority,
						assigned_by,
						task_type,
						parent_daily_task_id,
						task_date
					)
					VALUES ($1,$2,$3,$4,$5,$6,NULL,$7,$8,'Daily',NULL,NULL)
					RETURNING *
					`,
				[
					faculty_id,
					faculty_name,
					class_name,
					subject_name || '',
					total_test_note || '',
					other_tasks || '',
					priority || 'Medium',
					loginFacultyId
				]
			);

			const template = templateResult.rows[0];

			const todayTaskResult = await pool.query(
				`
					INSERT INTO faculty_tasks (
						faculty_id,
						faculty_name,
						class_name,
						subject_name,
						total_test_note,
						other_tasks,
						due_date,
						priority,
						assigned_by,
						task_type,
						parent_daily_task_id,
						task_date,
						is_completed,
						completed_at
					)
					VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Daily',$10,$11,FALSE,NULL)
					RETURNING *
					`,
				[
					faculty_id,
					faculty_name,
					class_name,
					subject_name || '',
					total_test_note || '',
					other_tasks || '',
					today,
					priority || 'Medium',
					loginFacultyId,
					template.id,
					today
				]
			);

			await createFacultyNotification(pool, {
				facultyId: faculty_id,
				moduleName: 'tasks',
				message: 'A new daily task has been assigned to you.',
				title: 'New Daily Task Assigned',
				data: { module: 'tasks', task_id: todayTaskResult.rows[0].id }
			});

			return res.json({
				message: 'Daily task assigned successfully',
				task: todayTaskResult.rows[0]
			});
		}

		const result = await pool.query(
			`
				INSERT INTO faculty_tasks (
					faculty_id,
					faculty_name,
					class_name,
					subject_name,
					total_test_note,
					other_tasks,
					due_date,
					priority,
					assigned_by,
					task_type,
					parent_daily_task_id,
					task_date
				)
				VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'Weekly',NULL,NULL)
				RETURNING *
				`,
			[
				faculty_id,
				faculty_name,
				class_name,
				subject_name || '',
				total_test_note || '',
				other_tasks || '',
				due_date || null,
				priority || 'Medium',
				loginFacultyId
			]
		);
		await createFacultyNotification(pool, {
			facultyId: faculty_id,
			moduleName: 'tasks',
			message: 'A new weekly task has been assigned to you.',
			title: 'New Weekly Task Assigned',
			data: { module: 'tasks', task_id: result.rows[0].id }
		});
		res.json({
			message: 'Task assigned successfully',
			task: result.rows[0]
		});
	} catch (err) {
		console.error('POST /faculty-tasks error:', err);
		res.status(500).json({
			error: 'Failed to assign task',
			details: err.message
		});
	}
});

app.put('/faculty-tasks/:id', async (req, res) => {
	const { id } = req.params;
	const { is_completed, faculty_id, faculty_name, action } = req.body;

	try {
		let result;

		if (action === 'edit') {
			const loginFacultyId = String(req.body.loginFacultyId || '').trim().toUpperCase();
			const updatedFacultyId = String(faculty_id || '').trim().toUpperCase();
			const updatedFacultyName = String(faculty_name || '').trim();
			const className = String(req.body.class_name || '').trim();
			const taskType = req.body.task_type === 'Daily' ? 'Daily' : 'Weekly';

			if (!['IG001', 'IG002'].includes(loginFacultyId)) {
				return res.status(403).json({ error: 'Only IG001 and IG002 can edit faculty tasks' });
			}

			if (!updatedFacultyId || !updatedFacultyName || !className) {
				return res.status(400).json({ error: 'Faculty Name and Class are required' });
			}

			if (taskType === 'Weekly' && !req.body.due_date) {
				return res.status(400).json({ error: 'Due Date is required for weekly tasks' });
			}

			result = await pool.query(
				`
					UPDATE faculty_tasks
					SET faculty_id = $1,
						faculty_name = $2,
						class_name = $3,
						subject_name = $4,
						total_test_note = $5,
						other_tasks = $6,
						due_date = CASE WHEN $9 = 'Daily' THEN due_date ELSE $7::date END,
						priority = $8
					WHERE id = $10
					RETURNING *
				`,
				[
					updatedFacultyId,
					updatedFacultyName,
					className,
					String(req.body.subject_name || ''),
					String(req.body.total_test_note || ''),
					String(req.body.other_tasks || ''),
					req.body.due_date || null,
					taskType === 'Daily' ? 'High' : (req.body.priority || 'Medium'),
					taskType,
					id
				]
			);
		} else if (faculty_id && faculty_name) {
			result = await pool.query(
				`
					UPDATE faculty_tasks
					SET faculty_id = $1,
						faculty_name = $2,
						is_completed = FALSE,
						completed_at = NULL
					WHERE id = $3
					RETURNING *
					`,
				[ faculty_id, faculty_name, id ]
			);
		} else if (typeof is_completed === 'boolean') {
			result = await pool.query(
				`
					UPDATE faculty_tasks
					SET is_completed = $1,
						completed_at = CASE
						WHEN $1 = TRUE THEN CURRENT_TIMESTAMP
						ELSE NULL
						END
					WHERE id = $2
					RETURNING *
					`,
				[ is_completed, id ]
			);
		} else {
			return res.status(400).json({
				error: 'No valid update data provided'
			});
		}

		if (result.rowCount === 0) {
			return res.status(404).json({ error: 'Task not found' });
		}
		const updatedTask = result.rows[0];

		if (action === 'edit') {
			try {
				await createFacultyNotification(pool, {
					facultyId: updatedTask.faculty_id,
					moduleName: 'tasks',
					message: 'Your assigned task has been updated by admin.',
					title: 'Task Updated',
					data: {
						module: 'tasks',
						taskId: updatedTask.id,
						event: 'task-updated'
					}
				});
			} catch (notificationError) {
				console.error('Faculty task edit notification failed:', notificationError);
			}
		}

		if (action !== 'edit' && updatedTask.is_completed === true) {
			const moduleName = updatedTask.task_type === 'Daily' ? 'daily-tasks' : 'all-tasks';

			const message =
				updatedTask.task_type === 'Daily'
					? `${updatedTask.faculty_name} completed a daily task`
					: `${updatedTask.faculty_name} completed a weekly task`;

			await pool.query(
				`
		INSERT INTO faculty_notifications
		(faculty_id, module_name, message)
		VALUES ($1, $2, $3), ($4, $5, $6)
		`,
				[ 'IG001', moduleName, message, 'IG002', moduleName, message ]
			);
		}
		res.json(updatedTask);
	} catch (err) {
		console.error('PUT /faculty-tasks/:id error:', err);
		res.status(500).json({
			error: 'Failed to update task',
			details: err.message
		});
	}
});

app.delete('/faculty-tasks/:id', async (req, res) => {
	const { id } = req.params;
	const loginFacultyId = req.query.loginFacultyId;

	try {
		if (![ 'IG001', 'IG002' ].includes(loginFacultyId)) {
			return res.status(403).json({
				error: 'Only IG001 and IG002 can delete faculty tasks'
			});
		}

		const taskResult = await pool.query(
			`
			SELECT id, parent_daily_task_id, task_type
			FROM faculty_tasks
			WHERE id = $1
			`,
			[ id ]
		);

		if (taskResult.rows.length === 0) {
			return res.status(404).json({ error: 'Task not found' });
		}

		const task = taskResult.rows[0];

		const deleteId = task.parent_daily_task_id ? task.parent_daily_task_id : task.id;

		const result = await pool.query(
			`
			DELETE FROM faculty_tasks
			WHERE id = $1
			   OR parent_daily_task_id = $1
			RETURNING *
			`,
			[ deleteId ]
		);

		res.json({
			message: 'Task deleted successfully',
			deletedCount: result.rowCount
		});
	} catch (err) {
		console.error('DELETE /faculty-tasks/:id error:', err);
		res.status(500).json({
			error: 'Failed to delete task',
			details: err.message
		});
	}
});

/* =========================================================
	ENQUIRIES
	========================================================= */
app.put('/enquiries/:id', async (req, res) => {
	const { id } = req.params;
	const { status, comment, reason } = req.body;
	const normalizedStatus = String(status || '').trim();
	const normalizedReason = String(reason || '').trim();

	if (normalizedStatus.toLowerCase() === 'pending' && !normalizedReason) {
		return res.status(400).json({
			success: false,
			error: 'A reason is required when marking an enquiry as Pending'
		});
	}

	try {
		const result = await pool.query(
			`
		UPDATE enquiries
		SET status = $1,
			comment = $2,
			reason = $3
		WHERE id = $4
		RETURNING *
		`,
			[ normalizedStatus || 'Pending', comment || null, normalizedReason || null, id ]
		);

		if (result.rowCount === 0) {
			return res.status(404).json({
				success: false,
				error: 'Enquiry not found'
			});
		}

		res.json({
			success: true,
			message: 'Enquiry updated successfully',
			enquiry: result.rows[0]
		});
	} catch (err) {
		console.error('PUT /enquiries/:id error:', err);
		res.status(500).json({
			success: false,
			error: 'Failed to update enquiry'
		});
	}
});

app.delete('/enquiries/:id', async (req, res) => {
	const { id } = req.params;

	try {
		const result = await pool.query(
			`
		DELETE FROM enquiries
		WHERE id = $1
		RETURNING *
		`,
			[ id ]
		);

		if (result.rowCount === 0) {
			return res.status(404).json({
				success: false,
				error: 'Enquiry not found'
			});
		}

		res.json({
			success: true,
			message: 'Enquiry deleted successfully',
			deleted: result.rows[0]
		});
	} catch (err) {
		console.error('DELETE /enquiries/:id error:', err);
		res.status(500).json({
			success: false,
			error: 'Failed to delete enquiry',
			details: err.message
		});
	}
});

app.post('/enquiries', async (req, res) => {
	try {
		const {
			studentName,
			classBoard,
			schoolName,
			subjects,
			academicYearFrom,
			academicYearTo,
			modeOfEducation,
			parentName,
			mobileNumber,
			secondaryContact,
			area,
			reference
		} = req.body;

		const cleanMobile = String(mobileNumber || '').replace(/\D/g, '').trim();
		const cleanSecondary = String(secondaryContact || '').replace(/\D/g, '').trim();
		const cleanAcademicYearFrom = String(academicYearFrom || '').replace(/\D/g, '').trim();
		const cleanAcademicYearTo = String(academicYearTo || '').replace(/\D/g, '').trim();

		if (!/^\d{4}$/.test(cleanAcademicYearFrom)) {
			return res.status(400).json({
				message: 'Academic Year From must contain 4 digits'
			});
		}

		if (!/^\d{4}$/.test(cleanAcademicYearTo)) {
			return res.status(400).json({
				message: 'Academic Year To must contain 4 digits'
			});
		}

		if (Number(cleanAcademicYearTo) <= Number(cleanAcademicYearFrom)) {
			return res.status(400).json({
				message: 'Academic Year To must be greater than From'
			});
		}

		if (!/^\d{10}$/.test(cleanMobile)) {
			return res.status(400).json({
				message: 'Phone number must contain exactly 10 digits'
			});
		}

		if (!cleanSecondary) {
			return res.status(400).json({
				message: 'Secondary contact is required'
			});
		}

		if (!/^\d{10}$/.test(cleanSecondary)) {
			return res.status(400).json({
				message: 'Secondary contact must contain exactly 10 digits'
			});
		}

		if (cleanMobile === cleanSecondary) {
			return res.status(400).json({
				message: 'Primary and Secondary contact numbers cannot be the same'
			});
		}

		const result = await pool.query(
			`
		INSERT INTO enquiries
		(
			student_name,
			mobile_number,
			class_board,
			school_name,
			subjects,
			academic_year_from,
			academic_year_to,
			parent_name,
			secondary_contact,
			area,
			mode_of_education,
			reference
		)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
		RETURNING *
		`,
			[
				studentName,
				cleanMobile,
				classBoard,
				schoolName,
				subjects,
				cleanAcademicYearFrom,
				cleanAcademicYearTo,
				parentName,
				cleanSecondary,
				area,
				modeOfEducation,
				reference || null
			]
		);

		res.status(201).json(result.rows[0]);
	} catch (err) {
		console.error('POST /enquiries error:', err);
		res.status(500).json({ message: 'Failed to submit enquiry' });
	}
});

app.get('/enquiries', async (req, res) => {
	try {
		const result = await pool.query(`
		SELECT
			enq_id,
			id,
			student_name,
			mobile_number,
			class_board,
			school_name,
			subjects,
			academic_year_from,
			academic_year_to,
			mode_of_education,
			parent_name,
			secondary_contact,
			created_at,
			status,
			comment,
			reason,
			area,
			reference
		FROM enquiries
		ORDER BY created_at DESC
		`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /enquiries error:', err);
		res.status(500).json({ error: err.message });
	}
});
/* =========================================================
	ANSWER SHEET REQUESTS
	========================================================= */
app.get('/student-answer-sheet-data/:rollNo', async (req, res) => {
	const { rollNo } = req.params;

	try {
		const studentResult = await pool.query(
			`
		SELECT roll_no, name, class, board
		FROM students
		WHERE roll_no = $1
		`,
			[ rollNo ]
		);

		if (studentResult.rows.length === 0) {
			return res.status(404).json({ error: 'Student not found' });
		}

		const student = studentResult.rows[0];

		const testsResult = await pool.query(
			`
		SELECT test_code, test_date, subject_id, total_marks, portion
		FROM tests
		WHERE class = $1 AND board = $2
		ORDER BY test_date DESC, test_code ASC
		`,
			[ student.class, student.board ]
		);

		res.json({
			student,
			tests: testsResult.rows
		});
	} catch (error) {
		console.error('GET /student-answer-sheet-data/:rollNo error:', error);
		res.status(500).json({
			error: 'Server error while fetching data'
		});
	}
});

app.post('/answer-sheet-requests', async (req, res) => {
	const { roll_no, test_code, requested_phone } = req.body;

	try {
		if (!roll_no || !test_code || !requested_phone) {
			return res.status(400).json({
				error: 'roll_no, test_code and requested_phone are required'
			});
		}

		const cleanPhone = String(requested_phone).replace(/\D/g, '').trim();

		if (!/^\d{10}$/.test(cleanPhone)) {
			return res.status(400).json({
				error: 'Phone number must contain exactly 10 digits'
			});
		}

		const studentResult = await pool.query(
			`
		SELECT roll_no, name, class, board
		FROM students
		WHERE roll_no = $1
		`,
			[ roll_no ]
		);

		if (studentResult.rows.length === 0) {
			return res.status(404).json({ error: 'Student not found' });
		}

		const student = studentResult.rows[0];

		const validTestResult = await pool.query(
			`
		SELECT test_code
		FROM tests
		WHERE test_code = $1
			AND class = $2
			AND board = $3
		`,
			[ test_code, student.class, student.board ]
		);

		if (validTestResult.rows.length === 0) {
			return res.status(400).json({
				error: 'Selected test code is not valid for this student'
			});
		}

		const duplicateResult = await pool.query(
			`
		SELECT id
		FROM answer_sheet_requests
		WHERE roll_no = $1
			AND test_code = $2
			AND status = 'Pending'
		`,
			[ roll_no, test_code ]
		);

		if (duplicateResult.rows.length > 0) {
			return res.status(400).json({
				error: 'You already have a pending request for this test code'
			});
		}

		const insertResult = await pool.query(
			`
		INSERT INTO answer_sheet_requests
		(
			roll_no,
			student_name,
			class_name,
			board,
			test_code,
			requested_phone,
			status
		)
		VALUES ($1,$2,$3,$4,$5,$6,'Pending')
		RETURNING *
		`,
			[ student.roll_no, student.name, student.class, student.board, test_code, cleanPhone ]
		);

		res.status(201).json({
			message: 'Answer sheet request submitted successfully',
			request: insertResult.rows[0]
		});
	} catch (error) {
		console.error('POST /answer-sheet-requests error:', error);
		res.status(500).json({
			error: 'Server error while saving request'
		});
	}
});

app.get('/answer-sheet-requests', async (req, res) => {
	try {
		const result = await pool.query(`
		SELECT *
		FROM answer_sheet_requests
		ORDER BY requested_at DESC
		`);

		res.json(result.rows);
	} catch (error) {
		console.error('GET /answer-sheet-requests error:', error);
		res.status(500).json({
			error: 'Server error while fetching requests',
			details: error.message
		});
	}
});

app.put('/answer-sheet-requests/:id', async (req, res) => {
	const { id } = req.params;
	const { status } = req.body;

	try {
		if (!status) {
			return res.status(400).json({ error: 'status is required' });
		}

		const result = await pool.query(
			`
		UPDATE answer_sheet_requests
		SET status = $1
		WHERE id = $2
		RETURNING *
		`,
			[ status, id ]
		);

		if (result.rows.length === 0) {
			return res.status(404).json({ error: 'Request not found' });
		}

		res.json({
			message: 'Request updated successfully',
			request: result.rows[0]
		});
	} catch (error) {
		console.error('PUT /answer-sheet-requests/:id error:', error);
		res.status(500).json({
			error: 'Server error while updating request'
		});
	}
});

app.delete('/answer-sheet-requests/:id', async (req, res) => {
	const { id } = req.params;

	try {
		const result = await pool.query(
			`
		DELETE FROM answer_sheet_requests
		WHERE id = $1
		RETURNING *
		`,
			[ id ]
		);

		if (result.rows.length === 0) {
			return res.status(404).json({ error: 'Request not found' });
		}

		res.json({
			message: 'Request completed and deleted successfully',
			deletedRequest: result.rows[0]
		});
	} catch (error) {
		console.error('DELETE /answer-sheet-requests/:id error:', error);
		res.status(500).json({
			error: 'Server error while deleting request',
			details: error.message
		});
	}
});

/* =========================================================
	REGISTERED STUDENTS REPORT
	========================================================= */

	app.get('/registered-students', async (req, res) => {
	const { className, board, date } = req.query;

	try {
		await pool.query(`
			DELETE FROM test_registrations
			WHERE test_date < CURRENT_DATE
		`);

		let query = `
			SELECT
				tr.id,
				tr.roll_no,
				tr.student_name,
				TRIM(tr.class) AS class,
				TRIM(tr.board) AS board,
				tr.test_code,
				TO_CHAR(tr.test_date, 'YYYY-MM-DD') AS test_date,
				TO_CHAR(tr.writing_date, 'YYYY-MM-DD') AS writing_date,
				tr.slot_start,
				tr.slot_end,
				tr.duration_minutes,
				COALESCE(s.subject_name, 'Unknown') AS subject_name,
				st.academic_year_from,
				st.academic_year_to
			FROM test_registrations tr
			LEFT JOIN subjects s
				ON tr.subject_id = s.subject_id
			LEFT JOIN students st
				ON UPPER(TRIM(st.roll_no)) = UPPER(TRIM(tr.roll_no))
			WHERE 1=1
		`;

		const values = [];
		let index = 1;

		if (className) {
			query += ` AND TRIM(tr.class) = TRIM($${index})`;
			values.push(className);
			index++;
		}

		if (board) {
			query += ` AND UPPER(TRIM(tr.board)) = UPPER(TRIM($${index}))`;
			values.push(board);
			index++;
		}

		if (date) {
			query += ` AND tr.test_date = $${index}`;
			values.push(date);
			index++;
		}

		query += `
			ORDER BY
				tr.test_date ASC,
				tr.writing_date ASC NULLS LAST,
				tr.class ASC,
				tr.roll_no ASC
		`;

		const result = await pool.query(query, values);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /registered-students error:', err);
		res.status(500).json({
			error: 'Failed to fetch registered students',
			details: err.message
		});
	}
});
app.put('/posted-tests/:testCode', async (req, res) => {
	const { testCode } = req.params;

	const {
		test_code,
		subject_id,
		test_date,
		total_marks,
		portion,
		class_name,
		board,
		duration_minutes,
		registration_end_date,
		writing_allowed_till
	} = req.body;

	try {
		const result = await pool.query(
			`
UPDATE tests
SET
    subject_id = $1,
    test_date = $2,
    total_marks = $3,
    portion = $4,
    chapter = $5,
    class = $6,
    board = $7,
    duration_minutes = $8,
    registration_end_date = $9,
    writing_allowed_till = $10
WHERE UPPER(TRIM(test_code)) = UPPER(TRIM($11))
RETURNING *
      `,
			[
				subject_id,
				test_date,
				total_marks,
				portion,
				class_name,
				board,
				duration_minutes,
				registration_end_date,
				writing_allowed_till,
				testCode
			]
		);

		if (result.rows.length === 0) {
			return res.status(404).json({ error: 'Test not found' });
		}

		res.json({ message: 'Test updated successfully', test: result.rows[0] });
	} catch (err) {
		console.error('PUT /posted-tests/:testCode error:', err);
		res.status(500).json({ error: 'Failed to update test' });
	}
});
app.get('/faculty-roles', async (req, res) => {
	try {
		const result = await pool.query(`
			SELECT role_id, role_name
			FROM faculty_roles
			ORDER BY role_id ASC
		`);

		res.json(result.rows);
	} catch (err) {
		console.error('GET /faculty-roles error:', err);
		res.status(500).json({ error: 'Failed to fetch faculty roles' });
	}
});
app.get('/attendance-students', async (req, res) => {
  const {
    date,
    class: className,
    board,
    subject_id
  } = req.query;

  if (!date) {
    return res.status(400).json({
      error: 'date is required'
    });
  }

  try {
    const dayOfWeek = new Date(date).getDay();

    // ==========================
    // SUNDAY MODE
    // ==========================
    if (dayOfWeek === 0) {
      const result = await pool.query(
        `
        SELECT
          roll_no,
          student_name AS name,
          class,
          board,
          subject_id,
          test_code
        FROM test_registrations
        WHERE writing_date = $1
        ORDER BY class, subject_id, roll_no
        `,
        [date]
      );

      return res.json({
        mode: 'sunday',
        students: result.rows
      });
    }

    // ==========================
    // WEEKDAY MODE
    // ==========================
    if (!className || !board || !subject_id) {
      return res.status(400).json({
        error: 'class, board and subject_id are required'
      });
    }

    const testCheck = await pool.query(
      `
      SELECT 1
      FROM tests
      WHERE test_date = $1
        AND TRIM(class) = TRIM($2)
        AND UPPER(TRIM(board)) = UPPER(TRIM($3))
        AND subject_id = $4
      LIMIT 1
      `,
      [date, className, board, Number(subject_id)]
    );

    // ==========================
    // TEST EXISTS
    // ==========================
    if (testCheck.rows.length > 0) {
      const registrations = await pool.query(
        `
        SELECT
          roll_no,
          student_name AS name,
          class,
          board,
          subject_id,
          test_code
        FROM test_registrations
        WHERE writing_date = $1
          AND TRIM(class) = TRIM($2)
          AND UPPER(TRIM(board)) = UPPER(TRIM($3))
          AND subject_id = $4
        ORDER BY roll_no
        `,
        [date, className, board, Number(subject_id)]
      );

      return res.json({
        mode: 'test',
        students: registrations.rows
      });
    }

    // ==========================
    // NORMAL ATTENDANCE
    // ==========================
    const students = await pool.query(
      `
      SELECT DISTINCT
        s.roll_no,
        s.name,
        s.class,
        s.board,
        s.phone,
        s.email,
        s.school_name,
        s.password,
        s.mode_of_education
      FROM students s
      INNER JOIN student_subjects ss
        ON UPPER(TRIM(ss.roll_no)) = UPPER(TRIM(s.roll_no))
      WHERE TRIM(s.class) = TRIM($1)
        AND UPPER(TRIM(s.board)) = UPPER(TRIM($2))
        AND ss.subject_id = $3
      ORDER BY s.roll_no ASC
      `,
      [className, board, Number(subject_id)]
    );

    return res.json({
      mode: 'normal',
      students: students.rows
    });

  } catch (err) {
    console.error('GET /attendance-students error:', err);

    return res.status(500).json({
      error: 'Failed to load attendance students',
      details: err.message
    });
  }
});
registerRecordEditRoutes(app, pool);

/* =========================================================
	SERVER START
	========================================================= */
const PORT = process.env.PORT || 5050;

let server;
let notificationWorker;

async function ensureFacultyNotificationTaskIdColumn() {
	await pool.query(`
		ALTER TABLE faculty_notifications
		ADD COLUMN IF NOT EXISTS task_id BIGINT
	`);
}

async function startServer() {
	await ensureFacultyNotificationTaskIdColumn();
	await ensureStudentDeviceTokensTable();
	notificationWorker = createNotificationWorker({
		pool,
		sendPushToStudent
	});
	notificationWorker.start();
	server = app.listen(PORT, '0.0.0.0', () => {
		console.log(`Server running on port ${PORT}`);
	});
}

startServer().catch((error) => {
	console.error('Server startup failed:', error);
	process.exit(1);
});

async function shutdown(signal) {
	console.log(`${signal} received; shutting down`);
	if (notificationWorker) notificationWorker.stop();
	if (!server) return process.exit(0);
	server.close(async () => {
		await pool.end();
		process.exit(0);
	});
	setTimeout(() => process.exit(1), 10000).unref();
}

async function ensureStudentDeviceTokensTable() {
    await pool.query(`
        CREATE TABLE IF NOT EXISTS student_device_tokens (
            id BIGSERIAL PRIMARY KEY,
            student_id VARCHAR(100) NOT NULL,
            device_token TEXT NOT NULL UNIQUE,
            platform VARCHAR(20) NOT NULL DEFAULT 'android',
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    `);

    await pool.query(`
        CREATE INDEX IF NOT EXISTS idx_student_device_tokens_student_id
        ON student_device_tokens (UPPER(TRIM(student_id)))
    `);
}

async function sendPushToStudent(rollNo, title, body, data = {}) {
	if (!firebaseMessaging) return { successCount: 0, failureCount: 0, disabled: true };

	const result = await pool.query(
    	`SELECT device_token AS token
    	FROM student_device_tokens
    	WHERE UPPER(TRIM(student_id)) = UPPER(TRIM($1))`,
    	[rollNo]
    );
	const tokens = result.rows.map((row) => row.token).filter(Boolean);
	if (tokens.length === 0) return { successCount: 0, failureCount: 0 };

	let successCount = 0;
	let failureCount = 0;
	for (let index = 0; index < tokens.length; index += 500) {
		const batchTokens = tokens.slice(index, index + 500);
		const response = await firebaseMessaging.sendEachForMulticast({
			tokens: batchTokens,
			notification: { title, body },
			data: Object.fromEntries(
				Object.entries(data).map(([key, value]) => [key, String(value)])
			),
			android: { priority: 'high' }
		});
		successCount += response.successCount;
		failureCount += response.failureCount;

		const invalidTokens = [];
		response.responses.forEach((item, responseIndex) => {
			if (!item.success && [
				'messaging/registration-token-not-registered',
				'messaging/invalid-registration-token'
			].includes(item.error?.code)) invalidTokens.push(batchTokens[responseIndex]);
		});
		if (invalidTokens.length > 0) {
			await pool.query(
            	`DELETE FROM student_device_tokens
            	WHERE device_token = ANY($1::text[])`,
            	[invalidTokens]
            );
		}
	}
	return { successCount, failureCount };
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
