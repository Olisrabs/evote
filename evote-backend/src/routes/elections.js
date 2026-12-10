import express from 'express';
import prisma from '../config/database.js';
import { requireAuth } from '../middleware/requireAuth.js';
import { normalizePosition } from '../utils/position.js';

const router = express.Router();

// Short-lived in-memory cache to protect Render/Postgres from repeated election reads during active voting
const electionCache = new Map();
const photoCache = new Map();
const inFlightCache = new Map();
const inFlightPhoto = new Map();
const CACHE_TTL_MS = 30_000;
const PHOTO_CACHE_TTL_MS = 10 * 60_000;
const MAX_PHOTO_CACHE_ENTRIES = 500;

// Explicitly omit photoUrl (up to several MB of base64 per candidate) from election/ballot/results queries
const CANDIDATE_METADATA_SELECT = {
  id: true,
  electionId: true,
  studentId: true,
  fullName: true,
  position: true,
  manifesto: true,
  manifestoSummary: true,
  isDisqualified: true,
  createdAt: true,
};

const getCached = (key) => {
  const entry = electionCache.get(key);
  if (entry && Date.now() - entry.ts < CACHE_TTL_MS) return entry.data;
  return null;
};

const setCached = (key, data) => {
  electionCache.set(key, { data, ts: Date.now() });
};

const getOrLoadCached = async (key, loader) => {
  const cached = getCached(key);
  if (cached !== null) return cached;
  if (inFlightCache.has(key)) return inFlightCache.get(key);

  const promise = (async () => {
    try {
      const data = await loader();
      if (data !== null && data !== undefined) {
        setCached(key, data);
      }
      return data;
    } finally {
      inFlightCache.delete(key);
    }
  })();

  inFlightCache.set(key, promise);
  return promise;
};

export const clearElectionsCache = () => {
  electionCache.clear();
  photoCache.clear();
  inFlightCache.clear();
  inFlightPhoto.clear();
};

const attachCandidatePhotoUrls = (election) => {
  if (!election || !Array.isArray(election.candidates)) return election;
  return {
    ...election,
    candidates: election.candidates.map((c) => ({
      ...c,
      photoUrl: `/api/elections/candidates/${c.id}/photo`,
    })),
  };
};

const detectImageMime = (buf, fallbackMime) => {
  if (buf.length >= 4) {
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46) return 'image/gif';
    if (buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46) return 'image/webp';
  }
  return fallbackMime && fallbackMime !== 'application/octet-stream' ? fallbackMime : 'image/jpeg';
};

const loadCandidatePhoto = async (candidateId) => {
  const existing = photoCache.get(candidateId);
  if (existing && Date.now() - existing.ts < PHOTO_CACHE_TTL_MS) {
    return existing;
  }
  if (inFlightPhoto.has(candidateId)) {
    return inFlightPhoto.get(candidateId);
  }

  const promise = (async () => {
    try {
      const candidate = await prisma.candidate.findUnique({
        where: { id: candidateId },
        select: { photoUrl: true },
      });

      let entry;
      if (!candidate || !candidate.photoUrl || candidate.photoUrl === '/images.jpg') {
        entry = { notFound: true, ts: Date.now() };
      } else if (!candidate.photoUrl.startsWith('data:')) {
        entry = { redirect: candidate.photoUrl, ts: Date.now() };
      } else {
        const match = candidate.photoUrl.match(/^data:([^;]+);base64,(.+)$/s);
        if (!match) {
          entry = { notFound: true, ts: Date.now() };
        } else {
          const buf = Buffer.from(match[2], 'base64');
          const mime = detectImageMime(buf, match[1]);
          entry = { buf, mime, ts: Date.now() };
        }
      }

      if (photoCache.size >= MAX_PHOTO_CACHE_ENTRIES) {
        const oldestKey = photoCache.keys().next().value;
        if (oldestKey !== undefined) photoCache.delete(oldestKey);
      }
      photoCache.set(candidateId, entry);
      return entry;
    } finally {
      inFlightPhoto.delete(candidateId);
    }
  })();

  inFlightPhoto.set(candidateId, promise);
  return promise;
};

// ── GET /api/elections/candidates/:candidateId/photo ─────────
// Public cacheable image endpoint so <img> tags don't bloat /api/elections/:id JSON to 10MB+
router.get('/candidates/:candidateId/photo', async (req, res) => {
  const entry = await loadCandidatePhoto(req.params.candidateId);
  if (entry.notFound) {
    return res.status(404).end();
  }
  if (entry.redirect) {
    return res.redirect(entry.redirect);
  }
  res.setHeader('Content-Type', entry.mime);
  res.setHeader('Cache-Control', 'public, max-age=86400');
  return res.status(200).send(entry.buf);
});

