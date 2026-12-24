import type { ReactNode } from 'react';
import * as api from '../lib/api';
import { duplicateQuestion, type DuplicateMatch } from '../lib/report-edits';
import { CopyReportButton } from './CopyReportButton';
import { CopyAndOpenButton } from './CopyAndOpenButton';
import { Button } from './ui';

// What happened to the report: the two panels the owner sees AFTER the decision. They decide
// nothing: no fetch, no state, no rules; the sentences they show come from `lib/report-edits.ts`
// where the server's suite can drive them.
// THE CONSENT SENTENCES MUST NOT BE COPIED INTO THIS FILE. A second copy is a claim about where
// an owner's words go that nothing checks, and the census test reads this file too.

/** The card a problem report lives in, from the question to the answer: it floats over the corner of the page,
 *  and its sentences and links are one size. */
export const ReportCard = ({ title, children }: { title: string; children: ReactNode }) => (
  <div className="fixed bottom-4 right-4 z-[200] w-[min(30rem,calc(100vw-2rem))] max-h-[80vh] overflow-y-auto card t-desc p-4 space-y-3">
    <h3 className="t-title">{title}</h3>
    {children}
  </div>
);

export const DeliveredPanel = ({ delivery, onDone }: {
  delivery: api.ReportDelivery;
  onDone: () => void;
}) => (
  <ReportCard title={delivery.issueUrl ? 'Your report is posted' : 'Your report is ready to post'}>
    {delivery.issueUrl ? (
      <div className="space-y-2">
        <p className="t-desc text-ink">
          Posted. <a className="link" href={delivery.issueUrl} target="_blank" rel="noreferrer">Open the issue</a>
        </p>
        {/* GitHub drops an outside reporter's labels when filing; the server measures which
            survived and writes this sentence, shown here verbatim. A notice, not an error. */}
        {delivery.labelsDropped && (
          <p className="text-ink whitespace-pre-wrap">{delivery.labelsDropped}</p>
        )}
      </div>
    ) : (
      <div className="space-y-2">
        <p className="t-desc text-ink">
          {delivery.bodyWasTrimmed
            ? 'Too long for a link. Copy it, then paste it into the new issue.'
            : 'The link opens a new issue with your report filled in. You can also copy it all, diagnostics included.'}
        </p>
        {delivery.bodyWasTrimmed && delivery.reportText && delivery.newIssueUrl && (
          <CopyAndOpenButton text={delivery.reportText} url={delivery.newIssueUrl} />
        )}
        {delivery.reportText && <CopyReportButton text={delivery.reportText} quiet={delivery.bodyWasTrimmed && !!delivery.newIssueUrl} />}
        {delivery.newIssueUrl && (
          <a className="link break-all" href={delivery.newIssueUrl} target="_blank" rel="noreferrer">
            {delivery.bodyWasTrimmed ? 'Open GitHub to paste it' : 'Open a new issue with this text'}
          </a>
        )}
      </div>
    )}
    <Button kind="word" small onClick={onDone}>Done</Button>
  </ReportCard>
);

// The duplicate question. Nothing has been posted and the approval was handed back, so every
// button here is a fresh decision, including Cancel, which leaves the report waiting.
export const DuplicatePanel = ({ match, busy, onAdd, onSeparate, onDismiss }: {
  match: DuplicateMatch; busy: boolean;
  onAdd: () => void; onSeparate: () => void; onDismiss: () => void;
}) => (
  <ReportCard title="This looks like a known problem">
    <p className="t-desc text-ink whitespace-pre-wrap">{duplicateQuestion(match)}</p>
    <a className="link break-all" href={match.url} target="_blank" rel="noreferrer">
      Read it first
    </a>
    <div className="flex items-center gap-2">
      <Button kind="main" small onClick={onAdd} disabled={busy}>
        Add to it
      </Button>
      <Button small onClick={onSeparate} disabled={busy}>
        Post separately
      </Button>
      <Button kind="word" small onClick={onDismiss} disabled={busy} className="ml-auto">
        Not now
      </Button>
    </div>
  </ReportCard>
);
