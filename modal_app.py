"""Modal deployment for the FinBot axiom-rules-engine engine.

Hosts the Rust ``axiom-rules-engine`` binary as an HTTP service, with every
compiled artifact from the pinned rulespec-us program-artifacts release baked
into the image. The Vercel-hosted Next.js app calls this service from its tool
layer (see src/lib/engine.ts).

The single pin lives in ``artifacts.lock.json`` — the same file the local
setup (scripts/setup-engine.sh) and catalog generator use. Bumping the pin and
redeploying picks up new/updated programs; no per-program configuration here.

Deploy with:
    modal deploy modal_app.py

Build cost: the first deploy compiles Rust (~3-4 min); subsequent deploys
reuse the cached layer unless the pin changes (the lock contents key the
layer cache).
"""

import json
from pathlib import Path

import modal

app = modal.App("axiom-engine")

LOCK = json.loads((Path(__file__).parent / "artifacts.lock.json").read_text())
ENGINE_REPO = LOCK["engine"]["repo"]
ENGINE_REF = LOCK["engine"]["ref"]
RELEASE_REPO = LOCK["repo"]
RELEASE_TAG = LOCK["release_tag"]
CORPUS_SHA = LOCK["corpus_sha"]
MANIFEST_SHA256 = LOCK["manifest_sha256"]

RELEASE_BASE = f"https://github.com/{RELEASE_REPO}/releases/download/{RELEASE_TAG}"


def _verify_sha256(data: bytes, expected: str, label: str) -> str:
    import hashlib
    import re

    normalized = expected.strip().lower() if isinstance(expected, str) else ""
    if not re.fullmatch(r"[0-9a-f]{64}", normalized):
        raise RuntimeError(f"invalid sha256 pin for {label}: {expected!r}")
    actual = hashlib.sha256(data).hexdigest()
    if actual != normalized:
        raise RuntimeError(f"sha256 mismatch for {label}: expected {normalized}, got {actual}")
    return actual


def _load_verified_manifest(manifest_bytes: bytes, corpus_sha: str, manifest_sha256: str) -> dict:
    import json

    _verify_sha256(manifest_bytes, manifest_sha256, "manifest.json")
    manifest = json.loads(manifest_bytes.decode("utf-8"))
    corpus = manifest.get("corpus") if isinstance(manifest, dict) else None
    if not isinstance(corpus, dict) or corpus.get("sha") != corpus_sha:
        raise RuntimeError("corpus sha mismatch vs artifacts.lock.json")
    if corpus.get("dirty") is not False:
        raise RuntimeError("refusing a release built from a dirty or unattested corpus checkout")
    return manifest


def fetch_artifacts(base: str, corpus_sha: str, manifest_sha256: str) -> None:
    """Build-time step: download and SHA-256 verify manifest.json and every
    compiled artifact listed in the release manifest. Runs via
    Image.run_function — explicit RuntimeError checks rather than assert so
    python -O cannot strip integrity verification."""
    import os
    import pathlib
    import urllib.request

    def _write_atomic(target: pathlib.Path, payload: bytes) -> None:
        tmp = target.with_name(f".{target.name}.{os.getpid()}.tmp")
        tmp.write_bytes(payload)
        try:
            tmp.replace(target)
        except Exception:
            tmp.unlink(missing_ok=True)
            raise

    artifacts_dir = pathlib.Path("/opt/artifacts")
    artifacts_dir.mkdir(parents=True, exist_ok=True)
    manifest_bytes = urllib.request.urlopen(base + "/manifest.json").read()
    manifest = _load_verified_manifest(manifest_bytes, corpus_sha, manifest_sha256)
    _write_atomic(artifacts_dir / "manifest.json", manifest_bytes)
    for program in manifest["programs"]:
        name = program["artifact"]
        data = urllib.request.urlopen(base + "/" + name).read()
        _verify_sha256(data, program["artifact_sha256"], name)
        _write_atomic(artifacts_dir / name, data)
    print(f"fetched {len(manifest['programs'])} verified artifacts")


