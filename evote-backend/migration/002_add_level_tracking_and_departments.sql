-- ============================================================
-- E-Vote Platform — Migration 002: Level Tracking & Department Durations
-- Adds voter level snapshot to votes, department configurations,
-- and historical academic session transition audit logs.
-- ============================================================

-- 1. Add voter_level column to voting_votes
ALTER TABLE voting_votes 
ADD COLUMN IF NOT EXISTS voter_level VARCHAR(50) DEFAULT '100';

-- Backfill any existing votes from eligible_voters
UPDATE voting_votes v
SET voter_level = ev.level
FROM eligible_voters ev
WHERE v.voter_matric_no = ev.matric_no AND (v.voter_level IS NULL OR v.voter_level = '');

-- 2. Create department_configs table
CREATE TABLE IF NOT EXISTS department_configs (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  department     VARCHAR(150) UNIQUE NOT NULL,
  faculty        VARCHAR(150),
  duration_years INTEGER NOT NULL DEFAULT 4,
  max_level      INTEGER NOT NULL DEFAULT 400,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_dept_configs_dept ON department_configs(department);

-- 3. Create voter_academic_history table for immutable session audits
CREATE TABLE IF NOT EXISTS voter_academic_history (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  matric_no        VARCHAR(100) NOT NULL,
  academic_session VARCHAR(100) NOT NULL,
  level            VARCHAR(50)  NOT NULL,
  status           VARCHAR(50)  NOT NULL,
  transitioned_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_voter_history_matric ON voter_academic_history(matric_no);
CREATE INDEX IF NOT EXISTS idx_voter_history_session ON voter_academic_history(academic_session);
