// apps/dapp/frontend/lib/export/csv.ts

/**
 * Export an array of transaction objects to CSV and trigger a download.
 * The transaction type should match the columns displayed in the TransactionTable.
 *
 * Machine-facing CSV output intentionally preserves ISO dates and raw
 * dot-decimal amounts rather than locale-formatted strings so spreadsheets and
 * parsers can ingest the values reliably across locales.
 */
export interface Transaction {
  date: string; // ISO date string
  type: string;
  vault: string;
  amount: string; // already formatted string e.g. "123.45"
  status: string;
  txHash?: string;
}

export const exportCsv = (transactions: Transaction[], fileName = 'transactions.csv') => {
  const headers = ['Date', 'Type', 'Vault', 'Amount', 'Status', 'TX Hash'];
  const rows = transactions.map((tx) => [
    tx.date,
    tx.type,
    tx.vault,
    tx.amount,
    tx.status,
    tx.txHash ?? ''
  ]);

  const csvContent = [headers, ...rows]
    .map((row) => row.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(','))
    .join('\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', fileName);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
};

// ── Activity export (nester #1771) ────────────────────────────────────────────

/** One activity row as exported. Amounts are exact decimal strings from the API. */
export interface ActivityExportRow {
  date: string; // ISO timestamp
  type: string;
  usdcAmount: string;
  shares?: string;
  sharePrice?: string;
  txHash?: string;
}

export const ACTIVITY_CSV_HEADERS = [
  'Date',
  'Type',
  'USDC Amount',
  'Shares',
  'Share Price',
  'Transaction Hash',
] as const;

const NUMERIC_CELL = /^-?\d+(\.\d+)?$/;

/**
 * Make a cell safe to open in Excel or Google Sheets.
 * - A text cell that starts with = + - or @ is read as a formula, so it gets a
 *   leading apostrophe. Plain numbers such as "-1.5" are left alone.
 * - Quotes are doubled and every cell is quoted, so commas and newlines in
 *   vault names survive.
 */
export function escapeCsvCell(value: string | undefined | null): string {
  let text = value ?? '';
  if (text !== '' && /^[=+\-@]/.test(text) && !NUMERIC_CELL.test(text)) {
    text = `'${text}`;
  }
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * Build CSV text for activity rows. A UTF-8 byte-order mark is added so Excel
 * reads non-ASCII text correctly; Google Sheets ignores it.
 */
export function buildActivityCsv(rows: ActivityExportRow[]): string {
  const lines = [
    ACTIVITY_CSV_HEADERS.map((h) => escapeCsvCell(h)).join(','),
    ...rows.map((r) =>
      [r.date, r.type, r.usdcAmount, r.shares ?? '', r.sharePrice ?? '', r.txHash ?? '']
        .map((cell) => escapeCsvCell(cell))
        .join(',')
    ),
  ];
  return `\uFEFF${lines.join('\r\n')}`;
}

/** Trigger a download of activity rows as a CSV file. */
export const exportActivityCsv = (rows: ActivityExportRow[], fileName = 'activity.csv') => {
  const blob = new Blob([buildActivityCsv(rows)], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', url);
  link.setAttribute('download', fileName);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
};
