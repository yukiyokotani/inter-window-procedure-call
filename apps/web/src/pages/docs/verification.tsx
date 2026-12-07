import spec from 'virtual:iwpc-spec';

import { DocShell } from '@/components/docs/doc-shell';
import { Commands, DocTable, Inline } from '@/components/docs/parts';
import { SpecFacts } from '@/components/docs/spec-facts';
import { Badge } from '@/components/ui/badge';
import { href, lang, text, tr } from '@/lib/i18n';
import type { SpecConfig } from '@/lib/spec';
import { mount } from '@/mount';
import { repoUrl } from '@/site';

const SPEC = 'packages/iwpc/spec';
const CORE = 'packages/iwpc/src/core';
const TREE = `${SPEC}/tree`;
const TREE_CORE = `${CORE}/tree`;

const count = new Intl.NumberFormat(lang === 'ja' ? 'ja-JP' : 'en-US');
const invariants = spec.properties.filter((p) => p.kind === 'invariant');
const temporal = spec.properties.filter((p) => p.kind === 'temporal');
/** Properties that more than one mutant configuration must violate. */
const twice = spec.properties
  .map((property) => property.name)
  .filter(
    (name) => spec.mutants.filter((mutant) => mutant.expect === name).length > 1
  );

function Repo({ path, children }: { path: string; children?: string }) {
  return (
    <a href={repoUrl(path)} target='_blank' rel='noopener noreferrer'>
      <code>{children ?? path}</code>
    </a>
  );
}

function Properties() {
  return (
    <ul className='flex flex-col divide-y divide-border rounded-lg border border-border bg-card/40 backdrop-blur-sm'>
      {spec.properties.map((property) => (
        <li
          key={property.name}
          id={property.name}
          className='flex scroll-mt-10 flex-col gap-3 p-4 sm:p-5'
        >
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <h3 className='font-mono text-sm font-semibold'>{property.name}</h3>
            <Badge variant='outline' className='font-normal'>
              {property.kind === 'invariant'
                ? tr('invariant', '不変条件')
                : tr('temporal property', '時相的性質')}
            </Badge>
          </div>
          <p className='text-base leading-7 text-foreground/90'>
            <Inline>{text(property.says)}</Inline>
          </p>
          <dl className='doc-facts'>
            <dt>{tr('If it broke', '破れた場合')}</dt>
            <dd>
              <Inline>{text(property.harm)}</Inline>
            </dd>
            <dt>{tr('Mutant', 'ミュータント')}</dt>
            <dd>
              <Inline>{text(property.mutant)}</Inline>
            </dd>
          </dl>
        </li>
      ))}
    </ul>
  );
}

const treeInvariants = spec.tree.properties.filter(
  (p) => p.kind === 'invariant'
);
const treeTemporal = spec.tree.properties.filter((p) => p.kind === 'temporal');

function TreeProperties() {
  return (
    <ul className='flex flex-col divide-y divide-border rounded-lg border border-border bg-card/40 backdrop-blur-sm'>
      {spec.tree.properties.map((property) => (
        <li
          key={property.name}
          id={property.name}
          className='flex scroll-mt-10 flex-col gap-3 p-4 sm:p-5'
        >
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <h4 className='font-mono text-sm font-semibold'>{property.name}</h4>
            <Badge variant='outline' className='font-normal'>
              {property.kind === 'invariant'
                ? tr('invariant', '不変条件')
                : tr('temporal property', '時相的性質')}
            </Badge>
          </div>
          <p className='text-base leading-7 text-foreground/90'>
            <Inline>{text(property.says)}</Inline>
          </p>
          {property.mutants.map((mutant) => (
            <dl key={mutant.flag} className='doc-facts'>
              <dt>{tr('Mutant', 'ミュータント')}</dt>
              <dd>
                <Inline>{`\`${mutant.flag}\`: ${text(mutant.what)}`}</Inline>
              </dd>
              <dt>{tr('What TLC finds', 'TLC が見つける反例')}</dt>
              <dd>
                <Inline>{text(mutant.trace)}</Inline>
              </dd>
            </dl>
          ))}
        </li>
      ))}
    </ul>
  );
}

function Configs({ configs, label }: { configs: SpecConfig[]; label: string }) {
  return (
    <DocTable
      label={label}
      head={
        <tr>
          <th>{tr('Configuration', '構成')}</th>
          <th>{tr('What it explores', '探索する内容')}</th>
          <th className='num'>{tr('Distinct states', '状態数')}</th>
          <th className='num'>{tr('Depth', '深さ')}</th>
        </tr>
      }
    >
      {configs.map((config) => (
        <tr key={config.file}>
          <td>
            <code className='whitespace-nowrap'>
              {config.file.replace(/^(?:tree\/)?(?:deep\/)?/, '')}
            </code>
          </td>
          <td>{text(config.about)}</td>
          <td className='num'>
            {config.states === undefined ? '–' : count.format(config.states)}
          </td>
          <td className='num'>{config.depth ?? '–'}</td>
        </tr>
      ))}
    </DocTable>
  );
}

