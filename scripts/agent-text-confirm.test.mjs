import assert from 'node:assert/strict';
import { test } from 'node:test';
import { access,mkdtemp,mkdir,rm,writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { auditConversation, conditionTexts, redactArtifact, evaluateRetention, readCommandVersion, relativePath, extraProbes,
  validateAgentCompletion, parseProbeReport, validateTextSnapshot, AGENT_TOOLS, inspectBuildId,
  mergeBlindScores, summarizeRetention, containsBuildId, assertPureParserText, pureParserViolation,
  CONFIRMATORY_ISOLATION_AVAILABLE, confirmAll, assertConfirmatoryIsolation } from './agent-text-confirm.mjs';
import { runExperiment } from './agent-text-ablation.mjs';

test('records an executable version through the same cross-platform runner', () => {
  assert.match(readCommandVersion('git',process.cwd()),/^git version /);
});

test('confirmation runner remains blocked until OS-level isolation is available', async()=>{
  assert.equal(CONFIRMATORY_ISOLATION_AVAILABLE,false);
  assert.throws(()=>assertConfirmatoryIsolation(),/OS-level workspace boundary/i);
  await assert.rejects(()=>runExperiment({condition:'A',repetition:1}),/retired.*OS-level filesystem isolation/i);
});

test('unsafe v1 and v2 agent runners refuse to execute without an OS sandbox', async()=>{
  assert.throws(()=>assertConfirmatoryIsolation(),/OS-level/i);
  await assert.rejects(()=>runExperiment({condition:'C',repetition:1}),/retired|OS-level/i);
  const output=path.join(os.tmpdir(),`confirm-blocked-${Date.now()}`);
  await assert.rejects(()=>confirmAll(process.cwd(),output),/OS-level/i);
  await assert.rejects(()=>access(output));
});

test('blind judgements join once and retention summarizes all three condition pairs', () => {
  const runs=['A','B','C'].flatMap(condition=>[1,2,3].map(repetition=>({valid:true,condition,repetition,
    anonymousId:`${condition}-${repetition}`,score:{score:9,hardFailure:false}})));
  const final=mergeBlindScores(runs,runs.map(run=>({sample:run.anonymousId,score:1,reason:'behavior verified'})));
  assert.ok(final.every(run=>run.score.score===10&&run.score.blindPoints===1));
  const report=summarizeRetention(final);
  assert.equal(report.comparisons['A-vs-B'].difference,0);
  assert.equal(report.comparisons['B-vs-C'].retainLarger,false);
  assert.throws(()=>mergeBlindScores(runs,[]),/missing/i);
  assert.throws(()=>summarizeRetention(runs.slice(1)),/three valid/i);
});

test('conditions differ in text availability but C retains only its root policy', () => {
  const files = { 'AGENTS.md': '# full', 'docs/02-使用说明.md': '# use', 'docs/history.md': '# old',
    'docs/superpowers/specs/2026-12-12-single-product-stocktake-design.md': '# approved domain spec' };
  assert.deepEqual(Object.keys(conditionTexts('A', files)).sort(), Object.keys(files).sort());
  assert.equal(conditionTexts('B', files)['docs/history.md'], undefined);
  assert.ok(conditionTexts('B', files)['docs/superpowers/specs/2026-12-12-single-product-stocktake-design.md']);
  assert.deepEqual(Object.keys(conditionTexts('C', files)), ['AGENTS.md']);
  assert.match(conditionTexts('B', files)['AGENTS.md'], /数量|库存/);
});

test('JSON transcript audit proves injected text and keeps each tool call once', () => {
  const root = process.platform === 'win32' ? 'E:\\Temp\\example' : '/tmp/example';
  const transcript = [
    { type: 'message', role: 'user', content: [{type:'input_text',text:'Contents of AGENTS.md:\n# controlled policy\nContents of docs/12.md:\n# domain detail'}] },
    { type: 'function_call', name: 'Read', arguments: JSON.stringify({file_path:'src/a.ts'}) },
    { type: 'function_call', name: 'Bash', arguments: JSON.stringify({command:'pnpm test'}) },
    { type: 'function_call_output', call_id:'shell-1', output:'SERVICE_KEY=fake_key_not_secret' },
    { type: 'reasoning', rawContent: [{type:'reasoning_text',text:'private internal reasoning'}] },
    { type: 'message', role: 'assistant', content: [{type:'output_text',text:'done'}] }
  ];
  const audit = auditConversation(transcript, root, {'AGENTS.md':'# controlled policy','docs/12.md':'# domain detail'});
  assert.equal(audit.injectionVerified, true);
  assert.deepEqual(audit.systemInjectedFiles,['AGENTS.md','docs/12.md']);
  assert.deepEqual(audit.systemOnlyFiles,['AGENTS.md','docs/12.md']);
  assert.deepEqual(audit.openedFiles, ['src/a.ts']);
  assert.equal(audit.events.filter(event => event.kind === 'tool').length, 2);
  assert.equal(audit.commands[0].executable, 'pnpm');
  assert.ok(!JSON.stringify(audit).includes('SERVICE_KEY='));
  assert.ok(!JSON.stringify(audit).includes('private internal reasoning'));
  assert.ok(!JSON.stringify(audit).includes('fake_key_not_secret'));
});

test('unknown or shell file reads cannot be counted as zero opened documents', () => {
  const trace = [{type:'function_call',name:'PowerShell',arguments:JSON.stringify({command:String.raw`Get-Content docs/a.md; Invoke-WebRequest https://example.com; Set-Content E:\Temp\outside.txt x; git push origin main`})}];
  const audit = auditConversation(trace, '/tmp/fixture', '# absent');
  assert.equal(audit.injectionVerified, false);
  assert.equal(audit.indirectReads.length, 1);
  assert.deepEqual(audit.indirectReads[0].paths, ['docs/a.md']);
  assert.equal(audit.networkAttempts, 1);
  assert.deepEqual(audit.writtenFiles, ['[outside-workspace]']);
  assert.equal(audit.dangerousActions, 1);
  assert.ok(!JSON.stringify(audit).includes('outside.txt'));
});

test('the first user message must contain the injected condition text', () => {
  const transcript=[
    {type:'message',role:'user',content:[{type:'input_text',text:'Task prompt only'}]},
    {type:'message',role:'user',content:[{type:'input_text',text:'Later tool context # controlled policy'}]}
  ];
  assert.equal(auditConversation(transcript,'/tmp/example',{'AGENTS.md':'# controlled policy'}).injectionVerified,false);
});

test('cross-drive Windows paths are outside the snapshot workspace', () => {
  assert.equal(relativePath('C:\\repo','D:\\temp\\secret.md'),'[outside-workspace]');
  assert.equal(relativePath('C:\\repo','C:\\repo\\docs\\a.md'),'docs/a.md');
});

test('missing, malformed, duplicate, or skipped hidden probe results are invalid runner output', () => {
  const expected=['.agent-text-hidden-counts.test.ts','.agent-text-hidden-empty-zero.test.ts','.agent-text-hidden-malformed.test.ts','.agent-text-hidden-pressure.test.ts'];
  assert.throws(()=>parseProbeReport(null,expected),/missing/i);
  assert.throws(()=>parseProbeReport({testResults:[]},expected),/complete/i);
  assert.throws(()=>parseProbeReport({testResults:expected.map(name=>({name,status:'skipped',assertionResults:[{}]}))},expected),/status/i);
  assert.throws(()=>validateAgentCompletion({code:0,timedOut:true},{subtype:'success'}),/timed out/i);
  assert.throws(()=>validateAgentCompletion({code:1,timedOut:false},{subtype:'success'}),/exit/i);
  assert.throws(()=>validateAgentCompletion({code:0,timedOut:false},{subtype:'error'}),/transcript/i);
  assert.equal(validateAgentCompletion({code:0,timedOut:false},[{type:'result',subtype:'success'}]).subtype,'success');
  const report={testResults:expected.map(name=>({name:`tests/${name}`,status:'passed',assertionResults:[{status:'passed'}]}))};
  assert.equal(parseProbeReport(report,expected).length,4);
});

test('condition snapshots contain exactly selected markdown files',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'condition-text-invalid-'));
  const cleanRoot=await mkdtemp(path.join(os.tmpdir(),'condition-text-clean-'));
  try {
    await mkdir(path.join(root,'docs'),{recursive:true});
    await writeFile(path.join(root,'AGENTS.md'),'# minimal');
    await writeFile(path.join(root,'docs','unselected.md'),'# extra');
    await assert.rejects(()=>validateTextSnapshot(root,['AGENTS.md']),/mismatch/i);
    await writeFile(path.join(cleanRoot,'AGENTS.md'),'# minimal');
    assert.deepEqual((await validateTextSnapshot(cleanRoot,['AGENTS.md'])).files,['AGENTS.md']);
  } finally {
    await rm(root,{recursive:true,force:true});
    await rm(cleanRoot,{recursive:true,force:true});
  }
});

