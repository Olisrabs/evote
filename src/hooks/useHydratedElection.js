import { useState, useEffect, useRef, useCallback } from 'react';
import { apiFetch, parseApiResponse } from '../utils/api';

/**
 * Ensures an election object has its `candidates` array populated.
 * Uses refs for callbacks so parent re-renders never cause reload loops.
 */
export function useHydratedElection(election, onSelectElection, onNavigate) {
  const [fetchedElection, setFetchedElection] = useState(null);
  const [loadingElection, setLoadingElection] = useState(false);
  const [hydrationError, setHydrationError] = useState('');
  const [retryCount, setRetryCount] = useState(0);

  const onSelectRef = useRef(onSelectElection);
  const onNavigateRef = useRef(onNavigate);
  onSelectRef.current = onSelectElection;
  onNavigateRef.current = onNavigate;

  const hasCandidates = Array.isArray(election?.candidates);
  const activeElection = hasCandidates
    ? election
    : (fetchedElection?.id === election?.id ? fetchedElection : election);

  const retryHydration = useCallback(() => {
    setHydrationError('');
    setRetryCount((c) => c + 1);
  }, []);

  useEffect(() => {
    if (!election?.id || hasCandidates) {
      setLoadingElection(false);
      setHydrationError('');
      return;
    }

    let cancelled = false;
    setLoadingElection(true);
    setHydrationError('');

    apiFetch(`/api/elections/${election.id}`, { timeoutMs: 45000 })
      .then(async (r) => {
        if (r.status === 401 && onNavigateRef.current) {
          onNavigateRef.current('logout');
          return null;
        }
        const { data, errorMessage } = await parseApiResponse(r);
        if (!r.ok) {
          throw new Error(errorMessage || 'Failed to load election details');
        }
        return data;
      })
      .then((data) => {
        if (cancelled || !data?.election) return;
        setFetchedElection(data.election);
        onSelectRef.current?.(data.election);
      })
      .catch((err) => {
        if (cancelled) return;
        console.error('Failed to hydrate election:', err);
        setHydrationError(
          err?.name === 'AbortError'
            ? 'Loading took too long. Please tap Retry.'
            : (err?.message || 'Unable to load candidates. Please tap Retry.')
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingElection(false);
      });

    return () => {
      cancelled = true;
    };
  }, [election?.id, hasCandidates, retryCount]);

  return { activeElection, loadingElection, hydrationError, retryHydration };
}
