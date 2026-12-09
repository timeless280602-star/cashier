'use client';
import { useEffect, useState } from 'react';
import type { Me } from '@/lib/api';
import { Select } from '@/components/ui/input';

/** The outlet a back-office page works on; remembered across pages in this browser. */
export function useOutletChoice(me: Me | undefined) {
  const outlets = me?.tenant?.outlets ?? [];
  const [id, setId] = useState<string>('');
  useEffect(() => {
    if (!outlets.length) return;
    const saved = typeof window !== 'undefined' ? localStorage.getItem('tos-outlet') : null;
    setId((cur) => (cur && outlets.some((o) => o.id === cur) ? cur : saved && outlets.some((o) => o.id === saved) ? saved : outlets[0]!.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outlets.map((o) => o.id).join()]);
  const choose = (v: string) => {
    setId(v);
    localStorage.setItem('tos-outlet', v);
  };
  return { outletId: id, setOutletId: choose, outlets };
}

export function OutletSelect({ value, onChange, outlets }: { value: string; onChange: (v: string) => void; outlets: { id: string; name: string }[] }) {
  if (outlets.length < 2) return outlets[0] ? <span className="text-sm font-semibold">{outlets[0].name}</span> : null;
  return (
    <Select aria-label="Outlet" className="h-10 w-auto min-w-44" value={value} onChange={(e) => onChange(e.target.value)}>
      {outlets.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
    </Select>
  );
}
