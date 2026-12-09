'use client';

import { HomePage } from '@/components';
import { RosterGate } from '@/components/pages/TvAuthenticator/RosterGate';

export default function Home() {
  // The office menu labels are in the server-only roster. The middleware already shows unpaired callers the pairing screen.
  return (
    <RosterGate>
      <HomePage />
    </RosterGate>
  );
}
