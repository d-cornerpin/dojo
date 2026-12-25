import { useEffect, useRef, useState } from 'react';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { formatDate } from '../lib/dates';
import { useRequestGuard } from '../lib/load-guard';
import { Button, Dialog, Field, Icon, LoadFailed, Loading, Question } from './ui';

// The Contacts tab: a searchable, sortable list over the same store the agents' contact tools write to.

type SortKey = 'name' | 'company' | 'updated';
type SortDir = 'asc' | 'desc';

const PAGE_SIZE = 50;

function parseCsv(v: string): string[] {
  return v.split(',').map(s => s.trim()).filter(Boolean);
}

function joinCsv(arr: string[]): string {
  return arr.join(', ');
}

export const ContactsPanel = () => {
  const [contacts, setContacts] = useState<api.ContactDto[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('updated');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [editing, setEditing] = useState<api.ContactDto | null>(null);
  const [creating, setCreating] = useState(false);
  const searchDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);
  const guard = useRequestGuard();

  const load = async (q: string, sb: SortKey, sd: SortDir, p: number) => {
    const ticket = guard.begin();
    setLoading(true);
    const result = await api.listContactsApi({
      q: q.trim() || undefined,
      sort_by: sb,
      sort_dir: sd,
      limit: PAGE_SIZE,
      offset: p * PAGE_SIZE,
    });
    if (!guard.isCurrent(ticket)) return;   // an older search or page must not replace a newer one
    if (result.ok) {
      // A save or delete can shrink the list past the page we are on, and the
      // server does not clamp the offset, so an empty answer here means "step
      // back", not "nothing left". Stay on `loading` and let the retry clear it.
      const lastPage = Math.max(0, Math.ceil(result.data.total / PAGE_SIZE) - 1);
      if (p > lastPage) {
        setPage(lastPage);
        return load(q, sb, sd, lastPage);
      }
      setLoadError(null);
      setContacts(result.data.contacts);
      setTotal(result.data.total);
    } else {
      setLoadError(result.error);
    }
    setLoading(false);
  };

  // Debounce search input so we don't fire a request per keystroke.
  // Any change to query/sort resets to page 0; page changes load directly.
  useEffect(() => {
    if (searchDebounce.current) clearTimeout(searchDebounce.current);
    searchDebounce.current = setTimeout(() => {
      setPage(0);
      void load(query, sortKey, sortDir, 0);
    }, 250);
    return () => { if (searchDebounce.current) clearTimeout(searchDebounce.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, sortKey, sortDir]);

  const goToPage = (p: number) => {
    if (searchDebounce.current) clearTimeout(searchDebounce.current);
    setPage(p);
    void load(query, sortKey, sortDir, p);
  };

  const handleSortClick = (key: SortKey) => {
    if (key === sortKey) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'updated' ? 'desc' : 'asc');
    }
  };

  const sortHead = (key: SortKey, label: string) => (
    <th className="px-4 py-2 font-medium">
      <button type="button" onClick={() => handleSortClick(key)}>
        {label} {key === sortKey && <Icon name={sortDir === 'asc' ? 'up' : 'down'} small />}
      </button>
    </th>
  );

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rangeStart = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const rangeEnd = Math.min(total, page * PAGE_SIZE + contacts.length);
  const totalLabel = !loading && total ? `${rangeStart}-${rangeEnd} of ${total}` : '';
  const pages: [string, number, boolean][] = [
    ['First', 0, page === 0],
    ['Prev', page - 1, page === 0],
    ['Next', page + 1, page >= totalPages - 1],
    ['Last', totalPages - 1, page >= totalPages - 1],
  ];

  return (
    <div>
      <div className="toolbar">
        <input
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search contacts"
          aria-label="Search contacts"
          className="flex-1 min-w-0 max-w-md"
        />
        <span className="t-desc">{totalLabel}</span>
        <div className="toolbar__spacer" />
        <Button kind="main" onClick={() => setCreating(true)}>Add contact</Button>
      </div>

      {loading && contacts.length === 0 && <Loading />}
      {!loading && loadError && (
        <LoadFailed what="the contacts" error={loadError} onRetry={() => void load(query, sortKey, sortDir, page)} />
      )}
      {!loading && !loadError && contacts.length === 0 && (
        <div className="empty"><p>
          {query
            ? `No contacts match "${query}".`
            : 'No contacts yet. Your agents add people they learn about, or press Add contact.'}
        </p></div>
      )}

      {contacts.length > 0 && <div className="card p-0 overflow-x-auto">
        <table className="w-full t-body">
          <thead className="border-b border-hair">
            <tr className="text-left t-desc text-ink-2">
              {sortHead('name', 'Name')}
              {sortHead('company', 'Company')}
              <th className="px-4 py-2 font-medium">Channels</th>
              <th className="px-4 py-2 font-medium">Tags</th>
              {sortHead('updated', 'Updated')}
            </tr>
          </thead>
          <tbody>
            {contacts.map(c => (
              <tr
                key={c.id}
                onClick={() => setEditing(c)}
                tabIndex={0}
                onKeyDown={e => { if (e.key === 'Enter') setEditing(c); }}
                className="border-b last:border-b-0 border-hair hover:bg-tint cursor-pointer transition-colors"
              >
                <td className="px-4 py-2">
                  <div className="text-ink">{c.display_name}</div>
                  {c.preferred_name && c.preferred_name !== c.display_name && (
                    <div className="t-desc text-ink-3">{c.preferred_name}</div>
                  )}
                </td>
                <td className="px-4 py-2 text-ink-2">
                  {c.company ?? ''}
                  {c.role && <span className="text-ink-3 t-desc"> · {c.role}</span>}
                </td>
                <td className="px-4 py-2 t-desc text-ink-2">
                  {([['mail', c.emails], ['phone', c.phones], ['chat', c.imessage_handles]] as const).map(([icon, list]) => list.length > 0 && (
                    <div key={icon}><Icon name={icon} small className="text-ink-3" /> {list[0]}{list.length > 1 && ` +${list.length - 1}`}</div>
                  ))}
                </td>
                <td className="px-4 py-2">
                  <div className="flex flex-wrap gap-1">
                    {c.tags.map(t => (
                      <span key={t} className="badge badge--own">{t}</span>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-2 t-desc text-ink-3">{formatDate(c.updated_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>}

      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-1 mt-3">
          {pages.map(([label, to, off]) => (
            <Button kind="word" small key={label} onClick={() => goToPage(to)} disabled={off || loading}>{label}</Button>
          ))}
        </div>
      )}

      {(editing || creating) && (
        <ContactEditDrawer
          contact={editing}
          onClose={() => { setEditing(null); setCreating(false); }}
          onSaved={async () => {
            setEditing(null);
            setCreating(false);
            await load(query, sortKey, sortDir, page);
          }}
        />
      )}
    </div>
  );
};

interface DrawerProps {
  contact: api.ContactDto | null;
  onClose: () => void;
  onSaved: () => void;
}

const ContactEditDrawer = ({ contact, onClose, onSaved }: DrawerProps) => {
  const toast = useToast();
  const [displayName, setDisplayName] = useState(contact?.display_name ?? '');
  const [preferredName, setPreferredName] = useState(contact?.preferred_name ?? '');
  const [emails, setEmails] = useState(joinCsv(contact?.emails ?? []));
  const [phones, setPhones] = useState(joinCsv(contact?.phones ?? []));
  const [imHandles, setImHandles] = useState(joinCsv(contact?.imessage_handles ?? []));
  const [company, setCompany] = useState(contact?.company ?? '');
  const [role, setRole] = useState(contact?.role ?? '');
  const [tags, setTags] = useState(joinCsv(contact?.tags ?? []));
  const [notes, setNotes] = useState(contact?.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [asking, setAsking] = useState(false);
  // updated_at captured at drawer open time. Sent on PATCH so the
  // server can detect concurrent edits (typically an agent appending
  // to notes while the owner is in the drawer) and reject with 409.
  // Refreshed by the conflict resolver when the owner chooses to
  // reload-and-keep-mine.
  const [baselineUpdatedAt, setBaselineUpdatedAt] = useState(contact?.updated_at ?? null);
  const [conflictCurrent, setConflictCurrent] = useState<api.ContactDto | null>(null);

  const reseedFromRecord = (rec: api.ContactDto) => {
    setDisplayName(rec.display_name);
    setPreferredName(rec.preferred_name ?? '');
    setEmails(joinCsv(rec.emails));
    setPhones(joinCsv(rec.phones));
    setImHandles(joinCsv(rec.imessage_handles));
    setCompany(rec.company ?? '');
    setRole(rec.role ?? '');
    setTags(joinCsv(rec.tags));
    setNotes(rec.notes ?? '');
    setBaselineUpdatedAt(rec.updated_at);
  };

  const buildInput = (): api.ContactInputDto => ({
    display_name: displayName.trim(),
    preferred_name: preferredName.trim() || null,
    emails: parseCsv(emails),
    phones: parseCsv(phones),
    imessage_handles: parseCsv(imHandles),
    company: company.trim() || null,
    role: role.trim() || null,
    tags: parseCsv(tags),
    notes: notes.trim() ? notes : null,
  });

  const handleSave = async (forceOverwrite = false) => {
    if (!displayName.trim()) {
      toast.error('Display name is required.');
      return;
    }
    setSaving(true);
    const input = buildInput();
    const result = contact
      ? await api.updateContactApi(
          contact.id,
          input,
          forceOverwrite ? undefined : baselineUpdatedAt ?? undefined,
        )
      : await api.createContactApi(input);
    setSaving(false);
    if (!result.ok) {
      // updateContactApi may attach `conflictCurrent` on the failure
      // branch when the server returns 409 with the up-to-date record.
      // The ApiError type doesn't carry that field, so we cast to read it.
      const conflict = (result as { conflictCurrent?: api.ContactDto }).conflictCurrent;
      if (conflict) {
        setConflictCurrent(conflict);
        return;
      }
      toast.error(`Save failed: ${result.error}`);
      return;
    }
    toast.success(contact ? 'Contact updated.' : 'Contact created.');
    onSaved();
  };

  const handleDelete = async () => {
    if (!contact) return;
    setAsking(false);
    setDeleting(true);
    const result = await api.deleteContactApi(contact.id);
    setDeleting(false);
    if (!result.ok) {
      toast.error(`Delete failed: ${result.error}`);
      return;
    }
    toast.success('Contact deleted.');
    onSaved();
  };

  return (
    <>
      <Dialog title={contact ? 'Edit contact' : 'New contact'} size="wide" locked={saving || deleting} onClose={onClose}>
        <div className="space-y-3">
          <Field label="Display name *">
            <input value={displayName} onChange={e => setDisplayName(e.target.value)} autoFocus />
          </Field>
          <Field label="Preferred name">
            <input value={preferredName} onChange={e => setPreferredName(e.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Company">
              <input value={company} onChange={e => setCompany(e.target.value)} />
            </Field>
            <Field label="Role">
              <input value={role} onChange={e => setRole(e.target.value)} />
            </Field>
          </div>
          <Field label="Emails, separated by commas">
            <input value={emails} onChange={e => setEmails(e.target.value)} />
          </Field>
          <Field label="Phones, separated by commas">
            <input value={phones} onChange={e => setPhones(e.target.value)} />
          </Field>
          <Field label="iMessage addresses, separated by commas">
            <input value={imHandles} onChange={e => setImHandles(e.target.value)} />
          </Field>
          <Field label="Tags, separated by commas">
            <input value={tags} onChange={e => setTags(e.target.value)} />
          </Field>
          <Field label="Notes">
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={8}
              className="w-full"
              placeholder="Anything worth knowing. Your agents add notes here too."
            />
          </Field>
          {contact && (
            <div className="t-desc text-ink-3 pt-2 border-t border-hair">
              <div>Created {formatDate(contact.created_at)}{contact.created_by_agent_id ? ` by ${contact.created_by_agent_id}` : ''}</div>
              <div>Updated {formatDate(contact.updated_at)}{contact.last_updated_by_agent_id ? ` by ${contact.last_updated_by_agent_id}` : ''}</div>
            </div>
          )}
        </div>

        {asking ? (
          <Question ask={`Delete "${contact?.display_name}"? This cannot be undone.`} yes="Yes, delete" onYes={() => void handleDelete()} onCancel={() => setAsking(false)} />
        ) : (
          <div className="flex items-center gap-2 mt-4">
            {contact && <Button kind="danger" busy={deleting} onClick={() => setAsking(true)}>Delete</Button>}
            <Button kind="word" className="ml-auto" onClick={onClose}>Cancel</Button>
            <Button kind="main" busy={saving} onClick={() => handleSave(false)} disabled={!displayName.trim()}>{contact ? 'Save' : 'Add contact'}</Button>
          </div>
        )}
      </Dialog>

      {conflictCurrent && (
        <Dialog title="Contact changed while you were editing" size="wide" onClose={() => setConflictCurrent(null)}>
            <p className="t-body mb-4">
              <span className="font-medium text-ink">{conflictCurrent.display_name}</span> was changed {formatDate(conflictCurrent.updated_at)}, after you opened it. Reload to see it (your edits are lost), or save yours over it.
            </p>
            <div className="flex flex-wrap gap-2 justify-end">
              <Button kind="word" onClick={() => setConflictCurrent(null)}>Cancel</Button>
              <Button onClick={() => {
                  reseedFromRecord(conflictCurrent);
                  setConflictCurrent(null);
                  toast.info('Reloaded. Make your changes again and save.');
                }}>
                Reload
              </Button>
              <Button kind="danger" onClick={() => {
                  setConflictCurrent(null);
                  void handleSave(true);
                }}>
                Save mine
              </Button>
            </div>
        </Dialog>
      )}
    </>
  );
};
