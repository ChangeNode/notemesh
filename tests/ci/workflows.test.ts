import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

// The release workflow holds package, release and signing permissions and
// Docker Hub credentials, so what it runs must not be able to change under
// it. A tag can be moved; a commit cannot.

const dir = ".github/workflows";
const workflows = readdirSync(dir).filter((f) => f.endsWith(".yml")).map((f) => path.join(dir, f));

describe("the workflows", () => {
  it("pin every action to a commit SHA, with the version it was beside it", () => {
    for (const wf of workflows) {
      const uses = [...readFileSync(wf, "utf8").matchAll(/^\s*-?\s*uses:\s*(\S+)(.*)$/gm)];
      expect(uses.length, `${wf} uses actions`).toBeGreaterThan(0);
      for (const [, ref, rest] of uses) {
        expect(ref, `${wf}: ${ref}`).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/);
        expect(rest.trim(), `${wf}: ${ref} names its version`).toMatch(/^# v\d+\.\d+\.\d+$/);
      }
    }
  });

  it("fail CI on a high or critical production advisory, with a reviewed exception list", () => {
    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    expect(ci).toMatch(/pnpm audit --prod --audit-level=high\s*$/m);
    expect(ci).not.toMatch(/pnpm audit[^\n]*\|\| true/);
    expect(readFileSync("pnpm-workspace.yaml", "utf8")).toMatch(/auditConfig:\n\s+ignoreCves:/);
  });

  it("release from main without a hand-pushed tag, and tag only after the images", () => {
    const wf = readFileSync(".github/workflows/release.yml", "utf8");
    // A merged version bump is the release; a tag pushed by hand still works.
    expect(wf).toMatch(/push:\n\s+branches: \[main\]\n\s+tags: \["v\*"\]/);
    // Decided by the Release, so a run that stopped part-way can be run again.
    expect(wf).toContain("releases/tags/$expected");
    // The tag comes after the images and before the Release that needs it.
    const build = wf.indexOf("name: Build and push");
    const tag = wf.indexOf("name: Tag the commit");
    const release = wf.indexOf("name: Create the GitHub Release");
    expect(build).toBeGreaterThan(0);
    expect(tag).toBeGreaterThan(build);
    expect(release).toBeGreaterThan(tag);
    expect(wf).toMatch(/concurrency:\n\s+group: release\n\s+cancel-in-progress: false/);
  });

  it("have Dependabot moving the pins", () => {
    expect(readFileSync(".github/dependabot.yml", "utf8")).toMatch(/package-ecosystem: github-actions/);
  });
});
