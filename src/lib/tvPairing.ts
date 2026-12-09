import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';

import { createTvSessionToken, sanitizeScreen } from '@/lib/tvAccess';
import { getTvAuthStore } from '@/lib/tvAuthStore';

/**
 * cpt-tv authenticator pairing (a device-code flow, the kind a streaming TV app uses).
 *
 *  1. The TV calls {@link startPairing}. It gets a long random `deviceCode`, which it keeps in memory and never shows, and a short
 *     `userCode` such as `K7P-4QX`, which it shows on screen.
 *  2. An admin, signed in on a phone at /pair, enters the user code and approves it ({@link approvePairing}).
 *  3. The TV, polling with its device code ({@link pollPairing}), receives a signed session cookie and reloads.
 *
 * The user code alone gets nothing: only the holder of the device code (the TV) can collect the cookie, and only a signed-in admin
 * can approve. Codes expire after {@link PAIRING_TTL_MS}. Server-only (node runtime).
 */

/** No 0/O, 1/I/L or U: nothing that reads two ways across a room. 30 characters, 6 per code = 729 million codes. */
export const USER_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';
export const USER_CODE_LENGTH = 6;
export const PAIRING_TTL_MS = 10 * 60 * 1000;
export const POLL_INTERVAL_SEC = 5;

interface PendingPairing {
  deviceHash: string;
  screen: string;
  createdAt: number;
  expiresAt: number;
  status: 'pending' | 'approved';
  screenId?: string;
}

interface DeviceRecord {
  userCode: string;
  expiresAt: number;
}

export interface EnrolledScreen {
  id: string;
  /** What the admin called this TV at approval, e.g. `dev-corner-one`. Shown on /pair. */
  name: string;
  /** The /tv page the TV asked from when it paired. */
  screen: string;
  approvedAt: number;
  /** Last time this TV called a data route (updated at most every {@link LAST_SEEN_EVERY_MS}). */
  lastSeen: number;
}

export const LAST_SEEN_EVERY_MS = 5 * 60 * 1000;

/** A TV name typed at approval: letters, digits, space, dash, underscore, 1-40 characters. Null when it cannot be one. */
export function sanitizeScreenName(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const name = input.trim().replace(/\s+/g, ' ');
  return /^[A-Za-z0-9 _-]{1,40}$/.test(name) ? name : null;
}

const pendingKey = (userCode: string): string => `pending/${userCode}`;
const deviceKey = (deviceHash: string): string => `device/${deviceHash}`;
export const SCREEN_PREFIX = 'screens/';
const screenKey = (id: string): string => `${SCREEN_PREFIX}${id}`;

const hash = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

function generateUserCode(): string {
  let code = '';
  for (let i = 0; i < USER_CODE_LENGTH; i += 1) code += USER_CODE_ALPHABET[randomInt(USER_CODE_ALPHABET.length)];
  return code;
}

/** `K7P4QX` -> `K7P-4QX`, for display. */
export function formatUserCode(code: string): string {
  return `${code.slice(0, 3)}-${code.slice(3)}`;
}

/** What a person typed (any case, dashes, spaces) as a canonical code, or null when it cannot be one. */
export function normalizeUserCode(input: string | null | undefined): string | null {
  if (typeof input !== 'string') return null;
  const code = input.toUpperCase().replace(/[\s-]/g, '');
  if (code.length !== USER_CODE_LENGTH) return null;
  for (const ch of code) if (!USER_CODE_ALPHABET.includes(ch)) return null;
  return code;
}

export interface StartedPairing {
  deviceCode: string;
  userCode: string;
  expiresAt: number;
  interval: number;
}

/** Drops codes nobody collected (a TV switched off mid-pairing), so the store does not grow. Runs on every start. */
async function sweepExpired(now: number): Promise<void> {
  const store = getTvAuthStore();
  for (const key of await store.list('pending/')) {
    const pending = await store.get<PendingPairing>(key);
    if (pending && pending.expiresAt > now) continue;
    if (pending) await store.delete(deviceKey(pending.deviceHash));
    await store.delete(key);
  }
}

export async function startPairing(screen: string, now = Date.now()): Promise<StartedPairing> {
  const store = getTvAuthStore();
  await sweepExpired(now);
  let userCode = generateUserCode();
  for (let attempt = 0; attempt < 5 && (await store.get(pendingKey(userCode))); attempt += 1) userCode = generateUserCode();
  const deviceCode = randomBytes(32).toString('base64url');
  const deviceHash = hash(deviceCode);
  const expiresAt = now + PAIRING_TTL_MS;
  const pending: PendingPairing = { deviceHash, screen: sanitizeScreen(screen), createdAt: now, expiresAt, status: 'pending' };
  await store.set(pendingKey(userCode), pending);
  await store.set(deviceKey(deviceHash), { userCode, expiresAt } satisfies DeviceRecord);
  return { deviceCode, userCode: formatUserCode(userCode), expiresAt, interval: POLL_INTERVAL_SEC };
}

