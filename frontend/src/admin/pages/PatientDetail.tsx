import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Eye, FileText, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import Topbar from '../components/Topbar';
import { Card, Badge, Button, EmptyState } from '../components/ui';
import { adminApi } from '../lib/api';
import FileViewer from '@shared/components/FileViewer';

/**
 * One patient, with everything they have uploaded.
 *
 * Replaces the two standalone review queues. Those listed every unconfirmed
 * document or policy on the platform with no sense of whose they were; this
 * reads them in the only context that makes them meaningful — the person
 * they belong to.
 *
 * Staff do not approve anything here. A document is the patient's own record
 * and they confirm it themselves on their review screen; nothing waits on an
 * admin. The one thing staff can do is take an upload down — a photo too
 * blurred to read, someone else's report sent by mistake — and that never
 * destroys it: the file is kept, the patient is told why it went, and
 * Restore puts it back.
 *
 * Every upload is listed, removed ones and duplicate copies included. A wrong
 * file you cannot see is one you cannot take down.
 *
 * The backend writes an audit entry when this page loads either list: opening
 * someone's medical records is a deliberate act, not a side effect.
 */

type Patient = {
  id: string;
  full_name: string;
  relation: string;
  account_phone_number: string;
  created_at: string;
};

type Removable = {
  id: string;
  status: string;
  uploaded_at: string;
  file?: string | null;
  file_type?: string;
  removed_at?: string | null;
  removal_reason?: string;
  removed_by_phone?: string | null;
};

type Doc = Removable & {
  title: string;
  category: string;
  duplicate_of?: string | null;
};

type Policy = Removable & {
  insurer: string;
  policy_number: string;
};

const statusTone: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = {
  processed: 'success',
  validated: 'success',
  needs_review: 'warning',
  failed: 'danger',
  processing: 'neutral',
};

function shortDate(value?: string | null) {
  return value ? new Date(value).toLocaleDateString() : '';
}

/**
 * The panel that opens under a row: the original file, and either the reason
 * it was taken down or the box to type one.
 *
 * Documents and policies differ only in their words, so they share this
 * rather than keeping two copies of a destructive action in step by hand.
 */
function RemovalPanel({
  item,
  viewLabel,
  viewTitle,
  busy,
  onView,
  onRemove,
  onRestore,
}: {
  item: Removable;
  viewLabel: string;
  viewTitle: string;
  busy: boolean;
  onView: (url: string, type: string | undefined, title: string) => void;
  onRemove: (reason: string) => void;
  onRestore: () => void;
}) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  return (
    <div className="mt-4 pt-4 border-t border-border">
      {item.file && (
        <button
          onClick={() => onView(item.file as string, item.file_type, viewTitle)}
          className="mb-3 inline-flex items-center gap-1.5 text-xs font-medium text-accent-ink hover:underline"
        >
          <Eye size={13} /> {viewLabel}
        </button>
      )}

      {item.removed_at ? (
        <>
          <p className="text-xs text-ink-700">
            <span className="font-semibold">Removed {shortDate(item.removed_at)}</span>
            {item.removed_by_phone && <span className="text-ink-500"> by {item.removed_by_phone}</span>}
          </p>
          <p className="text-xs text-ink-500 mt-1 [overflow-wrap:anywhere]">
            Reason shown to the patient: “{item.removal_reason}”
          </p>
          <Button variant="ghost" className="w-full mt-3" onClick={onRestore} disabled={busy}>
            <RotateCcw size={15} />
            {busy ? 'Restoring…' : 'Restore to the patient'}
          </Button>
        </>
      ) : (
        <>
          <label className="text-xs text-ink-500 block mb-1">
            Why is this being removed? The patient is shown exactly this.
          </label>
          <input
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
              setError('');
            }}
            maxLength={300}
            placeholder="e.g. Photo is too blurred to read — please upload it again"
            className="w-full text-sm px-3 py-2 rounded-lg border border-border outline-none focus:ring-2 focus:ring-accent/30"
          />
          {error && <p className="mt-1.5 text-xs text-danger">{error}</p>}
          <Button
            variant="danger"
            className="w-full mt-3"
            disabled={busy}
            onClick={() => {
              const text = reason.trim();
              if (!text) {
                // Shown in the panel rather than through alert(), which
                // blocks the whole tab until it is dismissed.
                setError('Type a reason first — the patient needs to know what to fix.');
                return;
              }
              onRemove(text);
            }}
          >
            <Trash2 size={15} />
            {busy ? 'Removing…' : 'Remove from the patient'}
          </Button>
          <p className="mt-2 text-[11px] text-ink-300">
            The file is kept and this can be undone. It stops showing in their locker.
          </p>
        </>
      )}
    </div>
  );
}

