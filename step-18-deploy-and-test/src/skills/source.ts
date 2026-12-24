// The skills this server serves, through the Skills over MCP extension
// (io.modelcontextprotocol/skills). The SDK's SkillsExtension answers
// skills/list and skills/get, serves the files through resources/read and
// declares the capability. We decide only two things here:
//
//   1. Which skills this caller sees. The shared monthly-sales-review skill,
//      the same for everyone, plus company-playbook, written for the caller's
//      company from the tenant context (src/tenant/context.ts), which came
//      from the verified token. No URI, argument or header can name a company:
//      company-playbook has the same URI for every company, and what it
//      returns depends only on who is asking.
//   2. How results may be cached: cacheScope "private" with ttlMs 0, for every
//      list, get and file. The list and the playbook differ by company, so no
//      shared cache may keep one company's answer for another.
//
// A server can carry only one skills extension, so both skills come from this
// one source. It is built for every request (createServer runs per request),
// and remembers nothing after the request ends.

import { type Skill, type SkillSource, SkillsExtension, skillEntry } from "@modelcontextprotocol/server/ext/skills";
import type { TenantContext } from "../tenant/context";
import { getPlaybook } from "../tenant/playbook";
import { errorForLog } from "../security/log";
// The shared skill's files, turned into strings when the Worker is built
// (src/skills/markdown.d.ts). Its folder is its version history: a change to
// the skill is a change to these files, reviewed and committed like code.
import reviewSkill from "./monthly-sales-review/SKILL.md?raw";
import reviewTemplate from "./monthly-sales-review/references/summary-template.md?raw";
import { PLAYBOOK_NAME, renderPlaybook } from "./playbook";

// skill://stockroom/<skill>/<file>: "stockroom" groups our skills, and the
// last folder must be the skill's name (the spec's rule).
const BASE = "skill://";
const PREFIX = "stockroom";
const MIME = "text/markdown";

export const REVIEW_PATH = `${PREFIX}/monthly-sales-review`;
export const PLAYBOOK_PATH = `${PREFIX}/${PLAYBOOK_NAME}`;
export const REVIEW_FILES: Record<string, string> = {
  "SKILL.md": reviewSkill,
  "references/summary-template.md": reviewTemplate,
};
export const REVIEW_URI = `${BASE}${REVIEW_PATH}/SKILL.md`;
export const PLAYBOOK_URI = `${BASE}${PLAYBOOK_PATH}/SKILL.md`;

// skills/list, skills/get and every skill file: private to the caller, never reused.
export const SKILLS_CACHE = { cacheScope: "private", ttlMs: 0 } as const;

export function createSkills(ctx: TenantContext): SkillsExtension {
  // Read once per request at most: a skills/get and the resources/read that
  // follows are separate requests, so each reads the playbook as it is then.
  let playbookText: Promise<string> | undefined;
  const playbook = () => (playbookText ??= getPlaybook(ctx).then(renderPlaybook));

  // skillEntry works out each file's size and SHA-256 digest from its bytes.
  // The client approves a skill against those digests, so a changed playbook
  // is a new set of digests, and a new approval.
  const reviewEntry = () => skillEntry(REVIEW_PATH, REVIEW_FILES, { baseUri: BASE });
  const playbookEntry = async () => skillEntry(PLAYBOOK_PATH, { "SKILL.md": await playbook() }, { baseUri: BASE });

  const source: SkillSource = {
    async list() {
      const skills: Skill[] = [await reviewEntry()];
      try {
        skills.push(await playbookEntry());
      } catch (error) {
        // The spec allows a partial list. If Neon doesn't answer, the shared
        // skill is still offered, and skills/get for the playbook gives the error.
        console.warn({ event: "skills.playbook_unavailable", orgId: ctx.orgId, ...errorForLog(error) });
      }
      return { skills };
    },

    async get(uri) {
      if (uri === REVIEW_URI) return reviewEntry();
      if (uri === PLAYBOOK_URI) return playbookEntry();
      return undefined; // the SDK answers -32602: no such skill
    },

    async read(uri) {
      if (uri === PLAYBOOK_URI) return { text: await playbook(), mimeType: MIME };
      const prefix = `${BASE}${REVIEW_PATH}/`;
      if (uri.startsWith(prefix)) {
        const path = uri.slice(prefix.length);
        // hasOwn, so a name like "constructor" isn't found on Object's prototype.
        if (Object.hasOwn(REVIEW_FILES, path)) return { text: REVIEW_FILES[path], mimeType: MIME };
      }
      return undefined; // any other address, however it is spelled: not found
    },
    // No listResources: skill files stay out of resources/list, so clients
    // without the extension don't see a list of Markdown files they can't use.
  };

  return new SkillsExtension({ source, cacheHint: SKILLS_CACHE });
}
