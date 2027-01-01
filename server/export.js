import writeExcelFile from 'write-excel-file/node';

const day = (value) => (value ? new Date(value).toISOString().slice(0, 10) : '');
const clean = (row) => Object.fromEntries(Object.entries(row).map(([k, v]) => [k, k === 'Added' ? day(v) : v ?? '']));
const COLUMNS = ['Number', 'Title', 'Artists', 'Album', 'Length', 'ISRC', 'Added', 'Platform', 'Link'];
const WIDTHS = [8, 40, 32, 32, 8, 16, 12, 16, 50];

export function toCsv(rows) {
  const cell = (value) => {
    let text = String(value);
    // Excel would run a title such as "=1+1" as a formula.
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  const lines = [COLUMNS, ...rows.map(clean).map((row) => COLUMNS.map((c) => row[c]))];
  // The first character tells Excel that accents are written in UTF-8.
  return `\uFEFF${lines.map((line) => line.map(cell).join(',')).join('\r\n')}\r\n`;
}

export function toExcel(rows) {
  const header = COLUMNS.map((value) => ({ value, fontWeight: 'bold' }));
  const body = rows.map(clean).map((row) => COLUMNS.map((c) => (
    c === 'Number' ? { type: Number, value: row[c] } : { type: String, value: String(row[c]) })));
  return writeExcelFile([header, ...body], { columns: WIDTHS.map((width) => ({ width })), stickyRowsCount: 1 }).toBuffer();
}
