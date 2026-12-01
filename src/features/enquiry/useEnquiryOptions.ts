import { apiErrorMessage } from '@/core/http/errors';
import { useEffect, useState } from 'react';
import { leadApi } from '@/api/leadApi';

export async function getEnquiryLeadSources() {
  const sources = await leadApi.getSources();
  return sources
    .map((source) => {
      const row = source as unknown as Record<string, unknown>;
      return {
        ...source,
        sourceId: Number(row.sourceId ?? row.source_Id ?? row.source_id ?? row.SourceId ?? row.leadSourceId ?? row.id ?? 0),
        sourceName: String(row.sourceName ?? row.source_Name ?? row.source_name ?? row.SourceName ?? row.leadSourceName ?? row.name ?? '').trim(),
        deletedAt: (row.deletedAt ?? row.deleted_at ?? row.DeletedAt ?? null) as string | null,
      };
    })
    .filter((source) => Number.isSafeInteger(source.sourceId) && source.sourceId > 0 &&
      source.sourceName.length > 0 && !source.deletedAt)
    .filter((source, index, all) => all.findIndex((item) => item.sourceId === source.sourceId) === index);
}

export function useEnquiryOptions<Row>(load: () => Promise<Row[]>, enabled = true) {
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    void load().then(
      (nextRows) => { if (active) setRows(nextRows); },
      (cause) => { if (active) { setError(true); setErrorMessage(apiErrorMessage(cause, '')); } },
    ).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [enabled, load, revision]);

  function retry() {
    setError(false);
    setErrorMessage('');
    setLoading(true);
    setRevision((current) => current + 1);
  }

  return { rows, loading, error, errorMessage, retry };
}
