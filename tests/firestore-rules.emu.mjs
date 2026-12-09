// Firestore 규칙 시험 (에뮬레이터 필요). firestore-rules.yml이 배포 전에 실행함.
// 앱이 실제로 쓰는 모양(묶음 400개 불러오기·동기화 트랜잭션·삭제 표시)은 통과, 이상한 쓰기는 거절되는지 확인.
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { doc, setDoc, writeBatch, serverTimestamp, runTransaction, getDoc, Timestamp } from 'firebase/firestore';
const env = await initializeTestEnvironment({ projectId: 'demo-bl', firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url),'utf8'), host:'127.0.0.1', port:8085 } });
const A = env.authenticatedContext('alice').firestore(), B = env.authenticatedContext('bob').firestore(), X = env.authenticatedContext('eve').firestore();
const fid='ABCDEFGHJK';
let ok=0, bad=0; const t=async(n,p,want)=>{ try{ await (want?assertSucceeds(p):assertFails(p)); ok++; console.log('OK ',n);}catch(e){bad++; console.log('FAIL',n,e.message)} };
const meta={baby:{name:'x',birth:'2026-01-01'},items:['feed'],gaps:{'2026-12-01':'slept'}};
await t('create family', setDoc(doc(A,'families',fid),{createdBy:'alice',createdAt:serverTimestamp(),meta,mu:serverTimestamp(),mby:'alice'}),true);
await t('member', setDoc(doc(A,'families',fid,'members','alice'),{joinedAt:serverTimestamp()}),true);
await t('bob join', setDoc(doc(B,'families',fid,'members','bob'),{joinedAt:serverTimestamp()}),true);
await t('member extra field', setDoc(doc(X,'families',fid,'members','eve'),{joinedAt:serverTimestamp(),junk:'x'.repeat(1000)}),false);
// 앱과 같은 batch: 기록 + meta
let b=writeBatch(A); b.set(doc(A,'families',fid,'events','e1'),{id:'e1',type:'feed',sub:'formula',start:1,ml:120,by:'alice',u:serverTimestamp(),del:false,tags:['a'],note:'메모'}); b.update(doc(A,'families',fid),{meta,mu:serverTimestamp(),mby:'alice'});
await t('normal batch', b.commit(), true);
await t('delete mark', setDoc(doc(B,'families',fid,'events','e1'),{id:'e1',u:serverTimestamp(),del:true,by:'bob'}),true);
await t('dose number', setDoc(doc(A,'families',fid,'events','m1'),{id:'m1',type:'health',sub:'med',dose:2.5,start:1,end:null,by:'alice',u:serverTimestamp(),del:false}),true);
// 대량: 삐요로그 같은 400개 한 번에
b=writeBatch(A); for(let i=0;i<400;i++) b.set(doc(A,'families',fid,'events','p'+i),{id:'p'+i,type:'feed',sub:'breastL',start:i,end:i+1,src:'piyolog',by:'alice',u:serverTimestamp(),del:false});
await t('bulk 400', b.commit(), true);
// 트랜잭션 경로 (동기화 버튼)
await t('transaction', runTransaction(A, async tx=>{ await tx.get(doc(A,'families',fid,'events','t1')); tx.set(doc(A,'families',fid,'events','t1'),{id:'t1',type:'sleep',start:5,end:null,by:'alice',u:serverTimestamp(),del:false}); }), true);
// 공격
await t('future u', setDoc(doc(A,'families',fid,'events','f1'),{id:'f1',type:'feed',start:1,by:'alice',u:Timestamp.fromMillis(Date.now()+1e10),del:false}),false);
await t('by other', setDoc(doc(A,'families',fid,'events','f2'),{id:'f2',type:'feed',start:1,by:'bob',u:serverTimestamp(),del:false}),false);
await t('id mismatch', setDoc(doc(A,'families',fid,'events','f3'),{id:'zz',type:'feed',start:1,by:'alice',u:serverTimestamp(),del:false}),false);
await t('huge note', setDoc(doc(A,'families',fid,'events','f4'),{id:'f4',type:'feed',start:1,note:'x'.repeat(6000),by:'alice',u:serverTimestamp(),del:false}),false);
await t('family junk field', setDoc(doc(A,'families',fid),{createdBy:'alice',junk:'x'},{merge:true}),false);
await t('meta junk key', setDoc(doc(A,'families',fid),{meta:{...meta,junk:1}},{merge:true}),false);
await t('non member write', setDoc(doc(X,'families',fid,'events','f5'),{id:'f5',type:'feed',start:1,by:'eve',u:serverTimestamp(),del:false}),false);
await t('read ok', getDoc(doc(B,'families',fid,'events','e1')), true);
console.log('pass',ok,'fail',bad); await env.cleanup(); process.exit(bad?1:0);
