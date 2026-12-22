import {execFile} from 'node:child_process';
import {lstat,realpath} from 'node:fs/promises';
import {win32 as path} from 'node:path';
import {promisify} from 'node:util';

const runFile=promisify(execFile);
const WINDOWS='C:\\Windows';
const POWERSHELL=path.join(WINDOWS,'System32','WindowsPowerShell','v1.0','powershell.exe');
const HIDDEN=/[\x00-\x1f\x7f]/u;
const cleanPath=p=>typeof p==='string'&&/^[A-Za-z]:\\/u.test(p)&&!p.includes('/')&&
  !HIDDEN.test(p)&&path.normalize(p)===p&&path.parse(p).root!==p&&!p.endsWith('\\');
const same=(a,b)=>a.replace(/^\\\\\?\\/u,'').toLowerCase()===b.toLowerCase();
const unavailable=()=>new Error('feishu_secret_unavailable');
const READ=[
  "$ErrorActionPreference='Stop'",
  "Import-Module -Name (Join-Path $PSHOME 'Modules\\Microsoft.PowerShell.Security\\Microsoft.PowerShell.Security.psd1')",
  "$raw=[IO.File]::ReadAllText($env:CAST_FEISHU_SECRET_FILE).Trim()",
  "if($raw.Length -lt 32 -or $raw.Length -gt 8192 -or $raw.Length % 2 -or $raw -notmatch '^[0-9a-fA-F]+$'){throw 'Invalid protected secret'}",
  "$secure=Microsoft.PowerShell.Security\\ConvertTo-SecureString -String $raw",
  "$ptr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)",
  "try{[Console]::Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr))}finally{[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr);$secure.Dispose()}"
].join('\n');

export async function trustedFeishuStateDir(stateDir){
  try{
    if(process.platform!=='win32'||!cleanPath(stateDir))throw unavailable();
    const info=await lstat(stateDir);
    if(!info.isDirectory()||info.isSymbolicLink()||!same(await realpath(stateDir),stateDir))
      throw unavailable();
    return stateDir;
  }catch{throw unavailable();}
}

/** Read an explicitly selected current-user DPAPI record; never expose PowerShell output or errors. */
export async function readFeishuSecret({stateDir,signal}={}){
  try{
    signal?.throwIfAborted();
    const root=process.env.SystemRoot??process.env.SYSTEMROOT;
    if(typeof root!=='string'||!same(root,WINDOWS))throw unavailable();
    const folder=await trustedFeishuStateDir(stateDir),file=path.join(folder,'secret.dpapi');
    const info=await lstat(file);
    if(!info.isFile()||info.isSymbolicLink()||info.size<32||info.size>16384||!same(await realpath(file),file))
      throw unavailable();
    signal?.throwIfAborted();
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
      /^(systemroot|windir|userprofile|appdata|localappdata|temp|tmp)$/iu.test(key)));
    const {stdout}=await runFile(POWERSHELL,['-NoLogo','-NoProfile','-NonInteractive','-Command',READ],
      {cwd:folder,env:{...env,CAST_FEISHU_SECRET_FILE:file},shell:false,windowsHide:true,
       signal,timeout:10_000,maxBuffer:2048,encoding:'utf8'});
    if(typeof stdout!=='string'||!/^[\x21-\x7e]{8,512}$/u.test(stdout)||signal?.aborted)
      throw unavailable();
    return stdout;
  }catch{throw unavailable();}
}
