// The shared weekly-reorder-review skill. Its folder is its version history: a
// change to the skill is a change to that file, reviewed and committed like code.

import skill from "./weekly-reorder-review/SKILL.md?raw";

export const REVIEW_NAME = "weekly-reorder-review";
export const REVIEW_SKILL = skill;

// The same steps without the skill's header, for get_reorder_review: an app that
// can't load skills gets them in the tool's answer. One text, so they can't differ.
export const REVIEW_STEPS = skill.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
