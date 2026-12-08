import { showSuccess } from '@/core/notifications/actionSuccess';
import { calendarInput, withSavedOption } from '@/core/validation/editValues';
import { dateOfBirthError, localToday, MIN_BIRTH_DATE } from '@/core/validation/dateOfBirth';
import { apiErrorMessage, rawApiErrorMessage } from '@/core/http/errors';
import { useAutoDismissMessage } from '@/core/notifications/useAutoDismissMessage';
import { AutoDismissAlert } from '@/components/AutoDismissAlert';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { enquiryApi, type EnquiryRecord } from '@/api/enquiryApi';
import { directoryApi } from '@/api/directoryApi';
import { leadApi, type LeadRecord } from '@/api/leadApi';
import { sendAutomaticEmail } from '@/core/notifications/automaticEmail';
import { getEnquiryLeadSources, useEnquiryOptions } from './useEnquiryOptions';
import './Enquiry.css';

type FormState = Omit<EnquiryRecord, 'enquiryId'>;
const initialForm: FormState = {
  enquiryDate: '',
  candidateName: '',
  gender: '',
  localAddress: '',
  emailAddress: '',
  mobileNumber: '',
  birthDate: '',
  qualificationId: 0,
  qualification: '',
  leadSources: '',
  enquiryFors: '',
  interestedTopics: '',
  status: 'New',
  branchId: 0,
  branchName: '',
};

function isValidIndianMobile(number: string): boolean {
  return /^[6-9]\d{9}$/.test(number) && !/^(\d)\1{9}$/.test(number);
}

function readLeadId(value: unknown): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}

function matchingEnquiryLeads(leads: LeadRecord[], email: string, mobile: string) {
  const emailKey = email.trim().toLowerCase();
  const mobileKey = isValidIndianMobile(mobile) ? mobile : '';
  const matches = new Map<number, { id: number; name: string }>();

  for (const lead of leads) {
    const row = lead as unknown as Record<string, unknown>;
    const id = readLeadId(row.leadId ?? row.LeadId ?? row.lead_id ?? row.lead_Id ?? row.id);
    const deleted = row.isDeleted ?? row.is_deleted ?? row.deleted;
    if (!id || row.deletedAt || row.deleted_at || row.DeletedAt ||
        deleted === true || deleted === 1 || deleted === '1' || deleted === 'true') continue;

    const leadEmail = String(row.emailAddress ?? row.email_address ?? row.email ?? '').trim().toLowerCase();
    const leadMobile = String(row.mobileNumber ?? row.mobile_number ?? row.mobile ?? '').trim();
    const emailMatches = Boolean(emailKey && leadEmail && emailKey === leadEmail);
    const mobileMatches = Boolean(mobileKey && leadMobile && mobileKey === leadMobile);
    // Do not offer a lead if another supplied contact field contradicts it.
    if (emailKey && leadEmail && !emailMatches) continue;
    if (mobileKey && leadMobile && !mobileMatches) continue;
    if (!emailMatches && !mobileMatches) continue;

    matches.set(id, { id, name: String(row.candidateName ?? row.candidate_name ?? row.name ?? '').trim() });
  }
  return [...matches.values()];
}

export default function EnquiryForm() {
  const { id = '' } = useParams();
  return <EnquiryFormPage key={id} enquiryId={Number(id)} />;
}

