# Chatbot demo

Live demo at [axiom.org/chatbot](https://axiom.org/chatbot): an OpenAI model (`gpt-6-luna` by default) that answers benefit and tax questions by calling the [Axiom rules engine](https://github.com/TheAxiomFoundation/axiom-rules-engine), with an optional side-by-side against the same model without tools. The app is fully **catalog-driven**: it can answer questions and run calculations for a deliberate allowlist of 34 programs from the pinned [rulespec-us](https://github.com/TheAxiomFoundation/rulespec-us) `program-artifacts` release (SNAP, cash assistance, federal and state income tax, payroll tax, and more; `/programs` lists the served programs). Programs listed in `src/lib/paused-programs.ts` are paused, every State's cash assistance and eight States' SNAP: the tools return a fixed reply for them, with no amount and no eligibility answer, because their encoded rules aren't complete. Deleting a program's line brings it back. For the other SNAP programs the app first asks, once in a chat, about savings, age or disability and where the household lives (`src/lib/snap-household.ts`), and prints under every SNAP result what it took as given, read from the request to the engine (`src/lib/snap-given.ts`, `src/lib/paused-answer.ts`). Under a California benefit it prints at most two sentences on what the calculation can't count yet (`src/lib/snap-cases.ts`). The tools give no answer for a household in which somebody can't get SNAP (`src/lib/snap-members.ts`). The facts that say so stand in `src/lib/snap-member-facts.json`, for each State, with the sentence that replaces the amount and what lifts them. The same file lists the harmless ones among the facts that the calculation doesn't use; any other fact of that kind, also one that is new in the catalog, stops the result until somebody has looked at it. For Colorado they give no "$0" or "not eligible", because Axiom doesn't apply that State's higher income limit yet, unless somebody lives alone and can't get SNAP at any income, for example an adult without a qualifying immigration status, and in California, Colorado and New York no answer for somebody who lives alone and whose case the rules leave open (`src/lib/snap-undetermined.ts`). As of Oct 9, 2026: rulespec-us program-artifacts-16a667719019 (16a66771), axiom-rules-engine 98af0dce.

The grounded side's system prompt requires every dollar amount to come from an `axiom-rules-engine` compute against sha256-verified compiled artifacts, never from model recall. That is an instruction, not a runtime guarantee; `bun run eval:llm` checks that the figures in a reply appear in that turn's tool results.

## AI disclosure

Every session starts under a compact notice (`src/components/SessionNotice.tsx`) naming the AI model and describing answers as estimates from encoded rules that may be incomplete. Its “Details” disclosure explains agency decisions, catalog coverage and where messages go (OpenAI), where the facts used in a calculation go (the engine on Modal, whose error for one that takes too long can name the program), and that this website's own code writes nothing about them to the server log. Google Analytics tracks page views, scrolling, time on the page and outbound links, with the full address of a link that is clicked; PostHog tracks page use and records sessions. The conversation, composer and chat errors carry `ph-no-capture`, which masks those elements in session recordings and excludes them from autocapture. Console recording is explicitly disabled, and chat errors are not logged to the browser console. The model name follows `FINBOT_MODEL`, and coverage labels follow the generated catalog. Each tool card and each program page shows the program's incomplete-output flags; a program with no flags is not a claim that its encoding is complete.

Links can enable comparison with `?compare=1` without clearing the chat, and prefill plain text with `?q=<question>` (500-character cap). Automatic submission requires `&go=1`; without it the question stays in the composer. Startup saves these options, then removes `q` from the browser URL before analytics starts. The initial request URL can still appear in hosting logs. A one-line estimate reminder also sits under the message box.

Don't describe these rules as "certified" in this app unless they are in Axiom's certification ledger (api.axiom.org `/v1/ready`, which reported the ledger empty on 2026-09-28). The release manifest only lists each program's `outputs`. The catalog's `certified` / `certified_outputs` fields are legacy internal names for "listed in the manifest's outputs"; user- and model-facing text calls them published outputs.

## How it works

Everything hangs off one pin, `artifacts.lock.json`:

```
artifacts.lock.json ──▶ scripts/fetch-artifacts.ts ──▶ engine/artifacts/*.compiled.json  (gitignored, sha256-verified)
                    ──▶ scripts/generate-catalog.ts ──▶ src/lib/generated/catalog.json   (committed)
                    ──▶ modal_app.py                 ──▶ Modal-hosted engine image
```

- **`scripts/generate-catalog.ts`** walks the allowlisted compiled artifacts' IR to derive, per program: all queryable outputs (with legal ids and units), every input slot the rules reach (grouped by entity, with inferred dtypes and defaults), relations with related-entity inference, and `acknowledged_incomplete` flags from the program specs. No per-program code anywhere.
- **`src/lib/request-builder.ts`** turns catalog metadata + user facts into a complete engine request (defaults for every unspecified slot, one member instance per household member, relation tuples, queries grouped by period grain).
- **`src/lib/tools.ts`** exposes five generic tools to the LLM: `list_programs`, `describe_program`, `compute`, `lookup_value`, `fetch_citation`. Unknown slot/output names return structured errors with nearest-match suggestions so the model self-corrects.
- **`/programs`** is a static coverage browser generated from the catalog — published outputs, incomplete flags, input slots, and links to the spec at the pinned corpus sha.

## Stack

| Layer | What |
|---|---|
| Chat UI | Next.js 15 App Router + AI SDK (`ai` + `@ai-sdk/openai` + `@ai-sdk/react`) |
| Engine | `axiom-rules-engine` Rust binary, Modal-hosted in production or spawned locally |
| Rules content | Compiled artifacts from the pinned `rulespec-us` GitHub release (no repo cloning, no local compilation) |
| Citations | `axiom.org/api/axiom/documents/...` + app.axiom-foundation.org legal links |

## Setup

You need Rust + Node or Bun.

```bash
# 1. Build the engine binary at the pinned ref + fetch release artifacts
bun run engine:setup

# 2. Install web deps
bun install

# 3. Add your OpenAI key
cp .env.example .env.local        # set OPENAI_API_KEY

# 4. Verify the engine paths
bun run test:smoke                # computes all programs with defaults
bun run test:regression           # exact-value fixture cases

# 5. Dev server
bun run dev
```

## Bumping the release pin

When rulespec-us publishes a new `program-artifacts-<sha>` release:

1. Update `release_tag` + `corpus_sha` in `artifacts.lock.json` (and `engine.ref` if the engine moved), record the verified pin date in `src/lib/pin-stamp.ts`, and update the `As of` line in `README.md`.
2. `bun run artifacts:fetch` — downloads and sha256-verifies the new artifacts.
3. `bun run catalog:generate` — regenerates `src/lib/generated/catalog.json`; **review the coverage report and warnings** it prints (new programs, relation-inference fallbacks, period-coverage gaps).
4. `bun run test:smoke` — every program must compute green with pure defaults.
5. `bun run test:regression && bun run typecheck && bun run build`.
6. Commit the lock + catalog, deploy Modal (`modal deploy modal_app.py`), then Vercel.

New programs in the release appear in the chat and on `/programs` after deliberate expansion of `CATALOG_PROGRAM_SLUGS` in `scripts/generate-catalog.ts` and catalog regeneration. If a heuristic picks a wrong display name or primary output for a program, override it in `src/lib/catalog-overlay.ts`.

## What the demo will not do

- No fallback when the release does not include a program: the model says Axiom has not encoded it instead of guessing.
- Outputs flagged `acknowledged_incomplete` in the program specs are computed but flagged in the tool cards, and the model is instructed to say so in its answer.
- US only.

## Verification

```bash
bun run typecheck
bun run build
bun run test:legal-links
bun run test:smoke          # needs the engine (local binary or AXIOM_ENGINE_URL)
bun run test:regression     # needs the engine
bun run test:oracle         # engine vs frozen PolicyEngine values on identical households
bun run eval:llm            # end-to-end LLM answers vs engine/oracle ground truth (needs dev server + OPENAI_API_KEY)
```

`eval:llm` calls the `bun run dev` server at `http://localhost:3000/gallery/chatbot`. For another port or host, set `FINBOT_EVAL_URL` to the full address, including `/gallery/chatbot`.

`test:oracle` compares the request-builder path against PolicyEngine (`policyengine-us`) on identical households — SNAP in NY/CO/CA/AZ and federal income tax/CTC — with the PolicyEngine side frozen in `scripts/oracle-cases.json` (PolicyEngine-US 1.774.5, period July 2026, frozen Oct 20, 2026; refresh via `python3 scripts/oracle-pe.py --update`). Population-scale Axiom↔PolicyEngine agreement is tracked separately in [axiom-oracles](https://github.com/TheAxiomFoundation/axiom-oracles).

## Deployment

Two services:

- **Modal** (PolicyEngine workspace) hosts the `axiom-rules-engine` binary + all release artifacts (`modal_app.py`, pin read from `artifacts.lock.json`).
- **Vercel** (`axiom-foundation` team) hosts the Next.js app, calling Modal via `AXIOM_ENGINE_URL`.

Local dev works without either service because the engine adapter falls back to the local Rust binary when `AXIOM_ENGINE_URL` is unset.

Step-by-step in [DEPLOY.md](./DEPLOY.md).
