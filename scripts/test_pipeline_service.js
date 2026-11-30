const path = require('path');
const dataService = require('../server/dataService.js');
const PipelineService = require('../server/pipelineService.js');

const pipeline = new PipelineService(dataService);

console.log('Testing Pipeline for PC Male...');
const pcResult = pipeline.runPipeline('pc-male');

console.log('--- PC Male Results ---');
console.log('Distinct Calls:', pcResult.run_meta.distinctCalls, '(Expected: ~2388)');
console.log('Parameters Count:', pcResult.run_meta.parametersCount, '(Expected: 49)');
console.log('Status Counts:', pcResult.statusCounts);
console.log('Expected Status Counts: Stable 23, Improving 12, Chronic 5, Regressing 3, Over-corrected 2, Intermittent 2, Low sample 2');

console.log('\nTone in param_status:');
const toneParam = pcResult.param_status.find(p => p.param.toLowerCase() === 'tone');
if (toneParam) {
  console.log({
    param: toneParam.param,
    Sep_recall: toneParam.Sep_recall !== null ? (toneParam.Sep_recall * 100).toFixed(1) + '%' : null,
    Sep_spec: toneParam.Sep_specificity !== null ? (toneParam.Sep_specificity * 100).toFixed(1) + '%' : null,
    Oct_spec: toneParam.Oct_specificity !== null ? (toneParam.Oct_specificity * 100).toFixed(1) + '%' : null,
    overall_status: toneParam.overall_status,
    action: toneParam.action
  });
}

console.log('\nFailures count:', pcResult.failures.length);
console.log('Sample failure:', pcResult.failures[0]);
console.log('Repetitive All Weeks count:', pcResult.repetitive_all_weeks.length);
