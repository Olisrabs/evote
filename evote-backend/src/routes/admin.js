import express from 'express';
import prisma from '../config/database.js';
import { normalizePosition } from '../utils/position.js';
import { extractBearerToken, verifyAuthToken } from '../utils/authToken.js';
import { clearElectionsCache } from './elections.js';

const router = express.Router();

// ── Simple in-memory cache ────────────────────────────────────────────
const cache = {};
const getCache = (key) => {
  const entry = cache[key];
  if (entry && Date.now() - entry.ts < 30_000) return entry.data; // 30 s TTL
  return null;
};
const setCache = (key, data) => { cache[key] = { data, ts: Date.now() }; };
const clearCache = (...keys) => keys.forEach(k => delete cache[k]);

// ── requireAdmin — supports session cookie and Bearer token fallback ──
const requireAdmin = async (req, res, next) => {
  if (req.session?.admin?.matricNo) {
    req.admin = req.session.admin;
    return next();
  }

  const bearer = verifyAuthToken(extractBearerToken(req));
  if (bearer?.role === 'admin' && bearer.matricNo) {
    try {
      const admin = await prisma.admin.findUnique({
        where: { matricNo: bearer.matricNo },
        select: { matricNo: true, fullName: true, role: true, isActive: true },
      });
      if (admin && admin.isActive) {
        const adminPayload = { matricNo: admin.matricNo, fullName: admin.fullName, role: admin.role };
        req.admin = adminPayload;
        if (req.session) req.session.admin = adminPayload;
        return next();
      }
    } catch (err) {
      console.error('[requireAdmin] Bearer verification error:', err);
      return res.status(500).json({ message: 'Internal server error.' });
    }
  }

  return res.status(401).json({ message: 'Admin authentication required.' });
};

router.use(requireAdmin);

