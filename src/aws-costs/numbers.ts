// The little statistics this feature needs. The median and the spread around it are used instead of an average and a
// standard deviation because one expensive day must not make the next one look normal.

export const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);

export function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** How far values usually are from their median, on the scale of a standard deviation. */
export function spread(values: number[]): number {
  const centre = median(values);
  return 1.4826 * median(values.map((value) => Math.abs(value - centre)));
}

/** Dollars as a person reads them; four digits after the point for less than ten cents. */
export function usd(value: number): string {
  const size = Math.abs(value), digits = size > 0 && size < 0.1 ? 4 : 2;
  return `${value < 0 ? "-" : ""}$${size.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
}
