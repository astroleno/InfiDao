# Flow planner paired benchmark

Use Node v22.22.0 and two distinct Git checkouts with installed dependencies and the same corpus snapshot. The runner verifies the actual checkout paths, production module digests, corpus and shard digests, package lock, and provider options. All commands below run from the root of the repository that contains the harness.

## Offline checks

```sh
node --test scripts/flow-planner-bench/paired.test.mjs
FLOW_BENCH_TEST_BASE="$BASE_CHECKOUT" FLOW_BENCH_TEST_CANDIDATE="$CANDIDATE_CHECKOUT" \
  node --test scripts/flow-planner-bench/paired.test.mjs
node node_modules/typescript/bin/tsc -p scripts/flow-planner-bench/tsconfig.json
```

The checkout tests use fixed mock responses, including a streamed review and provider quota error. Use a candidate that implements strict planning cues to exercise the comparison between a rejected raw shape and the actual retrieval observer. To keep the mock evidence, run the same harness directly with a new output directory.

```sh
node scripts/flow-planner-bench/paired.mjs --mock \
  --base "$BASE_CHECKOUT" --candidate "$CANDIDATE_CHECKOUT" \
  --points scripts/flow-planner-bench/fixture.json --output "$MOCK_OUTPUT"
```

## Provider measurement

```sh
node scripts/flow-planner-bench/paired.mjs --live \
  --base "$BASE_CHECKOUT" --candidate "$CANDIDATE_CHECKOUT" \
  --points "$FROZEN_POINTS" --output "$LIVE_OUTPUT" --env-file "$FLOW_ENV_FILE"
```

Drop `--env-file` to use the process environment. Live mode requires 16 distinct IDs and request payloads in a JSON array or in a top-level `cases` or `points` array. Each of the four entry and content-scope combinations requires four points. Use seeded opens or canonical clicks in core-only or core-plus-poetry scope. Each entry supplies `id` and a production `request` with `op: "open"` and `contentPacks`, plus a nonempty seed or `restartFrom` and `selection`. These entry paths exclude the default landing and branch flows with a forced quotation. The harness verifies original source and UTF-16 click bounds and forwards allowlisted request fields. Model calls exclude reference labels and other fixture metadata.

Both workers preheat the indexes before timing. Within each input layer and scope, pairs alternate A/B and B/A in input order. Slots run serially with fresh stores and owners. There are at most four provider sends per slot, including product correction, and 128 for the run. The harness does not retry. Provider HTTP 401, 402, 403 or 429 stops the run after the triggering slot. An interrupted in-flight slot without a receipt keeps its reserved ceiling.

## Evidence

The owner-only output directory contains `evidence.jsonl`. It records the schedule, preflight, dispatch markers, and one result per slot, including failures and unattempted slots. A completed run checks that both worktrees still match their preflight identities. The CLI exits nonzero for a run-level stop and reports individual service failures in their result rows.

- `planning` reads a bounded clone of the first non-streaming planner reply when available. `planning.cues` contains the retained allowlisted fields. `planning.cueShape` describes the raw list before projection or masking, with `absent`, `valid` or `invalid` status, raw array length, and per-item summaries for up to 12 entries. Required-field states distinguish missing fields, wrong types, unknown enum values, and excessive text length. Unknown keys are counted without saving their names or values. A non-array value contributes only its JSON type. If the planner reply cannot be parsed, the capture status reports this and there is no shape verdict.
- The shape check mirrors the strict candidate contract for up to two `{pack, kind, text}` entries and at most 64 UTF-16 units of text per entry. `replayable` means the original field absence or valid values can be reconstructed from the capture. Invalid input retains a verdict and partial field evidence but cannot be reconstructed byte-for-byte. The shape verdict precedes content-scope, duplicate, already-read, and corpus verification rules. Credentials, headers, system prompts and full replies are excluded.
- `snapshot.verifiedCues` records the cues and source IDs that the production retrieval hook actually accepted, with its original quote when supplied. It is null when the hook omits the field. The snapshot also preserves effective terms, source exclusions, force and prior quotations, Top40 sources and Top12 excerpts, with corpus versions, hashes and UTF-16 bounds. `windowAudit` checks the actual generation input order, sources, original text and offsets against those excerpts.
- `delivery` records the terminal quotation, explanation and reflection once verified. The first and final quotations must both have exact UTF-16 bounds within independently checked excerpt text already sent in a generation request. The retrieval observer must match the independently resolved request scope, with source authority drawn from the active core version or active poetry pack. `status` and `delivery.verified` report end-state verification separately. `calls` records attempts, sends, stages and production corrections. Mock receipts are marked and never count as external requests.
- `timings` measures the first local service event, first event with a quotation, terminal service time and production phases. Independent source and window checks run after the timer. These measurements exclude route transport and browser rendering.
