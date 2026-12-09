import { RosterGate } from '@/components/pages/TvAuthenticator/RosterGate';
import { TvSessionWatch } from '@/components/pages/TvAuthenticator/TvSessionWatch';

/**
 * Every /tv page: the roster is loaded from the session-checked API before the dashboard renders (RosterGate), and a paired TV
 * notices when it has been revoked (TvSessionWatch). Unpaired TVs never reach this layout.
 */
export default function TvLayout({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <>
      <RosterGate>{children}</RosterGate>
      <TvSessionWatch />
    </>
  );
}
