export interface DashboardSplitOption {
  /** Shown as is, or as the placeholder when `officeCard` has no label in the roster. */
  label: string;
  /** Take the label from the server-only roster (`officeCards.<key>.label`): this repo is public. */
  officeCard?: 'finance';
  route: string;
  icon: string;
}

export interface DashboardItem {
  title: string;
  description: string;
  route: string;
  icon: string;
  /**
   * Optional card variant for special styling/behavior:
   * - 'unicorn': sparkle gradient tile.
   * - 'splitGroup': renders as a PrimeReact SplitButton — clicking the face navigates to `route` (the default),
   *   the dropdown arrow opens `splitOptions`.
   */
  variant?: 'unicorn' | 'splitGroup';
  /** Required when variant is 'splitGroup': the destinations shown in the dropdown. */
  splitOptions?: DashboardSplitOption[];
  enabled: boolean;
}

export const DASHBOARD_LIST: DashboardItem[] = [
  {
    title: 'NOVA Daily',
    description: 'NOVA team TV — KPIs, work hours, throughput & activity',
    route: '/tv/dev-corner-one',
    icon: 'pi pi-code',
    enabled: true,
  },
  {
    title: 'GitHub activity',
    description: 'Deploy lanes & CI status',
    route: '/tv/dev-corner-two',
    icon: 'pi pi-github',
    enabled: true,
  },
  {
    title: 'Conference Room',
    description: 'Main conference room dashboard',
    route: '/tv/conference-room',
    icon: 'pi pi-users',
    enabled: true,
  },
  {
    title: "Trevor's Screen",
    description: 'Dev team totals – mobile-friendly',
    route: '/tv/trevor',
    icon: 'pi pi-chart-bar',
    /** Hidden from home grid; `/tv/trevor` remains bookmarkable. */
    enabled: false,
  },
  {
    title: 'Executive Offices',
    description: 'Office screens',
    // Default face-click destination.
    route: '/tv/julie',
    icon: 'pi pi-building',
    variant: 'splitGroup',
    splitOptions: [
      { label: "Julie's Office", route: '/tv/julie', icon: 'pi pi-star' },
      { label: "Jackie's Office", route: '/tv/jackie', icon: 'pi pi-briefcase' },
      { label: 'Finance Office', officeCard: 'finance', route: '/tv/finance', icon: 'pi pi-dollar' },
    ],
    enabled: true,
  },
];
