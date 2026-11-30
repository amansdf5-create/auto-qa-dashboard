const dataService = require('./server/dataService');
const fs = require('fs');

async function check() {
  const seg = dataService.getSegmentFullData('o3-male');
  console.log('O3 Male segment totalCalls:', seg.calls.length);
  console.log('Available months in O3 Male:', seg.availableMonths);
  console.log('Parameters in O3 Male (first 5):', seg.parameters.slice(0, 5));
}
check();
