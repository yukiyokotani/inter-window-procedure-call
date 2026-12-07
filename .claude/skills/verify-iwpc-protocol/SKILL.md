---
name: verify-iwpc-protocol
description: Model-check the iwpc v1 protocol (connection handshake, reload, call and handler lifecycles) with TLA+/TLC against packages/iwpc/spec/Iwpc.tla. Use before and after any change to packages/iwpc/spec/, packages/iwpc/src/core/ (the step() state machine), packages/iwpc/src/connect/, the effect handling in packages/iwpc/src/peer.ts, or the Connection / Core state machine / Wire sections of docs/DESIGN.md; also when a bug report involves reloads, timeouts, $/cancel, $/bye, duplicate or late responses, or a peer stuck in "connected".
---

# Verify the iwpc protocol

`packages/iwpc/spec/Iwpc.tla` is the specification of the iwpc v1 protocol.
`packages/iwpc/src/core/` is written to mirror it: one `step(state, event)`
branch per TLA+ action. This skill tells you whether a change keeps the
protocol's promises, and how to keep the model and the code in step.

Read `packages/iwpc/spec/README.md` first. It states every property in plain
words with the harm if it breaks, the bounds, the assumptions, what is not
covered, and the action ↔ `step` event table.

## Does your change touch verified code?

Yes if it changes any of:

- `packages/iwpc/spec/**` (the model, configs, mutants, runner).
- `packages/iwpc/src/core/**`: every `step` branch maps to one action in the
  README table and names it in a comment. Covered in full: `src/core/model/`
  checks the real `step` against the model (see "Check the code").
- `packages/iwpc/src/connect/**` (how `$/connect` is posted, retried and
  answered; which transport each session gets) and the part of
  `packages/iwpc/src/peer.ts` that turns transport callbacks and timers into
  `step` events (which transport an event came from, when timers are armed
  and cleared).
- The built-in transports' close and delivery behaviour in
  `packages/iwpc/src/transport/` (the model assumes per-direction FIFO, no
  delivery after `close()`, and one session channel per accepted `$/connect`).
- `docs/DESIGN.md` sections Wire (reserved methods, ids, error codes),
  Connection and Core state machine.

Not covered by the model: payload validation, the wire parser, `contract/`,
`react/` (they have tests). Two things are checked by exhaustive or
differential tests instead of the model, and those tests are part of this
check: `bus.ts` (`src/bus.model.test.ts`, every interleaving of emits,
deliveries, validations and a close) and several children per parent
(`src/isolation.test.ts`: a child's trace does not depend on its siblings,
with one shared `serve`). A change to `bus.ts`, to what `createIwpc` shares
between peers, or to `serve` dispatch must keep them passing.

