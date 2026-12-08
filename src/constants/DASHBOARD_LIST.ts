export interface DashboardItem {
  title: string;
  description: string;
  route: string;
  icon: string;
  /** Optional card variant for special styling (e.g. 'unicorn'). */
  variant?: 'unicorn';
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
    title: "Jackie's Office",
    description: 'Office screen',
    route: '/tv/jackie',
    icon: 'pi pi-briefcase',
    enabled: true,
  },
  {
    title: "Julie's Office",
    description: 'Office screen',
    route: '/tv/julie',
    icon: 'pi pi-star',
    variant: 'unicorn',
    enabled: true,
  },
  {
    title: 'Cursor analytics',
    description: 'Local CSV summary — month, repo, developer (no Cursor API calls)',
    route: '/cursor-analytics',
    icon: 'pi pi-chart-line',
    enabled: true,
  },
];