function Mutants({
  mutants = spec.mutants
}: {
  mutants?: typeof spec.mutants;
}) {
  return (
    <DocTable
      label={tr('Mutant configurations', 'ミュータントの構成')}
      head={
        <tr>
          <th>{tr('Mutant configuration', 'ミュータントの構成')}</th>
          <th>{tr('Switches turned on', '有効にするスイッチ')}</th>
          <th>
            {tr('TLC must report violated', 'TLC が違反を報告すべき性質')}
          </th>
        </tr>
      }
    >
      {mutants.map((mutant) => (
        <tr key={mutant.file}>
          <td>
            <code className='whitespace-nowrap'>
              {mutant.file.replace(/^tree\//, '')}
            </code>
          </td>
          <td>
            {mutant.flags.map((flag) => (
              <code key={flag} className='block'>
                {flag}
              </code>
            ))}
          </td>
          <td>
            <a href={`#${mutant.expect}`}>
              <code>{mutant.expect}</code>
            </a>
          </td>
        </tr>
      ))}
    </DocTable>
  );
}

/** What the model leaves out, set apart so it is not read past. */
function NotProven({ children }: { children: React.ReactNode }) {
  return (
    <section
      aria-labelledby='not-proven'
      className='flex flex-col gap-4 rounded-lg border border-amber-500/30 bg-amber-500/5 p-5 sm:p-6'
    >
      <div className='flex flex-col gap-2'>
        <span className='font-mono text-[11px] uppercase tracking-widest text-amber-300'>
          {tr('Not modelled', 'モデルの対象外')}
        </span>
        <h2
          id='not-proven'
          className='scroll-mt-10 text-xl font-semibold tracking-tight sm:text-2xl'
        >
          {tr(
            'Left outside the formal verification',
            '形式検証の対象外としたもの'
          )}
        </h2>
      </div>
      <div className='doc-prose text-foreground/80'>{children}</div>
    </section>
  );
}

function English() {
  return (
    <>
      <SpecFacts />
      <div className='doc-prose'>
        <p>
          There are two models. <Repo path={`${SPEC}/Iwpc.tla`}>Iwpc.tla</Repo>{' '}
          is one connection between two windows: the handshake, reloads, calls
          and handlers. It was written before the implementation, and the core
          of the implementation is written to mirror it.{' '}
          <Repo path={`${TREE}/WindowTree.tla`}>WindowTree.tla</Repo> is the
          window tree: which windows close together, and how a close request is
          asked and carried out. The sections up to{' '}
          <a href='#tree'>The window tree model</a> are about the first.
        </p>
        <p>
          The properties, configurations and state counts on this page are read
          from <Repo path={SPEC} /> when the site is built, and the CI commands
          from the workflow files. The four numbers above count both models.
        </p>

        <h2 id='modelled'>What is modelled</h2>
        <p>One parent peer and the child page it opened or embeds.</p>
        <ul>
          <li>
            <strong>Page lifecycles.</strong> The child page reloads, and it can
            vanish at any moment without sending anything. The parent page
            reloads, and its new page attaches to the same child window. Either
            page can be frozen into the back/forward cache and restored, or
            never restored.
          </li>
          <li>
            <strong>The handshake.</strong> The child posts{' '}
            <code>$/connect</code> and retries until a result arrives or its
            handshake timer fires. Stale and duplicate <code>$/connect</code>{' '}
            messages are included, and so is one that is lost because the parent
            is not listening yet. The child confirms the result with{' '}
            <code>$/ready</code> on the session transport it carries, and the
            parent is connected only once that arrives.
          </li>
          <li>
            <strong>Sessions.</strong> Each accepted <code>$/connect</code>{' '}
            creates one session transport. Messages on it arrive in order in
            each direction. Messages already queued on an old transport can
            still arrive after a reload.
          </li>
          <li>
            <strong>Calls.</strong> Both sides call. A call is pending until its
            response, its timeout or its abort (either sends{' '}
            <code>$/cancel</code>), dispose, or the end of the session settles
            it.
          </li>
          <li>
            <strong>Handlers.</strong> A request starts a handler, and{' '}
            <code>$/cancel</code> aborts its signal. A handler may take any
            amount of time and may never settle.
          </li>
          <li>
            <strong>Session end.</strong> <code>$/bye</code>, dispose, the
            transport closing, a heartbeat timeout, a newly accepted{' '}
            <code>$/connect</code>, or the page entering the back/forward cache.
          </li>
          <li>
            <strong>The sandboxed-iframe mode</strong>, in which the parent
            serves only the first child page it accepted.
          </li>
          <li>
            <strong>Faults.</strong> One session message lost, one request,
            response or <code>$/cancel</code> delivered twice, or one{' '}
            <code>$/connect</code> result lost on its way to the child.
          </li>
        </ul>
        <p>
          Payloads and schema validation are abstract in the model: a response
          is a response, and a success and an error settle a call alike. Timers
          have no durations. A timeout may fire at any moment while it is armed,
          so firing early and firing late are both explored.
        </p>

        <h2 id='properties'>Properties</h2>
        <p>
          TLC checks {spec.properties.length} properties in every configuration.{' '}
          {invariants.length} are invariants: they must hold in every reachable
          state. {temporal.length} are temporal properties (
          {temporal.map((p) => p.name).join(', ')}): they say that something
          eventually happens, and they are checked under the assumption that a
          message in flight is eventually delivered and a timer eventually fires
          (weak fairness). A type invariant, <code>TypeOK</code>, is checked as
          well.
        </p>
      </div>
      <Properties />

      <div className='doc-prose'>
        <h2 id='mutants'>Mutation testing of the model</h2>
        <p>
          This is mutation testing, applied to the model. It checks the check
          itself: a property that could never fail would pass whatever the
          protocol did. For every property the model has a mutant, a switch that
          breaks one rule of the protocol on purpose.{' '}
          <code>check.sh --mutants</code> runs TLC on each mutant configuration
          and requires TLC to report the named property as violated. A mutant
          that TLC does not catch fails the check, the same as a violated
          property does.
        </p>
        <p>
          <Repo path={`${SPEC}/mutants`}>spec/mutants/</Repo> has{' '}
          {spec.mutants.length} mutant configurations for the{' '}
          {spec.properties.length} properties
          {twice.length > 0 && (
            <>
              {' '}
              ({twice.join(', ')} {twice.length === 1 ? 'has' : 'have'} more
              than one)
            </>
          )}
          .
        </p>
      </div>
      <Mutants />

      <div className='doc-prose'>
        <h2 id='configurations'>Configurations and state counts</h2>
        <p>
          TLC explores every reachable state of the model within fixed bounds:
          how many times a page reloads, how many calls each side makes, how
          many handshake attempts and retries there are, how many messages are
          lost or duplicated. Raising all bounds at once makes the state space
          too large to check on every pull request, so the bounds are split by
          concern into {spec.configs.length} configurations. Every one checks
          all {spec.properties.length} properties.
        </p>
      </div>
      <Configs configs={spec.configs} label='Configurations' />
      <div className='doc-prose'>
        <p>
          The counts are TLC&apos;s (version {spec.tlcVersion}), as recorded in
          the{' '}
          <a
            href={repoUrl(`${SPEC}/README.md`)}
            target='_blank'
            rel='noopener noreferrer'
          >
            spec&apos;s README
          </a>
          , which also lists the bound values of each configuration.
        </p>
        <h3 id='deep'>Larger bounds, nightly</h3>
        <p>
          {spec.deepConfigs.length} configurations with larger bounds are in{' '}
          <Repo path={`${SPEC}/deep`}>spec/deep/</Repo>. They take minutes each
          and run on a schedule, not on pull requests. A dash means the
          spec&apos;s README does not record a count for that configuration.
        </p>
      </div>
      <Configs configs={spec.deepConfigs} label='Deep configurations' />

      <div className='doc-prose'>
        <h2 id='tree'>The window tree model</h2>
        <p>
          The windows an instance opens or attaches are its children, and
          together they form a tree (see{' '}
          <a href={href('/docs/window-tree/')}>The window tree</a>).{' '}
          <Repo path={`${TREE}/WindowTree.tla`}>WindowTree.tla</Repo> models a
          root, one or two children of the root, and one grandchild. Each edge
          between a parent and a child is one iwpc session. The tree model does
          not repeat the handshake. It takes an edge as four facts about a
          session, written to match what <code>Iwpc.tla</code> checks:
        </p>
        <ul>
          <li>
            Messages on a session arrive in order, and nothing is read from a
            page after its end was noticed.
          </li>
          <li>
            Each side eventually notices that the other side&apos;s page ended.
            By that alone it cannot tell a reload from a close.
          </li>
          <li>
            A call settles when it is answered, or when the end of its session
            is noticed.
          </li>
          <li>
            A session between two live pages may drop and lose what was in
            flight. It then comes back to the same pages, or each side gives up
            on it.
          </li>
        </ul>
        <p>
          The models are separate because one edge in <code>Iwpc.tla</code> has
          hundreds of thousands of states, and three edges in one module would
          have their product.
        </p>
        <h3 id='tree-modelled'>What is modelled</h3>
        <ul>
          <li>
            <strong>Lifetimes.</strong> A child is bound to its parent or
            detached. When a window ends for good, its bound descendants close,
            also when its goodbye is lost. A detached child becomes a root.
          </li>
          <li>
            <strong>A parent&apos;s reload</strong>, under both policies. With{' '}
            <code>close</code> a bound child closes. With <code>keep</code> it
            waits for the tab&apos;s next page, which adopts it, or it stops
            waiting.
          </li>
          <li>
            <strong>Close requests.</strong> First every window in the
            target&apos;s closing set is asked, hop by hop, and any of them may
            refuse. Then the windows close, leaves first. A forced close asks
            nobody. Two requests may overlap, and a window may reload, close or
            crash while it is being asked.
          </li>
          <li>
            <strong>Release.</strong> <code>peer.close()</code> on either side
            ends the edge and closes no window, also while the child is between
            two pages or its session is down.
          </li>
          <li>
            <strong>Session drops</strong> between two live pages: the edge
            resumes, or each side gives up after its timer.
          </li>
          <li>
            <strong>Calls</strong> to a window that closes.
          </li>
        </ul>
        <p>
          The user opens windows, calls, asks for or forces a close, reloads,
          closes or crashes a window and releases an edge, at any moment and
          with no assumption that any of it ever happens. The protocol&apos;s
          own steps (noticing an end, delivering, answering, adopting, the
          timers) are assumed to happen eventually.
        </p>

        <h3 id='tree-properties'>Properties</h3>
        <p>
          TLC checks {spec.tree.properties.length} properties of the tree.{' '}
          {treeInvariants.length} are invariants and every configuration checks
          them. {treeTemporal.length} are temporal properties (
          {treeTemporal.map((p) => p.name).join(', ')}); a configuration checks
          those that apply to what it explores. Each property is shown with its
          mutant and with the trace TLC reports for that mutant.
        </p>
      </div>
      <TreeProperties />
      <div className='doc-prose'>
        <h3 id='tree-mutants'>Mutants</h3>
        <p>
          <Repo path={`${TREE}/mutants`}>spec/tree/mutants/</Repo> has{' '}
          {spec.tree.mutants.length} mutant configurations for the{' '}
          {spec.tree.properties.length} properties.{' '}
          <code>check.sh --mutants</code> requires TLC to report each one.
        </p>
      </div>
      <Mutants mutants={spec.tree.mutants} />
      <div className='doc-prose'>
        <h3 id='tree-configurations'>Configurations and state counts</h3>
        <p>
          {spec.tree.configs.length} configurations run on every pull request.
          In them the root is the top window, <code>a</code> its child,{' '}
          <code>g</code> the child of <code>a</code>, and <code>b</code> a
          second child of the root.
        </p>
      </div>
      <Configs configs={spec.tree.configs} label='Tree configurations' />
      <div className='doc-prose'>
        <p>
          {spec.tree.deepConfigs.length} configurations with larger bounds are
          in <Repo path={`${TREE}/deep`}>spec/tree/deep/</Repo> and run every
          night.
        </p>
      </div>
      <Configs
        configs={spec.tree.deepConfigs}
        label='Deep tree configurations'
      />

      <div className='doc-prose'>
        <h2 id='code'>How the code is checked against the model</h2>
        <p>
          A model that passes says nothing about code that does not follow it.
          The part of the implementation that decides what the protocol does is
          therefore a pure function,{' '}
          <code>step(state, event) → [state, effects]</code>, in{' '}
          <Repo path={CORE}>src/core/</Repo>. It has one branch per action of
          the model, creates no timers and calls no browser API.
        </p>
        <ul>
          <li>
            A test composes the real <code>step</code> of a parent and of a
            child with an environment that offers exactly the model&apos;s
            environment actions: message delivery, reloads, a vanishing child,
            freezes, lost and duplicated messages, timers that fire whenever
            they are armed. It visits every reachable state.
          </li>
          <li>
            In every state it checks the same invariants as TLC, and it checks
            the {temporal.length} temporal properties on the explored graph.
          </li>
          <li>
            It maps each explored state onto the model&apos;s variables. For
            every configuration the number of distinct states and the depth are
            the same as TLC&apos;s.
          </li>
          <li>
            Each mutant of the model is rebuilt as a wrapper around{' '}
            <code>step</code>, and each one is caught.
          </li>
        </ul>
        <p>
          This comparison has corrected the model once. The explorer fired a
          heartbeat timeout while both sides were connected and the answer was
          only slow. The model had no such transition then, and it was added.
        </p>
        <p>
          Around <code>step</code> is a shell, <code>peer.ts</code>, that runs
          the effects, owns the timers and talks to the browser. The comparison
          above holds for the whole peer only if the shell keeps{' '}
          {spec.shellObligations} obligations listed in the{' '}
          <a
            href={repoUrl(`${CORE}/README.md`)}
            target='_blank'
            rel='noopener noreferrer'
          >
            core&apos;s README
          </a>
          , such as feeding one event at a time and never firing a timer that
          was cleared. Each obligation is marked in <code>peer.ts</code> and has
          its own group of unit tests. Those are tests, not proofs.
        </p>
        <p>
          The tree has the same construction. Its rules are a second pure
          function, <code>treeStep</code>, in{' '}
          <Repo path={TREE_CORE}>src/core/tree/</Repo>. A second explorer runs
          it in every window of the model&apos;s tree and checks the{' '}
          {treeInvariants.length} invariants in every state, the{' '}
          {treeTemporal.length} temporal properties on the explored graph, and
          that the code decides a close exactly when the model allows it. For
          every configuration the number of distinct states and the depth are
          the same as TLC&apos;s, and every mutant is caught. Its shell,{' '}
          <code>src/tree/shell.ts</code>, has {spec.tree.shellObligations}{' '}
          obligations, listed in the{' '}
          <a
            href={repoUrl(`${TREE_CORE}/README.md`)}
            target='_blank'
            rel='noopener noreferrer'
          >
            tree core&apos;s README
          </a>
          , each with its own group of unit tests.
        </p>

        <h2 id='ci'>When it runs</h2>
        <p>
          The CI job “{spec.ci.job}” runs on every pull request. It fails if a
          configuration does not pass, if a mutant is not caught, or if the code
          and the model disagree.
        </p>
      </div>
      <Commands lines={spec.ci.commands} />
      <div className='doc-prose'>
        <p>
          The scheduled workflow “{spec.ci.deepJob}” runs the larger bounds
          every night:
        </p>
      </div>
      <Commands lines={spec.ci.deepCommands} />

      <NotProven>
        <ul>
          <li>
            <strong>Higher counts than the bounds.</strong> The connection model
            is one connection between two windows. The bounds are not a number
            of windows: they count what happens on that connection. No single
            configuration has all of them at once.
            <ul>
              <li>
                <strong>Page loads</strong>: up to {spec.bounds.MaxEpoch} of the
                child or {spec.bounds.MaxParentEpoch} of the parent, which is
                one reload. One reload gives a current page and an earlier one,
                and the rules of the protocol only tell those two apart. A
                nightly configuration checks {spec.deepBounds.MaxEpoch} loads.
              </li>
              <li>
                <strong>Calls</strong>: {spec.bounds.ParentCalls} from the
                parent and {spec.bounds.ChildCalls} from each child page. One in
                each direction is enough for calls to cross, and for a call to
                be in flight when a session ends. {spec.deepBounds.ParentCalls}{' '}
                concurrent calls from one side take millions of states, so that
                case runs only at night.
              </li>
              <li>
                <strong>Faults</strong>: {spec.bounds.MaxFaults} lost or
                duplicated message in a run. This is where the model stops, not
                a judgment that one is enough: two faults in one run are not
                checked.
              </li>
              <li>
                <strong>Freezes</strong>: {spec.bounds.MaxFreezes} into the
                back/forward cache in a run, so that each page can be frozen
                once, or one page twice.
              </li>
              <li>
                <strong>Handshake attempts</strong>: up to{' '}
                {spec.bounds.MaxAttempts} per page. A second attempt is what
                produces a duplicate <code>$/connect</code>. The back/forward
                cache configurations have one more, because a restored page
                connects again.
              </li>
            </ul>
            These reasons are judgments about where errors can occur, not proofs
            for higher counts. Higher counts are covered by the nightly
            configurations and by a load test in real browsers:{' '}
            {count.format(spec.load.concurrentCalls)} concurrent calls, and{' '}
            {spec.load.reloads} reloads of the child while the parent keeps
            calling.
          </li>
          <li>
            <strong>A larger tree.</strong> The tree model has a root, up to two
            children and one grandchild. A run has at most{' '}
            {spec.tree.bounds.MaxReloads} reload, {spec.tree.bounds.MaxRequests}{' '}
            close requests and {spec.tree.bounds.MaxDrops} session drop; a
            nightly configuration has {spec.tree.deepBounds.MaxReloads} reloads.
            Wider and deeper trees are not checked by the model.
          </li>
          <li>
            <strong>The link between the two models.</strong> The tree model
            takes each edge as four facts about a session. They are written to
            match what the connection model checks. TLC checks each model on its
            own, not that match.
          </li>
          <li>
            <strong>Window identity.</strong> Which id a page takes, and whether
            it is its window&apos;s next page or a copy (a duplicated tab, a
            popup that copied its opener&apos;s storage, a cloned{' '}
            <code>iframe</code>), is decided outside the model. Each case of the
            decision table in{' '}
            <a
              href={repoUrl('docs/DESIGN.md')}
              target='_blank'
              rel='noopener noreferrer'
            >
              the design document
            </a>{' '}
            (“Window identity”) has a unit test, run with and without Web Locks.
            Where a browser driver can produce the case, it also has a test in
            Chromium, Firefox and WebKit.
          </li>
          <li>
            <strong>How the end of a page is noticed.</strong> The tree model
            assumes that each side eventually notices that the other side&apos;s
            page ended. In the implementation that comes from the Web Lock each
            page holds, the watch on the other window, the heartbeat and the
            handshake timeout. Unit tests and tests in the three browsers cover
            them. Between two origins, in a frame with partitioned storage, or
            in an insecure context the Web Lock cannot be used, and the other
            signals remain.
          </li>
          <li>
            <strong>The browser.</strong> The model assumes how{' '}
            <code>MessagePort</code>, <code>BroadcastChannel</code> and the page
            lifecycle events behave. Tests in Chromium, Firefox and WebKit (
            <Repo path='packages/iwpc/browser'>packages/iwpc/browser/</Repo> and
            this site&apos;s Playwright suite) confirm that real browsers behave
            that way.
          </li>
          <li>
            <strong>Payloads and schema validation.</strong> Unit tests cover
            the message parser and the validation. The model treats a payload as
            abstract.
          </li>
          <li>
            <strong>
              Origin and <code>event.source</code> checks, and the session
              proof.
            </strong>{' '}
            Unit tests and tests in real browsers cover who may connect, and
            that a window connection starts only for the page that sent the{' '}
            <code>$/connect</code>. The model is about ordering and lifecycles.
          </li>
          <li>
            <strong>Real time.</strong> Timeouts fire nondeterministically.
            Durations are not modelled.
          </li>
          <li>
            <strong>More than one child per parent.</strong> The model has one
            parent and one child. That the peers of one instance do not affect
            each other is checked by a test on the code (
            <code>src/isolation.test.ts</code>), not by the model.
          </li>
          <li>
            <strong>The bus.</strong> It keeps no protocol state and is not in
            the model. A separate test (<code>src/bus.model.test.ts</code>) goes
            through every interleaving of a small scenario on the real
            implementation.
          </li>
          <li>
            <strong>
              The shell around <code>step</code>.
            </strong>{' '}
            Unit tests check <code>peer.ts</code> and{' '}
            <code>src/tree/shell.ts</code> against each of their obligations.
            These are tests, not a verification.
          </li>
          <li>
            <strong>A peer that does not follow the protocol</strong>, beyond
            the faults above: one lost message, or one duplicated request,
            response or <code>$/cancel</code>.
          </li>
          {spec.requestMemory !== undefined && (
            <li>
              <strong>Request ids beyond the code&apos;s memory.</strong> The
              model remembers every request id of a session. The code remembers
              the last {count.format(spec.requestMemory)}, so a duplicate that
              arrives after that many later requests would run again.
            </li>
          )}
          <li>
            <strong>A silent disappearance without the heartbeat.</strong> If
            the child vanishes without a message and the heartbeat is off, the
            parent stays <code>connected</code> until its calls time out. The
            model allows this.
          </li>
        </ul>
      </NotProven>

      <div className='doc-prose'>
        <h2 id='assumptions'>Assumptions</h2>
        <ul>
          <li>
            A message in flight is eventually delivered unless a fault drops it,
            and a timer eventually fires.
          </li>
          <li>
            Nothing is assumed of the user or of handlers: a handler may never
            settle, and the user may never abort or dispose.
          </li>
          <li>
            In the model, a side notices that the other side went away without
            sending anything only if it runs the heartbeat. Browsers do not
            reliably report that a <code>MessagePort</code> closed, and nobody
            is told when the other end of a <code>BroadcastChannel</code> goes
            away. The implementation has two more sources. A side that holds a
            window reference checks <code>closed</code> on it every 250 ms. On
            the same origin each page holds a Web Lock that the other side waits
            for, and the browser releases it when the page ends.
          </li>
          <li>
            A reloaded parent page always attaches to the same child window
            again. This is the worst case; in practice it happens only if the
            new page does so.
          </li>
        </ul>

        <h2 id='run'>Run it yourself</h2>
        <p>
          <code>check.sh</code> needs Java 11 or newer. It downloads a pinned{' '}
          <code>tla2tools.jar</code> (v{spec.tlcVersion}) once and verifies its
          SHA-256 before running it.
        </p>
      </div>
      <Commands lines={spec.ci.commands} />
      <div className='doc-prose'>
        <p>
          The{' '}
          <a
            href={repoUrl(`${SPEC}/README.md`)}
            target='_blank'
            rel='noopener noreferrer'
          >
            spec&apos;s README
          </a>{' '}
          has the bounds of every configuration, the protocol rules the model
          established, and the mapping from each TLA+ action to its branch in{' '}
          <code>step</code>.
        </p>
      </div>
    </>
  );
}

function Japanese() {
  return (
    <>
      <SpecFacts />
      <div className='doc-prose'>
        <p>
          モデルは 2 つあります。
          <Repo path={`${SPEC}/Iwpc.tla`}>Iwpc.tla</Repo> は、2
          つのウィンドウ間の接続 1
          つ（ハンドシェイク、リロード、呼び出し、ハンドラー）を扱います。実装より先に書かれ、実装の中核部分はこのモデルに対応する形で書かれています。
          <Repo path={`${TREE}/WindowTree.tla`}>WindowTree.tla</Repo>{' '}
          はウィンドウツリーを扱います。どのウィンドウが一緒に閉じるか、クローズ要求がどう尋ねられ、どう実行されるかです。
          <a href='#tree'>ウィンドウツリーのモデル</a>
          より前の節は、1 つ目のモデルについての説明です。
        </p>
        <p>
          このページの性質、構成、状態数はサイトのビルド時に{' '}
          <Repo path={SPEC} /> から、CI
          のコマンドはワークフローのファイルから読み込んでいます。上の 4
          つの数値は、2 つのモデルの合計です。
        </p>

        <h2 id='modelled'>モデル化の範囲</h2>
        <p>
          親のピア 1 つと、その親が開いた（または埋め込んだ）子ページ 1
          つを対象にしています。
        </p>
        <ul>
          <li>
            <strong>ページのライフサイクル。</strong>
            子ページはリロードされ、また、何も送らずに突然消えることがあります。親ページもリロードされ、新しいページは同じ子ウィンドウに接続し直します。どちらのページも
            back/forward cache
            に凍結されて復元されることがあり、復元されないままのこともあります。
          </li>
          <li>
            <strong>ハンドシェイク。</strong>子は <code>$/connect</code>{' '}
            を送り、結果が届くかハンドシェイクのタイマーが切れるまで再送します。古い{' '}
            <code>$/connect</code> や重複した <code>$/connect</code>
            、親がまだ待ち受けていないために失われる <code>$/connect</code>{' '}
            も含みます。子は、結果が運んできたセッション用トランスポートの上で{' '}
            <code>$/ready</code>{' '}
            を送って結果を確認し、親はそれが届いた時点で接続済みになります。
          </li>
          <li>
            <strong>セッション。</strong>受理された <code>$/connect</code>{' '}
            ごとに、セッション用のトランスポートが 1
            つ作られます。その上のメッセージは方向ごとに順序どおり届きます。古いトランスポートのキューに残っていたメッセージが、リロード後に届くこともあります。
          </li>
          <li>
            <strong>呼び出し。</strong>
            両側が呼び出しを行います。呼び出しは、レスポンス、タイムアウトまたは
            abort（どちらも <code>$/cancel</code>{' '}
            を送る）、dispose、セッションの終了のいずれかで終わるまで、応答待ちの状態です。
          </li>
          <li>
            <strong>ハンドラー。</strong>
            リクエストがハンドラーを開始し、<code>$/cancel</code>{' '}
            がそのシグナルを abort
            します。ハンドラーの所要時間に制約はなく、終わらないこともあります。
          </li>
          <li>
            <strong>セッションの終了。</strong>
            <code>$/bye</code>
            、dispose、トランスポートのクローズ、ハートビートのタイムアウト、新しい{' '}
            <code>$/connect</code> の受理、ページの back/forward cache
            入りのいずれかで終了します。
          </li>
          <li>
            <strong>sandbox 付き iframe のモード。</strong>
            親は、最初に受理した子ページにしか応じません。
          </li>
          <li>
            <strong>障害。</strong>セッションのメッセージ 1
            通の消失、リクエスト、レスポンス、<code>$/cancel</code> のいずれか 1
            通の二重配送、または子に向かう <code>$/connect</code> の結果 1
            通の消失です。
          </li>
        </ul>
        <p>
          ペイロードとスキーマ検証は、モデルでは抽象化しています。レスポンスは中身を持たず、成功とエラーを区別しません。どちらも呼び出しを終わらせるものとして扱います。タイマーに時間の長さはありません。タイムアウトはセットされている間のどの時点でも発火しうるものとして扱うので、早すぎる発火も遅すぎる発火も探索されます。
        </p>

        <h2 id='properties'>性質</h2>
        <p>
          TLC はすべての構成で {spec.properties.length}{' '}
          個の性質を検査します。うち {invariants.length}{' '}
          個は不変条件で、到達可能なすべての状態で成り立つ必要があります。残る{' '}
          {temporal.length} 個（
          {temporal.map((p) => p.name).join('、')}
          ）は「いずれ何かが起こる」ことを述べる時相的性質で、「送信中のメッセージはいずれ配送され、タイマーはいずれ発火する」という仮定（弱公平性）のもとで検査します。このほかに型の不変条件{' '}
          <code>TypeOK</code> も検査しています。
        </p>
      </div>
      <Properties />

      <div className='doc-prose'>
        <h2 id='mutants'>モデルのミューテーションテスト</h2>
        <p>
          モデルに対するミューテーションテストです。確かめる対象はプロトコルではなく、検査そのものです。どんな場合にも破れない性質は、プロトコルが誤っていても検査を通ってしまいます。そこで、性質ごとにミュータントを用意しています。ミュータントは、プロトコルの規則を
          1 つ意図的に壊すモデル上のスイッチです。
          <code>check.sh --mutants</code> はミュータントの構成ごとに TLC
          を実行し、指定した性質の違反を TLC
          が報告することを要求します。ミュータントを検出できなければ、性質の違反と同じく検査は失敗します。
        </p>
        <p>
          <Repo path={`${SPEC}/mutants`}>spec/mutants/</Repo> には、
          {spec.properties.length} 個の性質に対して {spec.mutants.length}{' '}
          個のミュータントの構成があります
          {twice.length > 0 && <>（{twice.join('、')} には複数あります）</>}。
        </p>
      </div>
      <Mutants />

      <div className='doc-prose'>
        <h2 id='configurations'>構成と状態数</h2>
        <p>
          TLC
          は、決められた上限の範囲で、モデルの到達可能な状態をすべて探索します。上限とは、ページのリロード回数、各側の呼び出し回数、ハンドシェイクの試行回数と再送回数、消失または重複するメッセージの数などです。すべての上限を同時に上げると、プルリクエストごとに検査するには状態空間が大きくなりすぎるため、観点ごとに{' '}
          {spec.configs.length} 個の構成に分けています。どの構成でも{' '}
          {spec.properties.length} 個の性質をすべて検査します。
        </p>
      </div>
      <Configs configs={spec.configs} label='構成' />
      <div className='doc-prose'>
        <p>
          状態数と深さは TLC（バージョン {spec.tlcVersion}）の出力で、
          <a
            href={repoUrl(`${SPEC}/README.md`)}
            target='_blank'
            rel='noopener noreferrer'
          >
            仕様の README
          </a>
          に記録されている値です。各構成の上限値も同じ README にあります。
        </p>
        <h3 id='deep'>より大きな上限（毎晩実行）</h3>
        <p>
          <Repo path={`${SPEC}/deep`}>spec/deep/</Repo> に、上限を大きくした{' '}
          {spec.deepConfigs.length} 個の構成があります。1
          つあたり数分かかるため、プルリクエストではなくスケジュールで実行しています。「–」は、仕様の
          README にその構成の状態数がまだ記録されていないことを示します。
        </p>
      </div>
      <Configs configs={spec.deepConfigs} label='上限を大きくした構成' />

      <div className='doc-prose'>
        <h2 id='tree'>ウィンドウツリーのモデル</h2>
        <p>
          インスタンスが開いた、または attach
          したウィンドウはその子になり、全体でツリーを作ります（
          <a href={href('/docs/window-tree/')}>ウィンドウツリー</a>を参照）。
          <Repo path={`${TREE}/WindowTree.tla`}>WindowTree.tla</Repo>{' '}
          は、ルート、ルートの子 1 つまたは 2 つ、孫 1
          つをモデル化しています。親と子を結ぶエッジは、それぞれ iwpc
          のセッション 1
          つです。ツリーのモデルはハンドシェイクを繰り返さず、エッジを、セッションについての次の
          4 つの事実として扱います。これらは <code>Iwpc.tla</code>{' '}
          が検査している内容に合わせて書かれています。
        </p>
        <ul>
          <li>
            セッション上のメッセージは順序どおりに届きます。ページの終了に気づいたあとは、そのページからのメッセージを読みません。
          </li>
          <li>
            どちらの側も、相手のページが終了したことにいずれ気づきます。ただし、それだけではリロードとクローズを区別できません。
          </li>
          <li>
            呼び出しは、応答が届いたとき、またはセッションの終了に気づいたときに終わります。
          </li>
          <li>
            生きている 2
            つのページの間でも、セッションが切断され、送信中のメッセージが失われることがあります。そのあとは、同じページ同士でセッションが戻るか、両側がそれぞれ待つのをやめます。
          </li>
        </ul>
        <p>
          モデルを分けているのは、<code>Iwpc.tla</code> のエッジ 1
          つだけで状態数が数十万あり、3 つのエッジを 1
          つのモジュールに入れると、状態数がその積になるためです。
        </p>
        <h3 id='tree-modelled'>モデル化の範囲</h3>
        <ul>
          <li>
            <strong>生存期間。</strong>子は、親に対して bound か detached
            のどちらかです。ウィンドウが完全に終了すると、その bound
            な子孫は閉じます。終了の通知が失われた場合も同じです。detached
            な子はルートになります。
          </li>
          <li>
            <strong>親のリロード。</strong>2 つの方針の両方を扱います。
            <code>close</code> では bound な子が閉じます。<code>keep</code>{' '}
            では、子はタブの次のページを待ち、そのページに引き取られるか、待つのをやめます。
          </li>
          <li>
            <strong>クローズ要求。</strong>
            まず、対象のウィンドウとその bound
            な子孫のすべてに、親から子へ順に尋ねます。どのウィンドウも拒否できます。そのあと、末端のウィンドウから順に閉じます。強制クローズは誰にも尋ねません。2
            つの要求が重なる場合や、尋ねられている最中にウィンドウがリロードされる、閉じる、クラッシュする場合も含みます。
          </li>
          <li>
            <strong>解放。</strong>どちらの側の <code>peer.close()</code>{' '}
            もエッジを終わらせ、ウィンドウは閉じません。子がページの切り替え中の場合や、セッションが切れている場合も含みます。
          </li>
          <li>
            <strong>セッションの切断。</strong>生きている 2
            つのページの間で起こる切断です。エッジが再開するか、タイマーのあとで両側がそれぞれ待つのをやめます。
          </li>
          <li>
            <strong>呼び出し。</strong>
            閉じていくウィンドウへの呼び出しを扱います。
          </li>
        </ul>
        <p>
          利用者は、ウィンドウを開く、呼び出す、クローズを要求または強制する、リロードする、ウィンドウを閉じるまたはクラッシュさせる、エッジを解放する、という操作を任意の時点で行います。これらの操作がいつか行われる、という仮定は置いていません。プロトコル自身のステップ（終了に気づく、配送する、応答する、引き取る、タイマー）は、いずれ起こるものと仮定しています。
        </p>

        <h3 id='tree-properties'>性質</h3>
        <p>
          TLC はツリーについて {spec.tree.properties.length}{' '}
          個の性質を検査します。うち {treeInvariants.length}{' '}
          個は不変条件で、すべての構成で検査します。残る {treeTemporal.length}{' '}
          個（{treeTemporal.map((p) => p.name).join('、')}
          ）は時相的性質で、各構成は、その構成の探索内容に当てはまるものを検査します。それぞれの性質に、対応するミュータントと、そのミュータントに対して
          TLC が報告する反例を添えています。
        </p>
      </div>
      <TreeProperties />
      <div className='doc-prose'>
        <h3 id='tree-mutants'>ミュータント</h3>
        <p>
          <Repo path={`${TREE}/mutants`}>spec/tree/mutants/</Repo> には、
          {spec.tree.properties.length} 個の性質に対して{' '}
          {spec.tree.mutants.length} 個のミュータントの構成があります。
          <code>check.sh --mutants</code> は、TLC
          がそのすべてを違反として報告することを要求します。
        </p>
      </div>
      <Mutants mutants={spec.tree.mutants} />
      <div className='doc-prose'>
        <h3 id='tree-configurations'>構成と状態数</h3>
        <p>
          プルリクエストごとに {spec.tree.configs.length}{' '}
          個の構成を検査します。表の中では、いちばん上のウィンドウをルート、その子を{' '}
          <code>a</code>、<code>a</code> の子を <code>g</code>、ルートの 2
          つ目の子を <code>b</code> と呼びます。
        </p>
      </div>
      <Configs configs={spec.tree.configs} label='ツリーの構成' />
      <div className='doc-prose'>
        <p>
          <Repo path={`${TREE}/deep`}>spec/tree/deep/</Repo>{' '}
          に、上限を大きくした {spec.tree.deepConfigs.length}{' '}
          個の構成があり、毎晩実行しています。
        </p>
      </div>
      <Configs
        configs={spec.tree.deepConfigs}
        label='上限を大きくしたツリーの構成'
      />

      <div className='doc-prose'>
        <h2 id='code'>コードとモデルの照合</h2>
        <p>
          モデルが検査を通っても、コードがモデルに従っていなければ意味がありません。そのため、実装のうちプロトコルの振る舞いを決める部分は、純粋関数{' '}
          <code>step(state, event) → [state, effects]</code> として{' '}
          <Repo path={CORE}>src/core/</Repo>{' '}
          に切り出してあります。この関数はモデルのアクション 1 つにつき分岐を 1
          つ持ち、タイマーを作らず、ブラウザーの API も呼びません。
        </p>
        <ul>
          <li>
            テストでは、親と子それぞれの実物の <code>step</code>{' '}
            を、モデルと同じ環境アクション（メッセージの配送、リロード、子の消失、凍結、メッセージの消失と重複、セットされている間いつでも発火するタイマー）だけを与える環境と組み合わせ、到達可能な状態をすべてたどります。
          </li>
          <li>
            すべての状態で TLC と同じ不変条件を検査し、{temporal.length}{' '}
            個の時相的性質も探索したグラフ上で検査します。
          </li>
          <li>
            探索した各状態をモデルの変数に対応付けます。すべての構成で、状態数と深さが
            TLC の値と一致します。
          </li>
          <li>
            モデルのミュータントを <code>step</code>{' '}
            のラッパーとして作り直し、それぞれが検出されることを確認します。
          </li>
        </ul>
        <p>
          この照合によって、モデルの側を 1
          度修正しています。両側が接続中で応答が遅れているだけの状況で、探索器がハートビートのタイムアウトを発火させましたが、当時のモデルにはこの遷移がありませんでした。そこで、モデルにこの遷移を加えました。
        </p>
        <p>
          <code>step</code> の外側には、シェルにあたる <code>peer.ts</code>{' '}
          があり、エフェクトの実行、タイマーの管理、ブラウザーとのやり取りを受け持ちます。上の照合がピア全体について成り立つのは、シェルが{' '}
          <a
            href={repoUrl(`${CORE}/README.md`)}
            target='_blank'
            rel='noopener noreferrer'
          >
            core の README
          </a>{' '}
          に挙げた {spec.shellObligations}{' '}
          個の義務を守る場合に限られます。たとえば「イベントは 1
          つずつ処理する」「解除したタイマーは発火させない」といったものです。各義務は{' '}
          <code>peer.ts</code>{' '}
          の該当箇所に印を付け、義務ごとにユニットテストのグループを設けています。これらはテストであり、証明ではありません。
        </p>
        <p>
          ツリーも同じ構成です。ツリーの規則は、もう 1 つの純粋関数{' '}
          <code>treeStep</code> として{' '}
          <Repo path={TREE_CORE}>src/core/tree/</Repo> にあります。もう 1
          つの探索器が、モデルのツリーの各ウィンドウでこの関数を動かし、すべての状態で{' '}
          {treeInvariants.length} 個の不変条件を、探索したグラフ上で{' '}
          {treeTemporal.length}{' '}
          個の時相的性質を検査します。コードがクローズを決めるのが、モデルがそれを許すときとちょうど一致することも検査します。すべての構成で状態数と深さが
          TLC の値と一致し、すべてのミュータントが検出されます。シェルにあたる{' '}
          <code>src/tree/shell.ts</code> には{' '}
          <a
            href={repoUrl(`${TREE_CORE}/README.md`)}
            target='_blank'
            rel='noopener noreferrer'
          >
            ツリーの core の README
          </a>{' '}
          に挙げた {spec.tree.shellObligations}{' '}
          個の義務があり、義務ごとにユニットテストのグループを設けています。
        </p>

        <h2 id='ci'>実行のタイミング</h2>
        <p>
          CI のジョブ「{spec.ci.job}
          」が、すべてのプルリクエストで実行されます。構成が 1
          つでも通らない場合、ミュータントを検出できない場合、コードとモデルが食い違う場合に失敗します。
        </p>
      </div>
      <Commands lines={spec.ci.commands} />
      <div className='doc-prose'>
        <p>
          スケジュール実行のワークフロー「{spec.ci.deepJob}
          」が、上限を大きくした構成を毎晩検査します。
        </p>
      </div>
      <Commands lines={spec.ci.deepCommands} />

      <NotProven>
        <ul>
          <li>
            <strong>上限より多い回数。</strong>
            接続のモデルが扱うのは 2 つのウィンドウ間の接続 1
            つです。上限はウィンドウの数ではなく、その接続の上で起こる出来事の回数です。すべての上限を同時に含む構成はありません。
            <ul>
              <li>
                <strong>ページの読み込み</strong>：子が {spec.bounds.MaxEpoch}{' '}
                回、または親が {spec.bounds.MaxParentEpoch} 回まで。リロード 1
                回にあたります。プロトコルの規則が区別するのは「現在のページ」と「それより前のページ」だけで、リロード
                1 回でその両方がそろいます。毎晩の検査では{' '}
                {spec.deepBounds.MaxEpoch} 回まで確認しています。
              </li>
              <li>
                <strong>呼び出し</strong>：親から {spec.bounds.ParentCalls}{' '}
                回、子ページごとに {spec.bounds.ChildCalls} 回。双方向に 1
                回ずつあれば、呼び出しの行き違いと、呼び出しの途中でセッションが終わる状況が起こります。片側からの同時{' '}
                {spec.deepBounds.ParentCalls}{' '}
                回は状態数が数百万になるため、毎晩の検査だけで確認しています。
              </li>
              <li>
                <strong>障害</strong>：1
                回の実行につき、メッセージの消失または重複が{' '}
                {spec.bounds.MaxFaults} 回。これは「1
                回で十分」という判断ではなく、モデルで扱う範囲をここまでとしたものです。2
                回以上の障害が重なる場合は検査していません。
              </li>
              <li>
                <strong>凍結</strong>：1 回の実行につき、back/forward cache
                への凍結が {spec.bounds.MaxFreezes} 回まで。両方のページが 1
                回ずつ、または片方が 2 回凍結される場合を含みます。
              </li>
              <li>
                <strong>ハンドシェイクの試行</strong>：ページごとに{' '}
                {spec.bounds.MaxAttempts} 回まで。試行が 2 回あれば{' '}
                <code>$/connect</code> の重複が起こります。back/forward cache
                の構成では、復元されたページが接続し直すため 1
                回多くしています。
              </li>
            </ul>
            これらの理由は、誤りが起こりうる場所についての判断であり、より多い回数についての証明ではありません。より多い回数は、毎晩実行する構成と、実際のブラウザーでの負荷テスト（同時{' '}
            {count.format(spec.load.concurrentCalls)}{' '}
            件の呼び出し、親が呼び出しを続ける間の子の {spec.load.reloads}{' '}
            回のリロード）で確認しています。
          </li>
          <li>
            <strong>より大きなツリー。</strong>
            ツリーのモデルにあるのは、ルート、最大 2 つの子、孫 1 つです。1
            回の実行につき、リロードは {spec.tree.bounds.MaxReloads}{' '}
            回、クローズ要求は {spec.tree.bounds.MaxRequests}{' '}
            回、セッションの切断は {spec.tree.bounds.MaxDrops}{' '}
            回までです。毎晩の検査には、リロード{' '}
            {spec.tree.deepBounds.MaxReloads}{' '}
            回の構成があります。これより幅の広いツリーや深いツリーは、モデルでは検査していません。
          </li>
          <li>
            <strong>2 つのモデルのつながり。</strong>
            ツリーのモデルは、エッジをセッションについての 4
            つの事実として扱います。これらは接続のモデルが検査している内容に合わせて書かれていますが、TLC
            が検査するのは各モデル単体で、両者の対応そのものではありません。
          </li>
          <li>
            <strong>ウィンドウの同一性。</strong>
            ページがどの id
            を名乗るか、そのページがウィンドウの次のページなのか複製（複製されたタブ、opener
            のストレージをコピーしたポップアップ、複製された <code>iframe</code>
            ）なのかは、モデルの外で判定しています。
            <a
              href={repoUrl('docs/DESIGN.md')}
              target='_blank'
              rel='noopener noreferrer'
            >
              設計文書
            </a>
            （英語）の「Window identity」にある判定表の各ケースに、Web Locks
            がある場合とない場合の両方で実行する単体テストがあります。ブラウザーのドライバーで再現できるケースには、Chromium、Firefox、WebKit
            でのテストもあります。
          </li>
          <li>
            <strong>ページの終了に気づく手段。</strong>
            ツリーのモデルは、「どちらの側も、相手のページの終了にいずれ気づく」ことを仮定として置いています。実装でこれを担うのは、各ページが保持する
            Web
            Lock、相手ウィンドウの監視、ハートビート、ハンドシェイクのタイムアウトです。これらは単体テストと
            3
            つのブラウザーでのテストで確認しています。オリジンが異なる場合、ストレージが分割されたフレームの中、安全でないコンテキストでは
            Web Lock を使えないため、残りの手段で気づきます。
          </li>
          <li>
            <strong>ブラウザー。</strong>モデルは <code>MessagePort</code>、
            <code>BroadcastChannel</code>
            、ページのライフサイクルイベントの挙動を仮定として置いています。実際のブラウザーがそのとおりに動くことは、Chromium、Firefox、WebKit
            でのテスト（
            <Repo path='packages/iwpc/browser'>
              packages/iwpc/browser/
            </Repo>{' '}
            と、このサイトの Playwright スイート）で確認しています。
          </li>
          <li>
            <strong>ペイロードとスキーマ検証。</strong>
            メッセージのパーサーと検証は、単体テストで確認しています。モデルではペイロードを抽象化しています。
          </li>
          <li>
            <strong>
              オリジンと <code>event.source</code> の確認、セッションの証明。
            </strong>
            誰が接続してよいか、そしてウィンドウ接続のセッションが{' '}
            <code>$/connect</code>{' '}
            を送ったページに対してだけ始まることは、単体テストと実際のブラウザーでのテストで確認しています。モデルが扱うのは順序とライフサイクルです。
          </li>
          <li>
            <strong>実時間。</strong>
            タイムアウトは非決定的に発火するものとして扱います。時間の長さはモデル化していません。
          </li>
          <li>
            <strong>1 つの親に複数の子がある場合。</strong>モデルは親 1 つと子 1
            つです。同じインスタンスのピア同士が干渉しないことは、モデルではなく、コードに対するテスト（
            <code>src/isolation.test.ts</code>）で確認しています。
          </li>
          <li>
            <strong>バス。</strong>
            プロトコル上の状態を持たないため、モデルに含めていません。別のテスト（
            <code>src/bus.model.test.ts</code>
            ）が、小さなシナリオのすべてのインターリーブを実物の実装でたどります。
          </li>
          <li>
            <strong>
              <code>step</code> の外側のシェル。
            </strong>
            <code>peer.ts</code> と <code>src/tree/shell.ts</code>{' '}
            は、義務ごとの単体テストで確認しています。これはテストであり、検証ではありません。
          </li>
          <li>
            <strong>プロトコルに従わないピア。</strong>
            上の「障害」に挙げた、メッセージ 1
            通の消失、またはリクエスト、レスポンス、<code>$/cancel</code>{' '}
            のいずれか 1 通の重複を超えるものは対象外です。
          </li>
          {spec.requestMemory !== undefined && (
            <li>
              <strong>コードが記憶する範囲を超えたリクエスト id。</strong>
              モデルはセッション中のリクエスト id
              をすべて記憶しますが、コードが記憶するのは直近{' '}
              {count.format(spec.requestMemory)}{' '}
              個です。それより多くのリクエストを挟んで届いた重複は、もう一度実行されます。
            </li>
          )}
          <li>
            <strong>ハートビートなしでの無言の消失。</strong>
            ハートビートが無効のときに子が何も送らずに消えると、親は呼び出しがタイムアウトするまで{' '}
            <code>connected</code> のままです。モデルはこれを許しています。
          </li>
        </ul>
      </NotProven>

      <div className='doc-prose'>
        <h2 id='assumptions'>仮定</h2>
        <ul>
          <li>
            送信中のメッセージは、障害で失われないかぎり、いずれ配送されます。タイマーはいずれ発火します。
          </li>
          <li>
            利用者とハンドラーの振る舞いには、仮定を置いていません。ハンドラーが終わらない場合も、利用者が
            abort も dispose もしない場合も、検査の対象に含まれます。
          </li>
          <li>
            モデルでは、相手が何も送らずにいなくなったことに気づけるのは、ハートビートを有効にしている側だけです。ブラウザーは{' '}
            <code>MessagePort</code> のクローズを確実には通知せず、
            <code>BroadcastChannel</code>{' '}
            の相手がいなくなっても誰にも通知されません。実装には手段があと 2
            つあります。ウィンドウへの参照を持つ側は、その <code>closed</code>{' '}
            を 250 ms ごとに確認します。また、同一オリジンでは各ページが Web
            Lock
            を保持し、相手側がその解放を待ちます。ページが終了すると、ブラウザーがこのロックを解放します。
          </li>
          <li>
            リロードされた親ページは、必ず同じ子ウィンドウに接続し直すものとします。これは最悪の場合を取った仮定で、実際には新しいページがそうした場合にだけ起こります。
          </li>
        </ul>

        <h2 id='run'>手元での実行</h2>
        <p>
          <code>check.sh</code> の実行には Java 11
          以降が必要です。バージョンを固定した <code>tla2tools.jar</code>（v
          {spec.tlcVersion}）を初回にダウンロードし、SHA-256
          を確認してから実行します。
        </p>
      </div>
      <Commands lines={spec.ci.commands} />
      <div className='doc-prose'>
        <p>
          <a
            href={repoUrl(`${SPEC}/README.md`)}
            target='_blank'
            rel='noopener noreferrer'
          >
            仕様の README
          </a>
          （英語）に、各構成の上限値、モデルによって定まったプロトコルの規則、TLA+
          の各アクションと <code>step</code> の分岐の対応があります。
        </p>
      </div>
    </>
  );
}

mount(
  <DocShell slug='verification'>
    {lang === 'ja' ? <Japanese /> : <English />}
  </DocShell>
);
