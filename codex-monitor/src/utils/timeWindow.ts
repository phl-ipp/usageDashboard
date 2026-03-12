export function epochSecondsNow(): number {
  return Math.floor(Date.now() / 1000);
}

export function clampPercent(value: number | null): number | null {
  if (value === null || Number.isNaN(value)) return null;
  if (value < 0) return 0;
  if (value > 100) return 100;
  return Math.round(value);
}

export function withinSeconds(timestampSeconds: number, windowSeconds: number, now = epochSecondsNow()): boolean {
  return now - timestampSeconds <= windowSeconds;
}

export function secondsSince(timestampSeconds: number, now = epochSecondsNow()): number {
  return Math.max(0, now - timestampSeconds);
}

export function formatDuration(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;

  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  return `${secs}s`;
}

export function formatLocalTime(epochSeconds: number | null): string {
  if (!epochSeconds) return "n/a";
  return new Date(epochSeconds * 1000).toLocaleString();
}

export function formatHms(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toLocaleTimeString();
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}
