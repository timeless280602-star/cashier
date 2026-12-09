import { GuestMenuPage } from '@/components/guest/menu';

export const metadata = { title: 'Pesan' };

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <GuestMenuPage token={token} />;
}
