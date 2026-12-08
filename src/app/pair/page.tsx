import { Suspense } from 'react';

import { TvApprovePage } from '@/components/pages/TvAuthenticator/TvApprovePage';

export const dynamic = 'force-dynamic';

/** cpt-tv authenticator: where an admin approves the code a TV is showing. */
export default function PairPage(): React.JSX.Element {
  return (
    <Suspense>
      <TvApprovePage />
    </Suspense>
  );
}
