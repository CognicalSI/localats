import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  expandImpliedSkills,
  matchTechSkills,
  validateImplicationGraph,
} from "../src/structure/tech-skills.js";
import type { TechSkill } from "../src/structure/tech-skills.js";

const skills = JSON.parse(
  readFileSync(new URL("../src/structure/tech-skills.json", import.meta.url), "utf8"),
) as TechSkill[];

const hierarchyCases: Array<[string, string, string, string]> = [
  ["Production experience with React.", "Built and operated Next.js in production.", "frontend:nextjs", "frontend:react"],
  ["Production experience with Kubernetes.", "Built and operated AWS EKS in production.", "cloud:eks", "devops:kubernetes"],
  ["Production experience with SQL.", "Built and operated PostgreSQL in production.", "db:postgresql", "lang:sql"],
  ["Production experience with Deep Learning.", "Built and operated PyTorch in production.", "ai:pytorch", "ai:deep-learning"],
  ["Production experience with JavaScript.", "Built and operated TypeScript in production.", "lang:typescript", "lang:javascript"],
  ["Production experience with Kubernetes.", "Built and operated Google GKE in production.", "cloud:gke", "devops:kubernetes"],
  ["Production experience with SQL.", "Built and operated MySQL in production.", "db:mysql", "lang:sql"],
  ["Production experience with Deep Learning.", "Built and operated TensorFlow in production.", "ai:tensorflow", "ai:deep-learning"],
  ["Production experience with JavaScript.", "Built and operated Node.js in production.", "runtime:nodejs", "lang:javascript"],
  ["Production experience with Kubernetes.", "Built and operated OpenShift in production.", "cloud:openshift", "devops:kubernetes"],
  ["Production experience with SQL.", "Built and operated Snowflake in production.", "db:snowflake", "lang:sql"],
  ["Production experience with Agent orchestration.", "Built and operated LangGraph in production.", "ai:langgraph", "ai:agent-orchestration"],
];

function makeSkill(id: string, implies: string[]): TechSkill {
  return {
    id,
    canonical: id,
    aliases: [],
    caseSensitiveAliases: [],
    blockParentFalseMatches: [],
    implies,
    versionPattern: null,
  };
}

describe("one-way tech-implication DAG", () => {
  it("validates a one-way DAG with Python/TS shared parity data", () => {
    expect(validateImplicationGraph(skills)).toEqual({ skills: 2849, edges: 2500 });
    const byId = new Map(skills.map((skill) => [skill.id, skill]));
    for (const skill of skills) {
      for (const target of skill.implies) {
        expect(byId.has(target)).toBe(true);
        expect(byId.get(target)!.implies).not.toContain(skill.id);
      }
    }
  });

  it.each(hierarchyCases)(
    "expands %s -> %s",
    (requirement, resume, childId, parentId) => {
      const requirementIds = matchTechSkills(requirement).map(({ id }) => id);
      const resumeIds = matchTechSkills(resume).map(({ id }) => id);
      expect(requirementIds).toContain(parentId);
      expect(resumeIds).toContain(childId);
      expect(expandImpliedSkills(resumeIds)).toContain(parentId);
      expect(expandImpliedSkills([parentId])).not.toContain(childId);
    },
  );

  it("keeps parent closures strictly one-way", () => {
    const closures: Record<string, string[]> = {
      "frontend:react": ["frontend:react", "lang:javascript"],
      "devops:kubernetes": ["devops:containers", "devops:kubernetes"],
      "lang:sql": ["lang:sql"],
      "ai:deep-learning": ["ai:artificial-intelligence", "ai:deep-learning", "ai:machine-learning"],
      "ai:agent-orchestration": [
        "ai:agent-orchestration", "ai:artificial-intelligence", "ai:llm", "ai:machine-learning",
      ],
      "lang:javascript": ["lang:javascript"],
      "lang:dart": ["lang:dart"],
      "mobile:flutter": ["lang:dart", "mobile:flutter"],
    };
    for (const [parent, expected] of Object.entries(closures)) {
      expect([parent, expandImpliedSkills([parent])]).toEqual([parent, expected]);
    }
  });

  it("matches curated aliases and hierarchy concepts", () => {
    expect(matchTechSkills("Red Hat OpenShift").map(({ id }) => id)).toEqual(["cloud:openshift"]);
    expect(matchTechSkills("Agent orchestration").map(({ id }) => id)).toEqual(["ai:agent-orchestration"]);
    expect(matchTechSkills("multi-agent orchestration").map(({ id }) => id)).toEqual(["ai:agent-orchestration"]);
    expect(expandImpliedSkills(["db:bigquery"])).toContain("lang:sql");
    expect(expandImpliedSkills(["backend:fastify"])).toContain("runtime:nodejs");
    expect(expandImpliedSkills(["backend:actix-web"])).toContain("lang:rust");
  });

  it("rejects malformed graphs, reverse edges, and cycles", () => {
    expect(validateImplicationGraph([makeSkill("a", ["b"]), makeSkill("b", [])]))
      .toEqual({ skills: 2, edges: 1 });
    const badGraphs: Array<[TechSkill[], RegExp]> = [
      [[makeSkill("a", []), makeSkill("a", [])], /Duplicate/],
      [[makeSkill("a", ["missing"])], /unknown skill/],
      [[makeSkill("a", ["a"])], /self implication/],
      [[makeSkill("a", ["b", "b"]), makeSkill("b", [])], /duplicate implication/],
      [[makeSkill("a", ["b"]), makeSkill("b", ["a"])], /cycle/],
      [[makeSkill("a", ["b"]), makeSkill("b", ["c"]), makeSkill("c", ["a"])], /cycle/],
    ];
    for (const [graph, message] of badGraphs) {
      expect(() => validateImplicationGraph(graph)).toThrow(message);
    }
  });
});
