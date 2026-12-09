'use client';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, type Me } from './api';

export const useMe = () => useQuery({ queryKey: ['me'], queryFn: () => api.get<Me>('/auth/me'), retry: false });

export function can(me: Me | undefined, perm: string) {
  return !!me?.tenant?.permissions.includes(perm);
}

/** Field-level errors from a 400 VALIDATION response, plus a toast for everything else. */
export function useFormErrors() {
  const [fields, setFields] = useState<Record<string, string>>({});
  const handle = (e: unknown) => {
    if (e instanceof ApiError && e.details?.fields) {
      setFields(e.details.fields);
      return;
    }
    setFields({});
    toast.error(e instanceof Error ? e.message : 'Terjadi kesalahan');
  };
  return { fields, setFields, handle, clear: () => setFields({}) };
}

/**
 * Below the xl breakpoint the inspector of a list + inspector workspace sits under the list, so a click on a
 * row would change something out of sight: bring the panel into view when the selection changes.
 */
export function useRevealOnNarrow<T extends HTMLElement>(selection: unknown) {
  const ref = useRef<T>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (selection && ref.current && window.innerWidth < 1280) ref.current.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [selection]);
  return ref;
}
