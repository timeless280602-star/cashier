'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Card } from '@/components/ui/misc';

function LoginForm() {
  const router = useRouter();
  const next = useSearchParams().get('next');
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const r = await api.post<{ mfaRequired: boolean }>('/auth/login', { email, password });
      qc.clear();
      const target = next && next.startsWith('/') && !next.startsWith('//') ? next : '/app';
      router.push(r.mfaRequired ? `/mfa?next=${encodeURIComponent(target)}` : target);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Tidak bisa terhubung ke server');
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card className="p-6">
      <h1 className="mb-1 text-2xl font-bold">Masuk</h1>
      <p className="mb-6 text-sm text-muted">Gunakan email dan password akun Anda.</p>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Email" htmlFor="email">
          <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Password" htmlFor="password">
          <Input id="password" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        {error && (
          <p role="alert" className="rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm text-primary-text">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={loading}>
          Masuk
        </Button>
      </form>
      <p className="mt-6 text-sm text-muted">
        Belum punya akun?{' '}
        <Link href="/register" className="font-semibold text-text underline">
          Daftarkan bisnis
        </Link>
      </p>
    </Card>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginForm />
    </Suspense>
  );
}
