#!/usr/bin/env node
// A local, synthetic fixture only. Node 24; no package install, service, or credentials.
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync, existsSync, copyFileSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
const [kind, binary, dest, allowSha] = process.argv.slice(2);
const known = {
  '6bc4bd7f30d40f678491edff3aa3b0f83fed13164778f2305e38f202ffc6936b': '0.552.0',
  'd61a2a8ca8631297b0c8c8cb09e4fc193b0e14e47e62b984028508ecd6ef15ea': '0.553.0'
};
if(!['reference','profiles'].includes(kind)||!binary||!dest){
  console.error('node prove.mjs reference|profiles /path/to/sigma.cjs NEW_OUTPUT_DIR [TRUSTED_CANDIDATE_SHA256]');
  process.exit(2);
}
const digest = data => createHash('sha256').update(data).digest('hex');
const hash = path => digest(readFileSync(path));
const cli = resolve(binary), cliSha = hash(cli);
if (!known[cliSha] && cliSha !== allowSha) throw new Error('Unrecognized CLI: supply an independently trusted digest.');
const out=resolve(dest);
mkdirSync(out); // Refuse prior runs, even if they look empty.
const work = mkdtempSync(join(out,'.run-'));
const env = { PATH:process.env.PATH, LANG:'C.UTF-8', HOME:work, XDG_CONFIG_HOME:join(work,'config'),
  XDG_CACHE_HOME:join(work,'cache'), XDG_STATE_HOME:join(work,'state'), TMPDIR:work };
if (process.env.SIGMA_CHROMIUM) env.SIGMA_CHROMIUM=resolve(process.env.SIGMA_CHROMIUM);
const root=dirname(fileURLToPath(import.meta.url)), source = join(root,'fixtures',kind==='reference'?'inline-reference.json':'output-profiles.json');
const json = file => JSON.parse(readFileSync(file,'utf8'));
const pretty = value => JSON.stringify(value,null,2)+'\n';
const record = (name,data) => writeFileSync(join(out,name),data);
const report = { schemaVersion:1, kind, at:new Date().toISOString(), platform:process.platform, arch:process.arch, node:process.version,
  cliSha, scriptSha:hash(fileURLToPath(import.meta.url)), fixtureSha:hash(source), status:'INCONCLUSIVE', checks:[], outputs:{}, artifacts:{} };
const scrub = text => String(text).replaceAll(work,'<run>').replaceAll(cli,'<cli>').replaceAll(out,'<evidence>')
  .replaceAll(env.SIGMA_CHROMIUM||'<unset-browser>','<browser>').replaceAll(root,'<kit>').replaceAll(process.cwd(),'<cwd>');