// ── GET /api/admin/elections ──────────────────────────────────────────
router.get('/elections', async (req, res) => {
  try {
    // Auto-close any active elections whose end time has passed
    const now = new Date();
    const expired = await prisma.election.findMany({
      where: { status: 'active', endsAt: { lt: now } },
      select: { id: true },
    });
    if (expired.length > 0) {
      await prisma.election.updateMany({
        where: { id: { in: expired.map(e => e.id) } },
        data: { status: 'closed' },
      });
    }

    const elections = await prisma.election.findMany({
      orderBy: { createdAt: 'desc' },
      include: { _count: { select: { candidates: true } } },
    });

    const uniqueVoters = await prisma.vote.groupBy({
      by: ['electionId', 'voterMatricNo'],
    });

    const electionsWithCounts = elections.map(el => {
      const voterCount = uniqueVoters.filter(v => v.electionId === el.id).length;
      return {
        ...el,
        voterCount
      };
    });

    return res.status(200).json({ elections: electionsWithCounts });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── POST /api/admin/elections ─────────────────────────────────────────
router.post('/elections', async (req, res) => {
  try {
    const { title, description, electionType, scopeType, scopeValue, startsAt, endsAt } = req.body;
    if (!title || !electionType) {
      return res.status(400).json({ message: 'Title and election type are required.' });
    }
    const election = await prisma.election.create({
      data: {
        title,
        description: description || null,
        electionType,
        scopeType: scopeType || null,
        scopeValue: scopeValue || null,
        startsAt: startsAt ? new Date(startsAt) : null,
        endsAt: endsAt ? new Date(endsAt) : null,
        createdBy: (req.admin || req.session.admin).matricNo,
      },
    });
    clearElectionsCache();
    return res.status(201).json({ election });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── PATCH /api/admin/elections/:id/status ────────────────────────────
router.patch('/elections/:id/status', async (req, res) => {
  try {
    const { status } = req.body;
    const allowed = ['draft', 'active', 'closed', 'cancelled'];
    if (!allowed.includes(status)) {
      return res.status(400).json({ message: 'Invalid status value.' });
    }
    const election = await prisma.election.update({
      where: { id: req.params.id },
      data: { status },
    });
    clearElectionsCache();
    return res.status(200).json({ election });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── GET /api/admin/elections/:id/candidates ───────────────────────────
router.get('/elections/:id/candidates', async (req, res) => {
  try {
    const candidates = await prisma.candidate.findMany({
      where: { electionId: req.params.id },
      orderBy: { position: 'asc' },
    });
    return res.status(200).json({ candidates });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── POST /api/admin/elections/:id/candidates ──────────────────────────
router.post('/elections/:id/candidates', async (req, res) => {
  try {
    const { studentId, fullName, position, manifesto, manifestoSummary, photoUrl } = req.body;
    if (!studentId || !fullName || !position || !manifesto || !manifestoSummary) {
      return res.status(400).json({ message: 'Student ID, full name, position, summary, and manifesto details are required.' });
    }
    if (manifestoSummary.length > 150) {
      return res.status(400).json({ message: 'Candidate summary must not exceed 150 characters.' });
    }
    const normalizedPosition = normalizePosition(position);
    const candidate = await prisma.candidate.create({
      data: {
        electionId: req.params.id,
        studentId,
        fullName,
        position: normalizedPosition,
        manifesto,
        manifestoSummary,
        photoUrl: photoUrl || '/images.jpg',
      },
    });
    clearElectionsCache();
    return res.status(201).json({ candidate });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── PATCH /api/admin/candidates/:id/disqualify ───────────────────────
router.patch('/candidates/:id/disqualify', async (req, res) => {
  try {
    const candidate = await prisma.candidate.update({
      where: { id: req.params.id },
      data: { isDisqualified: true },
    });
    clearElectionsCache();
    return res.status(200).json({ candidate });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── PATCH /api/admin/candidates/:id/reinstate ────────────────────────
router.patch('/candidates/:id/reinstate', async (req, res) => {
  try {
    const candidate = await prisma.candidate.update({
      where: { id: req.params.id },
      data: { isDisqualified: false },
    });
    clearElectionsCache();
    return res.status(200).json({ candidate });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── DELETE /api/admin/candidates/:id ─────────────────────────────────
router.delete('/candidates/:id', async (req, res) => {
  try {
    await prisma.candidate.delete({ where: { id: req.params.id } });
    clearElectionsCache();
    return res.status(200).json({ message: 'Candidate removed.' });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── GET /api/admin/elections/:id/results ─────────────────────────────
// Uses a single groupBy aggregation instead of N+1 vote.count() calls
router.get('/elections/:id/results', async (req, res) => {
  try {
    const [election, voteCounts] = await Promise.all([
      prisma.election.findUnique({
        where: { id: req.params.id },
        include: { candidates: { orderBy: { position: 'asc' } } },
      }),
      // Single aggregation query — all vote counts in one round trip
      prisma.vote.groupBy({
        by: ['candidateId'],
        where: { electionId: req.params.id },
        _count: { _all: true },
      }),
    ]);

    if (!election) {
      return res.status(404).json({ message: 'Election not found.' });
    }

    // Build a lookup map candidateId → voteCount
    const countMap = {};
    for (const row of voteCounts) {
      countMap[row.candidateId] = row._count._all;
    }

    // Group by position
    const positionMap = {};
    for (const candidate of election.candidates) {
      const normalizedPos = normalizePosition(candidate.position);
      if (!positionMap[normalizedPos]) {
        positionMap[normalizedPos] = { position: normalizedPos, totalVotes: 0, candidates: [] };
      }
      const voteCount = countMap[candidate.id] ?? 0;
      positionMap[normalizedPos].totalVotes += voteCount;
      positionMap[normalizedPos].candidates.push({ ...candidate, position: normalizedPos, voteCount });
    }

    const results = Object.values(positionMap).map(pos => ({
      ...pos,
      candidates: pos.candidates
        .sort((a, b) => b.voteCount - a.voteCount)
        .map(c => ({
          ...c,
          percentage: pos.totalVotes > 0 ? Math.round((c.voteCount / pos.totalVotes) * 1000) / 10 : 0,
        })),
    }));

    return res.status(200).json({ election, results });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── GET /api/admin/voters ─────────────────────────────────────────────
router.get('/voters', async (req, res) => {
  try {
    const { search, level, status, department, faculty } = req.query;
    const where = {};

    if (search) {
      where.OR = [
        { matricNo: { contains: search, mode: 'insensitive' } },
        { fullName: { contains: search, mode: 'insensitive' } },
      ];
    }
    if (level) {
      where.level = { contains: level, mode: 'insensitive' };
    }
    if (status) {
      where.status = status;
    }
    if (department) {
      where.department = { contains: department, mode: 'insensitive' };
    }
    if (faculty) {
      where.faculty = { contains: faculty, mode: 'insensitive' };
    }

    const [voters, total] = await Promise.all([
      prisma.eligibleVoter.findMany({ where, orderBy: { createdAt: 'desc' }, take: 100 }),
      prisma.eligibleVoter.count({ where }),
    ]);
    return res.status(200).json({ voters, total });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── PATCH /api/admin/voters/:matricNo/status ─────────────────────────
router.patch('/voters/:matricNo/status', async (req, res) => {
  try {
    const { status } = req.body;
    if (!['active', 'inactive', 'alumni'].includes(status)) {
      return res.status(400).json({ message: 'Status must be active, inactive, or alumni.' });
    }
    const voter = await prisma.eligibleVoter.update({
      where: { matricNo: req.params.matricNo },
      data: { status },
    });
    return res.status(200).json({ voter });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── POST /api/admin/voters/upload ────────────────────────────────────
// Accepts an array of student objects parsed from CSV on the frontend
router.post('/voters/upload', async (req, res) => {
  try {
    const { students } = req.body;
    if (!Array.isArray(students) || students.length === 0) {
      return res.status(400).json({ message: 'A non-empty students array is required.' });
    }

    // 1. Check for duplicate emails in the uploaded payload itself
    const localEmailMap = {};
    for (const s of students) {
      const email = s.email?.trim().toLowerCase();
      if (email) {
        if (localEmailMap[email]) {
          return res.status(400).json({
            message: `Duplicate email address found in the uploaded list: ${s.email} is shared by Matric Nos ${localEmailMap[email]} and ${s.matricNo}.`
          });
        }
        localEmailMap[email] = s.matricNo;
      }
    }

    // 2. Check for duplicate emails against other students in the database
    const emailsToCheck = students.map(s => s.email?.trim().toLowerCase()).filter(Boolean);
    const existingVoters = await prisma.eligibleVoter.findMany({
      where: {
        email: { in: emailsToCheck, mode: 'insensitive' }
      },
      select: { matricNo: true, email: true }
    });

    const dbEmailMap = {};
    for (const ev of existingVoters) {
      dbEmailMap[ev.email.toLowerCase()] = ev.matricNo;
    }

    for (const s of students) {
      const email = s.email?.trim().toLowerCase();
      if (email) {
        const existingMatric = dbEmailMap[email];
        if (existingMatric && existingMatric !== s.matricNo) {
          return res.status(400).json({
            message: `The email address '${s.email}' is already in use by another student (Matric No: ${existingMatric}).`
          });
        }
      }
    }

    // Helper to split array into chunks
    const chunkArray = (arr, size) => {
      const chunks = [];
      for (let i = 0; i < arr.length; i += size) {
        chunks.push(arr.slice(i, i + size));
      }
      return chunks;
    };

    const chunks = chunkArray(students, 5);
    const ops = [];

    // Process chunks sequentially to keep connection count low (max 5 parallel queries)
    for (const chunk of chunks) {
      const chunkOps = await Promise.allSettled(
        chunk.map((s) =>
          prisma.eligibleVoter.upsert({
            where: { matricNo: s.matricNo },
            update: { fullName: s.fullName, email: s.email, faculty: s.faculty, department: s.department, level: s.level, status: s.status || 'active' },
            create: { matricNo: s.matricNo, fullName: s.fullName, email: s.email, faculty: s.faculty, department: s.department, level: s.level, status: s.status || 'active' },
          })
        )
      );
      ops.push(...chunkOps);
    }

    const succeeded = ops.filter((r) => r.status === 'fulfilled').length;
    const rejectedOps = ops.filter((r) => r.status === 'rejected');
    const failed = rejectedOps.length;
    if (failed > 0) {
      console.error('[Voters Upload] Errors:', rejectedOps.map(r => r.reason));
    }
    return res.status(200).json({
      message: `${succeeded} students imported, ${failed} failed.`,
      succeeded,
      failed,
      errors: rejectedOps.map(r => r.reason?.message || String(r.reason))
    });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── GET /api/admin/stats ─────────────────────────────────────────────
// Cached for 30 seconds to avoid 4 DB queries on every dashboard visit
router.get('/stats', async (req, res) => {
  try {
    const cached = getCache('stats');
    if (cached) return res.status(200).json(cached);

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const [activeElections, totalVoters, votesToday, upcomingElections] = await Promise.all([
      prisma.election.count({ where: { status: 'active' } }),
      prisma.eligibleVoter.count(),
      prisma.vote.count({ where: { votedAt: { gte: today } } }),
      prisma.election.count({ where: { status: 'draft', startsAt: { gt: new Date() } } }),
    ]);
    const data = { activeElections, totalVoters, votesToday, upcomingElections };
    setCache('stats', data);
    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── GET /api/admin/departments ───────────────────────────────────────
// Lists all configured departments with their durations and graduation levels
router.get('/departments', async (req, res) => {
  try {
    const departments = await prisma.departmentConfig.findMany({
      orderBy: { department: 'asc' },
    });
    return res.status(200).json({ departments });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── POST /api/admin/departments ──────────────────────────────────────
// Upsert or edit department duration and max level
router.post('/departments', async (req, res) => {
  try {
    const { department, faculty, durationYears, maxLevel } = req.body;
    if (!department) {
      return res.status(400).json({ message: 'Department name is required.' });
    }

    const duration = parseInt(durationYears, 10) || 4;
    const maxLvl = parseInt(maxLevel, 10) || (duration * 100);

    const config = await prisma.departmentConfig.upsert({
      where: { department: department.trim() },
      update: {
        faculty: faculty ? faculty.trim() : undefined,
        durationYears: duration,
        maxLevel: maxLvl,
      },
      create: {
        department: department.trim(),
        faculty: faculty ? faculty.trim() : null,
        durationYears: duration,
        maxLevel: maxLvl,
      },
    });

    clearCache('departments');
    return res.status(200).json({ department: config, message: 'Department configuration updated successfully.' });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── GET /api/admin/academic/preview-progression ──────────────────────
// Previews how many students in each department will graduate vs advance
router.get('/academic/preview-progression', async (req, res) => {
  try {
    const [deptConfigs, activeVoters] = await Promise.all([
      prisma.departmentConfig.findMany(),
      prisma.eligibleVoter.findMany({
        where: { status: 'active' },
        select: { department: true, level: true },
      }),
    ]);

    const configMap = {};
    for (const d of deptConfigs) {
      configMap[d.department.toLowerCase().trim()] = d.maxLevel;
    }

    const deptBreakdown = {};
    let totalGraduating = 0;
    let totalAdvancing = 0;

    for (const voter of activeVoters) {
      const deptKey = (voter.department || 'Unspecified').toLowerCase().trim();
      const rawDept = voter.department || 'Unspecified';
      const maxLvl = configMap[deptKey] ?? 400; // default to 400L if unconfigured
      const voterDigits = parseInt((voter.level || '').replace(/[^0-9]/g, ''), 10) || 0;

      if (!deptBreakdown[rawDept]) {
        deptBreakdown[rawDept] = {
          department: rawDept,
          maxLevel: maxLvl,
          graduatingCount: 0,
          advancingCount: 0,
          levels: {},
        };
      }

      deptBreakdown[rawDept].levels[voter.level] = (deptBreakdown[rawDept].levels[voter.level] || 0) + 1;

      if (voterDigits >= maxLvl) {
        deptBreakdown[rawDept].graduatingCount++;
        totalGraduating++;
      } else {
        deptBreakdown[rawDept].advancingCount++;
        totalAdvancing++;
      }
    }

    return res.status(200).json({
      totalActive: activeVoters.length,
      totalGraduating,
      totalAdvancing,
      departments: Object.values(deptBreakdown).sort((a, b) => a.department.localeCompare(b.department)),
    });
  } catch (err) {
    return res.status(500).json({ message: err.message });
  }
});

// ── POST /api/admin/academic/advance-session ─────────────────────────
// Complete the current academic session:
// 1. Immutable snapshot of active voters to voter_academic_history
// 2. Department-aware graduation: students matching or exceeding department max_level -> alumni
// 3. Advance numeric level by +100 for remaining active students
router.post('/academic/advance-session', async (req, res) => {
  try {
    const { sessionName } = req.body;
    const currentYear = new Date().getFullYear();
    const resolvedSessionName = sessionName?.trim() || `${currentYear - 1}/${currentYear} Academic Session`;

    // Execute atomic transaction
    const result = await prisma.$transaction(async (tx) => {
      // 1. Audit trail snapshot of active voters before modifying
      await tx.$executeRaw`
        INSERT INTO voter_academic_history (id, matric_no, academic_session, level, status, transitioned_at)
        SELECT gen_random_uuid(), matric_no, ${resolvedSessionName}, level, status, NOW()
        FROM eligible_voters
        WHERE status = 'active';
      `;

      // 2. Department-aware graduation for configured departments
      const graduatedConfigured = await tx.$executeRaw`
        UPDATE eligible_voters v
        SET status = 'alumni', level = 'alumni'
        FROM department_configs d
        WHERE LOWER(TRIM(v.department)) = LOWER(TRIM(d.department))
          AND v.status = 'active'
          AND CAST(NULLIF(regexp_replace(v.level, '[^0-9]', '', 'g'), '') AS INTEGER) >= d.max_level;
      `;

      // 3. Fallback graduation for unconfigured departments (default 400L)
      const graduatedUnconfigured = await tx.$executeRaw`
        UPDATE eligible_voters v
        SET status = 'alumni', level = 'alumni'
        WHERE v.status = 'active'
          AND NOT EXISTS (
            SELECT 1 FROM department_configs d 
            WHERE LOWER(TRIM(v.department)) = LOWER(TRIM(d.department))
          )
          AND CAST(NULLIF(regexp_replace(v.level, '[^0-9]', '', 'g'), '') AS INTEGER) >= 400;
      `;

      // 4. Advance level for remaining active students by +100
      const advanced = await tx.$executeRaw`
        UPDATE eligible_voters
        SET level = regexp_replace(level, '[0-9]+', CAST(CAST(substring(level from '[0-9]+') AS INTEGER) + 100 AS VARCHAR))
        WHERE status = 'active' AND level ~ '[0-9]+';
      `;

      return {
        totalGraduated: graduatedConfigured + graduatedUnconfigured,
        totalAdvanced: advanced,
        session: resolvedSessionName,
      };
    });

    // Invalidate caches
    clearCache('stats', 'departments');

    return res.status(200).json({
      message: `Academic session '${result.session}' completed successfully. ${result.totalGraduated} students graduated to Alumni, and ${result.totalAdvanced} active students advanced.`,
      result,
    });
  } catch (err) {
    console.error('[Advance Session] Error:', err);
    return res.status(500).json({ message: err.message || 'Failed to complete session.' });
  }
});

export default router;