'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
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
