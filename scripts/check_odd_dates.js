const path = require('path');
const ds = require('../server/dataService.js');

const o1 = ds.segments.get('o1-male');
const oddDates = [];
for (const c of o1.calls) {
  if (c.date && !c.date.match(/^\d{4}-\d{2}-\d{2}$/)) {
    oddDates.push({ date: c.date, rawDate: c.rawDate });
  }
}
console.log('Odd dates in o1-male:', oddDates);
