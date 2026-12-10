import express from 'express';
import prisma from '../config/database.js';
import { extractBearerToken, signAuthToken, verifyAuthToken } from '../utils/authToken.js';

const router = express.Router();

// ── POST /api/auth/login ─────────────────────────────────────
// Direct student login using matric number and registered email.
// Verifies the student exists in eligible_voters and creates a session.
router.post('/login', async (req, res) => {
  const matricNo = typeof req.body?.matricNo === 'string' ? req.body.matricNo.trim() : '';
  const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';

  if (!matricNo || !email) {
    return res.status(400).json({ message: 'Matric number and email are required.' });
  }

  try {
    // Check if student exists in the uploaded eligible voters list (case-insensitive for mobile keyboards)
    const student = await prisma.eligibleVoter.findFirst({
      where: { matricNo: { equals: matricNo, mode: 'insensitive' } },
    });

    if (!student) {
      return res.status(404).json({ message: 'Student not found. Contact the electoral commission.' });
    }

    // Check if email matches what the commission uploaded
    if (student.email.trim().toLowerCase() !== email.toLowerCase()) {
      return res.status(401).json({ message: 'Email does not match our records.' });
    }

    // Check if student account is active or alumni (alumni have read-only access to past elections)
    if (student.status !== 'active' && student.status !== 'alumni') {
      return res.status(403).json({ message: 'Your student account is not active.' });
    }

    // Store verified student in session
    req.session.student = {
      matricNo: student.matricNo,
      fullName: student.fullName,
      email: student.email,
      faculty: student.faculty,
      department: student.department,
      level: student.level,
      status: student.status,
    };

    // Update activeSessionId in database to prevent multiple concurrent logins
    await prisma.eligibleVoter.update({
      where: { matricNo: student.matricNo },
      data: { activeSessionId: req.sessionID },
    });

    const token = signAuthToken({
      role: 'student',
      matricNo: student.matricNo,
      sessionId: req.sessionID,
    });

    req.session.save((err) => {
      if (err) console.warn('[login] Session save warning:', err.message);
      return res.status(200).json({
        message: 'Login successful.',
        student: req.session.student,
        token,
      });
    });
  } catch (err) {
    console.error('[auth/login]', err);
    return res.status(500).json({ message: 'Internal server error.' });
  }
});

// Retired OTP endpoints — guide any cached client tabs to refresh
router.post('/request-otp', (req, res) => {
  return res.status(410).json({
    message: 'Email verification codes are no longer required. Please refresh the page and sign in directly.',
  });
});

router.post('/verify-otp', (req, res) => {
  return res.status(410).json({
    message: 'Email verification codes are no longer required. Please refresh the page and sign in directly.',
  });
});

// ── POST /api/auth/logout ────────────────────────────────────
router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    return res.status(200).json({ message: 'Logged out successfully.' });
  });
});

// ── POST /api/auth/admin-logout ───────────────────────────────
// Destroys the admin session cookie on the server
router.post('/admin-logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('connect.sid');
    return res.status(200).json({ message: 'Admin session ended.' });
  });
});

