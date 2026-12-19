/**
 * SHA-256 integrity verification for pinned rulespec-us release artifacts,
 * manifest, composed YAML, spec files, and extracted corpus trees.
 */
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";

const SHA256_RE = /^[0-9a-f]{64}$/;

export interface ArtifactLock {
  repo: string;
  release_tag: string;
  corpus_sha: string;
  manifest_sha256: string;
  corpus_tree_sha256: string;
  rulespec_yaml_sha256: Record<string, string>;
  engine: { repo: string; ref: string };
}

export interface ManifestProgram {
  jurisdiction: string;
  program_id: string;
  period: string;
  spec_path: string;
  spec_sha256: string;
  outputs: string[];
  artifact: string;
  artifact_sha256: string;
  counts: { derived: number; parameters: number; relations: number };
}

export interface Manifest {
  format_version: number;
  corpus: { repo: string; sha: string; dirty: boolean };
  programs: ManifestProgram[];
}

export function sha256Hex(buf: Buffer | Uint8Array): string {
  return createHash("sha256").update(buf).digest("hex");
}

export function normalizeSha256(expected: unknown, label: string): string {
  if (typeof expected !== "string") {
    throw new Error(`missing or non-string sha256 pin for ${label}`);
  }
  const normalized = expected.trim().toLowerCase();
  if (!SHA256_RE.test(normalized)) {
    throw new Error(`invalid sha256 pin for ${label}: expected 64 hex chars, got ${JSON.stringify(expected)}`);
  }
  return normalized;
}

export function verifyBufferSha256(
  buf: Buffer | Uint8Array,
  expectedSha256: string,
  label: string
): string {
  const expected = normalizeSha256(expectedSha256, label);
  const actual = sha256Hex(buf);
  if (actual !== expected) {
    throw new Error(
      `sha256 mismatch for ${label}: expected ${expected}, got ${actual}`
    );
  }
  return actual;
}

export function readVerifiedFileSync(
  filePath: string,
  expectedSha256: string,
  label: string = filePath
): Buffer {
  const buf = readFileSync(filePath);
  verifyBufferSha256(buf, expectedSha256, label);
  return buf;
}

export async function readVerifiedFile(
  filePath: string,
  expectedSha256: string,
  label: string = filePath
): Promise<Buffer> {
  const buf = await fs.readFile(filePath);
  verifyBufferSha256(buf, expectedSha256, label);
  return buf;
}

export function parseVerifiedManifest(
  raw: Buffer | Uint8Array,
  lock: Pick<ArtifactLock, "corpus_sha" | "manifest_sha256">,
  label = "manifest.json"
): Manifest {
  verifyBufferSha256(raw, lock.manifest_sha256, label);
  const manifest = JSON.parse(Buffer.from(raw).toString("utf8")) as Manifest;
  if (manifest.corpus?.sha !== lock.corpus_sha) {
    throw new Error(
      `corpus sha mismatch: manifest says ${manifest.corpus?.sha}, lock pins ${lock.corpus_sha}`
    );
  }
  if (manifest.corpus?.dirty !== false) {
    throw new Error("refusing a release built from a dirty or unattested corpus checkout");
  }
  return manifest;
}

export function readVerifiedRulespecYamlSync(
  artifactsDir: string,
  slug: string,
  lock: Pick<ArtifactLock, "rulespec_yaml_sha256">
): Buffer {
  const yamlName = `${slug}.rulespec.yaml`;
  const expected = normalizeSha256(
    lock.rulespec_yaml_sha256?.[yamlName],
    `artifacts.lock.json rulespec_yaml_sha256[${yamlName}]`
  );
  return readVerifiedFileSync(path.join(artifactsDir, yamlName), expected, yamlName);
}

export async function readVerifiedRulespecYaml(
  artifactsDir: string,
  slug: string,
  lock: Pick<ArtifactLock, "rulespec_yaml_sha256">
): Promise<Buffer> {
  const yamlName = `${slug}.rulespec.yaml`;
  const expected = normalizeSha256(
    lock.rulespec_yaml_sha256?.[yamlName],
    `artifacts.lock.json rulespec_yaml_sha256[${yamlName}]`
  );
  return readVerifiedFile(path.join(artifactsDir, yamlName), expected, yamlName);
}

export function resolveContainedPath(rootDir: string, relativePath: string, label: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, relativePath);
  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    throw new Error(`refusing path outside ${label}: ${relativePath}`);
  }
  return resolvedTarget;
}

export function loadVerifiedManifestSync(
  artifactsDir: string,
  lock: Pick<ArtifactLock, "corpus_sha" | "manifest_sha256">
): Manifest {
  const manifestPath = path.join(artifactsDir, "manifest.json");
  const raw = readFileSync(manifestPath);
  return parseVerifiedManifest(raw, lock, manifestPath);
}

export async function loadVerifiedManifest(
  artifactsDir: string,
  lock: Pick<ArtifactLock, "corpus_sha" | "manifest_sha256">
): Promise<Manifest> {
  const manifestPath = path.join(artifactsDir, "manifest.json");
  const raw = await fs.readFile(manifestPath);
  return parseVerifiedManifest(raw, lock, manifestPath);
}

/**
 * Compute a deterministic SHA-256 over all regular files in a directory tree
 * sorted by UTF-8 relative POSIX path (`<rel>\0<file_sha256>\n`). Rejects
 * symlinks and non-regular entries.
 */
export function computeDirectoryTreeSha256(rootDir: string): string {
  const rootStat = lstatSync(rootDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`pinned corpus root must be a real directory (not a symlink): ${rootDir}`);
  }
  const entries: Array<[string, string]> = [];
  const walk = (dir: string, prefix: string) => {
    const names = readdirSync(dir);
    for (const name of names) {
      const fullPath = path.join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      const st = lstatSync(fullPath);
      if (st.isSymbolicLink()) {
        throw new Error(`unexpected symlink in pinned corpus tree: ${rel}`);
      }
      if (st.isDirectory()) {
        walk(fullPath, rel);
      } else if (st.isFile()) {
        entries.push([rel, sha256Hex(readFileSync(fullPath))]);
      } else {
        throw new Error(`unexpected non-regular entry in pinned corpus tree: ${rel}`);
      }
    }
  };
  walk(rootDir, "");
  entries.sort(([a], [b]) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8")));

  const hasher = createHash("sha256");
  for (const [rel, fileSha] of entries) {
    hasher.update(`${rel}\0${fileSha}\n`, "utf8");
  }
  return hasher.digest("hex");
}

export function verifyDirectoryTreeSha256(
  rootDir: string,
  expectedSha256: string,
  label: string = rootDir
): string {
  const expected = normalizeSha256(expectedSha256, label);
  const actual = computeDirectoryTreeSha256(rootDir);
  if (actual !== expected) {
    throw new Error(
      `corpus tree sha256 mismatch for ${label}: expected ${expected}, got ${actual}`
    );
  }
  return actual;
}
