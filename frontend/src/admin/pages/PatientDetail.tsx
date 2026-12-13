import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Check, Eye, FileText, ShieldCheck } from 'lucide-react';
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
 * they belong to. Correcting and approving still happens here, through the
 * same endpoints the queues used.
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

type Doc = {
  id: string;
  title: string;
  category: string;
  status: string;
  structured_data: Record<string, unknown>;
  uploaded_at: string;
  file?: string | null;
  file_type?: string;
};

type Policy = {
  id: string;
  insurer: string;
  policy_number: string;
  status: string;
  uploaded_at: string;
  file?: string | null;
  file_type?: string;
};

const statusTone: Record<string, 'success' | 'warning' | 'danger' | 'neutral'> = {
  processed: 'success',
  validated: 'success',
  needs_review: 'warning',
  failed: 'danger',
  processing: 'neutral',
};

function tone(status: string) {
  return statusTone[status] ?? 'neutral';
}

function shortDate(value: string) {
  return value ? new Date(value).toLocaleDateString() : '';
}

export default function PatientDetail() {
  const { id = '' } = useParams();
  const [patient, setPatient] = useState<Patient | null>(null);
  const [documents, setDocuments] = useState<Doc[]>([]);
  const [policies, setPolicies] = useState<Policy[]>([]);
  const [loadError, setLoadError] = useState('');

  // Which row is expanded, and the file being previewed. Only one of each at
  // a time: two medical files open at once is never what was meant.
  const [openDocId, setOpenDocId] = useState<string | null>(null);
  const [openPolicyId, setOpenPolicyId] = useState<string | null>(null);
  const [viewingUrl, setViewingUrl] = useState<{ url: string; type?: string; title: string } | null>(null);

  const [editText, setEditText] = useState('');
  const [jsonError, setJsonError] = useState('');
  const [insurer, setInsurer] = useState('');
  const [policyNumber, setPolicyNumber] = useState('');
  const [saving, setSaving] = useState(false);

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

  function openDoc(d: Doc) {
    const next = openDocId === d.id ? null : d.id;
    setOpenDocId(next);
    setJsonError('');
    if (next) setEditText(JSON.stringify(d.structured_data || {}, null, 2));
  }

  function openPolicy(p: Policy) {
    const next = openPolicyId === p.id ? null : p.id;
    setOpenPolicyId(next);
    if (next) {
      setInsurer(p.insurer || '');
      setPolicyNumber(p.policy_number || '');
    }
  }

  async function saveDocument(docId: string) {
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(editText);
    } catch {
      // Shown in the panel rather than through alert(), which blocks the
      // whole tab until it is dismissed.
      setJsonError('That is not valid JSON — fix it before approving.');
      return;
    }
    setSaving(true);
    try {
      await adminApi.approveDocument(docId, parsed);
      setOpenDocId(null);
      await load();
    } finally {
      setSaving(false);
    }
  }

  async function savePolicy(policyId: string) {
    setSaving(true);
    try {
      await adminApi.validatePolicy(policyId, { insurer, policy_number: policyNumber });
      setOpenPolicyId(null);
      await load();
    } finally {
      setSaving(false);
    }
  }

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
                <Card key={d.id} className="p-4">
                  <button onClick={() => openDoc(d)} className="w-full text-left">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 [overflow-wrap:anywhere]">
                        <p className="text-sm font-semibold text-ink-900">{d.title || 'Untitled document'}</p>
                        <p className="text-xs text-ink-500 mt-0.5">
                          <span className="capitalize">{d.category}</span>
                          <span className="text-ink-300"> · uploaded {shortDate(d.uploaded_at)}</span>
                        </p>
                      </div>
                      <Badge tone={tone(d.status)}>{d.status.replace('_', ' ')}</Badge>
                    </div>
                  </button>

                  {openDocId === d.id && (
                    <div className="mt-4 pt-4 border-t border-border">
                      {d.file && (
                        <button
                          onClick={() => setViewingUrl({ url: d.file as string, type: d.file_type, title: d.title })}
                          className="mb-3 inline-flex items-center gap-1.5 text-xs font-medium text-accent-ink hover:underline"
                        >
                          <Eye size={13} /> View the original to compare
                        </button>
                      )}
                      <label className="text-xs text-ink-500 block mb-1">Extracted details</label>
                      <textarea
                        value={editText}
                        onChange={(e) => { setEditText(e.target.value); setJsonError(''); }}
                        rows={12}
                        className="w-full text-xs font-mono bg-surface rounded-lg p-3 outline-none border border-border focus:ring-2 focus:ring-accent/30"
                      />
                      {jsonError && <p className="mt-1.5 text-xs text-danger">{jsonError}</p>}
                      <Button className="w-full mt-3" onClick={() => saveDocument(d.id)} disabled={saving}>
                        <Check size={15} />
                        {saving
                          ? 'Saving...'
                          : d.status === 'needs_review'
                            ? 'Approve & Mark Processed'
                            : 'Save corrections'}
                      </Button>
                    </div>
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
                <Card key={p.id} className="p-4">
                  <button onClick={() => openPolicy(p)} className="w-full text-left">
                    <div className="flex items-center justify-between gap-3">
                      <div className="min-w-0 [overflow-wrap:anywhere]">
                        <p className="text-sm font-semibold text-ink-900">{p.insurer || 'Unnamed insurer'}</p>
                        <p className="text-xs text-ink-500 mt-0.5">
                          {p.policy_number || 'No policy number extracted'}
                          <span className="text-ink-300"> · uploaded {shortDate(p.uploaded_at)}</span>
                        </p>
                      </div>
                      <Badge tone={tone(p.status)}>{p.status.replace('_', ' ')}</Badge>
                    </div>
                  </button>

                  {openPolicyId === p.id && (
                    <div className="mt-4 pt-4 border-t border-border">
                      {p.file && (
                        <button
                          onClick={() =>
                            setViewingUrl({
                              url: p.file as string,
                              type: p.file_type,
                              title: p.insurer || 'Policy document',
                            })
                          }
                          className="mb-3 inline-flex items-center gap-1.5 text-xs font-medium text-accent-ink hover:underline"
                        >
                          <Eye size={13} /> View the policy document
                        </button>
                      )}
                      <label className="text-xs text-ink-500 block mb-1">Insurer</label>
                      <input
                        value={insurer}
                        onChange={(e) => setInsurer(e.target.value)}
                        className="w-full text-sm px-3 py-2 rounded-lg border border-border outline-none mb-3"
                      />
                      <label className="text-xs text-ink-500 block mb-1">Policy Number</label>
                      <input
                        value={policyNumber}
                        onChange={(e) => setPolicyNumber(e.target.value)}
                        className="w-full text-sm px-3 py-2 rounded-lg border border-border outline-none mb-3"
                      />
                      <Button className="w-full" onClick={() => savePolicy(p.id)} disabled={saving}>
                        <Check size={15} />
                        {saving
                          ? 'Saving...'
                          : p.status === 'needs_review'
                            ? 'Validate Policy'
                            : 'Save corrections'}
                      </Button>
                    </div>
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