image = (
    modal.Image.debian_slim(python_version="3.13")
    .apt_install("git", "curl", "build-essential", "pkg-config", "libssl-dev", "ca-certificates")
    .run_commands(
        # Pinned Rust install — minimal profile, stable channel.
        "curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs "
        "| sh -s -- -y --default-toolchain stable --profile minimal",
    )
    .run_commands(
        # Layer cache key: the pin itself.
        f"echo 'engine: {ENGINE_REF} release: {RELEASE_TAG}'",
        f"git clone https://github.com/{ENGINE_REPO}.git /opt/axiom-rules-engine",
        f"cd /opt/axiom-rules-engine && git checkout {ENGINE_REF}",
        ". $HOME/.cargo/env && cd /opt/axiom-rules-engine && cargo build --release",
    )
    # The lock file must exist inside the image: this module re-imports in
    # the container (both for run_function at build time and web() at
    # runtime), and the module-level LOCK read above resolves to /root/.
    .add_local_file(
        Path(__file__).parent / "artifacts.lock.json",
        "/root/artifacts.lock.json",
        copy=True,
    )
    .run_function(fetch_artifacts, args=(RELEASE_BASE, CORPUS_SHA, MANIFEST_SHA256))
    .pip_install("fastapi>=0.109", "uvicorn>=0.27", "pydantic>=2.0")
)


@app.function(
    image=image,
    scaledown_window=300,  # keep warm 5 min after the last request
    timeout=60,
)
@modal.concurrent(max_inputs=10)
@modal.asgi_app(label="axiom-engine")
def web():
    """HTTP wrapper around the axiom-rules-engine binary.

    POST /run         {program, request}  → ExecutionResponse
    GET  /health      → {ok, programs, release}
    """
    import json
    import subprocess
    from pathlib import Path

    from fastapi import FastAPI, HTTPException, Request
    from fastapi.middleware.cors import CORSMiddleware

    BIN = "/opt/axiom-rules-engine/target/release/axiom-rules-engine"
    ARTIFACTS_DIR = Path("/opt/artifacts")
    manifest = _load_verified_manifest(
        (ARTIFACTS_DIR / "manifest.json").read_bytes(),
        CORPUS_SHA,
        MANIFEST_SHA256,
    )
    ARTIFACTS: dict[str, tuple[str, str]] = {}
    for entry in manifest["programs"]:
        filename = entry["artifact"]
        slug = filename.removesuffix(".compiled.json")
        artifact_path = ARTIFACTS_DIR / filename
        expected_sha = entry["artifact_sha256"]
        _verify_sha256(artifact_path.read_bytes(), expected_sha, filename)
        ARTIFACTS[slug] = (str(artifact_path), expected_sha)

    api = FastAPI(title="Axiom Engine", version="0.2.0")

    # Allow the Vercel app and any preview deploys to call us. The engine is
    # stateless and idempotent; tightening this to a specific origin list can
    # happen in a follow-up if we ever expose user-specific data.
    api.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["*"],
    )

    @api.get("/health")
    async def health():
        return {
            "ok": Path(BIN).exists(),
            "binary": BIN,
            "release": RELEASE_TAG,
            "engine_ref": ENGINE_REF,
            "programs": {
                slug: {"artifact": path, "exists": Path(path).exists()}
                for slug, (path, _) in ARTIFACTS.items()
            },
        }

    @api.post("/run")
    async def run(request: Request):
        body = await request.json()
        program = body.get("program")
        engine_request = body.get("request")
        if program not in ARTIFACTS:
            raise HTTPException(
                status_code=400,
                detail=f"unknown program: {program!r}; known: {list(ARTIFACTS)}",
            )
        if not isinstance(engine_request, dict):
            raise HTTPException(status_code=400, detail="missing or invalid `request` body")

        artifact_path, expected_sha = ARTIFACTS[program]
        try:
            _verify_sha256(Path(artifact_path).read_bytes(), expected_sha, f"{program}.compiled.json")
        except (OSError, RuntimeError) as err:
            raise HTTPException(status_code=500, detail=f"artifact verification failed: {err}")

        try:
            proc = subprocess.run(
                [BIN, "run-compiled", "--artifact", artifact_path],
                input=json.dumps(engine_request),
                text=True,
                capture_output=True,
                timeout=30,
            )
        except subprocess.TimeoutExpired:
            # Uncaught, the error can reach the log with the command, which names the program.
            raise HTTPException(status_code=504, detail="the calculation took longer than 30 seconds") from None
        if proc.returncode != 0:
            raise HTTPException(
                status_code=500,
                detail=f"axiom-rules-engine exited {proc.returncode}: {proc.stderr.strip()}",
            )
        try:
            return json.loads(proc.stdout)
        except json.JSONDecodeError as err:
            raise HTTPException(
                status_code=500,
                detail=f"could not parse engine output: {err}",
            )

    return api
