'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Card } from '@/components/ui/misc';

function MfaForm() {
  const router = useRouter();
  const next = useSearchParams().get('next') ?? '/app';
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      await api.post('/auth/mfa/verify', { code });
      qc.clear();
      router.push(next.startsWith('/') && !next.startsWith('//') ? next : '/app');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Tidak bisa terhubung ke server');
      if (err instanceof ApiError && err.status === 401) router.push('/login');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card className="p-6">
      <h1 className="mb-1 text-2xl font-bold">Verifikasi dua langkah</h1>
      <p className="mb-6 text-sm text-muted">Masukkan 6 digit kode dari aplikasi autentikator Anda.</p>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Kode" htmlFor="code" error={error}>
          <Input
            id="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
            className="text-center text-2xl tracking-[0.5em]"
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
        </Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={loading} disabled={code.length !== 6}>
          Verifikasi
        </Button>
      </form>
    </Card>
  );
}

export default function MfaPage() {
  return (
    <Suspense>
      <MfaForm />
    </Suspense>
  );
}
