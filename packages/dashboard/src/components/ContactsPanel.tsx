import { useEffect, useRef, useState } from 'react';
import * as api from '../lib/api';
import { useToast } from '../hooks/useToast';
import { ModalShell } from '../components/ModalShell';
import { formatDate } from '../lib/dates';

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
  const [query, setQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('updated');
  const [sortDir, setSortDir] = useState<SortDir>('desc');
  const [editing, setEditing] = useState<api.ContactDto | null>(null);
  const [creating, setCreating] = useState(false);
  const toast = useToast();
  const searchDebounce = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = async (q: string, sb: SortKey, sd: SortDir, p: number) => {
    setLoading(true);
    const result = await api.listContactsApi({
      q: q.trim() || undefined,
      sort_by: sb,
      sort_dir: sd,
      limit: PAGE_SIZE,
      offset: p * PAGE_SIZE,
    });
    if (result.ok) {
      // A save or delete can shrink the list past the page we are on, and the
      // server does not clamp the offset, so an empty answer here means "step
      // back", not "nothing left". Stay on `loading` and let the retry clear it.
      const lastPage = Math.max(0, Math.ceil(result.data.total / PAGE_SIZE) - 1);
      if (p > lastPage) {
        setPage(lastPage);
        return load(q, sb, sd, lastPage);
      }
      setContacts(result.data.contacts);
      setTotal(result.data.total);
    } else {
      toast.error(`Failed to load contacts: ${result.error}`);
    }
    setLoading(false);
  };

  useEffect(() => {
    void load('', 'updated', 'desc', 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
        {label}{key === sortKey ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
      </button>
    </th>
  );

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const rangeStart = total === 0 ? 0 : page * PAGE_SIZE + 1;
  const rangeEnd = Math.min(total, page * PAGE_SIZE + contacts.length);
  const totalLabel = loading ? 'Loading...' : total ? `${rangeStart}-${rangeEnd} of ${total}` : '';
  const pages: [string, number, boolean][] = [
    ['« First', 0, page === 0],
    ['‹ Prev', page - 1, page === 0],
    ['Next ›', page + 1, page >= totalPages - 1],
    ['Last »', totalPages - 1, page >= totalPages - 1],
  ];

  return (
    <div>
      <div className="toolbar">
        <input
          type="text"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search contacts"
          aria-label="Search contacts"
          className="field flex-1 max-w-md"
        />
        <span className="fhelp">{totalLabel}</span>
        <div className="toolbar__spacer" />
        <button type="button" className="btn btn--sm btn--primary" onClick={() => setCreating(true)}>Add contact</button>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-ui/[0.06]">
            <tr className="text-left text-xs text-ui/55">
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
                className="border-b border-ui/[0.04] hover:bg-ui/[0.04] cursor-pointer transition-colors"
              >
                <td className="px-4 py-2">
                  <div className="text-ui">{c.display_name}</div>
                  {c.preferred_name && c.preferred_name !== c.display_name && (
                    <div className="text-xs text-ui/40">{c.preferred_name}</div>
                  )}
                </td>
                <td className="px-4 py-2 text-ui/70">
                  {c.company ?? ''}
                  {c.role && <span className="text-ui/40 text-xs"> · {c.role}</span>}
                </td>
                <td className="px-4 py-2 text-xs text-ui/55">
                  {([['📧', c.emails], ['📞', c.phones], ['💬', c.imessage_handles]] as const).map(([icon, list]) => list.length > 0 && (
                    <div key={icon}>{icon} {list[0]}{list.length > 1 && ` +${list.length - 1}`}</div>
                  ))}
                </td>
                <td className="px-4 py-2">
                  <div className="flex flex-wrap gap-1">
                    {c.tags.map(t => (
                      <span key={t} className="tag">{t}</span>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-2 text-xs text-ui/40">{formatDate(c.updated_at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!loading && contacts.length === 0 && (
          <div className="stub"><p className="stub__line">
            {query
              ? `No contacts match "${query}".`
              : 'No contacts yet. Your agents add people they learn about, or press Add contact.'}
          </p></div>
        )}
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between px-4 py-2 border-t border-ui/[0.06] text-xs text-ui/55">
          <span>Page {page + 1} of {totalPages}</span>
          <div className="flex items-center gap-1">
            {pages.map(([label, to, off]) => (
              <button key={label} type="button" className="btn btn--sm" onClick={() => goToPage(to)} disabled={off || loading}>{label}</button>
            ))}
          </div>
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
    if (!confirm(`Delete "${contact.display_name}"? This cannot be undone.`)) return;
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
      <ModalShell
        onClose={onClose}
        label={contact ? 'Edit contact' : 'New contact'}
        backdropClassName="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50"
        panelClassName="glass-modal-bg w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-t-xl sm:rounded-xl border border-ui/[0.08] shadow-xl"
        closeOnEscape={!saving && !deleting}
        closeOnBackdrop={!saving && !deleting}
      >
        <div className="px-5 py-4 border-b border-ui/[0.06]">
          <h3 className="text-base font-semibold text-ui pr-8">{contact ? 'Edit contact' : 'New contact'}</h3>
        </div>

        <div className="px-5 py-4 space-y-3">
          <FieldRow label="Display name *">
            <input value={displayName} onChange={e => setDisplayName(e.target.value)} className="finput" autoFocus />
          </FieldRow>
          <FieldRow label="Preferred name">
            <input value={preferredName} onChange={e => setPreferredName(e.target.value)} className="finput" />
          </FieldRow>
          <div className="grid grid-cols-2 gap-3">
            <FieldRow label="Company">
              <input value={company} onChange={e => setCompany(e.target.value)} className="finput" />
            </FieldRow>
            <FieldRow label="Role">
              <input value={role} onChange={e => setRole(e.target.value)} className="finput" />
            </FieldRow>
          </div>
          <FieldRow label="Emails, separated by commas">
            <input value={emails} onChange={e => setEmails(e.target.value)} className="finput" />
          </FieldRow>
          <FieldRow label="Phones, separated by commas">
            <input value={phones} onChange={e => setPhones(e.target.value)} className="finput" />
          </FieldRow>
          <FieldRow label="iMessage addresses, separated by commas">
            <input value={imHandles} onChange={e => setImHandles(e.target.value)} className="finput" />
          </FieldRow>
          <FieldRow label="Tags, separated by commas">
            <input value={tags} onChange={e => setTags(e.target.value)} className="finput" />
          </FieldRow>
          <FieldRow label="Notes">
            <textarea
              value={notes}
              onChange={e => setNotes(e.target.value)}
              rows={8}
              className="glass-textarea w-full font-mono text-xs leading-relaxed"
              placeholder="Anything worth knowing. Your agents add notes here too."
            />
          </FieldRow>
          {contact && (
            <div className="text-xs text-ui/40 pt-2 border-t border-ui/[0.04]">
              <div>Created {formatDate(contact.created_at)}{contact.created_by_agent_id ? ` by ${contact.created_by_agent_id}` : ''}</div>
              <div>Updated {formatDate(contact.updated_at)}{contact.last_updated_by_agent_id ? ` by ${contact.last_updated_by_agent_id}` : ''}</div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-5 py-3 border-t border-ui/[0.06]">
          {contact ? (
            <button type="button" className="btn btn--sm btn--danger" onClick={handleDelete} disabled={deleting}>
              {deleting ? 'Deleting...' : 'Delete'}
            </button>
          ) : <div />}
          <div className="flex items-center gap-2">
            <button type="button" className="btn btn--sm" onClick={onClose}>Cancel</button>
            <button type="button" className="btn btn--sm btn--primary" onClick={() => handleSave(false)} disabled={saving || !displayName.trim()}>
              {saving ? 'Saving...' : contact ? 'Save' : 'Add contact'}
            </button>
          </div>
        </div>
      </ModalShell>

      {conflictCurrent && (
        <ModalShell
          onClose={() => setConflictCurrent(null)}
          label="Contact changed while you were editing"
          backdropClassName="fixed inset-0 bg-black/70 flex items-center justify-center z-[60]"
          panelClassName="glass-modal-bg max-w-md w-[92vw] rounded-xl border border-ui/[0.12] shadow-2xl p-5 space-y-3"
        >
            <h4 className="text-sm font-semibold text-ui pr-8">Contact changed while you were editing</h4>
            <p className="fhelp">
              <span className="font-medium text-ui">{conflictCurrent.display_name}</span> was changed {formatDate(conflictCurrent.updated_at)}, after you opened it. Reload to see it (your edits are lost), or save yours over it.
            </p>
            <div className="flex flex-wrap gap-2 justify-end">
              <button type="button" className="btn btn--sm" onClick={() => setConflictCurrent(null)}>Cancel</button>
              <button
                type="button"
                className="btn btn--sm"
                onClick={() => {
                  reseedFromRecord(conflictCurrent);
                  setConflictCurrent(null);
                  toast.info('Reloaded. Make your changes again and save.');
                }}
              >
                Reload
              </button>
              <button
                type="button"
                className="btn btn--sm btn--danger"
                onClick={() => {
                  setConflictCurrent(null);
                  void handleSave(true);
                }}
              >
                Save mine
              </button>
            </div>
        </ModalShell>
      )}
    </>
  );
};

const FieldRow = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <label className="block">
    <span className="flabel">{label}</span>
    {children}
  </label>
);
