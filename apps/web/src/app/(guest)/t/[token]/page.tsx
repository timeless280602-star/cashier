import { TrackPage } from '@/components/guest/track';

export const metadata = { title: 'Status pesanan' };

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <TrackPage token={token} />;
}
