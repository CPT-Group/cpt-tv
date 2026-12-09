import { TvSessionWatch } from '@/components/pages/TvAuthenticator/TvSessionWatch';

/** Every /tv page: a paired TV notices when it has been revoked (see TvSessionWatch). Unpaired TVs never reach this layout. */
export default function TvLayout({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <>
      {children}
      <TvSessionWatch />
    </>
  );
}