// ── POST /api/auth/admin-login ───────────────────────────────
// Commissioner / Admin login using matric number and access code
router.post('/admin-login', async (req, res) => {
  const matricNo = typeof req.body?.matricNo === 'string' ? req.body.matricNo.trim() : '';
  const accessCode = typeof req.body?.accessCode === 'string' ? req.body.accessCode.trim() : '';

  if (!matricNo || !accessCode) {
    return res.status(400).json({ message: 'Admin ID and Access Code are required.' });
  }

  const validCode = process.env.COMMISSION_CODE || 'COMMISSION2024';
  if (accessCode !== validCode) {
    return res.status(401).json({ message: 'Invalid administrative access code.' });
  }

  try {
    // Single query: find admin (case-insensitive). If the whole table is empty, auto-seed the first one.
    let admin = await prisma.admin.findFirst({
      where: { matricNo: { equals: matricNo, mode: 'insensitive' } },
    });

    if (!admin) {
      // Use a raw count to avoid a second round trip for the common case
      const count = await prisma.admin.count();
      if (count === 0) {
        admin = await prisma.admin.create({
          data: { matricNo, fullName: 'Chief Commissioner', role: 'chief_commissioner', isActive: true },
        });
        console.log(`[admin-login] Auto-created first admin: ${matricNo}`);
      } else {
        return res.status(404).json({ message: 'Admin record not found in the database.' });
      }
    }

    if (!admin.isActive) {
      return res.status(403).json({ message: 'This admin account is currently disabled.' });
    }

    req.session.admin = { matricNo: admin.matricNo, fullName: admin.fullName, role: admin.role };

    const token = signAuthToken({
      role: 'admin',
      matricNo: admin.matricNo,
      fullName: admin.fullName,
      adminRole: admin.role,
    });

    // Explicitly save session before responding so cookie is flushed
    req.session.save((err) => {
      if (err) console.warn('[admin-login] Session save warning:', err.message);
      return res.status(200).json({
        message: 'Commissioner login successful.',
        admin: req.session.admin,
        token,
      });
    });
  } catch (err) {
    console.error('[admin-login]', err);
    return res.status(500).json({ message: 'Internal server error.' });
  }
});

// ── GET /api/auth/me ─────────────────────────────────────────
// Returns the currently logged-in student's or admin's profile.
// Supports ?scope=admin|student and Authorization: Bearer <token> fallback.
router.get('/me', async (req, res) => {
  const scope = req.query.scope;
  const bearer = verifyAuthToken(extractBearerToken(req));

  const checkAdmin = async () => {
    const adminMatric = req.session?.admin?.matricNo || (bearer?.role === 'admin' ? bearer.matricNo : null);
    if (!adminMatric) return null;
    const admin = await prisma.admin.findUnique({
      where: { matricNo: adminMatric },
      select: { matricNo: true, fullName: true, role: true, isActive: true },
    });
    if (!admin || !admin.isActive) return 'invalid';
    return { matricNo: admin.matricNo, fullName: admin.fullName, role: admin.role };
  };

  const checkStudent = async () => {
    const studentMatric = req.session?.student?.matricNo || (bearer?.role === 'student' ? bearer.matricNo : null);
    const sessionId = req.session?.student ? req.sessionID : bearer?.sessionId;
    if (!studentMatric || !sessionId) return null;
    const student = await prisma.eligibleVoter.findUnique({
      where: { matricNo: studentMatric },
      select: {
        matricNo: true,
        fullName: true,
        email: true,
        faculty: true,
        department: true,
        level: true,
        activeSessionId: true,
        status: true,
      },
    });
    if (!student || (student.status !== 'active' && student.status !== 'alumni') || student.activeSessionId !== sessionId) {
      return 'invalid';
    }
    return {
      matricNo: student.matricNo,
      fullName: student.fullName,
      email: student.email,
      faculty: student.faculty,
      department: student.department,
      level: student.level,
      status: student.status,
    };
  };

  try {
    if (scope === 'admin') {
      const adminUser = await checkAdmin();
      if (adminUser && adminUser !== 'invalid') {
        return res.status(200).json({ role: 'admin', user: adminUser });
      }
      return res.status(401).json({ message: 'Admin session expired or invalid.' });
    }

    if (scope === 'student') {
      const studentUser = await checkStudent();
      if (studentUser && studentUser !== 'invalid') {
        return res.status(200).json({ role: 'student', user: studentUser });
      }
      if (studentUser === 'invalid' && req.session?.student) {
        delete req.session.student;
      }
      return res.status(401).json({ message: 'Session expired or logged in from another device.' });
    }

    // Legacy / unscoped fallback
    const studentUser = await checkStudent();
    if (studentUser && studentUser !== 'invalid') {
      return res.status(200).json({ role: 'student', user: studentUser });
    }
    const adminUser = await checkAdmin();
    if (adminUser && adminUser !== 'invalid') {
      return res.status(200).json({ role: 'admin', user: adminUser });
    }
    return res.status(401).json({ message: 'Not logged in.' });
  } catch (err) {
    console.error('[auth/me] Error checking session:', err);
    return res.status(500).json({ message: 'Internal server error.' });
  }
});

export default router;