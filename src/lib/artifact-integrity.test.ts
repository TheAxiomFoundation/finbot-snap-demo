import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import artifactsLock from "../../artifacts.lock.json";
import {
  type ArtifactLock,
  computeDirectoryTreeSha256,
  loadVerifiedManifest,
  loadVerifiedManifestSync,
  parseVerifiedManifest,
  readVerifiedFile,
  readVerifiedFileSync,
  readVerifiedRulespecYaml,
  readVerifiedRulespecYamlSync,
  resolveContainedPath,
  sha256Hex,
  verifyDirectoryTreeSha256,
} from "./artifact-integrity";

const savedEnv = { ...process.env };

afterEach(() => {
  process.env = { ...savedEnv };
  vi.resetModules();
});

function swapPreservingSizeAndMtime(filePath: string, replacement: Buffer): void {
  const before = statSync(filePath);
  expect(replacement.length).toBe(before.size);
  writeFileSync(filePath, replacement);
  utimesSync(filePath, before.atime, before.mtime);
}

describe("artifact integrity same-name-swap rejection", () => {
  it("rejects equal-length same-name swap of manifest.json before parsing", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "finbot-manifest-swap-"));
    try {
      const original = Buffer.from(
        JSON.stringify({
          format_version: 1,
          corpus: { repo: "TheAxiomFoundation/rulespec-us", sha: "a".repeat(40), dirty: false },
          programs: [{ artifact: "us-co-snap.compiled.json", artifact_sha256: "1".repeat(64) }],
        })
      );
      const swapped = Buffer.from(
        JSON.stringify({
          format_version: 1,
          corpus: { repo: "TheAxiomFoundation/rulespec-us", sha: "a".repeat(40), dirty: false },
          programs: [{ artifact: "us-co-snap.compiled.json", artifact_sha256: "9".repeat(64) }],
        })
      );
      const manifestPath = path.join(dir, "manifest.json");
      writeFileSync(manifestPath, original);
      const lock = { corpus_sha: "a".repeat(40), manifest_sha256: sha256Hex(original) };

      expect(loadVerifiedManifestSync(dir, lock).programs).toHaveLength(1);
      expect((await loadVerifiedManifest(dir, lock)).programs).toHaveLength(1);

      swapPreservingSizeAndMtime(manifestPath, swapped);
      expect(() => loadVerifiedManifestSync(dir, lock)).toThrow(/sha256 mismatch/);
      await expect(loadVerifiedManifest(dir, lock)).rejects.toThrow(/sha256 mismatch/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects equal-length same-name swap of compiled artifact before spawning local engine", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "finbot-engine-swap-"));
    try {
      const marker = path.join(dir, "engine-ran.marker");
      const binary = path.join(dir, "axiom-rules-engine");
      writeFileSync(
        binary,
        `#!/bin/sh\necho ran > "${marker}"\ncat >/dev/null\necho '{"metadata":{"requested_mode":"fast","actual_mode":"fast","fallback_reason":null},"results":[]}'\n`
      );
      chmodSync(binary, 0o755);

      const originalArtifact = Buffer.from('{"program":{"id":"v1"}}');
      const swappedArtifact = Buffer.from('{"program":{"id":"v9"}}');
      const artifactFile = path.join(dir, "us-co-snap.compiled.json");
      writeFileSync(artifactFile, originalArtifact);

      const manifestBytes = Buffer.from(
        JSON.stringify({
          format_version: 1,
          corpus: { repo: "TheAxiomFoundation/rulespec-us", sha: "a".repeat(40), dirty: false },
          programs: [
            {
              jurisdiction: "us-co",
              program_id: "snap",
              period: "2026-01",
              spec_path: "us-co/snap.yaml",
              spec_sha256: "b".repeat(64),
              outputs: [],
              artifact: "us-co-snap.compiled.json",
              artifact_sha256: sha256Hex(originalArtifact),
              counts: { derived: 0, parameters: 0, relations: 0 },
            },
          ],
        })
      );
      writeFileSync(path.join(dir, "manifest.json"), manifestBytes);

      const lockPath = path.join(dir, "artifacts.lock.json");
      const lock: ArtifactLock = {
        repo: "TheAxiomFoundation/rulespec-us",
        release_tag: "program-artifacts-test",
        corpus_sha: "a".repeat(40),
        manifest_sha256: sha256Hex(manifestBytes),
        corpus_tree_sha256: "c".repeat(64),
        rulespec_yaml_sha256: {},
        engine: { repo: "TheAxiomFoundation/axiom-rules-engine", ref: "d".repeat(40) },
      };
      writeFileSync(lockPath, JSON.stringify(lock));

      delete process.env.AXIOM_ENGINE_URL;
      process.env.AXIOM_RULES_ENGINE_BINARY = binary;
      process.env.AXIOM_ARTIFACTS_DIR = dir;
      process.env.AXIOM_ARTIFACTS_LOCK_PATH = lockPath;
      vi.resetModules();
      const engine = await import("./engine");
      const request = { mode: "fast" as const, dataset: { inputs: [], relations: [] }, queries: [] };

      const ok = await engine.runCompiled("us-co-snap", request);
      expect(ok.results).toEqual([]);
      expect(existsSync(marker)).toBe(true);
      rmSync(marker);

      // Equal-length valid JSON replacement with preserved mtime under unchanged lock/manifest.
      swapPreservingSizeAndMtime(artifactFile, swappedArtifact);
      await expect(engine.runCompiled("us-co-snap", request)).rejects.toThrow(/sha256 mismatch/);
      expect(existsSync(marker)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects equal-length same-name swap of composed YAML, spec file, and cached corpus tree", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "finbot-tree-swap-"));
    try {
      const yamlFile = path.join(dir, "us-co-snap.rulespec.yaml");
      const origYaml = Buffer.from("format: rulespec/v1\nsummary: v1\n");
      const swapYaml = Buffer.from("format: rulespec/v1\nsummary: v9\n");
      writeFileSync(yamlFile, origYaml);
      const yamlSha = sha256Hex(origYaml);

      expect((await readVerifiedFile(yamlFile, yamlSha)).toString("utf8")).toContain("v1");
      swapPreservingSizeAndMtime(yamlFile, swapYaml);
      await expect(readVerifiedFile(yamlFile, yamlSha)).rejects.toThrow(/sha256 mismatch/);
      expect(() => readVerifiedFileSync(yamlFile, yamlSha)).toThrow(/sha256 mismatch/);

      // Cached corpus directory tree same-name swap.
      const corpusDir = path.join(dir, "rulespec-us-pin");
      mkdirSync(path.join(corpusDir, "us-co"), { recursive: true });
      const specFile = path.join(corpusDir, "us-co", "snap.yaml");
      writeFileSync(specFile, Buffer.from("program: snap\nversion: 1\n"));
      const pinnedTreeSha = computeDirectoryTreeSha256(corpusDir);

      expect(verifyDirectoryTreeSha256(corpusDir, pinnedTreeSha)).toBe(pinnedTreeSha);

      swapPreservingSizeAndMtime(specFile, Buffer.from("program: snap\nversion: 9\n"));
      expect(() => verifyDirectoryTreeSha256(corpusDir, pinnedTreeSha)).toThrow(
        /corpus tree sha256 mismatch/
      );

      // Symlinked corpus root directory itself fails closed.
      const linkDir = path.join(dir, "corpus-link");
      symlinkSync(corpusDir, linkDir);
      expect(() => computeDirectoryTreeSha256(linkDir)).toThrow(/real directory/);

      // readVerifiedRulespecYaml[Sync] verifies against lock.rulespec_yaml_sha256.
      const lock = { rulespec_yaml_sha256: { "us-co-snap.rulespec.yaml": yamlSha } };
      writeFileSync(yamlFile, origYaml);
      expect(readVerifiedRulespecYamlSync(dir, "us-co-snap", lock).toString("utf8")).toContain("v1");
      expect((await readVerifiedRulespecYaml(dir, "us-co-snap", lock)).toString("utf8")).toContain(
        "v1"
      );
      swapPreservingSizeAndMtime(yamlFile, swapYaml);
      expect(() => readVerifiedRulespecYamlSync(dir, "us-co-snap", lock)).toThrow(/sha256 mismatch/);
      await expect(readVerifiedRulespecYaml(dir, "us-co-snap", lock)).rejects.toThrow(
        /sha256 mismatch/
      );
      expect(() => readVerifiedRulespecYamlSync(dir, "missing-slug", lock)).toThrow(
        /missing or non-string sha256 pin/
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces strict dirty=false, path containment, and valid pins in committed artifacts.lock.json", () => {
    const missingDirty = Buffer.from(
      JSON.stringify({
        format_version: 1,
        corpus: { repo: "TheAxiomFoundation/rulespec-us", sha: "a".repeat(40) },
        programs: [],
      })
    );
    expect(() =>
      parseVerifiedManifest(missingDirty, {
        corpus_sha: "a".repeat(40),
        manifest_sha256: sha256Hex(missingDirty),
      })
    ).toThrow(/dirty or unattested/);

    expect(() => resolveContainedPath("/tmp/corpus", "../escape.yaml", "corpus")).toThrow(
      /refusing path outside/
    );

    const lock = artifactsLock as ArtifactLock;
    expect(lock.manifest_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(lock.corpus_tree_sha256).toMatch(/^[0-9a-f]{64}$/);
    const yamlEntries = Object.entries(lock.rulespec_yaml_sha256);
    expect(yamlEntries.length).toBeGreaterThan(100);
    for (const [name, digest] of yamlEntries) {
      expect(name.endsWith(".rulespec.yaml")).toBe(true);
      expect(digest).toMatch(/^[0-9a-f]{64}$/);
    }
  });
});
