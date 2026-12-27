/**
 * Fetch the pinned rulespec-us program-artifacts release into engine/artifacts/.
 *
 * Reads artifacts.lock.json (the single pin for the whole app), downloads
 * manifest.json plus every `<slug>.compiled.json` / `<slug>.rulespec.yaml`
 * release asset, and verifies manifest.json, every compiled artifact, and
 * every composed rulespec YAML against their pinned SHA-256 digests. Files
 * that already exist with a matching hash are skipped, so re-runs are cheap
 * and idempotent.
 *
 * Run: bun run artifacts:fetch   (or: npx tsx scripts/fetch-artifacts.ts)
 */
import { promises as fs } from "node:fs";
import path from "node:path";

import {
  type ArtifactLock,
  type Manifest,
  normalizeSha256,
  parseVerifiedManifest,
  sha256Hex,
  verifyBufferSha256,
} from "../src/lib/artifact-integrity";

export type { Manifest };

const ROOT = path.resolve(path.join(import.meta.dirname ?? __dirname, ".."));
const LOCK_PATH = path.join(ROOT, "artifacts.lock.json");
const ARTIFACTS_DIR = path.join(ROOT, "engine", "artifacts");

function releaseAssetUrl(lock: ArtifactLock, asset: string): string {
  return `https://github.com/${lock.repo}/releases/download/${lock.release_tag}/${asset}`;
}

async function readFileIfPresent(p: string): Promise<Buffer | null> {
  try {
    return await fs.readFile(p);
  } catch {
    return null;
  }
}

async function writeAtomic(targetPath: string, data: Buffer): Promise<void> {
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, data);
  try {
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

async function download(url: string): Promise<Buffer> {
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok) throw new Error(`download failed ${r.status}: ${url}`);
  return Buffer.from(await r.arrayBuffer());
}

async function main() {
  const lock = JSON.parse(await fs.readFile(LOCK_PATH, "utf8")) as ArtifactLock;
  await fs.mkdir(ARTIFACTS_DIR, { recursive: true });

  console.log(`==> release ${lock.release_tag} from ${lock.repo}`);
  const manifestPath = path.join(ARTIFACTS_DIR, "manifest.json");
  const expectedManifestSha = normalizeSha256(lock.manifest_sha256, "artifacts.lock.json manifest_sha256");
  const existingManifest = await readFileIfPresent(manifestPath);
  let manifest: Manifest;
  if (existingManifest && sha256Hex(existingManifest) === expectedManifestSha) {
    manifest = parseVerifiedManifest(existingManifest, lock, "manifest.json");
  } else {
    const manifestBuf = await download(releaseAssetUrl(lock, "manifest.json"));
    manifest = parseVerifiedManifest(manifestBuf, lock, "manifest.json");
    await writeAtomic(manifestPath, manifestBuf);
  }

  let downloaded = 0;
  let skipped = 0;
  for (const program of manifest.programs) {
    const slug = program.artifact.replace(/\.compiled\.json$/, "");

    // Compiled artifact — sha256-verified against the verified manifest.
    const expectedArtifactSha = normalizeSha256(program.artifact_sha256, program.artifact);
    const artifactPath = path.join(ARTIFACTS_DIR, program.artifact);
    const existingArtifact = await readFileIfPresent(artifactPath);
    if (existingArtifact && sha256Hex(existingArtifact) === expectedArtifactSha) {
      skipped++;
    } else {
      const buf = await download(releaseAssetUrl(lock, program.artifact));
      verifyBufferSha256(buf, expectedArtifactSha, program.artifact);
      await writeAtomic(artifactPath, buf);
      downloaded++;
      console.log(`  fetched ${program.artifact}`);
    }

    // Composed rulespec YAML — sha256-verified against artifacts.lock.json.
    const yamlName = `${slug}.rulespec.yaml`;
    const expectedYamlSha = normalizeSha256(
      lock.rulespec_yaml_sha256?.[yamlName],
      `artifacts.lock.json rulespec_yaml_sha256[${yamlName}]`
    );
    const yamlPath = path.join(ARTIFACTS_DIR, yamlName);
    const existingYaml = await readFileIfPresent(yamlPath);
    if (!existingYaml || sha256Hex(existingYaml) !== expectedYamlSha) {
      const buf = await download(releaseAssetUrl(lock, yamlName));
      verifyBufferSha256(buf, expectedYamlSha, yamlName);
      await writeAtomic(yamlPath, buf);
      console.log(`  fetched ${yamlName}`);
    }
  }

  console.log(
    `==> ${manifest.programs.length} programs: ${downloaded} artifacts downloaded, ${skipped} already valid`
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
