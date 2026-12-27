/**
 * Safe CSV export helper with formula-injection neutralization
 * (prevents Excel/Sheets from executing cells beginning with =, +, -, @, tab, or CR).
 */
export function sanitizeCsvCell(raw: unknown): string {
  const str = String(raw ?? '');
  const trimmedLeading = str.replace(/\r?\n/g, ' ');
  const neutralized = /^[=+\-@\t\r]/.test(trimmedLeading)
    ? `'${trimmedLeading}`
    : trimmedLeading;
  const escaped = neutralized.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function downloadCsvReport(
  filename: string,
  headers: string[],
  rows: (string | number | undefined | null)[][]
): void {
  const headerLine = headers.map(sanitizeCsvCell).join(',');
  const bodyLines = rows.map((row) => row.map(sanitizeCsvCell).join(','));
  const csvContent = `\uFEFF${[headerLine, ...bodyLines].join('\n')}`;

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const safeName = filename.replace(/[^A-Za-z0-9._-]/g, '_');
  link.href = url;
  link.setAttribute('download', safeName.endsWith('.csv') ? safeName : `${safeName}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}
