-- AlterTable
ALTER TABLE "suggestions" ADD COLUMN     "certainty_level" "CertaintyLevel" NOT NULL DEFAULT 'PROBABLE',
ADD COLUMN     "evidence_refs" JSONB,
ADD COLUMN     "goal_id" TEXT;

-- CreateIndex
CREATE INDEX "suggestions_project_id_goal_id_certainty_level_idx" ON "suggestions"("project_id", "goal_id", "certainty_level");

-- AddForeignKey
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_goal_id_fkey" FOREIGN KEY ("goal_id") REFERENCES "improvement_goals"("id") ON DELETE SET NULL ON UPDATE CASCADE;
