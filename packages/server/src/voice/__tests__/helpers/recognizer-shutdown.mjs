// Runs only the built speech module. Stand-in paths and process interception are confined to each child.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import childProcess, { fork } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { once } from 'node:events';
import { setTimeout as pause } from 'node:timers/promises';
import { strict as assert } from 'node:assert';

if (process.argv[2] === 'worker') {
  const origin = '/opt/homebrew/bin/whisper-server';
  const exists = fs.existsSync;
  fs.existsSync = file => file === origin || exists(file);
  const spawn = childProcess.spawn;
  childProcess.spawn = (file, argv, opts) => {
    assert.equal(file, origin);
    const child = spawn(process.execPath, ['-e', "require('http').createServer((q,s)=>s.end('{}')).listen("+Number(argv[argv.indexOf('--port')+1])+",'127.0.0.1');process.on('SIGTERM',()=>{});"], opts);
    child.once("spawn", () => process.send(child.pid));
    return child;
  };
  syncBuiltinESMExports();
  const base = pathToFileURL(path.resolve('src/voice') + '/');
  const models = await import(new URL('model-manager.ts', base));
  const file = models.whisperPath('base.en');
  assert.ok(file.startsWith(process.env.DOJO_HOME + '/'));
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'fixture');
  global.fetch = async () => { throw Error('Network disabled'); };
  process.on('SIGTERM',()=>process.exit(0));
  process.on('message', m => {
    if (m === 'crash') throw Error('synthetic uncaught exception');
    if (m === 'exit') process.exit(0);
  });
  const stt = await import(new URL('stt-service.ts',base));
  await stt.ensureSttReady('base.en');
} else {
  for (const how of ['exit','SIGTERM','crash']) {
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'voice-check-'));
    const worker=fork(fileURLToPath(import.meta.url), ['worker'], { env:{...process.env,HOME:dir,DOJO_HOME:dir},silent:true });
    let pid;
    try {
      const end=once(worker,'exit');
      const msg=await Promise.race([once(worker,'message'),end.then(()=>{ throw Error('worker exited early'); }),pause(8000,undefined,{ref:false}).then(()=>{throw Error('no child');})]);
      pid=msg[0];
      assert.ok(Number.isSafeInteger(pid) && pid>1);
      await pause(300);
      process.kill(pid,0);
      if(how==='SIGTERM')worker.kill('SIGTERM');else worker.send(how);
      const [code]=await end;
      assert.equal(code,how==='crash'?1:0);
      await pause(400);
      try { process.kill(pid,0); process.kill(pid,'SIGKILL'); assert.fail('Orphaned listener'); } catch(e) { assert.equal(e.code,'ESRCH'); }
      console.log('PASS, no test child left while starting:',how);
    } finally {
      if (worker.exitCode===null && worker.signalCode===null) worker.kill('SIGKILL');
      if (pid && worker.exitCode===null) {try {process.kill(pid,'SIGKILL');} catch {}}
      fs.rmSync(dir,{recursive:true,force:true});
    }
  }
}
