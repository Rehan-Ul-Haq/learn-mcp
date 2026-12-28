// What stands between a push and production (.github/workflows/step-21-ci.yml).
// A mistake there shows only on the day it matters.

import { describe, expect, it } from "vitest";
import workflow from "../../.github/workflows/step-21-ci.yml?raw";

const code = workflow.replace(/^\s*#.*$/gm, "");
// One job: from its name to the next line with the same indent.
const job = (name: string) => new RegExp(`^  ${name}:\\n((?:(?:    .*)?\\n)+)`, "m").exec(code)?.[1] ?? "";

describe("the release pipeline", () => {
  it("can't reach production without the tests, staging and a person's approval", () => {
    expect(job("staging")).toMatch(/needs: \[checks, integration, build\]\n\s*if: github\.ref == 'refs\/heads\/main'/);
    expect(job("approval-is-on")).toContain("needs: staging");
    expect(job("approval-is-on")).toContain("environments/step-21-production");
    expect(job("approval-is-on")).toContain("required_reviewers");
    expect(job("production")).toContain("needs: [staging, approval-is-on]");
    expect(job("production")).toContain("name: step-21-production");
    // No job may carry on after a failure it depends on.
    expect(job("production") + job("approval-is-on")).not.toMatch(/if:|continue-on-error/);
  });

  it("deploys only the builds that were tested", () => {
    const deploys = [...code.matchAll(/cf deploy .*/g)].map(([line]) => line);
    expect(deploys.length).toBe(3); // a dry run of both, then one each
    for (const line of deploys) expect(line).toContain("--prebuilt");
  });

  it("gives the deploy token to the two deploying jobs only", () => {
    for (const name of ["checks", "integration", "build", "approval-is-on"]) {
      expect(job(name).length, name).toBeGreaterThan(100);
      expect(job(name), name).not.toContain("CLOUDFLARE_API_TOKEN");
    }
  });

  it("names every action by its commit, so nobody can change it under us", () => {
    const uses = [...code.matchAll(/uses: (\S+)/g)].map(([, action]) => action);
    expect(uses.length).toBeGreaterThan(5);
    for (const action of uses) expect(action).toMatch(/^actions\/[a-z-]+@[0-9a-f]{40}$/);
  });
});
