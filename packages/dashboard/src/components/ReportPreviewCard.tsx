import { useEffect, useRef, useState } from 'react';
import * as api from '../lib/api';
import { useWebSocket } from '../hooks/useWebSocket';
import { useRequestGuard } from '../lib/load-guard';
import { useToast } from '../hooks/useToast';
import { briefEditsFor, briefIsPostable, postTargetSentence, type BriefFields, type DuplicateMatch } from '../lib/report-edits';
import { DeliveredPanel, DuplicatePanel, ReportCard } from './ReportDeliveryPanel';
import { ReportConnectOffer } from './ReportConnectOffer';
import { Button, LoadFailed, Note, Question } from './ui';

// THE ONLY DOOR TO POSTING: the owner sees the exact text before anything posts. No preview, no post.
// Each field renders in `whitespace-pre-wrap`, never `<Markdown>`: a renderer would show *emphasis*
// where the text says `*emphasis*`, and the owner would approve one thing while another published.
// The decisions are not in this file: the destination sentence, the only-what-moved edit rule and
// the "is this postable" check live in `lib/report-edits.ts`, driven from the server's suite.
// THE CONSENT SENTENCE MUST NOT BE COPIED INTO THIS FILE: a second copy is a claim about where an
// owner's words go that nothing checks.
// One report at a time, oldest first: a queue of consent decisions is how a gate becomes a habit, so
// the rest wait their turn. A question or an edit stays with the report it was opened for.
// On an unconnected box the delivery answer carries a file path and a prefilled link, and the row
// leaves the list the instant it is delivered: hold the answer until dismissed.

const SECTIONS: ReadonlyArray<readonly [keyof BriefFields, string]> = [
  ['whatHappened', 'What happened'],
  ['whatShouldHaveHappened', 'What should have happened'],
  ['whyItWentWrong', 'Why it went wrong'],
  ['fixIdeas', 'Fix ideas'],
];

const briefOf = (r: api.ReportRow): BriefFields => ({
  title: r.brief?.title ?? '', whatHappened: r.brief?.whatHappened ?? '',
  whatShouldHaveHappened: r.brief?.whatShouldHaveHappened ?? '',
  whyItWentWrong: r.brief?.whyItWentWrong ?? '', fixIdeas: r.brief?.fixIdeas ?? '',
});

