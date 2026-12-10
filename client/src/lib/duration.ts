/** Allow editing intermediate values such as an empty field or "22.". */
export function parseDurationInput(raw: string, min: number, max: number): number | null {
  if (!raw.trim()) return null;
  const value = Number(raw.trim().replace(',', '.'));
  return Number.isFinite(value) && value >= min && value <= max ? value : null;
}
