import PDFDocument from 'pdfkit';
import { WAREHOUSE, INVOICE_STATUS } from '../config/constants.js';

// ---------------------------------------------------------------- formatting helpers

/** Indian digit grouping with 2 decimals, e.g. 1234567.5 -> "12,34,567.50". */
export function formatIndianNumber(value) {
  const n = Math.round(Number(value || 0) * 100);
  const negative = n < 0;
  const abs = Math.abs(n);
  const rupees = String(Math.floor(abs / 100));
  const paise = String(abs % 100).padStart(2, '0');
  const last3 = rupees.slice(-3);
  const rest = rupees.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${rest ? `${rest},${last3}` : last3}.${paise}`;
}

const ONES = [
  '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function belowHundred(n) {
  if (n < 20) return ONES[n];
  return `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ''}`;
}

function belowThousand(n) {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  const parts = [];
  if (hundreds) parts.push(`${ONES[hundreds]} Hundred`);
  if (rest) parts.push(belowHundred(rest));
  return parts.join(' ');
}

/** Integer in words using the Indian system (crore / lakh / thousand). */
export function integerToIndianWords(value) {
  let n = Math.floor(Math.abs(Number(value) || 0));
  if (n === 0) return 'Zero';
  const parts = [];
  const crore = Math.floor(n / 10000000);
  n %= 10000000;
  if (crore) parts.push(`${integerToIndianWords(crore)} Crore`);
  const lakh = Math.floor(n / 100000);
  n %= 100000;
  if (lakh) parts.push(`${belowHundred(lakh)} Lakh`);
  const thousand = Math.floor(n / 1000);
  n %= 1000;
  if (thousand) parts.push(`${belowHundred(thousand)} Thousand`);
  if (n) parts.push(belowThousand(n));
  return parts.join(' ');
}

/** 30919.5 -> "Rupees Thirty Thousand Nine Hundred Nineteen and Fifty Paise Only". */
export function amountInWords(amount) {
  const totalPaise = Math.round(Math.abs(Number(amount) || 0) * 100);
  const rupees = Math.floor(totalPaise / 100);
  const paise = totalPaise % 100;
  const words = `Rupees ${integerToIndianWords(rupees)}`;
  return paise ? `${words} and ${belowHundred(paise)} Paise Only` : `${words} Only`;
}

/** "INV/2026-27/0001" -> "INV-2026-27-0001" (safe for Content-Disposition). */
export function pdfFileName(invoiceNumber) {
  const base = String(invoiceNumber || 'invoice').replace(/[\\/]+/g, '-').replace(/[^A-Za-z0-9._-]+/g, '_');
  return `${base}.pdf`;
}

const formatDate = (iso) => {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' });
};

// ---------------------------------------------------------------- layout

const PAGE = { margin: 40 };
const COLOR = { text: '#1a1a1a', muted: '#555555', line: '#bbbbbb', headBg: '#eeeeee', draft: '#c0392b' };

/** Items table columns (total width 515 = A4 width 595 - 2 * 40). */
const COLUMNS = [
  { key: 'idx', label: '#', width: 20, align: 'left' },
  { key: 'item', label: 'Item', width: 135, align: 'left' },
  { key: 'hsn', label: 'HSN', width: 38, align: 'left' },
  { key: 'qty', label: 'Qty', width: 32, align: 'right' },
  { key: 'rate', label: 'Rate', width: 55, align: 'right' },
  { key: 'taxable', label: 'Taxable Value', width: 65, align: 'right' },
  { key: 'gstRate', label: 'GST %', width: 35, align: 'right' },
  { key: 'gstAmt', label: 'GST Amt', width: 58, align: 'right' },
  { key: 'total', label: 'Total', width: 77, align: 'right' },
];
const CELL_PAD = 3;

/** Writes text at an absolute position without ever triggering pdfkit's automatic page break. */
function textAt(doc, str, x, y, options = {}) {
  const savedBottom = doc.page.margins.bottom;
  doc.page.margins.bottom = 0;
  doc.text(String(str ?? ''), x, y, { lineBreak: options.width !== undefined, ...options });
  doc.page.margins.bottom = savedBottom;
}

function drawTableHeader(doc, y) {
  const left = PAGE.margin;
  const width = COLUMNS.reduce((s, c) => s + c.width, 0);
  doc.font('Helvetica-Bold').fontSize(8);
  const height = Math.max(...COLUMNS.map((c) => doc.heightOfString(c.label, { width: c.width - CELL_PAD * 2 }))) + 8;
  doc.save().rect(left, y, width, height).fill(COLOR.headBg).restore();
  doc.save().rect(left, y, width, height).lineWidth(0.5).stroke(COLOR.line).restore();
  let x = left;
  doc.fillColor(COLOR.text);
  for (const col of COLUMNS) {
    textAt(doc, col.label, x + CELL_PAD, y + 4, { width: col.width - CELL_PAD * 2, align: col.align });
    x += col.width;
  }
  return y + height;
}

function cellValues(line, index) {
  return {
    idx: String(index + 1),
    item: `${line.itemName ?? ''}\n${line.sku ?? ''}`,
    hsn: line.hsnCode ?? '-',
    qty: String(line.qty),
    rate: formatIndianNumber(line.unitPrice),
    taxable: formatIndianNumber(line.lineSubtotal),
    gstRate: `${Number(line.gstRate)}%`,
    gstAmt: formatIndianNumber(line.lineGst),
    total: formatIndianNumber(line.lineTotal),
  };
}

function drawWatermark(doc) {
  doc.save();
  doc.rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] });
  doc.font('Helvetica-Bold').fontSize(110).fillColor(COLOR.draft).fillOpacity(0.08);
  textAt(doc, 'DRAFT', 0, doc.page.height / 2 - 60, { width: doc.page.width, align: 'center' });
  doc.restore();
  doc.fillOpacity(1).fillColor(COLOR.text);
}

function drawHeader(doc, { invoice, customer, seller, isDraft }) {
  const left = PAGE.margin;
  const width = doc.page.width - PAGE.margin * 2;
  let y = PAGE.margin;

  doc.font('Helvetica-Bold').fontSize(18).fillColor(COLOR.text);
  textAt(doc, 'TAX INVOICE', left, y, { width, align: 'center' });
  y += 24;
  if (isDraft) {
    doc.font('Helvetica-Bold').fontSize(10).fillColor(COLOR.draft);
    textAt(doc, 'DRAFT - NOT A VALID TAX INVOICE UNTIL FINALIZED', left, y, { width, align: 'center' });
    doc.fillColor(COLOR.text);
    y += 16;
  }
  y += 6;

  // Seller (left) and invoice meta (right)
  const half = width / 2 - 10;
  const top = y;
  doc.font('Helvetica-Bold').fontSize(12);
  textAt(doc, seller.name, left, y, { width: half });
  y = doc.y + 2;
  doc.font('Helvetica').fontSize(9);
  textAt(doc, seller.address, left, y, { width: half });
  y = doc.y + 2;
  textAt(doc, `GSTIN: ${seller.gstin}`, left, y, { width: half });
  y = doc.y + 2;
  textAt(doc, `State: ${seller.state} (${seller.stateCode})`, left, y, { width: half });
  const sellerBottom = doc.y;

  const metaX = left + width / 2 + 10;
  const meta = [
    ['Invoice No.', invoice.invoiceNumber],
    ['Invoice Date', formatDate(invoice.finalizedAt ?? invoice.createdAt)],
    ['Status', invoice.status],
    ['Place of Supply', invoice.placeOfSupply ?? '-'],
  ];
  let my = top;
  for (const [label, value] of meta) {
    doc.font('Helvetica-Bold').fontSize(9);
    textAt(doc, label, metaX, my, { width: 85 });
    doc.font('Helvetica').fontSize(9);
    textAt(doc, String(value ?? '-'), metaX + 88, my, { width: half - 88 });
    my = Math.max(doc.y, my + 12) + 2;
  }
  y = Math.max(sellerBottom, my) + 10;

  doc.moveTo(left, y).lineTo(left + width, y).lineWidth(0.5).stroke(COLOR.line);
  y += 8;

  // Bill to
  doc.font('Helvetica-Bold').fontSize(10);
  textAt(doc, 'Bill To', left, y, { width });
  y = doc.y + 2;
  doc.font('Helvetica-Bold').fontSize(10);
  textAt(doc, customer?.name ?? invoice.customerName ?? '-', left, y, { width });
  y = doc.y + 1;
  doc.font('Helvetica').fontSize(9);
  const gstin = customer?.gstin ?? invoice.customerGstin;
  textAt(doc, `GSTIN: ${gstin || 'Unregistered'}`, left, y, { width });
  y = doc.y + 1;
  if (customer?.address) {
    textAt(doc, customer.address, left, y, { width });
    y = doc.y + 1;
  }
  if (customer?.state) {
    textAt(doc, `State: ${customer.state}${customer.stateCode ? ` (${customer.stateCode})` : ''}`, left, y, { width });
    y = doc.y + 1;
  }
  return y + 10;
}

function drawTotals(doc, invoice, y) {
  const width = doc.page.width - PAGE.margin * 2;
  const boxWidth = 230;
  const boxX = PAGE.margin + width - boxWidth;
  const rows = [['Taxable Value (Subtotal)', invoice.subtotal]];
  if (Number(invoice.igst) > 0 || (Number(invoice.cgst) === 0 && Number(invoice.sgst) === 0 && Number(invoice.gstTotal) > 0)) {
    rows.push(['IGST', invoice.igst]);
  } else {
    rows.push(['CGST', invoice.cgst], ['SGST', invoice.sgst]);
  }
  rows.push(['Total GST', invoice.gstTotal]);

  const rowH = 16;
  const boxH = rows.length * rowH + 22;
  doc.save().rect(boxX, y, boxWidth, boxH).lineWidth(0.5).stroke(COLOR.line).restore();
  let ry = y + 4;
  doc.font('Helvetica').fontSize(9).fillColor(COLOR.text);
  for (const [label, value] of rows) {
    textAt(doc, label, boxX + 8, ry, { width: 130 });
    textAt(doc, `Rs. ${formatIndianNumber(value)}`, boxX + 120, ry, { width: boxWidth - 128, align: 'right' });
    ry += rowH;
  }
  doc.moveTo(boxX, ry).lineTo(boxX + boxWidth, ry).lineWidth(0.5).stroke(COLOR.line);
  doc.font('Helvetica-Bold').fontSize(10);
  textAt(doc, 'Grand Total', boxX + 8, ry + 5, { width: 110 });
  textAt(doc, `Rs. ${formatIndianNumber(invoice.total)}`, boxX + 110, ry + 5, { width: boxWidth - 118, align: 'right' });

  // Amount in words on the left of the box
  const wordsWidth = width - boxWidth - 15;
  doc.font('Helvetica-Bold').fontSize(9);
  textAt(doc, 'Amount in words', PAGE.margin, y + 4, { width: wordsWidth });
  doc.font('Helvetica').fontSize(9);
  textAt(doc, amountInWords(invoice.total), PAGE.margin, doc.y + 2, { width: wordsWidth });
  return Math.max(y + boxH, doc.y) + 14;
}

/** Height the totals block + footer need, so it never gets split across pages. */
const TOTALS_RESERVE = 150;

/**
 * Builds a GST tax invoice PDF. Returns the PDFDocument (a Readable stream, already ended);
 * pipe it to the HTTP response. Uses Helvetica, which has no rupee glyph, so amounts use "Rs.".
 * @param {object} invoice  stored invoice
 * @param {object|null} customer  customer record (bill-to); falls back to invoice fields
 * @param {object} [seller]  defaults to WAREHOUSE
 */
export function buildInvoicePdf(invoice, customer = null, seller = WAREHOUSE) {
  const doc = new PDFDocument({
    size: 'A4',
    margin: PAGE.margin,
    bufferPages: true,
    info: { Title: `Tax Invoice ${invoice.invoiceNumber}`, Author: seller.name, Subject: 'GST Tax Invoice' },
  });
  const isDraft = invoice.status !== INVOICE_STATUS.FINAL;
  const pageBottom = () => doc.page.height - PAGE.margin - 20; // leave room for the page footer

  if (isDraft) drawWatermark(doc);
  let y = drawHeader(doc, { invoice, customer, seller, isDraft });
  y = drawTableHeader(doc, y);

  const items = Array.isArray(invoice.items) ? invoice.items : [];
  items.forEach((line, index) => {
    const values = cellValues(line, index);
    doc.font('Helvetica').fontSize(8);
    const rowH =
      Math.max(...COLUMNS.map((c) => doc.heightOfString(values[c.key], { width: c.width - CELL_PAD * 2 }))) + 8;
    if (y + rowH > pageBottom()) {
      doc.addPage();
      if (isDraft) drawWatermark(doc);
      doc.font('Helvetica').fontSize(8).fillColor(COLOR.muted);
      textAt(doc, `${invoice.invoiceNumber} (continued)`, PAGE.margin, PAGE.margin, { width: 300 });
      doc.fillColor(COLOR.text);
      y = drawTableHeader(doc, PAGE.margin + 14);
    }
    let x = PAGE.margin;
    doc.font('Helvetica').fontSize(8).fillColor(COLOR.text);
    for (const col of COLUMNS) {
      textAt(doc, values[col.key], x + CELL_PAD, y + 4, { width: col.width - CELL_PAD * 2, align: col.align });
      x += col.width;
    }
    const tableWidth = COLUMNS.reduce((s, c) => s + c.width, 0);
    doc.moveTo(PAGE.margin, y + rowH).lineTo(PAGE.margin + tableWidth, y + rowH).lineWidth(0.3).stroke(COLOR.line);
    y += rowH;
  });

  y += 12;
  if (y + TOTALS_RESERVE > pageBottom()) {
    doc.addPage();
    if (isDraft) drawWatermark(doc);
    y = PAGE.margin;
  }
  y = drawTotals(doc, invoice, y);

  const width = doc.page.width - PAGE.margin * 2;
  doc.font('Helvetica').fontSize(8).fillColor(COLOR.muted);
  if (isDraft) {
    textAt(doc, 'This is a DRAFT. Stock has not been deducted and this document is not valid for tax purposes.', PAGE.margin, y, { width });
    y = doc.y + 4;
  }
  textAt(doc, 'This is a computer generated invoice.', PAGE.margin, y, { width, align: 'center' });

  // Page numbers on every page
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    doc.font('Helvetica').fontSize(7).fillColor(COLOR.muted);
    textAt(doc, `${invoice.invoiceNumber}  |  Page ${i - range.start + 1} of ${range.count}`, PAGE.margin, doc.page.height - PAGE.margin - 8, {
      width,
      align: 'right',
    });
  }
  doc.end();
  return doc;
}

export default buildInvoicePdf;
