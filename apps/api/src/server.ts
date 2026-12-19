export const DEFAULT_PORT = 8080;

/** `PORT` from the environment (Cloud Run sets it): unset means 8080. Throws on anything but 1 to 65535. */
export function parsePort(value: string | undefined): number {
  if (value === undefined) return DEFAULT_PORT;
  const port = /^[0-9]+$/.test(value) ? Number(value) : 0;
  if (port < 1 || port > 65535) throw new RangeError("PORT must be an integer from 1 to 65535");
  return port;
}