function EnquiryFormPage({ enquiryId }: { enquiryId: number }) {
  const navigate = useNavigate();
  const editMode = enquiryId > 0;
  const [form, setForm] = useState<FormState>(() => ({ ...initialForm, enquiryDate: localToday() }));
  const branchOptions = useEnquiryOptions(directoryApi.getBranches);
  const qualificationOptions = useEnquiryOptions(enquiryApi.getQualifications);
  const sourceOptions = useEnquiryOptions(getEnquiryLeadSources);
  const [savedLeadId, setSavedLeadId] = useState<number | undefined>(undefined);
  const leadOptions = useEnquiryOptions(leadApi.getAll, !savedLeadId);
  const matchingLeads = matchingEnquiryLeads(leadOptions.rows, form.emailAddress, form.mobileNumber);
  const { rows: branches } = branchOptions;
  const { rows: qualifications } = qualificationOptions;
  const { rows: leadSources } = sourceOptions;
  const [recordLoading, setRecordLoading] = useState(editMode);
  const [savedSourceId, setSavedSourceId] = useState(0);
  const [recordError, setRecordError] = useState('');
  const [recordRevision, setRecordRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useAutoDismissMessage();
  const [mobileTouched, setMobileTouched] = useState(false);
  const optionsLoading = branchOptions.loading || qualificationOptions.loading || (Boolean(form.leadSources) && sourceOptions.loading);
  const mobileError = form.mobileNumber && !isValidIndianMobile(form.mobileNumber)
    ? 'Enter a valid 10-digit Indian mobile number starting with 6, 7, 8 or 9. Repeated digits are not allowed.'
    : '';
  const enquiryForOptions = [...new Set(['Job Placement', 'College Project', 'Upgrade Skill', 'Other', 'Real Time Project', 'AI', 'Certification', ...form.enquiryFors.split(',').map(value => value.trim()).filter(Boolean)])];
  const sourceNameKey = (name: string) => name.trim().toLowerCase();
  const selectedSourceNames = form.leadSources.split(',').map((name) => name.trim()).filter(Boolean);
  const leadSourceOptions = [...new Map(
    leadSources.map((source) => [sourceNameKey(source.sourceName), source.sourceName]),
  ).values()];
  // Keep previously saved selections visible and removable, even if the
  // corresponding source was renamed or deleted since the enquiry was saved.
  const unavailableSourceNames = selectedSourceNames.filter((name) =>
    !leadSourceOptions.some((option) => sourceNameKey(option) === sourceNameKey(name)),
  );
  const topicOptions = ['@$','1','2','Advanced Java','AI','AI ML','Ak','ALML','angular','asdf','C#','Data Analytics','DataScience','devops','Dot Net + AI with Azure','Dot Net with AI','Dotnet','DS','Excel','Excel & power bi','FrontEnd Developer','Full stack developer','Full Stack Java + DevOps + AI','full stack Python', ...form.interestedTopics.split(',').map(value => value.trim()).filter(Boolean)].filter((value, index, all) => all.indexOf(value) === index);
  function toggleSelection(key: 'enquiryFors' | 'leadSources' | 'interestedTopics', option: string) {
    setForm((previous) => {
      const selected = previous[key].split(',').map((value) => value.trim()).filter(Boolean);
      const matches = (value: string) => key === 'leadSources'
        ? sourceNameKey(value) === sourceNameKey(option)
        : value === option;
      const next = selected.some(matches)
        ? selected.filter((value) => !matches(value))
        : [...selected, option];
      return { ...previous, [key]: next.join(', ') };
    });
  }
  function isSelected(key: 'enquiryFors' | 'leadSources' | 'interestedTopics', option: string) {
    return form[key].split(',').map((value) => value.trim()).some((value) =>
      key === 'leadSources' ? sourceNameKey(value) === sourceNameKey(option) : value === option,
    );
  }

  useEffect(() => {
    if (!editMode) return;
    let active = true;
    void enquiryApi.getById(enquiryId).then((record) => {
      if (!active) return;
      if (record) {
        const item = record as EnquiryRecord & Record<string, unknown>;
        const recordId = Number(item.enquiryId ?? item.enquiry_id ?? item.enquiry_Id ?? item.id ?? 0);
        if ((recordId && recordId !== enquiryId) || !(item.candidateName ?? item.candidate_name)) {
          setRecordError('Saved enquiry could not be verified.');
          return;
        }
        const linkedLeadId = readLeadId(item.leadId ?? item.LeadId ?? item.lead_id ?? item.lead_Id);
        setSavedLeadId(linkedLeadId);
        setSavedSourceId(Number(item.sourceId ?? item.source_id ?? item.source_Id ?? 0));
        setForm({
          ...initialForm,
          ...item,
          leadId: linkedLeadId,
          enquiryDate: calendarInput(item.enquiryDate ?? item.enquiry_date),
          candidateName: String(item.candidateName ?? item.candidate_name ?? ''),
          gender: String(item.gender ?? ''),
          localAddress: String(item.localAddress ?? item.local_address ?? ''),
          emailAddress: String(item.emailAddress ?? item.email_address ?? item.email ?? ''),
          mobileNumber: String(item.mobileNumber ?? item.mobile_number ?? item.mobile ?? ''),
          birthDate: calendarInput(item.birthDate ?? item.birth_date),
          branchId: Number(item.branchId ?? item.branch_Id ?? item.branch_id ?? 0),
          branchName: String(item.branchName ?? item.branch_name ?? ''),
          qualificationId: Number(item.qualificationId ?? item.qualification_Id ?? item.qualification_id ?? 0),
          qualification: String(item.qualification ?? item.qualification_Name ?? item.qualificationName ?? ''),
          leadSources: String(item.leadSources ?? item.lead_sources ?? ''),
          enquiryFors: String(item.enquiryFors ?? item.enquiry_fors ?? ''),
          interestedTopics: String(item.interestedTopics ?? item.interested_topics ?? ''),
          status: String(item.status ?? ''),
        });
      } else setRecordError('Unable to load enquiry details.');
    }, (cause) => { if (active) setRecordError(apiErrorMessage(cause, 'Unable to load enquiry details.')); })
      .finally(() => { if (active) setRecordLoading(false); });
    return () => { active = false; };
  }, [editMode, enquiryId, recordRevision]);

  function change<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((previous) => ({ ...previous, [key]: value }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (optionsLoading) return;
    setError('');
    const branch = branches.find((item) => item.id === Number(form.branchId));
    const qualification = qualifications.find((item) =>
      Number(item.qualificationId ?? item.qualification_Id ?? item.qualification_id ?? item.QualificationId ?? item.id) === Number(form.qualificationId));
    const qualificationName = String(qualification?.qualificationName ?? qualification?.qualification_Name ?? qualification?.qualification_name ?? qualification?.qualification ?? qualification?.QualificationName ?? qualification?.name ?? form.qualification).trim();
    if (!branch || !qualification || !qualificationName) {
      setError('Please select a branch and qualification.');
      return;
    }
    if (!isValidIndianMobile(form.mobileNumber)) {
      setMobileTouched(true);
      setError('Enter a valid 10-digit Indian mobile number.');
      return;
    }
    if (form.birthDate) {
      const birthError = dateOfBirthError(form.birthDate);
      if (birthError) { setError(birthError); return; }
    }
    if (selectedSourceNames.length && sourceOptions.error) {
      setError('Lead sources could not be loaded. Retry loading the source list before saving.');
      return;
    }
    const matchingSources = selectedSourceNames.map((name) => {
      const matches = leadSources.filter((source) =>
        sourceNameKey(source.sourceName) === sourceNameKey(name),
      );
      return matches.length === 1 ? matches[0] : undefined;
    });
    if (matchingSources.some((source) => !source)) {
      setError('A selected lead source is unavailable or ambiguous. Remove it and select an available source.');
      return;
    }
    const linkedLeadId = savedLeadId ?? form.leadId;
    if (!savedLeadId && linkedLeadId && (leadOptions.error || leadOptions.loading ||
        !matchingLeads.some((lead) => lead.id === linkedLeadId))) {
      setError('The selected lead no longer matches the candidate. Select the correct lead again.');
      return;
    }
    const payload: any = {
      ...form,
      leadId: linkedLeadId,
      branchId: branch.id,
      branchName: branch.name,
      qualificationId: Number(form.qualificationId),
      qualification: qualificationName,
      status: editMode ? form.status : form.status || 'New',
      enquiryFors: form.enquiryFors.trim(),
      sourceId: (editMode ? matchingSources.find(source => source?.sourceId === savedSourceId)?.sourceId : undefined)
        ?? matchingSources[0]?.sourceId ?? 0,
      leadSources: matchingSources.map((source) => source?.sourceName ?? '').join(', '),
      interestedTopics: form.interestedTopics.trim(),
    };
    // The API uses a single canonical LeadId field; avoid duplicate aliases from saved records.
    delete payload.LeadId;
    delete payload.lead_id;
    delete payload.lead_Id;
    setSaving(true);
    try {
      if (editMode) {
        await enquiryApi.update(enquiryId, { enquiryId, ...payload } as EnquiryRecord);
      } else {
        await enquiryApi.create(payload);
        sendAutomaticEmail(
          form.emailAddress,
          'CIIT enquiry confirmation',
          `Hello ${form.candidateName},\n\nYour enquiry has been recorded successfully. Our team will contact you about your training interests.\n\nCIIT Training Institute`,
        );
      }
      showSuccess(editMode ? 'Enquiry updated successfully.' : 'Enquiry created successfully.');
      navigate('/main/enquiry');
    } catch (requestError: any) {
      const message = apiErrorMessage(requestError, editMode ? 'Unable to update enquiry.' : 'Unable to create enquiry.');
      setError(!linkedLeadId && /invalid\s+lead\s*id|lead\s*id.*(?:required|invalid)/i.test(rawApiErrorMessage(requestError))
        ? 'This enquiry cannot currently be saved without a linked lead. If the candidate has an existing lead, select it below. Otherwise, contact your administrator.'
        : message);
    } finally {
      setSaving(false);
    }
  }

  return <section className="enquiry-page">
    <header className="enquiry-header"><div><h1>{editMode ? 'Edit Enquiry' : 'Add Enquiry'}</h1><p>Capture candidate enquiry details</p></div>
      <button className="enquiry-secondary-btn" type="button" onClick={() => navigate('/main/enquiry')}>Back to Enquiries</button>
    </header>
    {recordLoading && <p role="status">Loading enquiry...</p>}
    {recordError && <AutoDismissAlert className="enquiry-alert" message={recordError}><button type="button" onClick={() => {
      setRecordError('');
      setRecordLoading(true);
      setRecordRevision((revision) => revision + 1);
    }}>Retry</button></AutoDismissAlert>}
    {branchOptions.error && <AutoDismissAlert className="enquiry-alert" message={branchOptions.errorMessage || 'Unable to load branches.'}><button type="button" onClick={branchOptions.retry}>Retry</button></AutoDismissAlert>}
    {qualificationOptions.error && <AutoDismissAlert className="enquiry-alert" message={qualificationOptions.errorMessage || 'Unable to load qualifications.'}><button type="button" onClick={qualificationOptions.retry}>Retry</button></AutoDismissAlert>}
    {sourceOptions.error && <AutoDismissAlert className="enquiry-alert" message={sourceOptions.errorMessage || 'Unable to load lead sources.'}><button type="button" onClick={sourceOptions.retry}>Retry</button></AutoDismissAlert>}
    {error && <div className="enquiry-alert" role="alert">{error}</div>}
    {!recordLoading && !recordError && <div className="enquiry-table-card" style={{ padding: 24 }}>
      <form onSubmit={submit} className="enquiry-form">
        <div className="enquiry-original-layout">
          <div className="enquiry-original-fields">
            <label>Enquiry Date:<input type="date" required value={form.enquiryDate} onChange={(e) => change('enquiryDate', e.target.value)} /></label>
            <label>Branch Name:<select required disabled={branchOptions.loading || branchOptions.error} value={form.branchId} onChange={(e) => change('branchId', Number(e.target.value))}>
              <option value={0}>{branchOptions.loading ? 'Loading branches…' : 'Select Branch'}</option>
              {form.branchId > 0 && !branches.some(item => item.id === form.branchId) && <option value={form.branchId}>{form.branchName || 'Saved Branch #' + form.branchId} (unavailable)</option>}
              {branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
            <label>Candidate Name:<input required minLength={2} placeholder="Enter candidate name" value={form.candidateName} onChange={(e) => change('candidateName', e.target.value)} /></label>
            <fieldset className="enquiry-gender"><legend>Gender:</legend>{withSavedOption(['Male','Female','Other'], form.gender).map((gender) => <label key={gender}><input type="radio" name="gender" required checked={form.gender === gender} onChange={() => change('gender', gender)} />{gender}</label>)}</fieldset>
            <label>Local Address:<textarea rows={2} value={form.localAddress} onChange={(e) => change('localAddress', e.target.value)} /></label>
            <label>Email Address:<input type="email" required value={form.emailAddress} onChange={(e) => change('emailAddress', e.target.value)} /></label>
            <label>
              Mobile Number:
              <input
                required
                inputMode="numeric"
                pattern="[6-9][0-9]{9}"
                maxLength={10}
                value={form.mobileNumber}
                onChange={(event) => change('mobileNumber', event.target.value.replace(/\D/g, '').slice(0, 10))}
                onBlur={() => setMobileTouched(true)}
                aria-invalid={mobileTouched && !!mobileError}
                aria-describedby={mobileTouched && mobileError ? 'enquiry-mobile-error' : undefined}
              />
              {mobileTouched && mobileError && (
                <small id="enquiry-mobile-error" className="enquiry-field-error" role="alert">{mobileError}</small>
              )}
            </label>
            {savedLeadId ? <label>Linked Lead ID:<input value={savedLeadId} readOnly /></label> : (
              <label>Linked Lead (if available):
                <select value={form.leadId ?? ''} disabled={saving || leadOptions.loading || leadOptions.error}
                  onChange={(event) => change('leadId', readLeadId(event.target.value))}>
                  <option value="">No linked lead (direct enquiry)</option>
                  {form.leadId && !matchingLeads.some(lead => lead.id === form.leadId) && (
                    <option value={form.leadId}>Previously selected lead (no longer matches)</option>
                  )}
                  {matchingLeads.map(lead => <option key={lead.id} value={lead.id}>#{lead.id} — {lead.name || 'Matching lead'}</option>)}
                </select>
                {leadOptions.loading ? <small>Loading existing leads…</small>
                  : leadOptions.error ? <small>Unable to load existing leads. <button type="button" onClick={leadOptions.retry}>Retry</button></small>
                  : <small>Enter the candidate's email or mobile number to find matching leads.</small>}
              </label>
            )}
            <label>Birth Date:
              <input type="date" min={MIN_BIRTH_DATE} max={localToday()} value={form.birthDate}
                onChange={(e) => change('birthDate', e.target.value)}
                aria-invalid={Boolean(form.birthDate && dateOfBirthError(form.birthDate))}
                aria-describedby={form.birthDate && dateOfBirthError(form.birthDate) ? 'enquiry-birth-date-error' : undefined} />
              {form.birthDate && dateOfBirthError(form.birthDate) && (
                <small id="enquiry-birth-date-error" className="enquiry-field-error" role="alert">{dateOfBirthError(form.birthDate)}</small>
              )}
            </label>
            <label>Qualification:<select required disabled={qualificationOptions.loading || qualificationOptions.error} value={form.qualificationId} onChange={(e) => {
              const selected = qualifications.find((item) => Number(item.qualificationId ?? item.qualification_Id ?? item.qualification_id ?? item.QualificationId ?? item.id) === Number(e.target.value));
              change('qualificationId', Number(e.target.value));
              change('qualification', String(selected?.qualificationName ?? selected?.qualification_Name ?? selected?.qualification_name ?? selected?.qualification ?? selected?.QualificationName ?? selected?.name ?? ''));
            }}>
              <option value={0}>{qualificationOptions.loading ? 'Loading qualifications…' : 'Select Qualification'}</option>
              {form.qualificationId > 0 && !qualifications.some(item => Number(item.qualificationId ?? item.qualification_Id ?? item.qualification_id ?? item.QualificationId ?? item.id) === form.qualificationId) && <option value={form.qualificationId}>{form.qualification || 'Saved Qualification #' + form.qualificationId} (unavailable)</option>}
              {qualifications.map((item) => {
              const qid = Number(item.qualificationId ?? item.qualification_Id ?? item.qualification_id ?? item.QualificationId ?? item.id ?? 0);
              const name = String(item.qualificationName ?? item.qualification_Name ?? item.qualification_name ?? item.qualification ?? item.QualificationName ?? item.name ?? 'Qualification');
              return <option key={qid} value={qid}>{name}</option>;
            })}</select></label>
            <label>Status:<select required value={form.status} onChange={(e) => change('status', e.target.value)}><option value="">Select Status</option>{withSavedOption(['New', 'In Progress', 'Converted', 'Closed'], form.status).map(option => <option key={option}>{option}</option>)}</select></label>
          </div>
          <div className="enquiry-original-groups">
            <section className="enquiry-choice-panel"><h2>Enquiry For</h2><div className="enquiry-choice-grid">{enquiryForOptions.map((option) => <label key={option}><input type="checkbox" checked={isSelected('enquiryFors', option)} onChange={() => toggleSelection('enquiryFors', option)} />{option}</label>)}</div></section>
            <section className="enquiry-choice-panel">
              <h2>How did you come to know about us?</h2>
              {sourceOptions.loading ? <p role="status">Loading lead sources…</p>
                : sourceOptions.error ? <p>Lead sources are unavailable. Retry loading the source list.</p>
                : !leadSourceOptions.length ? <p>No active lead sources are available.</p> : null}
              <div className="enquiry-choice-grid">
                {leadSourceOptions.map((option) => (
                  <label key={sourceNameKey(option)}>
                    <input type="checkbox" checked={isSelected('leadSources', option)}
                      disabled={saving || sourceOptions.loading || sourceOptions.error}
                      onChange={() => toggleSelection('leadSources', option)} />
                    {option}
                  </label>
                ))}
                {!sourceOptions.loading && !sourceOptions.error && unavailableSourceNames.map((option) => (
                  <label key={'unavailable-' + option}>
                    <input type="checkbox" checked disabled={saving}
                      onChange={() => toggleSelection('leadSources', option)} />
                    {option} (Unavailable — uncheck to remove)
                  </label>
                ))}
              </div>
            </section>
            <section className="enquiry-choice-panel"><h2>Tick your Interesting Training</h2><div className="enquiry-choice-grid enquiry-topic-grid">{topicOptions.map((option) => <label key={option}><input type="checkbox" checked={isSelected('interestedTopics', option)} onChange={() => toggleSelection('interestedTopics', option)} />{option}</label>)}</div></section>
          </div>
        </div>
        <footer style={{ display: 'flex', justifyContent: 'flex-end', gap: 12, marginTop: 20 }}>
          <button className="enquiry-secondary-btn" type="button" disabled={saving} onClick={() => navigate('/main/enquiry')}>Cancel</button>
          <button className="enquiry-primary-btn" type="submit" disabled={saving || optionsLoading}>{saving ? 'Saving...' : editMode ? 'Update Enquiry' : 'Create Enquiry'}</button>
        </footer>
      </form>
    </div>}
  </section>;
}
