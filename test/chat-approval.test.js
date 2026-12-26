import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {classifyOrderReply} from '../src/chat.js';
import {app} from '../src/server.js';
import * as c from '../src/core.js';

function eventsFrom(text){
  return text.split(/\r?\n\r?\n/).flatMap(block=>{
    const line=block.split(/\r?\n/).find(item=>item.startsWith('data:'));
    if(!line)return[];
    try{return[JSON.parse(line.slice(5).trim())];}catch{return[];}
  });
}

test('order replies recognize explicit approval and cancellation forms',()=>{
  for(const message of ['yes','yes,place it','yes, place it','confirm','I approve the order'])
    assert.equal(classifyOrderReply(message),'approve',message);
  for(const message of ['no','cancel'])
    assert.equal(classifyOrderReply(message),'cancel',message);
  assert.equal(classifyOrderReply('Show me the preview'),'show_preview');
  assert.equal(classifyOrderReply('make it three'),'other');
});

test('pending order state machine places approved orders without consulting a confirmation-looping LLM',async()=>{
  const commerce=createServer(app);
  await new Promise(resolve=>commerce.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${commerce.address().port}`;
  app.locals.commerceApiUrl=base;

  let llmCalls=0;
  const llm=createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const messages=JSON.parse(raw).messages;
    const last=messages[messages.length-1];
    llmCalls++;
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    if(last.role==='user'){
      const call={index:0,id:`call-preview-${llmCalls}`,type:'function',function:{name:'preview_order',arguments:'{}'}};
      res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}]})}\n\n`);
    }else{
      res.write(`data: ${JSON.stringify({choices:[{delta:{content:'Please confirm the order.'},finish_reason:'stop'}]})}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>llm.listen(0,'127.0.0.1',resolve));
  const old={base:process.env.LLM_BASE_URL,key:process.env.LLM_API_KEY,model:process.env.LLM_MODEL};
  process.env.LLM_BASE_URL=`http://127.0.0.1:${llm.address().port}/v1`;
  process.env.LLM_API_KEY='test-only';
  process.env.LLM_MODEL='test-model';

  try{
    for(const key of ['users','tokens','carts','orders','confirms'])c.db[key]={};
    const postChat=(token,message)=>fetch(`${base}/api/chat`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({message})});
    const overToken=c.createUser({diet:'veg',allergens:[],city:'Mumbai',budget:500,address:'Test'});
    c.addToCart(c.userFor(`Bearer ${overToken}`),{dishId:'D2127',quantity:2});

    const first=await postChat(overToken,'buy these');
    const firstText=await first.text();
    assert.equal(first.status,200);
    assert.match(firstText,/"total":644/);
    assert.match(firstText,/Preview ready/);
    assert.equal(llmCalls,1);
    assert.equal(Object.keys(c.db.orders).length,0);
    const initialPreview=eventsFrom(firstText).find(event=>event.type==='order_preview');
    assert.ok(initialPreview?.confirmationId);

    const shownPreview=await postChat(overToken,'Show me the preview');
    const shownPreviewText=await shownPreview.text();
    assert.match(shownPreviewText,/Total: ₹644/);
    assert.equal(llmCalls,1);

    const firstApproval=await postChat(overToken,'yes,place it');
    const warning=await firstApproval.text();
    assert.equal(firstApproval.status,200);
    assert.match(warning,/A second approval is required/);
    assert.equal(llmCalls,1);
    assert.equal(Object.keys(c.db.orders).length,0);
    const approvalEvents=eventsFrom(warning);
    const firstPlaceAttempt=approvalEvents.find(event=>event.type==='tool_result'&&event.name==='place_order');
    const secondApprovalEvent=approvalEvents.find(event=>event.type==='approval_required');
    assert.equal(firstPlaceAttempt.isError,true);
    assert.equal(firstPlaceAttempt.result.askUserAgain,true);
    assert.equal(firstPlaceAttempt.result.total,644);
    assert.notEqual(firstPlaceAttempt.result.confirmationId,initialPreview.confirmationId);
    assert.equal(c.db.confirms[initialPreview.confirmationId],undefined);
    assert.equal(secondApprovalEvent.confirmationId,firstPlaceAttempt.result.confirmationId);
    assert.equal(c.db.confirms[secondApprovalEvent.confirmationId].user,c.userFor(`Bearer ${overToken}`).id);

    const secondApproval=await postChat(overToken,'yes');
    const placedText=await secondApproval.text();
    assert.equal(secondApproval.status,200);
    assert.match(placedText,/Order placed\. Order ID:/);
    assert.match(placedText,/Status: PLACED/);
    assert.equal(llmCalls,1);
    const secondApprovalToolCall=eventsFrom(placedText).find(event=>event.type==='tool_start'&&event.name==='place_order');
    assert.equal(secondApprovalToolCall.arguments.confirmationId,secondApprovalEvent.confirmationId);
    assert.equal(secondApprovalToolCall.arguments.confirmedOverLimit,true);
    const overOrder=Object.values(c.db.orders).find(order=>order.user===c.userFor(`Bearer ${overToken}`).id);
    assert.equal(overOrder.total,644);

    const normalToken=c.createUser({diet:'veg',allergens:[],city:'Mumbai',budget:500,address:'Test'});
    c.addToCart(c.userFor(`Bearer ${normalToken}`),{dishId:'D2127',quantity:1});
    const normalPreview=await postChat(normalToken,'buy one');
    await normalPreview.text();
    assert.equal(llmCalls,2);
    const normalApproval=await postChat(normalToken,'I approve the order');
    const normalPlaced=await normalApproval.text();
    assert.match(normalPlaced,/Order placed\. Order ID:/);
    assert.equal(llmCalls,2);
    const normalOrder=Object.values(c.db.orders).find(order=>order.user===c.userFor(`Bearer ${normalToken}`).id);
    assert.equal(normalOrder.total,322);

    const cancelToken=c.createUser({diet:'veg',allergens:[],city:'Mumbai',budget:500,address:'Test'});
    c.addToCart(c.userFor(`Bearer ${cancelToken}`),{dishId:'D2127',quantity:1});
    await (await postChat(cancelToken,'buy one')).text();
    assert.equal(llmCalls,3);
    const canceled=await postChat(cancelToken,'cancel');
    assert.match(await canceled.text(),/pending preview is canceled/i);
    assert.equal(Object.keys(c.db.orders).length,2);
    assert.equal(llmCalls,3);

    const changedToken=c.createUser({diet:'veg',allergens:[],city:'Mumbai',budget:500,address:'Test'});
    c.addToCart(c.userFor(`Bearer ${changedToken}`),{dishId:'D2127',quantity:1});
    await (await postChat(changedToken,'buy one')).text();
    assert.equal(llmCalls,4);
    const cartChange=await fetch(`${base}/api/cart`,{
      method:'PUT',
      headers:{Authorization:`Bearer ${changedToken}`,'Content-Type':'application/json'},
      body:JSON.stringify({dishId:'D2127',quantity:2})
    });
    assert.equal(cartChange.status,200);
    const staleApproval=await postChat(changedToken,'yes');
    assert.match(await staleApproval.text(),/cart changed after the preview/i);
    assert.equal(Object.keys(c.db.orders).length,2);
    assert.equal(llmCalls,4);
  }finally{
    if(old.base===undefined)delete process.env.LLM_BASE_URL;else process.env.LLM_BASE_URL=old.base;
    if(old.key===undefined)delete process.env.LLM_API_KEY;else process.env.LLM_API_KEY=old.key;
    if(old.model===undefined)delete process.env.LLM_MODEL;else process.env.LLM_MODEL=old.model;
    await Promise.all([new Promise(resolve=>commerce.close(resolve)),new Promise(resolve=>llm.close(resolve))]);
  }
});
