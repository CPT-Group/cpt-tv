import { headers } from 'next/headers';

import { TvPairingScreen } from '@/components/pages/TvAuthenticator/TvPairingScreen';
import { sanitizeScreen } from '@/lib/tvAccess';

export const dynamic = 'force-dynamic';

interface TvPairPageProps {
  searchParams: Promise<{ screen?: string | string[] }>;
}

/** The cpt-tv authenticator pairing screen. The middleware rewrites an unpaired /tv/<screen> here, keeping the TV's URL. */
export default async function TvPairPage({ searchParams }: TvPairPageProps): Promise<React.JSX.Element> {
  const { screen } = await searchParams;
  const requestHeaders = await headers();
  // Shown on the TV as the address to open on a phone. Host-name characters only, so a forged header cannot inject text.
  const rawHost = requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host') ?? '';
  const host = /^[A-Za-z0-9.:-]{1,253}$/.test(rawHost) ? rawHost : 'this site';
  return <TvPairingScreen screen={sanitizeScreen(typeof screen === 'string' ? screen : null)} host={host} />;
}
