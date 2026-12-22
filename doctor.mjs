import {lstat,realpath} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {win32 as path} from 'node:path';
import {inspectBinding} from './index.mjs';

const options=process.argv.slice(2);
const take=flag=>options.filter(x=>x===flag).length===1?options[options.indexOf(flag)+1]:null;
const appId=take('--app-id'),stateDir=take('--state-dir');
if(options.length!==4||!appId||!stateDir){
  console.error('用法：node doctor.mjs --app-id <应用 ID> --state-dir <绝对本机目录>');
  process.exitCode=2;
}else{
  const checks={windows:process.platform==='win32',node:Number(process.versions.node.split('.')[0])>=24,
    sdkInstalled:false,bindingVerified:false,protectedFilePresent:false,liveFeishu:'未检查',nativeModel:'未检查'};
  try{createRequire(import.meta.url).resolve('@larksuiteoapi/node-sdk'); checks.sdkInstalled=true;}catch{}
  try{
    const b=await inspectBinding({appId,stateDir});
    checks.bindingVerified=true;
    const p=path.join(b.stateDir,'secret.dpapi');
    const s=await lstat(p);
    const canonical=(await realpath(p)).replace(/^\\\\\?\\/u,'').toLowerCase();
    checks.protectedFilePresent=s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size>=32&&s.size<=16_384&&canonical===p.toLowerCase();
  }catch{}
  console.log(JSON.stringify(checks));
  if(!checks.windows||!checks.node||!checks.sdkInstalled||!checks.bindingVerified||!checks.protectedFilePresent)process.exitCode=1;
}