export const ReportPreviewCard = ({ openChat }: { openChat?: () => void }) => {
  const [reports, setReports] = useState<api.ReportRow[]>([]);
  // The DESTINATION, from the same answer the rows came in, so the consent sentence can never
  // name a repository a different fetch resolved. `''` until the list door has answered.
  const [destination, setDestination] = useState('');
  const [github, setGithub] = useState<api.GithubStatus | null>(null);
  // `base` is the text the edit began from: only what the owner moved is sent.
  const [edit, setEdit] = useState<{ id: string; base: BriefFields; fields: BriefFields } | null>(null);
  const [delivery, setDelivery] = useState<api.ReportDelivery | null>(null);
  // `seen` is what was on screen when Post was pressed: the answer approves that and nothing newer.
  const [asked, setAsked] = useState<{ id: string; match: DuplicateMatch; seen: api.ReportSeen } | null>(null);
  const [discarding, setDiscarding] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const issue = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (problem) issue.current?.scrollIntoView?.({ block: 'nearest' });
  }, [problem]);
  const [busy, setBusy] = useState(false);
  const { subscribe } = useWebSocket();
  const toast = useToast();
  const guard = useRequestGuard();
  const loadedRef = useRef(false);

  // REFETCH ON EVENT, never a partial merge: the frame is a PING carrying {id,title} and no
  // brief at all, so the answer to "what is now true" comes from the door that owns it.
  const load = async (): Promise<void> => {
    const ticket = guard.begin();
    const [rows, gh] = await Promise.all([api.listOpenReports(), api.getGithubStatus()]);
    if (!guard.isCurrent(ticket)) return;
    if (rows.ok) { setReports(rows.data); setDestination(rows.destinationRepo ?? ''); }
    if (gh.ok) setGithub(gh.data);
  };

  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    void load();
  }, []);

  useEffect(() => {
    const unsubs = [
      subscribe('report:pending', () => { void load(); }),
      // A decision made in another tab. The store's one-shot UPDATE is what actually prevents a
      // second delivery; this is what stops the owner being ASKED twice.
      subscribe('report:resolved', () => { void load(); }),
    ];
    return () => { unsubs.forEach(u => u()); };
  }, [subscribe]);

  // The card stands at the end of the chat; one notice says so until the report is settled.
  const card = useRef<HTMLElement>(null);
  const newest = reports.at(-1)?.id;
  useEffect(() => {
    if (!newest) return undefined;
    toast.addActionToast({
      message: 'A problem report waits for you at the end of the chat.', dedupeKey: 'report',
      // The card can be scrolled to once the chat has taken the place of the page.
      onOpen: () => { openChat?.(); setTimeout(() => card.current?.scrollIntoView()); },
    });
    return () => toast.removeToastByKey('report');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest]);

  const heldId = asked?.id ?? edit?.id ?? discarding;
  const report = reports.find(r => r.id === heldId) ?? reports[0] ?? null;
  const duplicate = asked !== null && asked.id === report?.id ? asked : null;
  const form = edit !== null && edit.id === report?.id ? edit : null;

  // THE ONE DOOR, the only place this card sends anything. `choice` answers a duplicate the door
  // already showed and is absent on the ordinary press. A failure leaves the report ON THE CARD:
  // the route hands the approval back when nothing was delivered, so Post again is a fresh decision.
  const handlePost = async (seen: api.ReportSeen, choice?: api.PostChoice): Promise<void> => {
    if (!report) return;
    setBusy(true);
    setProblem(null);
    const result = await api.approveReport(report.id, seen, choice);
    setBusy(false);
    if (!result.ok) { setAsked(null); setProblem(result.error); void load(); return; }
    const { duplicate: match, updatedAt } = result.data;
    if (match) {
      setAsked({ id: report.id, match, seen: { ...seen, updatedAt: updatedAt ?? seen.updatedAt } });
      void load();
      return;
    }
    setDelivery(result.data);
    setAsked(null);
    setEdit(null);
    void load();
  };

  const handleSave = async (): Promise<void> => {
    if (!form) return;
    const postable = briefIsPostable(form.fields);
    if (!postable.ok) { setProblem(postable.reason); return; }
    const edits = briefEditsFor(form.base, form.fields);
    // Nothing moved. Saving nothing is not an error, and the door refuses an empty patch.
    if (Object.keys(edits).length === 0) { setEdit(null); return; }
    setBusy(true);
    setProblem(null);
    const result = await api.editReportBrief(form.id, edits);
    setBusy(false);
    if (!result.ok) { setProblem(result.error); return; }
    // Back to the preview. SAVING IS NEVER APPROVING: the owner re-reads, then presses Post.
    setEdit(null);
    void load();
  };

  const handleCancel = async (): Promise<void> => {
    if (!report) return;
    setBusy(true);
    const result = await api.cancelReport(report.id);
    setBusy(false);
    setDiscarding(null);
    // A toast: a report that is being posted leaves the card, and the card's own note with it.
    if (!result.ok) { toast.error(result.error); void load(); return; }
    toast.info('Report discarded. Nothing was sent.');
    void load();
  };

  if (delivery) return <DeliveredPanel delivery={delivery} onDone={() => setDelivery(null)} />;

  // NOTHING WAS POSTED and the approval was handed back, so all three answers are live decisions,
  // including "Not now". The card never answers this question on the owner's behalf.
  if (duplicate) {
    return (
      <DuplicatePanel
        match={duplicate.match} busy={busy}
        onAdd={() => { void handlePost(duplicate.seen, { addToExisting: duplicate.match.number }); }}
        onSeparate={() => { void handlePost(duplicate.seen, { postSeparately: true }); }}
        onDismiss={() => { setAsked(null); }}
      />
    );
  }

  if (!report || !report.brief) return null;
  const brief = briefOf(report);

  return (
    <ReportCard at={card} title="A problem report is waiting for you">
      {problem && <div ref={issue}><Note kind="error">{problem}</Note></div>}

      {form === null ? (
        <div className="space-y-2">
          <p className="t-field text-ink whitespace-pre-wrap">{brief.title}</p>
          {SECTIONS.map(([key, heading]) => (
            <div key={key}>
              <p className="t-label">{heading}</p>
              <p className="t-desc text-ink-2 whitespace-pre-wrap">{brief[key]}</p>
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-2" data-unsaved={Object.keys(briefEditsFor(form.base, form.fields)).length > 0}>
          <input
            className="w-full t-body" aria-label="Title" value={form.fields.title}
            onChange={e => setEdit({ ...form, fields: { ...form.fields, title: e.target.value } })}
          />
          {SECTIONS.map(([key, heading]) => (
            <div key={key}>
              <p className="t-label">{heading}</p>
              <textarea
                className="w-full t-body" aria-label={heading} rows={4} value={form.fields[key]}
                onChange={e => setEdit({ ...form, fields: { ...form.fields, [key]: e.target.value } })}
              />
            </div>
          ))}
        </div>
      )}

      <details className="mt-0.5">
        <summary className="t-desc text-ink-3 cursor-pointer hover:text-ink-2 select-none">
          Technical details (no conversation content)
        </summary>
        <pre className="mt-1 t-desc text-ink-2 whitespace-pre-wrap break-all well p-2 max-h-64 overflow-y-auto">
          {JSON.stringify(report.telemetry ?? {}, null, 2)}
        </pre>
      </details>

      {github === null ? (
        <LoadFailed what="the GitHub connection" onRetry={() => { void load(); }} />
      ) : (
        <p className="text-ink">
          {postTargetSentence({
            connected: github.connected, login: github.login,
            loginInProgress: github.loginInProgress, repo: destination,
          })}
        </p>
      )}

      {discarding === report.id ? (
        <Question ask="Discard this report?" yes="Yes, discard" busy={busy} onYes={() => { void handleCancel(); }} onCancel={() => setDiscarding(null)} />
      ) : form === null ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            kind="main" busy={busy} disabled={github === null}
            onClick={() => {
              if (!github) return;
              void handlePost({ updatedAt: report.updatedAt, account: github.connected ? github.login ?? '' : null });
            }}
          >
            Post
          </Button>
          <Button kind="word" small onClick={() => { setProblem(null); setEdit({ id: report.id, base: brief, fields: brief }); }} disabled={busy}>
            Edit
          </Button>
          <Button kind="danger" small className="ml-auto" onClick={() => setDiscarding(report.id)} disabled={busy}>
            Discard
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button kind="main" onClick={handleSave} busy={busy}>
            Save
          </Button>
          <Button kind="word" small onClick={() => { setProblem(null); setEdit(null); }} disabled={busy}>
            Discard changes
          </Button>
        </div>
      )}

      <ReportConnectOffer github={github} onChanged={() => { void load(); }} />

      {reports.length > 1 && (
        <p className="t-desc text-ink-3">{reports.length - 1} more waiting after this one.</p>
      )}
    </ReportCard>
  );
};
