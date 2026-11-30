const path = require('path');
const ds = require('../server/dataService.js');

const presales = ds.segments.get('presales-male');
console.log('Last 5 calls in presales-male:');
presales.calls.slice(-5).forEach(c => {
  console.log(`Call ID: ${c.id}, date: ${c.date}, rawDate: ${c.rawDate}, auditor: ${c.auditor}`);
  console.log('  Params:', Object.keys(c.params).map(k => `${k}: [auto=${c.params[k].auto}, man=${c.params[k].manual}]`).slice(0, 4));
});
