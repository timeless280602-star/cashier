'use client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { usePathname } from 'next/navigation';
import { Toaster } from 'sonner';
import { ApiError } from '@/lib/api';

export function Providers({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [qc] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 0, // back-office data changes from other devices; refetch when a page mounts
            retry: (n, e) => !(e instanceof ApiError && e.status < 500) && n < 2,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={qc}>
      {children}
      {/* on the POS/KDS and guest phones the bottom holds the pay, send and cart buttons: toasts go on top */}
      <Toaster theme="dark" position={path?.startsWith('/pos') || path?.startsWith('/o/') || path?.startsWith('/t/') ? 'top-center' : 'bottom-right'} richColors closeButton />
    </QueryClientProvider>
  );
}
