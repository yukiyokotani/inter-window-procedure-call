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
  README table. `core/` does not exist yet at the sync commit below; once it
  does, it is covered in full.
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

Not covered: payload validation, the wire parser, `contract/`, `bus.ts`,
`react/`. Those have tests.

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

`./check.sh Iwpc.cfg` or `./check.sh mutants/SettleOnce.cfg` runs one.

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

- Once `core/` exists, write it as a test that feeds the same events to
  `step` and checks the property on the resulting states. If every step can
  happen and the property breaks, it is a bug in the code or the protocol.
  If some step cannot happen in the code or the browser (an ordering the
  platform guarantees, an event the shell never emits), the model is wrong:
  fix the model, and say in the commit which assumption was wrong.
- Before `core/` exists, replay it against `docs/DESIGN.md` and the README's
  assumptions. A step that relies on browser behaviour that cannot occur is a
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
   mutants are caught too.
5. Update the README (rules, table, bounds and state counts) and
   `docs/DESIGN.md` in the same change.

## Sync record

- Model confirmed with TLC at the commit that adds this line on branch
  `claude/v1-formal-8237b8` (find it with
  `git log -1 --format=%h -- .claude/skills/verify-iwpc-protocol/SKILL.md`):
  every config passes, every mutant is caught. Distinct states: Iwpc 134,844;
  IwpcChildCalls 271,533; IwpcCalls 327,526; IwpcHeartbeat 31,563;
  IwpcHeartbeatChild 39,993; IwpcFaults 300,452; IwpcFaultsChild 31,095.
  A changed count after an edit is expected; an unchanged model with a
  changed count is not.
- Code confirmation: **none**. `packages/iwpc/src/core/` does not exist yet.

Move this record forward only after you have run `check.sh --all` with every
config passing and every mutant caught, and, once `core/` exists, confirmed
that each `step` branch still matches its action at the new commit. Write the
commit you checked, not the one you hoped for. If you could not run the check,
leave the record as it is and say so.
