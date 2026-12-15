import { deletedRecordDate } from '@/core/validation/deletedRecord';
import { showSuccess } from '@/core/notifications/actionSuccess';
import { calendarInput, withSavedOption } from '@/core/validation/editValues';
import { apiErrorMessage } from '@/core/http/errors';
import { useAutoDismissMessage } from '@/core/notifications/useAutoDismissMessage';
import { AutoDismissAlert } from '@/components/AutoDismissAlert';
import RowActionsMenu from '@/components/RowActionsMenu';
import { TablePagination, useTablePage } from '@/components/TablePagination';
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { sendAutomaticEmail } from '@/core/notifications/automaticEmail';
import { leadApi, type LeadRecord, type LeadSourceRecord } from '@/api/leadApi';
import { PERMISSIONS, permissionService } from '@/core/services/permissionService';
import { userSession } from '@/core/auth/session';
import { usePermissionVersion, useSession } from '@/core/auth/hooks';
import './Lead.css';

const STATUS_OPTIONS = ['New', 'Contacted', 'Interested', 'Converted to Enquiry', 'Closed'];

function normalizeLead(raw: any): LeadRecord {
  return {
    ...raw,
    leadId: Number(raw?.leadId ?? raw?.LeadId ?? raw?.lead_Id ?? raw?.lead_id ?? raw?.id ?? 0),
    candidateName: String(raw?.candidateName ?? raw?.name ?? ''),
    emailAddress: String(raw?.emailAddress ?? raw?.email ?? ''),
    mobileNumber: String(raw?.mobileNumber ?? raw?.mobile ?? ''),
    trainingType: String(raw?.trainingType ?? ''),
    description: String(raw?.description ?? ''),
    status: String(raw?.status ?? 'New'),
    leadDate: raw?.leadDate ?? raw?.createdAt ?? '',
    sourceId: Number(raw?.sourceId ?? raw?.leadSourceId ?? 0),
    sourceName: String(raw?.sourceName ?? ''),
    deletedAt: deletedRecordDate(raw ?? {}),
  };
}

// The source endpoint may return active records without a numeric flag.
function activeLeadSources(sources: LeadSourceRecord[]): LeadSourceRecord[] {
  const seen = new Set<number>();
  const active: LeadSourceRecord[] = [];

  for (const source of sources) {
    const row = source as unknown as Record<string, unknown>;
    const id = Number(row.sourceId ?? row.source_Id ?? row.source_id ?? row.SourceId ?? row.leadSourceId ?? row.id ?? 0);
    const rawName = row.sourceName ?? row.source_Name ?? row.source_name ?? row.SourceName ?? row.leadSourceName ?? row.name;
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    const flag = row.flag ?? row.Flag;
    const deletedAt = row.deletedAt ?? row.deleted_at ?? row.DeletedAt;
    const deleted = row.isDeleted ?? row.is_deleted ?? row.IsDeleted ?? row.deleted;
    const isActive = flag == null || flag === 1 || flag === '1' || flag === true || flag === 'true';
    const isDeleted = Boolean(deletedAt) || deleted === true || deleted === 1 || deleted === '1' || deleted === 'true';

    if (!Number.isSafeInteger(id) || id <= 0 || !name || !isActive || isDeleted || seen.has(id)) continue;

    seen.add(id);
    active.push({ ...source, sourceId: id, sourceName: name });
  }

  return active.sort((a, b) => a.sourceName.localeCompare(b.sourceName));
}

function localDateValue(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatDate(value: string | Date): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleDateString('en-GB');
}

