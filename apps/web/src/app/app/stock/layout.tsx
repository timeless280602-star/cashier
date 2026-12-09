import type { ReactNode } from 'react';
import { StockShell } from '@/components/stock/shell';

export default function StockLayout({ children }: { children: ReactNode }) {
  return <StockShell>{children}</StockShell>;
}
