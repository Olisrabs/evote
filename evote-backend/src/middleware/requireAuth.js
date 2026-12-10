import prisma from '../config/database.js';
import { extractBearerToken, verifyAuthToken } from '../utils/authToken.js';

// Protects any route that requires a logged-in student.
// Supports both session cookies and Bearer tokens (for iOS Safari / cross-origin clients).
export const requireAuth = async (req, res, next) => {
  let matricNo = req.session?.student?.matricNo;
  let sessionId = req.sessionID;
  let studentPayload = req.session?.student || null;

  if (!matricNo) {
    const bearer = verifyAuthToken(extractBearerToken(req));
    if (bearer?.role === 'student' && bearer.matricNo && bearer.sessionId) {
      matricNo = bearer.matricNo;
      sessionId = bearer.sessionId;
    }
  }

  if (!matricNo) {
    return res.status(401).json({ message: 'You must be logged in to access this.' });
  }

  try {
    const student = await prisma.eligibleVoter.findUnique({
      where: { matricNo },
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

    if (!student || (student.status !== 'active' && student.status !== 'alumni')) {
      if (req.session?.student) req.session.destroy();
      return res.status(401).json({ message: 'Your student account is no longer active.' });
    }

    if (student.activeSessionId !== sessionId) {
      if (req.session?.student) req.session.destroy();
      return res.status(401).json({ message: 'Your session has been terminated because you logged in from another device.' });
    }

    if (!studentPayload) {
      studentPayload = {
        matricNo: student.matricNo,
        fullName: student.fullName,
        email: student.email,
        faculty: student.faculty,
        department: student.department,
        level: student.level,
        status: student.status,
      };
    }

    req.student = studentPayload;
    if (req.session && !req.session.student) {
      req.session.student = studentPayload;
    }

    next();
  } catch (err) {
    console.error('[requireAuth] Error checking session:', err);
    return res.status(500).json({ message: 'Internal server error.' });
  }
};