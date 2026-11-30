import { useCallback, useEffect, useState } from 'react';
import type { GithubPoolSummary } from '../../../src/types/githubPool';
import { apiGet, type ApiResponse } from '../utils/fetchInterceptor';

export function useGithubPool(catalog: string) {
  const [pool, setPool] = useState<GithubPoolSummary>();
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    if (!catalog) return undefined;
    const result = await apiGet<ApiResponse<GithubPoolSummary>>(
      `/github-pools/${encodeURIComponent(catalog)}`,
    );
    if (!result.success || !result.data)
      throw new Error(result.error || result.message || 'GitHub pool unavailable');
    return result.data;
  }, [catalog]);
  useEffect(() => {
    let active = true;
    setPool(undefined);
    setError('');
    void reload()
      .then((data) => {
        if (active) setPool(data);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : 'GitHub pool unavailable');
      });
    return () => {
      active = false;
    };
  }, [reload]);
  return { pool, error, reload };
}