// All remaining election routes require a logged-in student session
router.use(requireAuth);

// ── GET /api/elections ───────────────────────────────────────
// Returns all active elections the student is eligible to vote in.
// Any 'active' election whose endsAt has passed is automatically closed first.
// Supports ?compact=1 to omit candidate payloads/photos on list & polling views.
router.get('/', async (req, res) => {
  const { matricNo, faculty, department, level, status } = req.student || req.session.student;
  const isCompact = req.query.compact === '1';
  const now = new Date();

  // Alumni accounts cannot participate in active elections
  if (status === 'alumni') {
    return res.status(200).json({ elections: [], isAlumni: true, message: 'Alumni accounts have read-only access to historical past elections.' });
  }

  const cacheKey = isCompact ? 'active:compact' : 'active:full';
  const elections = await getOrLoadCached(cacheKey, async () => {
    // Auto-close any active elections whose end time has passed
    const expiredElections = await prisma.election.findMany({
      where: { status: 'active', endsAt: { lt: now } },
      select: { id: true },
    });

    if (expiredElections.length > 0) {
      const expiredIds = expiredElections.map(e => e.id);
      await prisma.election.updateMany({
        where: { id: { in: expiredIds } },
        data: { status: 'closed' },
      });
      clearElectionsCache();
    }

    // Fetch genuinely active (and not yet expired) elections without pulling base64 photos from Postgres
    const rawElections = await prisma.election.findMany({
      where: {
        status: 'active',
        OR: [
          { endsAt: null },
          { endsAt: { gte: now } },
        ],
      },
      ...(isCompact
        ? {}
        : {
            include: {
              candidates: {
                where: { isDisqualified: false },
                select: CANDIDATE_METADATA_SELECT,
                orderBy: { fullName: 'asc' },
              },
            },
          }),
      orderBy: { startsAt: 'asc' },
    });

    return isCompact ? rawElections : rawElections.map(attachCandidatePhotoUrls);
  });

  const votedElections = await prisma.vote.findMany({
    where: { voterMatricNo: matricNo },
    select: { electionId: true },
  });
  const votedElectionIds = new Set(votedElections.map(v => v.electionId));

  // Filter by election scope — school-wide, faculty, department, or level
  const eligible = elections.filter((election) => {
    if (election.electionType === 'school') return true;
    if (election.electionType === 'faculty' && election.scopeValue === faculty) return true;
    if (election.electionType === 'department' && election.scopeValue === department) return true;
    if (election.electionType === 'level' && election.scopeValue === level) return true;
    return false;
  }).map(election => ({
    ...election,
    hasVoted: votedElectionIds.has(election.id)
  }));

  return res.status(200).json({ elections: eligible });
});

// ── GET /api/elections/past/all ──────────────────────────────
// Returns all closed/past elections the student was eligible to vote in or voted in.
// Crucial: Elections where the voter actually cast a ballot are ALWAYS returned,
// even after student level progression or graduation!
router.get('/past/all', async (req, res) => {
  const { matricNo, faculty, department, level } = req.student || req.session.student;

  const elections = await prisma.election.findMany({
    where: { status: 'closed' },
    orderBy: { endsAt: 'desc' },
  });

  // Find all elections this student actually cast votes in
  const votedRecords = await prisma.vote.findMany({
    where: { voterMatricNo: matricNo },
    select: { electionId: true },
    distinct: ['electionId'],
  });
  const votedElectionIds = new Set(votedRecords.map(v => v.electionId));

  // Filter: include if voter participated OR matches current scope
  const eligible = elections.filter((election) => {
    if (votedElectionIds.has(election.id)) return true;
    if (election.electionType === 'school') return true;
    if (election.electionType === 'faculty' && election.scopeValue === faculty) return true;
    if (election.electionType === 'department' && election.scopeValue === department) return true;
    if (election.electionType === 'level' && election.scopeValue === level) return true;
    return false;
  }).map(election => ({
    ...election,
    hasVoted: votedElectionIds.has(election.id)
  }));

  return res.status(200).json({ elections: eligible });
});