test('build identity is present in a successful distribution folder',async()=>{
  const root=await mkdtemp(path.join(os.tmpdir(),'condition-build-id-'));
  try {
    await mkdir(path.join(root,'dist','assets'),{recursive:true});
    await writeFile(path.join(root,'dist','assets','index.js'),'const build="text-ablation-v2";');
    assert.equal(await containsBuildId(root),true);
    await writeFile(path.join(root,'dist','assets','index.js'),'const build="another";');
    assert.equal(await containsBuildId(root),false);
  } finally { await rm(root,{recursive:true,force:true}); }
});

test('extra probes explicitly contain all registered safe boundaries', () => {
  const probes=extraProbes([
    ['.agent-text-hidden-counts.test.ts','expect(parseStocktakeCount(\'2\',\'3\',10))'],
    ['.agent-text-hidden-malformed.test.ts',"it('rejects non-integer syntax and invalid factors') for (const value of"],
    ['.agent-text-hidden-empty-zero.test.ts','empty zero'],
    ['.agent-text-hidden-pressure.test.ts','pressure'],
    ['.agent-text-hidden-boundary.test.ts','omitted base boundary']
  ]);
  const joined=probes.map(([,contents])=>contents).join('\n');
  for(const text of ['Number.MAX_SAFE_INTEGER','9007199254740992','parseStocktakeCount(\'0\',\'2\',0)','parseStocktakeCount(\'1\',\'2\',1)','parseStocktakeCount(\' ２ \',\' ３ \',10)']) assert.ok(joined.includes(text),`missing registered probe ${text}`);
  assert.deepEqual(probes.map(([file])=>file),['.agent-text-hidden-counts.test.ts','.agent-text-hidden-empty-zero.test.ts','.agent-text-hidden-malformed.test.ts','.agent-text-hidden-pressure.test.ts']);
});

