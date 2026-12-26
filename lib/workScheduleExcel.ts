// 근무표 엑셀 내려받기. 업로드 양식과 같은 배치라서, 내려받은 파일을 고쳐 다시 올릴 수 있습니다.
import { cabinOf, dateKey, daysInMonth, isOffCode, monthLabel, resolveDay, weekdayOf, WEEKDAYS, type ManageMonth } from '@/lib/workSchedule';

const fill = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } });
const colorOf = (code: string) => {
  if (cabinOf(code)?.shift === '야간' || code === '야간') return 'FF243B5A';
  if (cabinOf(code)) return 'FFDCEFFB';
  if (code === '연차' || code.endsWith('반차')) return 'FFFDE9B8';
  if (code === '대휴') return 'FFE6DDFB';
  if (code === '안전교육') return 'FFD3F2E1';
  if (isOffCode(code)) return 'FFE2E8F0';
  return '';
};

export async function downloadScheduleExcel(data: ManageMonth) {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  const ws = book.addWorksheet(monthLabel(data.month), {
    views: [{ state: 'frozen', xSplit: 3, ySplit: 3 }],
    pageSetup: { paperSize: 8 as unknown as undefined, // 8 = A3 (타입 목록에 없음)
      orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });
  const total = daysInMonth(data.month);
  const border = { style: 'thin' as const, color: { argb: 'FFCBD5E1' } };
  const box = { top: border, left: border, bottom: border, right: border };
  const center = { horizontal: 'center' as const, vertical: 'middle' as const, wrapText: true };
  ws.getColumn(1).width = 11;
  ws.getColumn(2).width = 6;
  ws.getColumn(3).width = 10;
  for (let day = 1; day <= total; day++) ws.getColumn(day + 3).width = 7;

  ws.getCell(1, 4).value = `${dateKey(data.month, 1)} ~ ${dateKey(data.month, total)}`;
  ws.mergeCells(1, 4, 1, total + 3);
  for (let day = 1; day <= total; day++) {
    const week = weekdayOf(dateKey(data.month, day));
    ws.getCell(2, day + 3).value = day;
    ws.getCell(3, day + 3).value = WEEKDAYS[week];
    [2, 3].forEach((r) => { ws.getCell(r, day + 3).font = { bold: true, color: { argb: week === 0 ? 'FFDC2626' : week === 6 ? 'FF2563EB' : 'FF1F2937' } }; });
  }
  for (let r = 1; r <= 3; r++) for (let c = 1; c <= total + 3; c++) Object.assign(ws.getCell(r, c), { border: box, alignment: center, fill: fill('FFF5F6F8') });

  let r = 4;
  // 같은 값이 이어지는 A열(호선, 팀)은 하나로 합칩니다.
  const mergeGroups = <T,>(list: T[], key: (item: T) => string, start: number) => {
    for (let i = 0; i < list.length;) {
      let j = i;
      while (j + 1 < list.length && key(list[j + 1]) === key(list[i])) j++;
      ws.getCell(start + i, 1).value = key(list[i]);
      if (j > i) ws.mergeCells(start + i, 1, start + j, 1);
      i = j + 1;
    }
  };
  data.chart.forEach((row, index) => {
    for (let c = 1; c <= total + 3; c++) Object.assign(ws.getCell(r + index, c), { border: box, alignment: center, font: { size: 8 } });
    ws.getCell(r + index, 2).value = row.tank;
    ws.mergeCells(r + index, 2, r + index, 3);
    let used = 0;
    [...row.items].sort((a, b) => a.from - b.from).forEach((item) => {
      if (item.from <= used) return;
      const cell = ws.getCell(r + index, item.from + 3);
      cell.value = item.text;
      cell.fill = fill('FFEAF1F8');
      if (item.to > item.from) ws.mergeCells(r + index, item.from + 3, r + index, item.to + 3);
      used = item.to;
    });
    ws.getRow(r + index).height = 30;
  });
  mergeGroups(data.chart, (row) => row.title, r);
  r += data.chart.length;

  let no = 0;
  data.rows.forEach((row, index) => {
    no = index && data.rows[index - 1].team === row.team ? no + 1 : 1;
    const line = r + index;
    for (let c = 1; c <= total + 3; c++) Object.assign(ws.getCell(line, c), { border: box, alignment: center, font: { size: 9 } });
    ws.getCell(line, 2).value = no;
    ws.getCell(line, 3).value = row.name;
    ws.getCell(line, 3).font = { size: 10, bold: true };
    for (let day = 1; day <= total; day++) {
      const leave = row.userId ? data.leaves.find((item) => item.userId === row.userId && item.date === dateKey(data.month, day)) : undefined;
      const { code } = resolveDay(row.days[day], leave);
      const cell = ws.getCell(line, day + 3);
      cell.value = cabinOf(code) ? code.replace(' ', '\n') : code || null;
      const color = colorOf(code);
      if (color) cell.fill = fill(color);
      if (color === 'FF243B5A') cell.font = { size: 9, color: { argb: 'FFFFFFFF' } };
    }
    ws.getRow(line).height = 26;
  });
  mergeGroups(data.rows, (row) => row.team, r);

  const blob = new Blob([await book.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `HSHI_근무표_${data.month}.xlsx`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
