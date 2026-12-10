'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useFormErrors } from '@/lib/hooks';
import { Button } from '@/components/ui/button';
import { Field, Input } from '@/components/ui/input';
import { Card } from '@/components/ui/misc';

export default function RegisterPage() {
  const router = useRouter();
  const qc = useQueryClient();
  const { fields, handle, clear } = useFormErrors();
  const [loading, setLoading] = useState(false);
  const [f, setF] = useState({ name: '', email: '', password: '', businessName: '', outletName: '' });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    clear();
    try {
      await api.post('/auth/register', { ...f, outletName: f.outletName || undefined });
      qc.clear();
      router.push('/app');
    } catch (err) {
      handle(err);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card className="p-6">
      <h1 className="mb-1 text-2xl font-bold">Daftarkan bisnis</h1>
      <p className="mb-6 text-sm text-muted">Anda akan menjadi owner. Outlet dan staf bisa ditambah setelahnya.</p>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Field label="Nama Anda" htmlFor="name" error={fields.name}>
          <Input id="name" autoComplete="name" value={f.name} onChange={set('name')} />
        </Field>
        <Field label="Email" htmlFor="email" error={fields.email}>
          <Input id="email" type="email" autoComplete="email" value={f.email} onChange={set('email')} />
        </Field>
        <Field label="Password" htmlFor="password" error={fields.password} hint="Minimal 10 karakter, berisi huruf dan angka.">
          <Input id="password" type="password" autoComplete="new-password" value={f.password} onChange={set('password')} />
        </Field>
        <Field label="Nama bisnis" htmlFor="businessName" error={fields.businessName}>
          <Input id="businessName" placeholder="Kopi Senja" value={f.businessName} onChange={set('businessName')} />
        </Field>
        <Field label="Nama outlet pertama (opsional)" htmlFor="outletName" error={fields.outletName}>
          <Input id="outletName" placeholder="Kemang" value={f.outletName} onChange={set('outletName')} />
        </Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={loading}>
          Buat akun bisnis
        </Button>
      </form>
      <p className="mt-6 text-sm text-muted">
        Sudah punya akun?{' '}
        <Link href="/login" className="font-semibold text-text underline">
          Masuk
        </Link>
      </p>
    </Card>
  );
}
