/**
 * Public base URL of the app, used for e-mail links and the permit QR code.
 *
 * NEXT_PUBLIC_APP_URL wins, but a localhost value is ignored when the app is
 * running on Vercel (it usually means .env.local was copied to production,
 * which makes every e-mail link and QR code point at the user's own machine).
 */
export function getAppUrl(): string {
  const clean = (v?: string) => v?.trim().replace(/^["']|["']$/g, "").trim().replace(/\/+$/, "");
  const configured = clean(process.env.NEXT_PUBLIC_APP_URL) || clean(process.env.NEXT_PUBLIC_SITE_URL);
  const vercelHost = clean(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  const isLocal = !!configured && /localhost|127\.0\.0\.1/.test(configured);

  if (configured && !(isLocal && vercelHost)) return configured;
  if (vercelHost) return `https://${vercelHost}`;
  return "http://localhost:3000";
}