const transcript = [];
function check(name,truth){ report.checks.push({name,ok:Boolean(truth)}); }
function need(truth,message){ if(!truth) throw new Error(message); }
function run(program,args) {
  const r=spawnSync(program,args,{cwd:work,env,encoding:'utf8',maxBuffer:24*1024*1024,timeout:300000});
  transcript.push({command:[basename(program),...args].map(scrub),exit:r.status,stdout:scrub(r.stdout??''),stderr:scrub(r.stderr??'')});
  need(!r.error && r.status !== null,'process failed: '+(r.error?.message||r.signal));
  return r;
}
function sigma(args,expectOk=true) {
  const r=run(process.execPath,[cli,...args]), j=JSON.parse(r.stdout);
  if(expectOk) need(r.status===0 && j.ok===true, args.slice(0,2).join(' ')+': '+(j.error?.code||'not ok'));
  return {status:r.status,...j};
}
const full=file=>sigma(['local','read',file,'--full']).data;
function make(file, seed){
  const name=file+'.json';
  writeFileSync(join(work,name),pretty(seed));
  return sigma(['local','create',file,'--input-file',name]).data;
}
function keep(file,name=file){
  copyFileSync(join(work,file),join(out,name));report.artifacts[name]=hash(join(out,name));
}
function reference(){
  const filename='lesson.sigma', abs=join(work,filename), seed=json(source);
  make(filename,seed); const before=full(filename), original=hash(abs);
  const expected=[{type:'text',text:'次に'},seed.content[0].children[1]];
  need(isDeepStrictEqual(before.document.content,seed.content)&&isDeepStrictEqual(json(abs).content,seed.content),'seed normalization mismatch');
  const update=(text,revision)=>['local','call',filename,'edit_text','--input',JSON.stringify({expectedRevision:revision,edit:{action:'update',blockId:'p_verify',text}})];
  const args=update('次に鉄則1',before.file.revision);
  const dry = sigma([...args,'--dry-run']);
  const plan=dry.data.draft.operations[0].replacementBlock.children;
  check('dry-run: file bytes and revision unchanged',hash(abs)===original && full(filename).file.revision===before.file.revision);
  check('dry-run: same reference and span',isDeepStrictEqual(plan,expected));
  const applied=sigma(args); const after=full(filename), disk=json(abs), saved=hash(abs);
  check('save and fresh read: revision agrees and changes',applied.data.revision===after.file.revision && after.file.revision!==before.file.revision);
  check('fresh read: expected text',after.document.content[0].children.map(n=>n.text).join('')==='次に鉄則1');
  check('disk vs independent CLI read',isDeepStrictEqual(disk.content,after.document.content));
  check('disk: text span and target ID retained',isDeepStrictEqual(disk.content[0].children,expected));
  check('other blocks and identities retained',disk.content.length===1 && disk.docId===seed.docId && disk.content[0].id==='p_verify');
  keep(filename,'saved.sigma');
  const stale=sigma(update('最初に鉄則1',before.file.revision),false);
  check('stale write fails without mutation',stale.status===1 && stale.error?.code==='REVISION_MISMATCH' && hash(abs)===saved);
  // Recreate the original so even the old binary faces the same ambiguous edit with a reference present.
  const second='ambiguous.sigma';make(second,seed); const prev=full(second), orig=hash(join(work,second));
  const replacement=update('次に補足2',prev.file.revision);replacement[2]=second;
  const reject=sigma(replacement,false);
  check('ambiguous rewrite: refusal names affected text',reject.status===1 && reject.ok===false && reject.error?.message?.includes('鉄則1'));
  check('ambiguous rewrite: same bytes and revision',orig===hash(join(work,second)) && full(second).file.revision===prev.file.revision);
  keep(second);
  report.outputs={seed:before.document.content[0].children,draft:plan,saved:disk.content[0].children,
    referenceCount:disk.content[0].children.filter(c=>c.reference).length,stale:stale.error?.code||'accepted',
    ambiguous:reject.error?.code||'accepted',beforeHash:original,savedHash:saved};
}
function profiles(){
  const seed=json(source), question='QSPARK', marks={a:'ANSKITE',b:'ANSWAVE'};
  const pdfRoles=['student','teacher','answerBook'];
  function matches(text,profile,mark){
    const s=text.normalize('NFKC').replace(/\s+/gu,'');
    const count = key => s.split(key).length-1;
    return count(question)===(profile==='answerBook'?0:1) &&
      count(mark)===(profile==='student'?0:1) && Object.values(marks).filter(m=>m!==mark).every(k=>!s.includes(k));
  }
  const poppler=run('pdftoppm',['-v']);
  need(poppler.status===0,'pdftoppm unavailable');
  report.rasterizer=poppler.stderr.split('\n')[0]||poppler.stdout.split('\n')[0];
  for (const [id,mark] of Object.entries(marks)){
    const doc=structuredClone(seed);
    doc.content[0].solution[0].children[0].text=doc.content[0].solution[0].children[0].text.replace(marks.a,mark);
    const file=id+'.sigma';make(file,doc);const original=hash(join(work,file));
    check(id+': fixture contains answer on disk',json(join(work,file)).content[0].solution[0].children[0].text.includes(mark));
    keep(file);
    for(const profile of pdfRoles){
      const stem=id+'-'+profile, filePdf=stem+'.pdf', img=stem+'.png';
      const res=sigma(['local','pdf',file,filePdf,'--output-profile',profile]).data;
      check(stem+': CLI profile, page count and B5 size',res.outputProfile===profile&&res.pageCount===1&&res.pageWidthMm===182&&res.pageHeightMm===257);
      const extract=run('pdftotext',['-layout',filePdf,'-']);
      need(extract.status===0,'pdftotext failed');
      const pages=extract.stdout.split('\f'); if(pages.at(-1)?.trim()==='')pages.pop();
      check(stem+': independent single page and role markers',pages.length===1&&matches(extract.stdout,profile,mark));
      const image=run('pdftoppm',['-r','120','-singlefile','-png',filePdf,stem]);
      const raw=run('pdftoppm',['-r','120','-singlefile',filePdf,stem]);
      need(raw.status===0 && existsSync(join(work,stem+'.ppm')),'raw page extraction failed');
      need(image.status===0&&existsSync(join(work,img)),'pdftoppm failed');
      keep(filePdf);keep(img);
      report.outputs[stem]={text:extract.stdout.trim(),imageHash:report.artifacts[img],rgbHash:hash(join(work,stem+'.ppm')),pdfHash:report.artifacts[filePdf],bytes:res.bytes};
    }
    check(id+': export leaves source unchanged',hash(join(work,file))===original);
    check(id+': mislabeled teacher text rejected by student test',!matches(report.outputs[id+'-teacher'].text,'student',mark));
  }
  for(const role of pdfRoles){
    const a=report.outputs['a-'+role].rgbHash,b=report.outputs['b-'+role].rgbHash;
    check(role+': changing only solution marker changes visible pixels iff expected',(a===b)===(role==='student'));
  }
  check('mislabeled teacher image rejected by student pair',report.outputs['a-teacher'].rgbHash!==report.outputs['b-student'].rgbHash);
}
try {
  const d=sigma(['doctor']);report.version=d.version;
  need(d.runtime?.major===24&&!d.authConfig?.tokenConfigured,'expected Node 24 and an isolated tokenless environment');
  need(!known[cliSha]||known[cliSha]===d.version,'version/digest mismatch');
  if(kind==='profiles'){
    need(d.chromium?.available&&d.pdfAssets?.available,'Chromium and native PDF renderer required');
    report.browser=run(d.chromium.executable,['--version']).stdout.trim();
    profiles();
  } else { reference(); }
  report.status=report.checks.some(c=>!c.ok)?'FAIL':'PASS';
} catch (err) {
  report.error=scrub(err.message);
} finally {
  record('commands.json',pretty(transcript));
  report.artifacts['commands.json']=hash(join(out,'commands.json'));
  try{rmSync(work,{recursive:true,force:false});report.cleanup=!existsSync(work);}
  catch(err){report.cleanup=false;report.cleanupError=scrub(err.message);}
  report.evidenceSurvived=Object.entries(report.artifacts).every(([n,h])=>existsSync(join(out,n))&&hash(join(out,n))===h);
  if(!report.cleanup||!report.evidenceSurvived)report.status='INCONCLUSIVE';
  record('report.json',pretty(report));
}
console.log(pretty({status:report.status,version:report.version,kind,checks:report.checks.length,
  failed:report.checks.filter(c=>!c.ok),cleanup:report.cleanup,evidenceSurvived:report.evidenceSurvived,error:report.error}));
process.exitCode=report.status==='PASS'?0:report.status==='FAIL'?1:2;
