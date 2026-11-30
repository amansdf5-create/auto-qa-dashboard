const XLSX = require('xlsx');

function excelSerialToDate(serial) {
  // Excel base date: Dec 30, 1899
  const utc_days = Math.floor(serial - 25569);
  const utc_value = utc_days * 86400;
  const date_info = new Date(utc_value * 1000);
  return date_info.toISOString().split('T')[0];
}

const serials = ['46342', '46343', '46344', '46345', '46346', '46347', '46349', '46350', '46351', '46352', '46353', '46354', '46356'];
for (const s of serials) {
  console.log(`${s} -> ${excelSerialToDate(Number(s))}`);
}
