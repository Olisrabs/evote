import { useState, useEffect } from 'react';
import { apiFetch } from '../utils/api';

/**
 * Ensures an election object has its `candidates` array populated.
 * When `selectedElection` is restored from localStorage without `candidates`
 * (to avoid exceeding browser storage quota with base64 photos), this fetches
 * the full election from `/api/elections/:id`.
 */
export function useHydratedElection(election, onSelectElection, onNavigate) {
  const [fetchedElection, setFetchedElection] = useState(null);
  const [loadingElection, setLoadingElection] = useState(false);

  const activeElection = Array.isArray(election?.candidates)
    ? election
    : (fetchedElection?.id === election?.id ? fetchedElection : election);

  useEffect(() => {
    if (!election?.id || Array.isArray(election.candidates)) return;
    let cancelled = false;
    setLoadingElection(true);

    apiFetch(`/api/elections/${election.id}`)
      .then(async (r) => {
        if (r.status === 401 && onNavigate) {
          onNavigate('logout');
          return null;
        }
        if (!r.ok) throw new Error('Failed to load election');
        return r.json();
      })
      .then((data) => {
        if (cancelled || !data?.election) return;
        setFetchedElection(data.election);
        onSelectElection?.(data.election);
      })
      .catch((err) => {
        console.error('Failed to hydrate election:', err);
      })
      .finally(() => {
        if (!cancelled) setLoadingElection(false);
      });

    return () => {
      cancelled = true;
    };
  }, [election?.id, election?.candidates, onNavigate, onSelectElection]);

  return { activeElection, loadingElection };
}
