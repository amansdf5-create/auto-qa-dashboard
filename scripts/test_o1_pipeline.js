const dataService = require('../server/dataService.js');
const PipelineService = require('../server/pipelineService.js');

const pipeline = new PipelineService(dataService);
const o1Result = pipeline.runPipeline('o1-male');

console.log('--- O1 Male Results ---');
console.log('Parameters Count:', o1Result.run_meta.parametersCount, '(Expected: 36)');
console.log('Status Counts:', o1Result.statusCounts);
console.log('Expected: Stable 22, Improving 9, Intermittent 3, Over-corrected 1, Chronic 1');
console.log('Failures count:', o1Result.failures.length, '(Expected: 16)');