The shell is covered by obligation, not by the model checker: the model's
proof holds for the running system only while `peer.ts` keeps the
obligations listed in `src/core/README.md` ("What the shell must
guarantee"). `peer.ts` marks each with an `Obligation <n>` comment and
`src/peer.test.ts` has one `describe` per obligation; the table under
"Where `peer.ts` keeps them" maps them. When you change `peer.ts` or
`connect/`, check that table first: a change that breaks an obligation is a
protocol change even if `step` is untouched. Handshake adapters are tested
against fake windows and real `BroadcastChannel`s (`src/connect/*.test.ts`)
and in Chromium, Firefox and WebKit (`browser/handshake.spec.ts`, run by
`pnpm e2e`).

## Run it

```sh
packages/iwpc/spec/check.sh --all
```

Needs Java 11+, found via `$JAVA_HOME`, a working `java` on `PATH`, or
`brew --prefix openjdk` (keg-only Homebrew install works as is). The script fetches a pinned `tla2tools.jar` into
`packages/iwpc/spec/.cache/` (gitignored), verifies its checksum, runs TLC on
every `*.cfg` (each must print `PASS`) and every `mutants/*.cfg` (each must
print `CAUGHT`), and exits non-zero otherwise. Full TLC output for each run is
in `packages/iwpc/spec/.cache/out/<config>.out`. One config runs in well under
a couple of minutes; if a change pushes one past that, split or shrink the
config rather than letting the check become something people skip.
Larger bounds live in `spec/deep/` and run with `check.sh --deep` (nightly
in CI, `.github/workflows/model-deep.yml`, and on demand); run them too
after a model change that touches the handshake, reloads or faults.

`./check.sh Iwpc.cfg` or `./check.sh mutants/SettleOnce.cfg` runs one.

## Check the code

```sh
pnpm --filter @silurus/iwpc test:model        # a few minutes
pnpm --filter @silurus/iwpc test:model:deep   # the deep/ configs (nightly)
```

`src/core/model/explorer.ts` composes a parent and a child `step` with an
environment that offers exactly the model's environment actions and
searches every config's state space. It checks every invariant in every
state, both liveness properties (an SCC check under the model's weak
fairness), and that the explored states map onto exactly TLC's
distinct-state count and depth (`CONFIGS` in
`src/core/model/conformance.test.ts` holds TLC's numbers; `DEEP_CONFIGS`
those of `spec/deep/`). The spec's mutants, as wrappers around `step` (`src/core/model/mutants.ts`), must each
be caught. `pnpm test` runs a subset in a few seconds. `src/core/README.md`
lists the refinements beyond the model and what `peer.ts` must guarantee
for the result to hold in the running system.

A count that differs from TLC's means the code and the model disagree
somewhere: find the first state where they part (the explorer's `observe`
hook and `modelKey` help) before deciding which is wrong.

## Read the result

Read every TLC result with pstack's `/statechart` skill, on `Iwpc.tla` with
the config that failed. It turns an invariant or temporal violation into its
shortest path told in plain words, and draws the state chart when the check
passes. Use it by name; do not copy its commands into this repo.

A violation names a property. Write the counterexample as numbered steps in
the protocol's own words ("the child reloads", "the parent accepts page 1's
late `$/connect`"), one per action, using the README's action table.

## Real bug or modelling error?

Replay the counterexample against the code, one step per action:

- Write it as a test that feeds the same events to `step` and checks the
  property on the resulting states (the explorer's counterexamples are
  already step events). If every step can
  happen and the property breaks, it is a bug in the code or the protocol.
  If some step cannot happen in the code or the browser (an ordering the
  platform guarantees, an event the shell never emits), the model is wrong:
  fix the model, and say in the commit which assumption was wrong.
- For a protocol change not yet in the code, replay it against
  `docs/DESIGN.md` and the README's assumptions. A step that relies on browser behaviour that cannot occur is a
  modelling error. Otherwise it is a protocol bug: fix the rule, encode it in
  the model, and change `docs/DESIGN.md` to match.

Never weaken a property, drop it from a config, or shrink the bounds to make a
failure go away. A finding stays a finding until the protocol or the code is
fixed.

## Change the model for an intended change

1. Find the action for each `step` branch you change in the README table.
   Keep the 1:1 mapping: a new branch gets a new action named for its event;
   one indivisible `step` call stays one action.
2. Edit `Iwpc.tla` from the design, not from what makes TLC pass. New
   variables go into `vars` and into every action's `UNCHANGED`.
3. If the change alters a promise, change the property and its README row,
   with the reason. A new property gets a mutant: add a `Mutant...` constant
   that removes the guarding rule, set it `FALSE` in every config, and add
   `mutants/<Property>.cfg` whose first line is `\* expect: <Property>`.
4. Run `check.sh --all`. A pass on a changed model proves nothing until the
   mutants are caught too. Then change `src/core/` to match and run
   `test:model` with TLC's new counts in `conformance.test.ts`.
5. Update the README (rules, table, bounds and state counts) and
   `docs/DESIGN.md` in the same change.

## Sync record

- Current: confirmed at f78616a on `v1-rewrite` (after #92 and #95, with
  the R20 three-way handshake, the `LoseResult` fault and the window tree
  model `spec/tree/WindowTree.tla`). The counts below supersede the older
  entries, which record earlier models.
  - `check.sh --all`: all 29 configs pass (14 in `spec/`, 15 in
    `spec/tree/`), all 34 mutants are caught. Distinct states: Iwpc 281,866;
    IwpcChildCalls 24,392; IwpcCalls 594,946; IwpcHeartbeat 439,403;
    IwpcHeartbeatParent 85,660; IwpcHeartbeatChild 4,532; IwpcFaults
    53,713; IwpcFaultsChild 131,818; IwpcParentReload 19,812;
    IwpcParentReloadHeartbeat 29,362; IwpcBfcache 161,327;
    IwpcBfcacheChild 200,805; IwpcCombined 119,106; IwpcPinned 43,764.
    Tree: TreeClose 22,760; TreeKeep 35,230; TreeSiblings 46,933;
    TreeUnbound 6,438; TreeChildReload 28,061; TreeKeepChildReload 46,268;
    TreeTwoRequests 54,399; TreeRelease 117,612; TreeReleaseReload 165,459;
    TreeReleaseLeaf 57,181; TreeDrops 107,964; TreeDropsForced 20,417;
    TreeDropsUnbound 126,027; TreeDropsKeep 165,155; TreeReleaseDrops
    81,716.
  - `check.sh --deep`: all 14 deep configs pass. Distinct states / depth:
    IwpcDeepBfcache 11,202,094 / 32; IwpcDeepCalls 4,902,441 / 27;
    IwpcDeepChildCalls 875,593 / 37; IwpcDeepEpochs 165,828 / 29;
    IwpcDeepFaults 1,411,831 / 32; IwpcDeepHeartbeatChild 2,391,621 / 37;
    IwpcDeepHeartbeatChildOnly 1,221,442 / 36; IwpcDeepParentReload
    1,404,491 / 33; IwpcDeepParentReloadFaults 2,523 / 18; TreeDeepDrops
    222,284 / 23; TreeDeepDropsKeep 394,728 / 25; TreeDeepDropsUnbound
    259,034 / 23; TreeDeepReloads 925,324 / 29; TreeDeepRequests
    846,818 / 30.
  - With several workers, TLC can report a depth one higher than the true
    one. TreeDeepDrops and TreeDeepDropsUnbound showed 24 with 10 workers
    and 23 with `-workers 1`; the explorer agrees with 23. Compare state
    counts, and check a differing depth with one worker before changing a
    recorded number.
  - `test:model` (87 tests) and `test:model:deep` (12 tests) pass with
    these counts and depths. The explorer is skipped for IwpcDeepCalls and
    IwpcDeepBfcache (memory); TLC checks them. `step` and `treeStep` were
    checked against the models by these state-for-state mappings, not by a
    separate line-by-line reading.

- Model confirmed with TLC at the commit that adds this line on branch
  `claude/v1-core-903ba8` (find it with
  `git log -1 --format=%h -- .claude/skills/verify-iwpc-protocol/SKILL.md`),
  after the heartbeat-timeout change of commit 4456548: every config passes,
  every mutant is caught. Distinct states: Iwpc 134,844; IwpcChildCalls
  271,533; IwpcCalls 327,526; IwpcHeartbeat 39,195; IwpcHeartbeatChild
  143,597; IwpcFaults 300,452; IwpcFaultsChild 31,095. A changed count after
  an edit is expected; an unchanged model with a changed count is not.
- Code confirmed at the same commit: every `step` branch matches its action;
  `test:model` explores all seven configs with no violation, and the
  explored states map onto exactly the counts above and TLC's depths; all
  nine code mutants are caught.

- Shell confirmed at the commit that adds this line on branch
  `claude/v1-peer-43b204`: `src/peer.ts` and `src/connect/` added with no
  model change (every input the shell feeds is an existing model action:
  the closed-window watch and a custom transport closing feed
  `TransportClosed` then `Dispose`; a handler is reported settled at its
  abort, a `HandlerSettles` step). `check.sh --all`: every config passes
  with the counts above, every mutant is caught; `test:model` passes with
  the same counts; `step` unchanged. Outside the model, recorded in
  `docs/DESIGN.md`: a custom transport given to `connect()` carries one
  session, so its parent answers only the first `$/connect` id.

Move this record forward only after you have run `check.sh --all` with every
config passing and every mutant caught, and `test:model` passing with the
same counts, and confirmed that each `step` branch still matches its action
at the new commit. Write the
commit you checked, not the one you hoped for. If you could not run the check,
leave the record as it is and say so.
