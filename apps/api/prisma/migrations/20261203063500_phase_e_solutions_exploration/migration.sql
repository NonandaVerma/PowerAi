-- CreateEnum
CREATE TYPE "SolutionValidationStatus" AS ENUM ('VERIFIED_APPROACH', 'PROBABLE_APPROACH', 'HYPOTHETICAL_APPROACH');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "SolutionStatus" ADD VALUE 'GENERATED';
ALTER TYPE "SolutionStatus" ADD VALUE 'VALIDATING';
ALTER TYPE "SolutionStatus" ADD VALUE 'READY_FOR_REVIEW';
ALTER TYPE "SolutionStatus" ADD VALUE 'RECOMMENDED';
ALTER TYPE "SolutionStatus" ADD VALUE 'SUPERSEDED';

-- DropIndex
DROP INDEX "solution_proposals_suggestion_id_status_idx";

-- AlterTable
ALTER TABLE "solution_proposals" ADD COLUMN     "affected_components" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "assumptions" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "category" TEXT NOT NULL DEFAULT 'MINIMAL_CORRECTION',
ADD COLUMN     "comparison_metadata" JSONB,
ADD COLUMN     "comparison_score" DOUBLE PRECISION,
ADD COLUMN     "confidence_score" DOUBLE PRECISION NOT NULL DEFAULT 0.75,
ADD COLUMN     "estimated_effort" TEXT NOT NULL DEFAULT 'MEDIUM',
ADD COLUMN     "execution_id" TEXT,
ADD COLUMN     "implementation_risk" TEXT NOT NULL DEFAULT 'MEDIUM',
ADD COLUMN     "implementation_steps" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "is_recommended" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "limitations" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "loop_id" TEXT,
ADD COLUMN     "maintainability_impact" TEXT NOT NULL DEFAULT 'NEUTRAL',
ADD COLUMN     "prerequisites" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "recommendation_rationale" TEXT,
ADD COLUMN     "regression_risk" TEXT NOT NULL DEFAULT 'MEDIUM',
ADD COLUMN     "rejected_reason" TEXT,
ADD COLUMN     "root_cause_addressed" TEXT NOT NULL DEFAULT '',
ADD COLUMN     "scalability_impact" TEXT NOT NULL DEFAULT 'NEUTRAL',
ADD COLUMN     "security_impact" TEXT NOT NULL DEFAULT 'NEUTRAL',
ADD COLUMN     "selected_at" TIMESTAMP(3),
ADD COLUMN     "selected_by" TEXT,
ADD COLUMN     "single_solution_reason" TEXT,
ADD COLUMN     "supporting_evidence_refs" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "validation_notes" JSONB,
ADD COLUMN     "validation_status" "SolutionValidationStatus" NOT NULL DEFAULT 'PROBABLE_APPROACH',
ADD COLUMN     "version" INTEGER NOT NULL DEFAULT 1;

-- CreateIndex
CREATE INDEX "solution_proposals_suggestion_id_version_status_idx" ON "solution_proposals"("suggestion_id", "version", "status");

-- CreateIndex
CREATE INDEX "solution_proposals_organization_id_project_id_status_idx" ON "solution_proposals"("organization_id", "project_id", "status");

