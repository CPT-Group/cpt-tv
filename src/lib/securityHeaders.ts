/**
 * Response headers for every path: no search engine indexes these office screens, no other site may frame them (the /pair approve
 * button), and the pages need no camera, microphone or location. next.config.ts applies them to pages and app responses; the
 * middleware sets them on the refusals it answers itself, which the config does not reach. Edge-safe, no imports.
 */
export const SECURITY_HEADERS: { key: string; value: string }[] = [
  { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Referrer-Policy', value: 'same-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
];