export default function Lead() {
  const navigate = useNavigate();
  useSession();
  usePermissionVersion();
  const [leads, setLeads] = useState<LeadRecord[]>([]);
  const [deletedLeads, setDeletedLeads] = useState<LeadRecord[]>([]);
  const [deletedLoading, setDeletedLoading] = useState(true);
  const [deletedHasLoaded, setDeletedHasLoaded] = useState(false);
  const [deletedLoadError, setDeletedLoadError] = useState('');
  const [sources, setSources] = useState<LeadSourceRecord[]>([]);
  const [activeLoading, setLoading] = useState(true);
  const [activeHasLoaded, setHasLoaded] = useState(false);
  const [activeLoadError, setLoadError] = useState('');
  const [loadingSources, setLoadingSources] = useState(true);
  const [sourceError, setSourceError] = useState('');
  const loadVersion = useRef(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [formError, setFormError] = useAutoDismissMessage();
  const [success, setSuccess] = useAutoDismissMessage();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [trainingType, setTrainingType] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [editingLeadId, setEditingLeadId] = useState(0);
  const [originalLeadDate, setOriginalLeadDate] = useState<string | Date | null>(null);
  const [tab, setTab] = useState<'active' | 'deleted'>('active');
  const loading = tab === 'deleted' ? deletedLoading : activeLoading;
  const hasLoaded = tab === 'deleted' ? deletedHasLoaded : activeHasLoaded;
  const loadError = tab === 'deleted' ? deletedLoadError : activeLoadError;
  const [showExport, setShowExport] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useAutoDismissMessage();
  const [form, setForm] = useState({
    candidateName: '', emailAddress: '', mobileNumber: '', trainingType: '',
    description: '', status: '', leadDate: localDateValue(), sourceId: 0, sourceName: '',
  });

  const canCreate = permissionService.hasPermission(PERMISSIONS.LEAD_CREATE);
  const canUpdate = permissionService.hasPermission(PERMISSIONS.LEAD_UPDATE);
  const canDelete = permissionService.hasPermission(PERMISSIONS.LEAD_DELETE);
  const canRestore = permissionService.hasPermission(PERMISSIONS.LEAD_RESTORE);
  const canFollowup = userSession.isSuperUser() || !userSession.isAdmin() ||
    permissionService.isAdminFunctionEnabled(PERMISSIONS.LEAD_FOLLOWUP);
  const canExport = permissionService.hasPermission(PERMISSIONS.LEAD_EXPORT);

  const loadData = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setLoadError('');
    setDeletedLoading(true);
    setDeletedLoadError('');
    setLoadingSources(true);
    setSourceError('');
    setError('');

    void leadApi.getSources().then((data) => {
      if (version === loadVersion.current) {
        const active = activeLeadSources(data);
        setSources(active);
        if (!active.length) setSourceError('No active lead sources found. Please retry or contact your administrator.');
      }
    }).catch((cause: unknown) => {
      if (version === loadVersion.current) {
        setSources([]);
        setSourceError(apiErrorMessage(cause, 'Unable to load lead sources. Please retry.'));
      }
    }).finally(() => {
      if (version === loadVersion.current) setLoadingSources(false);
    });

    // The dedicated endpoint determines deleted membership, even without deletedAt.
    const deletedRequest = leadApi.getDeleted().then(data => {
      const records = data.map(normalizeLead);
      if (records.some(item => !Number.isSafeInteger(item.leadId) || item.leadId <= 0)) {
        throw new Error('Invalid deleted lead record.');
      }
      if (version === loadVersion.current) {
        setDeletedLeads(records);
        setDeletedHasLoaded(true);
      }
    }).catch((cause: unknown) => {
      if (version === loadVersion.current) {
        setDeletedLeads([]);
        setDeletedHasLoaded(false);
        setDeletedLoadError(apiErrorMessage(cause, 'Unable to load deleted leads. Please retry.'));
      }
    }).finally(() => {
      if (version === loadVersion.current) setDeletedLoading(false);
    });

    try {
      const data = await leadApi.getAll();
      if (version === loadVersion.current) {
        setLeads(data.map(normalizeLead));
        setHasLoaded(true);
      }
    } catch (requestError) {
      if (version === loadVersion.current) {
        setLoadError(apiErrorMessage(requestError, 'Unable to load leads. Please retry.'));
      }
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
    await deletedRequest;
  }, []);

  useEffect(() => {
    void loadData();
    return () => { loadVersion.current += 1; };
  }, [loadData]);

  const tabLeads = useMemo(() => {
    if (tab === 'deleted') return deletedLeads;
    const deletedIds = new Set(deletedLeads.map(item => item.leadId));
    return leads.filter(item => !item.deletedAt && !deletedIds.has(item.leadId));
  }, [tab, leads, deletedLeads]);

  const visibleLeads = useMemo(() => {
    const term = search.trim().toLowerCase();
    const from = dateFrom ? new Date(`${dateFrom}T00:00:00`) : null;
    const to = dateTo ? new Date(`${dateTo}T23:59:59`) : null;
    return tabLeads.filter((lead) => {
      const matchesText = !term || [lead.candidateName, lead.emailAddress, lead.mobileNumber]
        .some((value) => value.toLowerCase().includes(term));
      if (!matchesText || (status && lead.status !== status) || (trainingType && lead.trainingType !== trainingType)) return false;
      if (!from && !to) return true;
      const date = new Date(lead.leadDate);
      return (!from || date >= from) && (!to || date <= to);
    });
  }, [tabLeads, search, status, trainingType, dateFrom, dateTo]);
  const { pageRows, pagination } = useTablePage(visibleLeads, JSON.stringify([tab, search, status, trainingType, dateFrom, dateTo]));

  function clearFilters() {
    setSearch(''); setStatus(''); setTrainingType(''); setDateFrom(''); setDateTo('');
  }

  function openCreate() {
    setEditingLeadId(0);
    setOriginalLeadDate(null);
    setFormError('');
    setForm({
      candidateName: '', emailAddress: '', mobileNumber: '', trainingType: '',
      description: '', status: '', leadDate: localDateValue(), sourceId: 0, sourceName: '',
    });
    setShowForm(true);
  }

  async function openEdit(lead: LeadRecord) {
    setFormError(''); setError(''); setSaving(true);
    try {
      const raw = await leadApi.getById(lead.leadId);
      const item = normalizeLead(raw as any);
      if (item.leadId !== lead.leadId) { setError('Saved lead could not be verified.'); return; }
      const savedDate = calendarInput(item.leadDate);
      if (!savedDate) { setError('Saved lead date could not be read.'); return; }
      setEditingLeadId(item.leadId);
      setOriginalLeadDate(item.leadDate);
      setForm({ candidateName: item.candidateName, emailAddress: item.emailAddress, mobileNumber: item.mobileNumber,
        trainingType: item.trainingType, description: item.description, status: String(raw.status ?? ''), leadDate: savedDate,
        sourceId: item.sourceId, sourceName: item.sourceName || '' });
      setShowForm(true);
    } catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to load lead for editing.')); }
    finally { setSaving(false); }
  }

  async function removeLead(lead: LeadRecord) {
    if (!window.confirm(`Delete lead for ${lead.candidateName}?`)) return;
    setSaving(true); setError('');
    try { await leadApi.remove(lead.leadId); showSuccess('Lead deleted successfully.'); await loadData(); }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to delete lead.')); }
    finally { setSaving(false); }
  }
  async function restoreLead(lead: LeadRecord) {
    setSaving(true); setError('');
    try { await leadApi.restore(lead.leadId); showSuccess('Lead restored successfully.'); await loadData(); }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to restore lead.')); }
    finally { setSaving(false); }
  }

  async function createLead(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loadingSources) return;
    if (sourceError) { setFormError(sourceError); return; }
    setFormError('');
    if (!form.trainingType || !form.status) { setFormError('Please select a training type and status.'); return; }
    const source = sources.find((item) => Number(item.sourceId) === Number(form.sourceId));
    if (!source) { setFormError('Select a valid lead source.'); return; }
    if (!/^\d{10}$/.test(form.mobileNumber)) { setFormError('Enter a valid 10-digit mobile number.'); return; }
    setSaving(true);
    try {
      const payload = {
        ...form, leadDate: editingLeadId && originalLeadDate && calendarInput(originalLeadDate) === form.leadDate
          ? originalLeadDate : `${form.leadDate}T00:00:00`,
        status: form.status,
        sourceName: source.sourceName,
      };
      if (editingLeadId) {
        await leadApi.update(editingLeadId, { leadId: editingLeadId, ...payload } as LeadRecord);
        setSuccess('Lead updated successfully.');
      } else {
        await leadApi.create(payload);
        setSuccess('Lead added successfully.');
        sendAutomaticEmail(
          payload.emailAddress,
          'Your enquiry with CIIT has been received',
          `Hello ${payload.candidateName},\n\nThank you for your interest in CIIT Training Institute. We have received your training lead and our team will contact you.\n\nCIIT Training Institute`,
        );
      }
      setShowForm(false);
      await loadData();
    } catch (requestError: any) {
      setFormError(apiErrorMessage(requestError, 'Unable to save the lead.'));
    } finally { setSaving(false); }
  }

  async function exportExcel() {
    const { writeExcelFile } = await import('@/core/exportExcel');
    const rows = visibleLeads.map((lead, index) => ({
      'Sr. No.': index + 1, ID: lead.leadId, 'Candidate Name': lead.candidateName,
      Email: lead.emailAddress, Mobile: lead.mobileNumber, 'Training Type': lead.trainingType,
      Status: lead.status, 'Lead Date': formatDate(lead.leadDate),
      'Lead Source': lead.sourceName || sources.find((source) => source.sourceId === lead.sourceId)?.sourceName || '',
      Description: lead.description,
    }));
    writeExcelFile(rows, 'Leads', `Leads_${localDateValue()}.xlsx`);
  }

  async function exportPdf() {
    const [{ jsPDF }, { autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
    const document = new jsPDF('l', 'mm', 'a4');
    document.setFontSize(16); document.text('Lead Report', 14, 15);
    document.setFontSize(9); document.text(`Total Leads: ${visibleLeads.length}`, 14, 22);
    autoTable(document, {
      startY: 28,
      head: [['#', 'ID', 'Candidate', 'Email', 'Mobile', 'Training', 'Status', 'Lead Date', 'Source']],
      body: visibleLeads.map((lead, index) => [
        index + 1, lead.leadId, lead.candidateName, lead.emailAddress, lead.mobileNumber,
        lead.trainingType, lead.status, formatDate(lead.leadDate), lead.sourceName || '',
      ]),
      styles: { fontSize: 8, cellPadding: 3 },
    });
    document.save(`Leads_${localDateValue()}.pdf`);
  }

  async function runExport(format: 'excel' | 'pdf') {
    setExporting(true);
    setExportError('');
    try {
      await (format === 'excel' ? exportExcel() : exportPdf());
      setShowExport(false);
    } catch {
      setExportError('Unable to export leads. Please try again.');
    } finally {
      setExporting(false);
    }
  }

  return <section className="lead-page">
    <header className="lead-page-header"><div><h1>Leads</h1><p>Manage and track your leads</p></div>
      <div className="lead-header-actions">
        {canExport && <div className="lead-export-wrap">
          <button className="lead-secondary-btn" type="button" disabled={loading || Boolean(loadError) || exporting} aria-expanded={showExport} onClick={() => setShowExport((value) => !value)}>{exporting ? 'Exporting…' : 'Export filtered ▾'}</button>
          {showExport && <div className="lead-export-menu">
            <button type="button" disabled={loading || Boolean(loadError) || loadingSources || exporting} onClick={() => void runExport('excel')}>Export Excel</button>
            <button type="button" disabled={loading || Boolean(loadError) || exporting} onClick={() => void runExport('pdf')}>Export PDF</button>
          </div>}
        </div>}
        {canCreate && <button className="lead-primary-btn" type="button" onClick={openCreate}>+ Add Lead</button>}
      </div>
    </header>
    {success && <div className="alert alert-success" role="status">{success}</div>}
    {loadError && <div className="lead-alert" role="alert">{loadError} <button type="button" onClick={() => void loadData()}>Retry</button></div>}
    {error && <AutoDismissAlert className="lead-alert" message={error}><button type="button" onClick={() => void loadData()}>Retry</button></AutoDismissAlert>}
    {sourceError && <div className="lead-alert" role="alert">{sourceError} <button type="button" disabled={loadingSources || saving} onClick={() => void loadData()}>Retry</button></div>}
    {exportError && <div className="lead-alert" role="alert">{exportError}</div>}
    <div className="lead-tabs"><button type="button" className={tab === 'active' ? 'active' : ''} onClick={() => setTab('active')}>Active Leads</button><button type="button" className={tab === 'deleted' ? 'active' : ''} onClick={() => setTab('deleted')}>Deleted Leads</button></div>
    <div className="lead-filters">
      <input aria-label="Search leads" placeholder="Search name, email or mobile" value={search} onChange={(event) => setSearch(event.target.value)} />
      <select aria-label="Filter lead status" value={status} onChange={(event) => setStatus(event.target.value)}><option value="">All Status</option>{STATUS_OPTIONS.map((item) => <option key={item}>{item}</option>)}</select>
      <select aria-label="Filter training type" value={trainingType} onChange={(event) => setTrainingType(event.target.value)}><option value="">All Training Types</option><option>Online</option><option>Offline</option></select>
      <button className="lead-secondary-btn" type="button" onClick={clearFilters}>Clear filters</button>
    </div>
    <div className="lead-date-filters"><label>From <input type="date" value={dateFrom} onChange={(event) => setDateFrom(event.target.value)} /></label><label>To <input type="date" min={dateFrom || undefined} value={dateTo} onChange={(event) => setDateTo(event.target.value)} /></label><span role="status">Matching leads: <strong>{hasLoaded ? visibleLeads.length : '—'}</strong>{loading ? ' · Updating…' : loadError && hasLoaded ? ' · Last loaded' : ''}</span></div>
    <div className="lead-table-card"><div className="lead-table-scroll"><table className="lead-table">
      <thead><tr><th>#</th><th>ID</th><th>Candidate Name</th><th>Email</th><th>Mobile</th><th>Training</th><th>Status</th><th>Lead Date</th><th>Action</th></tr></thead>
      <tbody>{loading && !hasLoaded ? <tr><td colSpan={9} className="lead-empty">Loading leads...</td></tr> :
        pageRows.map((lead, index) => <tr key={lead.leadId}><td>{pagination.firstRow + index}</td><td>{lead.leadId}</td><td className="lead-candidate">{lead.candidateName}</td><td>{lead.emailAddress}</td><td>{lead.mobileNumber}</td><td>{lead.trainingType}</td><td><span className={`lead-status ${lead.status.toLowerCase().replace(/\s+/g, '-')}`}>{lead.status}</span></td><td>{formatDate(lead.leadDate)}</td><td><RowActionsMenu label={`Actions for lead ${lead.leadId}`} disabled={saving || loading || Boolean(loadError)} actions={tab === 'deleted' ? (canRestore ? [{ label: 'Restore', onSelect: () => void restoreLead(lead) }] : []) : [
            ...(canFollowup ? [{ label: 'Follow-up', onSelect: () => navigate(`/main/lead/followup/${lead.leadId}`) }] : []),
            ...(canUpdate ? [{ label: 'Edit', onSelect: () => void openEdit(lead) }] : []),
            ...(canDelete ? [{ label: 'Delete', danger: true, onSelect: () => void removeLead(lead) }] : []),
          ]} /></td></tr>)}
        {!loading && visibleLeads.length === 0 && <tr><td colSpan={9} className="lead-empty">{loadError ? 'Could not load leads. Retry above.' : tabLeads.length > 0 ? 'No leads match your filters. Clear filters to try again.' : tab === 'deleted' ? 'No deleted leads were returned by the server.' : 'No leads in this view yet.'}</td></tr>}
      </tbody>
    </table></div>
      {hasLoaded && <TablePagination {...pagination} label="leads" />}
    </div>

    {showForm && createPortal(<div className="lead-modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !saving) setShowForm(false); }}>
      <section className="lead-modal" role="dialog" aria-modal="true" aria-labelledby="lead-modal-title">
        <header><div><h2 id="lead-modal-title">{editingLeadId ? 'Edit Lead' : 'Add Lead'}</h2><p>{editingLeadId ? 'Update lead details' : 'Create a new lead'}</p></div><button type="button" aria-label="Close" disabled={saving} onClick={() => setShowForm(false)}>×</button></header>
        <form onSubmit={createLead}><div className="lead-form-grid">
          <label>Candidate Name *<input required value={form.candidateName} onChange={(event) => setForm({ ...form, candidateName: event.target.value })} /></label>
          <label>Email Address *<input type="email" required value={form.emailAddress} onChange={(event) => setForm({ ...form, emailAddress: event.target.value })} /></label>
          <label>Mobile Number *<input required inputMode="numeric" maxLength={10} value={form.mobileNumber} onChange={(event) => setForm({ ...form, mobileNumber: event.target.value.replace(/\D/g, '').slice(0, 10) })} /></label>
          <label>Training Type *<select required value={form.trainingType} onChange={(event) => setForm({ ...form, trainingType: event.target.value })}><option value="">Select Training Type</option>{withSavedOption(['Online', 'Offline'], form.trainingType).map(option => <option key={option}>{option}</option>)}</select></label>
          <label>Lead Date
            <input
              type="date"
              value={form.leadDate}
              required={!editingLeadId}
              disabled={saving || Boolean(editingLeadId)}
              onChange={(event) => setForm((previous) => ({ ...previous, leadDate: event.target.value }))}
            />
          </label>
          <label>Status *<select required value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}><option value="">Select Status</option>{withSavedOption(STATUS_OPTIONS, form.status).map((item) => <option key={item}>{item}</option>)}</select></label>
          <label>Lead Source *<select required disabled={loadingSources || Boolean(sourceError)} value={form.sourceId} onChange={(event) => setForm({ ...form, sourceId: Number(event.target.value) })}><option value={0}>{loadingSources ? 'Loading lead sources…' : 'Select Lead Source'}</option>{editingLeadId > 0 && form.sourceId > 0 && !sources.some(item => Number(item.sourceId) === form.sourceId) && <option value={form.sourceId}>{form.sourceName || 'Saved source #' + form.sourceId} (unavailable)</option>}{sources.map((source) => <option value={source.sourceId} key={source.sourceId}>{source.sourceName}</option>)}</select></label>
          <label className="lead-full-field">Description<textarea rows={3} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>
        </div>
        {sourceError && <div className="lead-alert" role="alert">{sourceError} <button type="button" disabled={loadingSources || saving} onClick={() => void loadData()}>Retry sources</button></div>}
        {formError && <div className="lead-alert" role="alert">{formError}</div>}
        <footer><button className="lead-secondary-btn" type="button" disabled={saving} onClick={() => setShowForm(false)}>Cancel</button><button className="lead-primary-btn" type="submit" disabled={saving || loadingSources || Boolean(sourceError)}>{saving ? 'Saving...' : editingLeadId ? 'Update Lead' : 'Save Lead'}</button></footer></form>
      </section>
    </div>, document.body)}
  </section>;
}
