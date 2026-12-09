import type { EnquiryRecord } from '@/api/enquiryApi';
import { deletedRecordDate } from '@/core/validation/deletedRecord';

function fields(value: unknown): Map<string, unknown> {
  return new Map(value && typeof value === 'object' && !Array.isArray(value)
    ? Object.entries(value).map(([key, item]) => [key.toLowerCase().replace(/_/g, ''), item])
    : []);
}

function text(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function id(value: unknown): number {
  if (typeof value !== 'string' && typeof value !== 'number') return 0;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : 0;
}

function selections(value: unknown): string {
  return Array.isArray(value) ? value.map(text).filter(Boolean).join(', ') : text(value);
}

/** Use identical field aliases in list and edit form; never invent missing saved values. */
export function normalizeEnquiry(raw: unknown): EnquiryRecord & { sourceId: number } {
  const row = fields(raw);
  const get = (...keys: string[]) => keys.map(key => row.get(key)).find(value => value != null && value !== '');
  const branch = fields(get('branch'));
  const qualification = fields(get('qualification'));
  const source = fields(get('leadsource', 'source'));
  return {
    enquiryId: id(get('enquiryid', 'id')),
    leadId: id(get('leadid')) || null,
    enquiryDate: text(get('enquirydate')),
    candidateName: text(get('candidatename', 'name')),
    gender: text(get('gender')),
    localAddress: text(get('localaddress', 'address')),
    emailAddress: text(get('emailaddress', 'email')),
    mobileNumber: text(get('mobilenumber', 'mobile')),
    birthDate: text(get('birthdate', 'dateofbirth')),
    qualificationId: id(get('qualificationid') ?? qualification.get('qualificationid') ?? qualification.get('id')),
    qualification: text(get('qualificationname', 'qualification')) || text(qualification.get('qualificationname') ?? qualification.get('name')),
    leadSources: selections(get('leadsources')) || text(get('sourcename', 'leadsourcename')) || text(source.get('sourcename') ?? source.get('name')),
    enquiryFors: selections(get('enquiryfors', 'enquiryfor')),
    interestedTopics: selections(get('interestedtopics')),
    status: text(get('status')),
    branchId: id(get('branchid') ?? branch.get('branchid') ?? branch.get('id')),
    branchName: text(get('branchname', 'branch')) || text(branch.get('branchname') ?? branch.get('name')),
    sourceId: id(get('sourceid', 'leadsourceid') ?? source.get('sourceid') ?? source.get('id')),
    deletedAt: deletedRecordDate(raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}),
  };
}
