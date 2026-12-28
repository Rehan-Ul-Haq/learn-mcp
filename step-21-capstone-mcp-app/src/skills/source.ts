// The skills this server serves, through the Skills over MCP extension
// (io.modelcontextprotocol/skills). The SDK answers skills/list and skills/get,
// serves the files through resources/read and declares the capability. We decide
// two things:
//
//   1. Which skills this caller sees: weekly-reorder-review, the same for
//      everyone, and reorder-rules, written for the caller's company from the
//      verified token. It has the same address for every company, and what it
//      returns depends only on who asks. No argument can name a company.
//   2. How long an answer may be kept: not at all, and never by a shared cache,
//      because the list and the rules differ between companies.

import { type Skill, type SkillSource, SkillsExtension, skillEntry } from "@modelcontextprotocol/server/ext/skills";
import { errorForLog } from "../security/log";
import type { TenantContext } from "../tenant/context";
import { getReorderRules } from "../tenant/reorder-rules";
import { REVIEW_NAME, REVIEW_SKILL } from "./review";
import { RULES_NAME, rulesSkill } from "./rules";

// skill://stockroom/<skill>/SKILL.md: the last folder must be the skill's name.
const BASE = "skill://";
export const REVIEW_URI = `${BASE}stockroom/${REVIEW_NAME}/SKILL.md`;
export const RULES_URI = `${BASE}stockroom/${RULES_NAME}/SKILL.md`;

export function createSkills(ctx: TenantContext): SkillsExtension {
  // Read at most once in a request; every request reads the rules as they are then.
  let text: Promise<string> | undefined;
  const rules = () => (text ??= getReorderRules(ctx).then(rulesSkill));

  // skillEntry works out each file's size and digest. The app approves a skill
  // against those, so changed rules need a new approval.
  const review = () => skillEntry(`stockroom/${REVIEW_NAME}`, { "SKILL.md": REVIEW_SKILL }, { baseUri: BASE });
  const companyRules = async () => skillEntry(`stockroom/${RULES_NAME}`, { "SKILL.md": await rules() }, { baseUri: BASE });

  const source: SkillSource = {
    async list() {
      const skills: Skill[] = [await review()];
      try {
        skills.push(await companyRules());
      } catch (error) {
        // If Neon doesn't answer, the shared skill is still offered.
        console.warn({ event: "skills.rules_unavailable", orgId: ctx.orgId, ...errorForLog(error) });
      }
      return { skills };
    },
    async get(uri) {
      if (uri === REVIEW_URI) return review();
      if (uri === RULES_URI) return companyRules();
      return undefined; // the SDK answers: no such skill
    },
    async read(uri) {
      if (uri === REVIEW_URI) return { text: REVIEW_SKILL, mimeType: "text/markdown" };
      if (uri === RULES_URI) return { text: await rules(), mimeType: "text/markdown" };
      return undefined;
    },
  };
  return new SkillsExtension({ source, cacheHint: { cacheScope: "private", ttlMs: 0 } });
}
