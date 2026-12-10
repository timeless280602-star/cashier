'use client';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { useFormErrors, useMe } from '@/lib/hooks';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Card, Skeleton } from '@/components/ui/misc';

interface Preview {
  email: string;
  tenantName: string;
  roleName: string;
  expiresAt: string;
  accountExists: boolean;
}

export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  const me = useMe();
  const pv = useQuery({ queryKey: ['invite', token], queryFn: () => api.get<Preview>(`/invitations/token/${token}`), retry: false });
  const { fields, handle, clear } = useFormErrors();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);

  async function accept(e?: React.FormEvent) {
    e?.preventDefault();
    setLoading(true);
    clear();
    try {
      await api.post(`/invitations/token/${token}/accept`, pv.data?.accountExists ? {} : { name, password });
      qc.clear();
      router.push('/app');
    } catch (err) {
      handle(err);
    } finally {
      setLoading(false);
    }
  }

  const signedInAs = me.data?.user?.email;
  return (
    <main className="grid min-h-screen place-items-center px-4 py-10">
      <Card className="w-full max-w-md p-6">
        {pv.isLoading ? (
          <div className="space-y-3">
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-4 w-full" />
          </div>
        ) : pv.error ? (
          <div role="alert">
            <h1 className="mb-2 text-xl font-bold">Undangan tidak bisa dipakai</h1>
            <p className="text-sm text-muted">{pv.error instanceof ApiError ? pv.error.message : 'Terjadi kesalahan'}</p>
          </div>
        ) : pv.data ? (
          <>
            <h1 className="mb-1 text-2xl font-bold">Bergabung ke {pv.data.tenantName}</h1>
            <p className="mb-6 text-sm text-muted">
              Undangan untuk <b className="text-text">{pv.data.email}</b> sebagai <b className="text-text">{pv.data.roleName}</b>.
            </p>
            {pv.data.accountExists ? (
              signedInAs === pv.data.email ? (
                <Button variant="primary" size="lg" className="w-full" loading={loading} onClick={() => accept()}>
                  Terima undangan
                </Button>
              ) : (
                <div className="space-y-3 text-sm">
                  <p className="text-muted">Email ini sudah punya akun. Masuk dulu sebagai {pv.data.email}, lalu buka tautan ini lagi.</p>
                  <Link href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`} className="inline-flex h-11 w-full items-center justify-center rounded-md bg-primary font-semibold text-primary-ink hover:bg-primary-hover">
                    Masuk
                  </Link>
                </div>
              )
            ) : (
              <form onSubmit={accept} className="space-y-4" noValidate>
                <Field label="Nama Anda" htmlFor="name" error={fields.name}>
                  <Input id="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
                </Field>
                <Field label="Buat password" htmlFor="password" error={fields.password} hint="Minimal 10 karakter, berisi huruf dan angka.">
                  <Input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
                </Field>
                <Button type="submit" variant="primary" size="lg" className="w-full" loading={loading}>
                  Buat akun dan bergabung
                </Button>
              </form>
            )}
          </>
        ) : null}
      </Card>
    </main>
  );
}
