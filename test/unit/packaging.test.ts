import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");

describe("packaging", () => {
  interface Manifest {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    devEngines: { runtime: { version: string } };
  }
  const packageJson = JSON.parse(read("package.json")) as Manifest;
  const nodeVersion = packageJson.devEngines.runtime.version;
  const nodeMajor = nodeVersion.split(".")[0];

  it("builds the image with the Node version the project pins", () => {
    const from = /^FROM node:(\S+)-alpine@/m.exec(read("Dockerfile"))?.[1];
    expect(
      nodeVersion,
      "devEngines.runtime.version in package.json must be the Dockerfile's Node version: " +
        "change it, then run pnpm install --lockfile-only",
    ).toBe(from);
    expect(read(".nvmrc").trim()).toBe(nodeMajor);
  });

  it("types Node's API for the Node major it runs on", () => {
    expect(packageJson.devDependencies["@types/node"]).toMatch(new RegExp(`^\\^${nodeMajor}\\.`));
  });

  it("imports the domhandler types cheerio uses, not another major version", () => {
    const cheerio = JSON.parse(read("node_modules/cheerio/package.json")) as Manifest;
    expect(packageJson.dependencies.domhandler).toBe(cheerio.dependencies.domhandler);
  });

  // A tag can be pushed again with other contents; a digest or a commit cannot.
  const pinnedImage = /^[\w./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/;

  it("pins every base image by digest", () => {
    const lines = read("Dockerfile").split("\n");
    const stages = lines.flatMap((line) => /^FROM .+ AS (\S+)$/.exec(line)?.slice(1) ?? []);
    const images = lines.flatMap((line) => /^FROM (\S+)/.exec(line)?.slice(1) ?? []);
    const external = images.filter((image) => !stages.includes(image));
    expect(external.length).toBeGreaterThan(0);
    for (const image of external) expect(image).toMatch(pinnedImage);
  });

  it("pins the third-party images Compose runs by digest", () => {
    const images = [...read("compose.yaml").matchAll(/^\s+image: (\S+)$/gm)].map((m) => m[1]);
    // The project's own image follows AURION_AGENDA_VERSION on purpose.
    const thirdParty = images.filter((image) => !image?.startsWith("ghcr.io/arno-dubois/"));
    expect(thirdParty.length).toBeGreaterThan(0);
    for (const image of thirdParty) expect(image).toMatch(pinnedImage);
  });

  it("pins every GitHub Action to a commit, and the images CI runs by digest", () => {
    const workflow = read(".github/workflows/ci.yml");
    const uses = [...workflow.matchAll(/uses: (\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const action of uses) expect(action).toMatch(/@[0-9a-f]{40}$/);

    const images = [...workflow.matchAll(/\bimage[=:] *(\S+)/g)].map((m) => m[1]);
    expect(images).toHaveLength(2); // BuildKit and binfmt
    for (const image of images) expect(image).toMatch(pinnedImage);
  });

  it("keeps secrets out of the Docker build context", () => {
    const rules = read(".dockerignore")
      .split("\n")
      .filter((line) => line.trim() !== "" && !line.startsWith("#"));
    // An allow-list: everything is excluded, then only build inputs are let back in.
    expect(rules[0]).toBe("*");
    const allowed = rules.filter((rule) => rule.startsWith("!"));
    expect(allowed).toEqual(expect.arrayContaining(["!package.json", "!pnpm-lock.yaml", "!src/"]));
    for (const rule of allowed) expect(rule).not.toMatch(/env|har|secret|\*/i);
  });
});
