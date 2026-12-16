import { calendarInput, withSavedOption } from '@/core/validation/editValues';
import { dateOfBirthError, localToday, MIN_BIRTH_DATE } from '@/core/validation/dateOfBirth';
import { apiErrorMessage, rawApiErrorMessage } from '@/core/http/errors';
import { useAutoDismissMessage } from '@/core/notifications/useAutoDismissMessage';
import { AutoDismissAlert } from '@/components/AutoDismissAlert';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { enquiryApi, type EnquiryRecord } from '@/api/enquiryApi';
import { directoryApi } from '@/api/directoryApi';
import { leadApi, type LeadRecord } from '@/api/leadApi';
import { sendAutomaticEmail } from '@/core/notifications/automaticEmail';
import { getEnquiryLeadSources, useEnquiryOptions } from './useEnquiryOptions';
import { normalizeEnquiry } from './enquiryRecord';
import { deletedRecordDate } from '@/core/validation/deletedRecord';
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
  status: '',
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
    if (!id || deletedRecordDate(row)) continue;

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
  const pendingSourceId = useRef(0);
  const [originalEmail, setOriginalEmail] = useState('');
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
    if (key === 'leadSources') pendingSourceId.current = 0;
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
        const item = normalizeEnquiry(record);
        if ((item.enquiryId && item.enquiryId !== enquiryId) || !item.candidateName) {
          setRecordError('Saved enquiry could not be verified.');
          return;
        }
        const linkedLeadId = readLeadId(item.leadId);
        setSavedLeadId(linkedLeadId);
        setSavedSourceId(item.sourceId);
        pendingSourceId.current = item.leadSources ? 0 : item.sourceId;
        setOriginalEmail(item.emailAddress);
        setForm({
          enquiryDate: calendarInput(item.enquiryDate),
          candidateName: item.candidateName,
          gender: item.gender,
          localAddress: item.localAddress,
          emailAddress: item.emailAddress,
          mobileNumber: item.mobileNumber,
          birthDate: calendarInput(item.birthDate),
          branchId: item.branchId,
          branchName: item.branchName,
          qualificationId: item.qualificationId,
          qualification: item.qualification,
          leadSources: item.leadSources,
          enquiryFors: item.enquiryFors,
          interestedTopics: item.interestedTopics,
          status: item.status,
          leadId: linkedLeadId,
        });
      } else setRecordError('Unable to load enquiry details.');
    }, (cause) => { if (active) setRecordError(apiErrorMessage(cause, 'Unable to load enquiry details.')); })
      .finally(() => { if (active) setRecordLoading(false); });
    return () => { active = false; };
  }, [editMode, enquiryId, recordRevision]);

  useEffect(() => {
    if (!editMode || recordLoading || !pendingSourceId.current) return;
    const source = leadSources.find(item => item.sourceId === pendingSourceId.current);
    if (!source) return;
    pendingSourceId.current = 0;
    setForm(previous => previous.leadSources ? previous : { ...previous, leadSources: source.sourceName });
  }, [editMode, recordLoading, leadSources]);

  useEffect(() => {
    if (!editMode || recordLoading) return;
    setForm(previous => {
      const name = previous.branchName?.trim().toLowerCase();
      if (previous.branchId || !name) return previous;
      const matches = branches.filter(item => item.name.trim().toLowerCase() === name);
      return matches.length === 1 ? { ...previous, branchId: matches[0].id } : previous;
    });
  }, [editMode, recordLoading, branches]);

  useEffect(() => {
    if (!editMode || recordLoading) return;
    setForm(previous => {
      if (previous.qualificationId || !previous.qualification.trim()) return previous;
      const matches = qualifications.filter(item =>
        String(item.qualificationName ?? item.qualification_Name ?? item.qualification_name ?? item.qualification ?? item.QualificationName ?? item.name ?? '').trim().toLowerCase()
        === previous.qualification.trim().toLowerCase());
      const id = Number(matches[0]?.qualificationId ?? matches[0]?.qualification_Id ?? matches[0]?.qualification_id ?? matches[0]?.QualificationId ?? matches[0]?.id);
      return matches.length === 1 && Number.isSafeInteger(id) && id > 0
        ? { ...previous, qualificationId: id } : previous;
    });
  }, [editMode, recordLoading, qualifications]);

  function change<K extends keyof FormState>(key: K, value: FormState[K]) {
    setForm((previous) => ({ ...previous, [key]: value }));
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (optionsLoading) return;
    setError('');
    if (!form.status.trim()) { setError('Please select a status.'); return; }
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
    if (pendingSourceId.current) {
      setError('The saved lead source could not be loaded. Retry loading sources or select the correct source before saving.');
      return;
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
      leadId: linkedLeadId ?? null,
      branchId: branch.id,
      branchName: branch.name,
      qualificationId: Number(form.qualificationId),
      qualification: qualificationName,
      status: form.status,
      enquiryFors: form.enquiryFors.trim(),
      sourceId: (editMode ? matchingSources.find(source => source?.sourceId === savedSourceId)?.sourceId : undefined)
        ?? matchingSources[0]?.sourceId ?? 0,
      leadSources: matchingSources.map((source) => source?.sourceName ?? '').join(', '),
      interestedTopics: form.interestedTopics.trim(),
    };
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
      navigate('/main/enquiry', {
        state: { enquirySuccess: editMode ? 'Enquiry updated successfully.' : 'Enquiry added successfully.' },
      });
    } catch (requestError: any) {
      const rawMessage = rawApiErrorMessage(requestError);
      if (editMode && form.emailAddress.trim().toLowerCase() === originalEmail.trim().toLowerCase() &&
          /email.*(?:already|duplicate|exists|in use)|(?:duplicate|already).*email/i.test(rawMessage)) {
        setError('The server rejected this enquiry’s existing email address. Please contact your administrator; you should not need to change your email to update other details.');
        return;
      }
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
            <label>Branch Name:<select required disabled={branchOptions.loading || branchOptions.error} value={form.branchId} onChange={(e) => {
              const id = Number(e.target.value);
              change('branchId', id);
              change('branchName', branches.find(item => item.id === id)?.name ?? '');
            }}>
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
