import test from 'node:test';
import assert from 'node:assert/strict';
import { notify } from './notify.mjs';
test('alerts are opt-in, private and fail closed without exposing credentials', async () => {
 const env={SOLSAVER_ALERT_CHAT:'123',TELEGRAM_BOT_TOKEN:'123:'+'a'.repeat(24)};
 let calls=0;
 const send=async (_,o)=>{
 calls++;
 assert.equal(o.redirect,'error');
 assert.match(JSON.parse(o.body).text,/Wallet #2 /);
 return {ok:true,json:async()=>({ok:true,result:{chat:{type:'private',id:123}}})};
 };
 await notify(1,{},send);
 await assert.rejects(notify(1,{...env,SOLSAVER_ALERT_CHAT:'-123'},send));
 await notify(1,env,send);
 assert.equal(calls,1);
 await assert.rejects(notify(1,env,async()=>{throw Error(env.TELEGRAM_BOT_TOKEN)}),/^Error: Private alert failed/);
});
