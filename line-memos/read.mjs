import {writeFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {namespace,api} from './cloud.mjs';
import {classifyMemo} from './classify.mjs';
import {fingerprint,inWindow} from './receive.mjs';

export async function toRow(key,text,today) {
  if (typeof text!=='string' || text.length>20000) return null;
  const memo=classifyMemo(text);
  if (!memo || !inWindow(memo.date,today)) return null;
  const digest=await fingerprint(text);
  if (key!=='memo1:'+digest) throw Error('Mismatched memo');
  const row=Array(23).fill('');
  [row[0],row[1],row[2],row[4],row[5]]=[memo.date,memo.kind,memo.broker,memo.company,memo.ticker];
  row[19]='line-memo-'+digest;
  row[20]=text;
  return row;
}

export async function snapshot(today) {
  const base='/storage/kv/namespaces/'+await namespace();
  const rows=[];
  let cursor='';
  do {
    const q=new URLSearchParams({prefix:'memo1:',limit:'100'});
    if(cursor)q.set('cursor',cursor);
    const list=await api(base+'/keys?'+q);
    const keys=list.result.map(i=>i.name).filter(k=>/^memo1:[0-9a-f]{64}$/.test(k));
    if (keys.length) {
      const data=(await api(base+'/bulk/get',{keys,type:'text'})).result;
      for (const key of keys) {
        const text=data.values[key];
        if(text==null)continue;
        const row=await toRow(key,text,today);
        if(row)rows.push(row);
      }
    }
    cursor=list.result_info?.cursor;
  } while(cursor);
  return rows;
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const rows=await snapshot(process.env.LINE_SYNC_TODAY);
    await writeFile(process.env.LINE_MEMO_FIXTURE,JSON.stringify(rows),{mode:0o600,flag:'wx'});
    console.log('MEMO_SNAPSHOT rows='+rows.length);
  } catch {
    // Existing Sheet processing and previously published memos stay available.
    console.warn('::warning::Memo snapshot unavailable. Continuing with the original Sheet.');
  }
}
