import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { Locale } from '@/lib/i18n/config';
import { formatDateTime } from '@/lib/i18n/format';

export interface Transaction {
  date: string;
  type: string;
  vault: string;
  amount: string;
  status: string;
  txHash?: string;
}

/**
 * Generate a PDF statement for the given transactions.
 * The PDF includes Nester branding, a summary, and a table of transactions.
 */
export interface Summary {
  totalYield: number | string;
  totalDeposited: number | string;
  totalWithdrawn: number | string;
}

/**
 * Generate a PDF statement for the given transactions.
 * Accepts an options object to allow future extensibility.
 */
export const exportPdf = ({
  transactions,
  summary,
  period,
  title = 'Nester Transaction Statement',
  locale = 'en',
}: {
  transactions: Transaction[];
  summary: Summary;
  /** Date range the summary covers, printed under the title. */
  period?: string;
  title?: string;
  locale?: Locale;
}) => {
  const doc = new jsPDF();

  // Header with branding
  doc.setFontSize(20);
  doc.text(title, 14, 20);
  doc.setFontSize(12);
  doc.text(`Generated: ${formatDateTime(new Date(), locale)}`, 14, 30);
  if (period) doc.text(`Period: ${period}`, 14, 37);

  // Summary section
  doc.text('Summary', 14, 45);
  doc.text(`Total Yield Earned: ${summary.totalYield}`, 14, 55);
  doc.text(`Total Deposited: ${summary.totalDeposited}`, 14, 65);
  doc.text(`Total Withdrawn: ${summary.totalWithdrawn}`, 14, 75);

  // Table of transactions
  const tableBody = transactions.map((tx) => [
    tx.date,
    tx.type,
    tx.vault,
    tx.amount,
    tx.status,
    tx.txHash ?? '-',
  ]);

  autoTable(doc, {
    startY: 85,
    head: [['Date', 'Type', 'Vault', 'Amount', 'Status', 'TX Hash']],
    body: tableBody,
    theme: 'grid',
    headStyles: { fillColor: [50, 50, 50] },
    styles: { fontSize: 9 },
  });

  doc.save('transaction_statement.pdf');
};
  
