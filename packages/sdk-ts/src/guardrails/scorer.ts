import type { Finding, Policy, Score } from "../types.js";
import { alternative } from "./tenure-guard.js";

type ScoreInput = Pick<Finding, "reqId" | "necessity" | "label" | "text" | "duration">;
export const NECESSITY_WEIGHTS = { required: 2, preferred: 1 } as const;

export function requirementPoints(row: Pick<ScoreInput, "necessity" | "label" | "text" | "duration">, policy: Policy = "strict") {
  const weight = NECESSITY_WEIGHTS[row.necessity];
  const isDurationThreshold = !!row.duration && !alternative(row.text);
  const credit = row.label === "supported" ? 1
    : row.label === "partial" && (!isDurationThreshold || policy === "balanced") ? 0.5 : 0;
  return { weight, earned: weight * credit, credit, isDurationThreshold };
}

export interface CoverageContext { coverageComplete?: boolean; omittedMandatoryCount?: number }

export function scoreCoverage(findings: ScoreInput[], policy: Policy = "strict", coverage?: CoverageContext): Score {
  if (policy !== "strict" && policy !== "balanced") throw new Error("Unknown LocalATS scoring policy");
  const score: Score = { matchScore: 0, verdict: "Not Strong Match", earnedPoints: 0, maxPoints: 0,
    requiredSupported: 0, requiredTotal: 0, preferredSupported: 0, preferredTotal: 0, mandatoryGaps: [] };
  for (const row of findings) {
    const required = row.necessity === "required";
    const { weight, earned, isDurationThreshold: threshold } = requirementPoints(row, policy);
    const supported = row.label === "supported";
    score.maxPoints += weight;
    score.earnedPoints += earned;
    if (required) {
      score.requiredTotal++;
      if (supported) score.requiredSupported++;
      else score.mandatoryGaps.push({ reqId: row.reqId, label: row.label, reason: threshold ? "duration_threshold" : "required_gap" });
    } else {
      score.preferredTotal++;
      if (supported) score.preferredSupported++;
    }
  }
  score.matchScore = score.maxPoints ? Math.round(100 * score.earnedPoints / score.maxPoints) : 0;
  const coverageComplete = (coverage?.coverageComplete ?? true) && !(coverage?.omittedMandatoryCount ?? 0);
  if (coverageComplete && score.matchScore >= (policy === "strict" ? 80 : 75) &&
      (policy === "strict" ? !score.mandatoryGaps.length : score.mandatoryGaps.every(({ label }) => label === "partial"))) {
    score.verdict = "Strong Match";
  }
  return score;
}
