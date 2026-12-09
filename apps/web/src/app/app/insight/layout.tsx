'use client';
import type { ReactNode } from 'react';
import { InsightShell } from '@/components/insight/insight-shell';

export default function InsightLayout({ children }: { children: ReactNode }) {
  return <InsightShell>{children}</InsightShell>;
}
