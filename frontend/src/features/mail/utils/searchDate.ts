export function resolveDateToken(value: string): string {
  if (value !== 'today' && value !== 'yesterday') return value;
  const day = new Date();
  if (value === 'yesterday') day.setDate(day.getDate() - 1);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
}

/** Local calendar midnights, in Unix seconds for server-side searches. */
export function searchDateRange(value: string): [number, number] {
  const date = resolveDateToken(value);
  const start = new Date(`${date}T00:00:00`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(start.getTime()) ||
      start.getDate() !== Number(date.slice(-2))) throw new RangeError(`Invalid date: ${value}`);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  end.setHours(0, 0, 0, 0);
  return [start.getTime() / 1000, end.getTime() / 1000];
}
