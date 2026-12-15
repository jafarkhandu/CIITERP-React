import { showSuccess } from '@/core/notifications/actionSuccess';
import { apiErrorMessage } from '@/core/http/errors';
import { useAutoDismissMessage } from '@/core/notifications/useAutoDismissMessage';
import { AutoDismissAlert } from '@/components/AutoDismissAlert';
import RowActionsMenu from '@/components/RowActionsMenu';
import { TablePagination, useTablePage } from '@/components/TablePagination';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { enquiryApi, type EnquiryRecord } from '@/api/enquiryApi';
import { directoryApi, type BranchOption } from '@/api/directoryApi';
import { normalizeEnquiry } from './enquiryRecord';
import './Enquiry.css';

function formatDate(value?: string): string {
  if (!value) return '-';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleDateString('en-GB');
}

export default function Enquiry() {
  const navigate = useNavigate();
  const location = useLocation();
  const [success, setSuccess] = useAutoDismissMessage();

  useEffect(() => {
    const message = location.state?.enquirySuccess;
    if (typeof message !== 'string' || !message) return;
    setSuccess(message);
    navigate(location.pathname + location.search, { replace: true, state: null });
  }, [location.pathname, location.search, location.state, navigate, setSuccess]);
  const [enquiries, setEnquiries] = useState<EnquiryRecord[]>([]);
  const [deletedEnquiries, setDeletedEnquiries] = useState<EnquiryRecord[]>([]);
  const [deletedLoading, setDeletedLoading] = useState(true);
  const [deletedLoadError, setDeletedLoadError] = useState('');
  const [branches, setBranches] = useState<BranchOption[]>([]);
  const [activeLoading, setLoading] = useState(true);
  const [activeLoadError, setActiveLoadError] = useState('');
  const loadVersion = useRef(0);
  const [actionError, setError] = useState('');
  const [search, setSearch] = useState('');
  const [branch, setBranch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [tab, setTab] = useState<'active' | 'deleted'>('active');
  const loading = tab === 'deleted' ? deletedLoading : activeLoading;
  const loadError = tab === 'deleted' ? deletedLoadError : activeLoadError;
  const error = actionError || loadError;
  const [savingId, setSavingId] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useAutoDismissMessage();

  const load = useCallback(async () => {
    const version = ++loadVersion.current;
    setLoading(true);
    setActiveLoadError('');
    setDeletedLoading(true);
    setDeletedLoadError('');
    setError('');

    void directoryApi.getBranches().then((data) => {
      if (version === loadVersion.current) setBranches(data);
    }).catch(() => {
      if (version === loadVersion.current) setBranches([]);
    });

    // The dedicated endpoint determines deleted membership, even without deletedAt.
    const deletedRequest = enquiryApi.getDeleted().then(data => {
      const records = data.map(normalizeEnquiry);
      if (records.some(item => !Number.isSafeInteger(item.enquiryId) || item.enquiryId <= 0)) {
        throw new Error('Invalid deleted enquiry record.');
      }
      if (version === loadVersion.current) setDeletedEnquiries(records);
    }).catch((cause: unknown) => {
      if (version === loadVersion.current) {
        setDeletedEnquiries([]);
        setDeletedLoadError(apiErrorMessage(cause, 'Unable to load deleted enquiries. Please retry.'));
      }
    }).finally(() => {
      if (version === loadVersion.current) setDeletedLoading(false);
    });

    try {
      const data = await enquiryApi.getAll();
      if (version === loadVersion.current) setEnquiries(data.map(normalizeEnquiry));
    } catch (requestError) {
      if (version === loadVersion.current) {
        setEnquiries([]);
        setActiveLoadError(apiErrorMessage(requestError, 'Unable to load enquiries. Please retry.'));
      }
    } finally {
      if (version === loadVersion.current) setLoading(false);
    }
    await deletedRequest;
  }, []);

  useEffect(() => {
    void load();
    return () => { loadVersion.current += 1; };
  }, [load]);

  const tabEnquiries = useMemo(() => {
    if (tab === 'deleted') return deletedEnquiries;
    const deletedIds = new Set(deletedEnquiries.map(item => item.enquiryId));
    return enquiries.filter(item => !item.deletedAt && !deletedIds.has(item.enquiryId));
  }, [tab, enquiries, deletedEnquiries]);

  const visibleEnquiries = useMemo(() => {
    const term = search.trim().toLowerCase();
    const from = fromDate ? new Date(`${fromDate}T00:00:00`) : null;
    const to = toDate ? new Date(`${toDate}T23:59:59`) : null;
    return tabEnquiries.map((item) => ({
      ...item,
      branchName: item.branchName?.trim() || branches.find(branch => branch.id === item.branchId)?.name || '',
    })).filter((item) => {
      if (branch && item.branchName !== branch) return false;
      if (term && !JSON.stringify(item).toLowerCase().includes(term)) return false;
      if (!from && !to) return true;
      const date = new Date(item.enquiryDate);
      return (!from || date >= from) && (!to || date <= to);
    });
  }, [tabEnquiries, branches, search, branch, fromDate, toDate]);
  const { pageRows, pagination } = useTablePage(visibleEnquiries, JSON.stringify([tab, search, branch, fromDate, toDate]));

  async function removeEnquiry(item: EnquiryRecord) {
    if (!window.confirm(`Delete enquiry for ${item.candidateName}?`)) return;
    setSavingId(item.enquiryId); setError('');
    try { await enquiryApi.remove(item.enquiryId); showSuccess('Enquiry deleted successfully.'); await load(); }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to delete enquiry.')); }
    finally { setSavingId(0); }
  }

  async function restoreEnquiry(item: EnquiryRecord) {
    setSavingId(item.enquiryId); setError('');
    try { await enquiryApi.restore(item.enquiryId); showSuccess('Enquiry restored successfully.'); await load(); }
    catch (requestError: any) { setError(apiErrorMessage(requestError, 'Unable to restore enquiry.')); }
    finally { setSavingId(0); }
  }

  async function exportExcel() {
    setExporting(true);
    setExportError('');
    try {
      const { writeExcelFile } = await import('@/core/exportExcel');
      const rows = visibleEnquiries.map((item) => ({
        'Enquiry ID': item.enquiryId, 'Enquiry Date': formatDate(item.enquiryDate),
        'Candidate Name': item.candidateName, Gender: item.gender, Email: item.emailAddress,
        Mobile: item.mobileNumber, Branch: item.branchName, Qualification: item.qualification,
        'Lead Sources': item.leadSources, 'Enquiry For': item.enquiryFors,
        'Interested Topics': item.interestedTopics, Status: item.status,
      }));
      writeExcelFile(rows, 'Enquiries', 'Enquiries.xlsx');
    } catch {
      setExportError('Unable to export enquiries. Please try again.');
    } finally {
      setExporting(false);
    }
  }

  return <section className="enquiry-page">
    <header className="enquiry-header"><div><h1>Enquiries</h1><p>Manage candidate enquiries and follow-ups</p></div>
      <div><button className="enquiry-secondary-btn" type="button" disabled={loading || Boolean(loadError) || exporting} onClick={() => void exportExcel()}>{exporting ? 'Exporting…' : 'Export filtered Excel'}</button>
        <button className="enquiry-primary-btn" type="button" onClick={() => navigate('/main/enquiry/add')}>+ Add Enquiry</button></div>
    </header>
    {success && <div className="alert alert-success" role="status">{success}</div>}
    {error && <AutoDismissAlert className="enquiry-alert" message={error}><button type="button" onClick={() => void load()}>Retry</button></AutoDismissAlert>}
    {exportError && <div className="enquiry-alert" role="alert">{exportError}</div>}
    <div className="enquiry-tabs"><button type="button" className={tab === 'active' ? 'active' : ''} onClick={() => setTab('active')}>Active Enquiries</button><button type="button" className={tab === 'deleted' ? 'active' : ''} onClick={() => setTab('deleted')}>Deleted Enquiries</button></div>
    <div className="enquiry-filters">
      <input aria-label="Search enquiries" placeholder="Search candidate, email, mobile..." value={search} onChange={(event) => setSearch(event.target.value)} />
      <select aria-label="Filter branch" value={branch} onChange={(event) => setBranch(event.target.value)}><option value="">All Branches</option>{[...new Set(branches.map(item => item.name))].map((name) => <option key={name}>{name}</option>)}</select>
      <label>From <input type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} /></label>
      <label>To <input type="date" min={fromDate || undefined} value={toDate} onChange={(event) => setToDate(event.target.value)} /></label>
      <button className="enquiry-secondary-btn" type="button" onClick={() => { setSearch(''); setBranch(''); setFromDate(''); setToDate(''); }}>Clear filters</button>
    </div>
    <p className="enquiry-count" role="status">{loading ? 'Loading enquiries…' : error ? 'Enquiry results may be unavailable' : `${visibleEnquiries.length} matching enquiries`}</p>
    <div className="enquiry-table-card"><div className="enquiry-table-scroll"><table className="enquiry-table">
      <thead><tr><th>ID</th><th>Date</th><th>Candidate</th><th>Email</th><th>Mobile</th><th>Branch</th><th>Qualification</th><th>Enquiry For</th><th>Status</th><th>Action</th></tr></thead>
      <tbody>{loading ? <tr><td colSpan={10} className="enquiry-empty">Loading enquiries...</td></tr> :
        pageRows.map((item) => <tr key={item.enquiryId}>
          <td>{item.enquiryId}</td><td>{formatDate(item.enquiryDate)}</td><td className="enquiry-candidate">{item.candidateName}</td>
          <td>{item.emailAddress}</td><td>{item.mobileNumber}</td><td>{item.branchName || '-'}</td><td>{item.qualification || '-'}</td>
          <td>{item.enquiryFors || '-'}</td><td><span className="enquiry-status">{item.status || 'New'}</span></td>
          <td><RowActionsMenu label={`Actions for enquiry ${item.enquiryId}`} disabled={savingId === item.enquiryId || Boolean(loadError)} actions={tab === 'deleted' ? [
              { label: 'Restore', onSelect: () => void restoreEnquiry(item) },
            ] : [
              { label: 'Follow-up', onSelect: () => navigate(`/main/enquiry/followup/${item.enquiryId}`) },
              { label: 'Edit', onSelect: () => navigate(`/main/enquiry/edit/${item.enquiryId}`) },
              { label: 'Delete', danger: true, onSelect: () => void removeEnquiry(item) },
            ]} /></td>
        </tr>)}
        {!loading && visibleEnquiries.length === 0 && <tr><td colSpan={10} className="enquiry-empty">{error ? 'Could not load enquiries.' : tab === 'deleted' ? 'No deleted enquiries match this view.' : 'No enquiries found.'}</td></tr>}
      </tbody>
    </table></div>
      {!loading && <TablePagination {...pagination} label="enquiries" />}
    </div>
  </section>;
}
