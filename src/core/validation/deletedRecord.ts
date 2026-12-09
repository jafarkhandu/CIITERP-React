/** Read explicit soft-delete metadata without treating string "false" or "0" as true. */
export function deletedRecordDate(row: Record<string, unknown>): string | null {
  const fields = new Map(Object.entries(row).map(([key, value]) =>
    [key.toLowerCase().replace(/_/g, ''), value]));
  for (const key of ['deletedat', 'deletedon', 'deleteddate']) {
    const value = fields.get(key);
    if (typeof value === 'string' && value.trim() &&
        !/^(?:false|0|null|0001-01-01(?:T.*)?)$/i.test(value.trim())) return value;
  }
  for (const key of ['isdeleted', 'deleted']) {
    const value = fields.get(key);
    if (value === true || value === 1 || (typeof value === 'string' && /^(?:true|1)$/i.test(value.trim()))) {
      return 'deleted';
    }
  }
  return null;
}