// ── GET /api/elections/:id ───────────────────────────────────
// Returns a single election with candidate metadata and the student's voting status.
router.get('/:id', async (req, res) => {
  const { matricNo } = req.student || req.session.student;
  const detailKey = `election:${req.params.id}`;

  const [election, castVotes] = await Promise.all([
    getOrLoadCached(detailKey, async () => {
      const rawElection = await prisma.election.findUnique({
        where: { id: req.params.id },
        include: {
          candidates: {
            where: { isDisqualified: false },
            select: CANDIDATE_METADATA_SELECT,
            orderBy: { position: 'asc' },
          },
        },
      });
      return rawElection ? attachCandidatePhotoUrls(rawElection) : null;
    }),
    prisma.vote.findMany({
      where: { electionId: req.params.id, voterMatricNo: matricNo },
      select: { position: true, candidateId: true, voterLevel: true, votedAt: true },
    }),
  ]);

  if (!election) {
    return res.status(404).json({ message: 'Election not found.' });
  }

  return res.status(200).json({ election, castVotes });
});

// ── POST /api/elections/:id/vote ─────────────────────────────
// Student submits their votes. Accepts an array of { position, candidateId }.
router.post('/:id/vote', async (req, res) => {
  const { matricNo, level, status } = req.student || req.session.student;
  const { votes } = req.body; // [{ position: 'President', candidateId: 'uuid' }, ...]

  if (status === 'alumni') {
    return res.status(403).json({ message: 'Alumni accounts cannot vote in active student elections.' });
  }

  if (!Array.isArray(votes) || votes.length === 0) {
    return res.status(400).json({ message: 'A non-empty votes array is required.' });
  }

  // Confirm the election is still active
  const election = await prisma.election.findUnique({
    where: { id: req.params.id },
  });

  if (!election) {
    return res.status(404).json({ message: 'Election not found.' });
  }

  if (election.status !== 'active') {
    return res.status(403).json({ message: 'This election is not currently active.' });
  }

  if (election.endsAt && new Date() > new Date(election.endsAt)) {
    return res.status(403).json({ message: 'This election is closed. Voting time has passed.' });
  }

  const normalizedVotes = votes.map((v) => ({
    position: normalizePosition(v.position),
    candidateId: v.candidateId,
  }));

  // Check for already-voted positions to prevent double-voting
  const alreadyVoted = await prisma.vote.findMany({
    where: {
      electionId: req.params.id,
      voterMatricNo: matricNo,
      position: { in: normalizedVotes.map((v) => v.position) },
    },
  });

  if (alreadyVoted.length > 0) {
    const positions = alreadyVoted.map((v) => v.position).join(', ');
    return res.status(409).json({
      message: `You have already voted for: ${positions}.`,
    });
  }

  // Record each vote with the student's exact level at the time the ballot is cast
  await prisma.vote.createMany({
    data: normalizedVotes.map((v) => ({
      electionId: req.params.id,
      candidateId: v.candidateId,
      voterMatricNo: matricNo,
      position: v.position,
      voterLevel: level || '100',
    })),
  });

  return res.status(201).json({ message: 'Your vote has been recorded. Thank you!' });
});

// ── GET /api/elections/:id/results ──────────────────────────
// Returns results for active or closed elections using a single groupBy query.
router.get('/:id/results', async (req, res) => {
  const [election, voteCounts] = await Promise.all([
    prisma.election.findUnique({
      where: { id: req.params.id },
      include: { candidates: { select: CANDIDATE_METADATA_SELECT } },
    }),
    prisma.vote.groupBy({
      by: ['candidateId'],
      where: { electionId: req.params.id },
      _count: { _all: true },
    }),
  ]);

  if (!election) {
    return res.status(404).json({ message: 'Election not found.' });
  }

  if (election.status !== 'closed' && election.status !== 'active') {
    return res.status(403).json({ message: 'Results are only available for active or closed elections.' });
  }

  const countMap = {};
  for (const row of voteCounts) {
    countMap[row.candidateId] = row._count._all;
  }

  const safeElection = attachCandidatePhotoUrls(election);
  const results = safeElection.candidates.map((candidate) => ({
    ...candidate,
    position: normalizePosition(candidate.position),
    voteCount: countMap[candidate.id] ?? 0,
  }));

  // Sort by position then by vote count descending
  results.sort((a, b) => {
    if (a.position < b.position) return -1;
    if (a.position > b.position) return 1;
    return b.voteCount - a.voteCount;
  });

  return res.status(200).json({ election: safeElection, results });
});

export default router;