export type PollResult = { status: 'pending' } | { status: 'expired' } | { status: 'approved'; token: string };

export async function pollPairing(deviceCode: string, now = Date.now()): Promise<PollResult> {
  const store = getTvAuthStore();
  const deviceHash = hash(deviceCode);
  const device = await store.get<DeviceRecord>(deviceKey(deviceHash));
  if (!device) return { status: 'expired' };
  const pending = await store.get<PendingPairing>(pendingKey(device.userCode));
  if (!pending || pending.deviceHash !== deviceHash || pending.expiresAt <= now) {
    await store.delete(deviceKey(deviceHash));
    if (pending && pending.deviceHash === deviceHash) await store.delete(pendingKey(device.userCode));
    return { status: 'expired' };
  }
  if (pending.status !== 'approved' || !pending.screenId) return { status: 'pending' };
  const enrolled = await store.get<EnrolledScreen>(screenKey(pending.screenId));
  const token = await createTvSessionToken({ screenId: pending.screenId, screen: enrolled?.name ?? pending.screen });
  if (!token) return { status: 'pending' };
  // One cookie per approval: the code cannot be collected twice.
  await store.delete(pendingKey(device.userCode));
  await store.delete(deviceKey(deviceHash));
  return { status: 'approved', token };
}

export interface PendingView {
  userCode: string;
  screen: string;
  expiresAt: number;
}

/** What an admin sees before approving: which screen asked. Null when the code is unknown, expired or already approved. */
export async function getPendingPairing(userCode: string, now = Date.now()): Promise<PendingView | null> {
  const pending = await getTvAuthStore().get<PendingPairing>(pendingKey(userCode));
  if (!pending || pending.status !== 'pending' || pending.expiresAt <= now) return null;
  return { userCode: formatUserCode(userCode), screen: pending.screen, expiresAt: pending.expiresAt };
}

export async function approvePairing(userCode: string, name?: string | null, now = Date.now()): Promise<EnrolledScreen | null> {
  const store = getTvAuthStore();
  const pending = await store.get<PendingPairing>(pendingKey(userCode));
  if (!pending || pending.status !== 'pending' || pending.expiresAt <= now) return null;
  const enrolled: EnrolledScreen = {
    id: randomUUID(),
    name: sanitizeScreenName(name) ?? pending.screen,
    screen: pending.screen,
    approvedAt: now,
    lastSeen: now,
  };
  await store.set(screenKey(enrolled.id), enrolled);
  await store.set(pendingKey(userCode), { ...pending, status: 'approved', screenId: enrolled.id } satisfies PendingPairing);
  return enrolled;
}

export async function isScreenEnrolled(screenId: string): Promise<boolean> {
  return (await getTvAuthStore().get<EnrolledScreen>(screenKey(screenId))) !== null;
}

/** The guard's check: true when the screen is still enrolled, and records that it was seen (throttled, so not one write per call). */
export async function touchEnrolledScreen(screenId: string, now = Date.now()): Promise<boolean> {
  const store = getTvAuthStore();
  const screen = await store.get<EnrolledScreen>(screenKey(screenId));
  if (!screen) return false;
  if (now - (screen.lastSeen ?? 0) >= LAST_SEEN_EVERY_MS) {
    try {
      await store.set(screenKey(screenId), { ...screen, lastSeen: now } satisfies EnrolledScreen);
    } catch {
      // Last-seen is informational; failing to record it must not refuse a paired TV.
    }
  }
  return true;
}

export async function listEnrolledScreens(): Promise<EnrolledScreen[]> {
  const store = getTvAuthStore();
  const screens: EnrolledScreen[] = [];
  for (const key of await store.list(SCREEN_PREFIX)) {
    const screen = await store.get<EnrolledScreen>(key);
    if (screen) screens.push(screen);
  }
  return screens.sort((a, b) => (a.name ?? a.screen).localeCompare(b.name ?? b.screen) || a.approvedAt - b.approvedAt);
}

export async function revokeScreen(screenId: string): Promise<boolean> {
  const store = getTvAuthStore();
  if (!(await store.get(screenKey(screenId)))) return false;
  await store.delete(screenKey(screenId));
  return true;
}
