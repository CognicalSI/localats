import { expect, it } from "vitest";
import { compareCandidates } from "../dist/service.js";
import type { projectTriageRow } from "../dist/disclosure.js";

type Candidate = ReturnType<typeof projectTriageRow>;
const base = { matchScore: 85, verdict: "Strong Match" as const, requiredSupported: 3, requiredTotal: 3,
  preferredSupported: 1, preferredTotal: 1, mandatoryGaps: 0, coverageComplete: true };
const candidate = (index: number, score: Partial<Candidate["score"]> = {}, key = "a"): Candidate => ({
  candidateId: `cand_${String(index).padStart(3, "0")}`, requirementFingerprint: key.repeat(64), score: { ...base, ...score },
});

it("ranks only comparable coverage and uses all tie-breakers before truncation", () => {
  const rows = [
    candidate(1, { verdict: "Not Strong Match", matchScore: 99 }),
    candidate(2, { matchScore: 81 }),
    candidate(3, { requiredSupported: 2 }),
    candidate(4, { mandatoryGaps: 1 }),
    candidate(6),
    candidate(5),
  ];
  expect(compareCandidates(rows)).toEqual({
    comparable: true, rankingSuppressed: false,
    candidates: [rows[5], rows[4], rows[3], rows[2], rows[1], rows[0]],
  });
  expect(compareCandidates(rows, 1).candidates).toEqual([rows[5]]);
});

it("returns no ranking for an empty, incomplete, or divergent basis", () => {
  const row = candidate(1);
  expect(compareCandidates([])).toEqual({
    comparable: false, rankingSuppressed: true, comparabilityWarning: "NO_SCORED_CANDIDATES", candidates: [],
  });
  const incomplete = candidate(2, { coverageComplete: false });
  expect(compareCandidates([incomplete, row], 1)).toEqual({
    comparable: false, rankingSuppressed: true, comparabilityWarning: "INCOMPLETE_COVERAGE", candidates: [row],
  });
  const divergent = candidate(2, {}, "b");
  expect(compareCandidates([divergent, row])).toEqual({
    comparable: false, rankingSuppressed: true, comparabilityWarning: "REQUIREMENT_FINGERPRINT_MISMATCH", candidates: [row, divergent],
  });
});
