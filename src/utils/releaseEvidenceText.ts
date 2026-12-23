/**
 * NOVA-6801 AC4: how a deploy lane shows its release evidence (artifact, ATLAS version, smoke result), as chip text and
 * as words for the tooltip and screen readers. Pure, so the board and its tests read the same strings.
 */
import type { LaneReleaseEvidence, LaneSmokeResult } from '@/types/github/GitHubDeployStatus';

const SMOKE_TEXT: Readonly<Record<LaneSmokeResult, string | null>> = {
  passed: 'smoke ✓',
  failed: 'smoke ✗',
  running: 'smoke …',
  none: null,
};

const SMOKE_DESCRIPTION: Readonly<Record<LaneSmokeResult, string | null>> = {
  passed: 'the deploy run\'s smoke and health checks passed',
  failed: 'a smoke or health check in the deploy run failed',
  running: 'the deploy run\'s smoke and health checks are still running',
  none: null,
};

/** The lane chip: `[<deployed> deployed · ]<artifact>[ built][ · v<version>][ · smoke ✓]`. */
export function releaseEvidenceText(evidence: LaneReleaseEvidence): string {
  const parts = [
    `${evidence.deployedShaShort ? `${evidence.deployedShaShort} deployed · ` : ''}${evidence.artifactShaShort}${
      evidence.state === 'built' ? ' built' : ''
    }`,
  ];
  if (evidence.atlasVersion) parts.push(`v${evidence.atlasVersion}`);
  const smoke = evidence.smoke ? SMOKE_TEXT[evidence.smoke] : null;
  if (smoke) parts.push(smoke);
  return parts.join(' · ');
}

/** The same chip in words, for the tooltip and for screen readers. */
export function releaseEvidenceDescription(evidence: LaneReleaseEvidence): string {
  const parts: string[] = [];
  if (evidence.state === 'built') {
    parts.push(`Artifact ${evidence.artifactShaShort} is built for this environment, not yet recorded as deployed`);
    parts.push(
      evidence.deployedShaShort
        ? `the environment runs ${evidence.deployedShaShort}`
        : 'no deployed artifact found in the recent records'
    );
  } else {
    parts.push(`This environment runs artifact ${evidence.artifactShaShort}`);
  }
  if (evidence.atlasVersion) parts.push(`ATLAS release v${evidence.atlasVersion}`);
  const smoke = evidence.smoke ? SMOKE_DESCRIPTION[evidence.smoke] : null;
  if (smoke) parts.push(smoke);
  return `${parts.join('; ')} (cpt-artifacts manifest).`;
}

/**
 * The second lane chip, for the build's declared flags and the team-wide Jira lane count:
 * `[<n> flags declared in build][ · <n> in <status> team-wide]`, or null when the lane has neither.
 */
export function releaseReadinessText(evidence: LaneReleaseEvidence): string | null {
  const parts: string[] = [];
  if (evidence.declaredFlagCount !== undefined) parts.push(`${evidence.declaredFlagCount} flags declared in build`);
  if (evidence.teamLane) parts.push(`${evidence.teamLane.count} in ${evidence.teamLane.status} team-wide`);
  return parts.length > 0 ? parts.join(' · ') : null;
}

/** The second chip in words, for the tooltip and for screen readers. Null when the lane has neither field. */
export function releaseReadinessDescription(evidence: LaneReleaseEvidence): string | null {
  const parts: string[] = [];
  if (evidence.declaredFlagCount !== undefined) {
    parts.push(
      `The running build declares ${evidence.declaredFlagCount} feature flags; declared in build, not a count of flags enabled here`
    );
  }
  if (evidence.teamLane) {
    parts.push(
      `team-wide, ${evidence.teamLane.count} NOVA tickets are in ${evidence.teamLane.status} (all repos, the same on every card)`
    );
  }
  return parts.length > 0 ? `${parts.join('; ')}.` : null;
}