export default function PatientDetail() {
  const { id = '' } = useParams();
  const [patient, setPatient] = useState<Patient | null>(null);
  const [documents, setDocuments] = useState<Doc[]>([]);
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');

  // Which row is expanded, and the file being previewed. Only one of each at
  // a time: two medical files open at once is never what was meant.
  const [openDocId, setOpenDocId] = useState<string | null>(null);
  const [openPolicyId, setOpenPolicyId] = useState<string | null>(null);
  const [viewingUrl, setViewingUrl] = useState<{ url: string; type?: string; title: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!id) return;
    try {
      const [p, d, i] = await Promise.all([
        adminApi.patient(id),
        adminApi.patientDocuments(id),
        adminApi.patientInsurance(id),
      ]);
      setPatient(p.data);
      setDocuments(d.data.results ?? d.data);
      setPolicies(i.data.results ?? i.data);
      setLoadError('');
    } catch {
      setLoadError("Couldn't load this patient. Please refresh to try again.");
    }
  }, [id]);

  useEffect(() => {
    load();
  }, [load]);

  /**
   * Runs one removal or restore and reloads. Taking a document down also
   * changes the timeline and medicines built from it, so the lists are
   * refetched rather than patched in place from the response.
   */
  async function run(itemId: string, call: () => Promise<unknown>) {
    setBusyId(itemId);
    setActionError('');
    try {
      await call();
      setOpenDocId(null);
      setOpenPolicyId(null);
      await load();
    } catch {
      setActionError("That didn't go through. Nothing was changed — please try again.");
    } finally {
      setBusyId(null);
    }
  }

  const view = (url: string, type: string | undefined, title: string) => setViewingUrl({ url, type, title });

  return (
    <>
      <Topbar
        title={patient?.full_name || 'Patient'}
        subtitle={
          patient
            ? `${patient.relation} · ${patient.account_phone_number} · joined ${shortDate(patient.created_at)}`
            : 'Documents and insurance uploaded by this patient'
        }
      />
      <main className="p-4 sm:p-6 lg:p-8 space-y-6">
        <Link
          to="/admin/patients"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-accent-ink hover:underline"
        >
          <ArrowLeft size={14} /> All patients
        </Link>

        {loadError && <p className="text-sm text-danger">{loadError}</p>}
        {actionError && <p className="text-sm text-danger">{actionError}</p>}

        {/* -- Documents -------------------------------------------------- */}
        <section>
          <h2 className="text-sm font-semibold text-ink-900 mb-3">
            Documents {documents.length > 0 && <span className="text-ink-300">({documents.length})</span>}
          </h2>
          {documents.length === 0 ? (
            <Card>
              <EmptyState
                icon={<FileText size={22} />}
                title="No documents"
                note="This patient has not uploaded any documents yet."
              />
            </Card>
          ) : (
            <div className="space-y-2">
              {documents.map((d) => (
                <Card key={d.id} className={`p-4 ${d.removed_at ? 'opacity-60' : ''}`}>
                  <button
                    onClick={() => setOpenDocId(openDocId === d.id ? null : d.id)}
                    className="w-full text-left"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 [overflow-wrap:anywhere]">
                        <p className="text-sm font-semibold text-ink-900">{d.title || 'Untitled document'}</p>
                        <p className="text-xs text-ink-500 mt-0.5">
                          <span className="capitalize">{d.category}</span>
                          <span className="text-ink-300"> · uploaded {shortDate(d.uploaded_at)}</span>
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {d.duplicate_of && <Badge tone="neutral">copy</Badge>}
                        {d.removed_at ? (
                          <Badge tone="danger">removed</Badge>
                        ) : (
                          <Badge tone={statusTone[d.status] ?? 'neutral'}>{d.status.replace('_', ' ')}</Badge>
                        )}
                      </div>
                    </div>
                  </button>

                  {openDocId === d.id && (
                    <RemovalPanel
                      item={d}
                      viewLabel="View the original"
                      viewTitle={d.title || 'Document'}
                      busy={busyId === d.id}
                      onView={view}
                      onRemove={(reason) => run(d.id, () => adminApi.removeDocument(d.id, reason))}
                      onRestore={() => run(d.id, () => adminApi.restoreDocument(d.id))}
                    />
                  )}
                </Card>
              ))}
            </div>
          )}
        </section>

        {/* -- Insurance -------------------------------------------------- */}
        <section>
          <h2 className="text-sm font-semibold text-ink-900 mb-3">
            Insurance {policies.length > 0 && <span className="text-ink-300">({policies.length})</span>}
          </h2>
          {policies.length === 0 ? (
            <Card>
              <EmptyState
                icon={<ShieldCheck size={22} />}
                title="No policies"
                note="This patient has not uploaded an insurance policy yet."
              />
            </Card>
          ) : (
            <div className="space-y-2">
              {policies.map((p) => (
                <Card key={p.id} className={`p-4 ${p.removed_at ? 'opacity-60' : ''}`}>
                  <button
                    onClick={() => setOpenPolicyId(openPolicyId === p.id ? null : p.id)}
                    className="w-full text-left"
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 [overflow-wrap:anywhere]">
                        <p className="text-sm font-semibold text-ink-900">{p.insurer || 'Unnamed insurer'}</p>
                        <p className="text-xs text-ink-500 mt-0.5">
                          {p.policy_number || 'No policy number extracted'}
                          <span className="text-ink-300"> · uploaded {shortDate(p.uploaded_at)}</span>
                        </p>
                      </div>
                      <div className="shrink-0">
                        {p.removed_at ? (
                          <Badge tone="danger">removed</Badge>
                        ) : (
                          <Badge tone={statusTone[p.status] ?? 'neutral'}>{p.status.replace('_', ' ')}</Badge>
                        )}
                      </div>
                    </div>
                  </button>

                  {openPolicyId === p.id && (
                    <RemovalPanel
                      item={p}
                      viewLabel="View the policy document"
                      viewTitle={p.insurer || 'Policy document'}
                      busy={busyId === p.id}
                      onView={view}
                      onRemove={(reason) => run(p.id, () => adminApi.removePolicy(p.id, reason))}
                      onRestore={() => run(p.id, () => adminApi.restorePolicy(p.id))}
                    />
                  )}
                </Card>
              ))}
            </div>
          )}
        </section>
      </main>

      {viewingUrl && (
        <FileViewer
          url={viewingUrl.url}
          type={viewingUrl.type}
          title={viewingUrl.title}
          onClose={() => setViewingUrl(null)}
        />
      )}
    </>
  );
}