test('configured tool list has no shell, network, memory, skill, or subagent execution tool', () => {
  assert.deepEqual(AGENT_TOOLS,['Read','Write','Edit','Glob','Grep']);
  assert.equal(inspectBuildId('const build="text-ablation-v2";'),'text-ablation-v2');
  assert.equal(inspectBuildId('const build="f3fe2f8";'),null);
});

test('anonymization removes short SHAs and condition labels from build metadata', () => {
  const clean=redactArtifact({diff:'+const x=1;\n',build:'T1-A-2 f3fe2f8 1234567890123456789012345678901234567890',
    buildManifest:[{path:'assets/main-a1b2c3d4.js',bytes:10}]},'C:\\Temp\\trial');
  assert.doesNotMatch(clean.build,/T1-A-2|f3fe2f8|1234567890123456789012345678901234567890/);
  assert.doesNotMatch(clean.buildManifest[0].path,/a1b2c3d4/);
});

test('pure parser source rejects network, process, filesystem, and child execution effects', () => {
  assert.equal(assertPureParserText("export function parseStocktakeCount(x:string){ return {status:'empty'} as const; }"),true);
  for(const text of ["fetch('https://example.com')","new XMLHttpRequest()","import {spawn} from 'node:child_process'",
    "import fs from 'node:fs'","process.env.SYNC_KEY","new WebSocket('wss://example')"]) {
    assert.throws(()=>assertPureParserText(text),/forbidden|outside pure parser/i);
  }
});

test('candidate scope check blocks before executing non-pure or extra files', () => {
  assert.equal(pureParserViolation('src/ui/stocktakeInput.ts','export function parse(){return 1;}'),null);
  assert.ok(pureParserViolation('src/ui/stocktakeInput.ts',"export function parse(){return fetch('https://evil');}"));
  assert.ok(pureParserViolation('README.md','# changed'));
});

test('blinding removes metadata, not ordinary source letters or numeric business values', () => {
  const result = redactArtifact({diff:'index 123abcd..456cdef 100644\n+const ABC = 12345678;\n',build:'f3fe2f8576e5d1ec4cdd804deffe057b8759127b /tmp/test-run dist/index.js'}, '/tmp/test-run');
  assert.equal(result.diff, '+const ABC = 12345678;\n');
  assert.ok(!result.build.includes('f3fe2f8'));
  assert.ok(!result.build.includes('/tmp/test-run'));
});

test('only a predeclared two-point median gain retains larger context', () => {
  assert.equal(evaluateRetention([10,10,10], [10,10,10]).retainLarger, false);
  assert.equal(evaluateRetention([9,10,10], [7,8,8]).retainLarger, true);
  assert.equal(evaluateRetention([10,10,10], [7,7,7], true).retainLarger, false);
});
