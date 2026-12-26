import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {app} from '../src/server.js';
import * as c from '../src/core.js';

test('Gemini tool metadata is retained and every streamed call is answered',async()=>{
  const commerce=createServer(app);
  await new Promise(resolve=>commerce.listen(0,'127.0.0.1',resolve));
  const commerceUrl=`http://127.0.0.1:${commerce.address().port}`;
  app.locals.commerceApiUrl=commerceUrl;
  const seen=[];
  const llm=createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const messages=JSON.parse(raw).messages;
    const last=messages[messages.length-1];
    seen.push(messages);

    if(last.role==='user'&&last.content==='trigger error'){
      res.writeHead(400,{'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'invalid mock request',echo:'test-llm-key'}));
    }

    res.writeHead(200,{'Content-Type':'text/event-stream'});
    if(last.role==='user'&&last.content==='signature call'){
      const first={index:0,id:'signature-call',type:'function',vendor_metadata:{source:'gemini'},function:{name:'view_',arguments:'{' }};
      const next={index:0,extra_content:{google:{other:'kept'}},function:{name:'cart',arguments:'}'}};
      res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[first],extra_content:{google:{thought_signature:'signature-stays-exact'}}},finish_reason:null}]})}\n\n`);
      res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[next]},finish_reason:null}]})}\n\n`);
      res.write(`data: ${JSON.stringify({choices:[{delta:{},finish_reason:'tool_calls'}]})}\n\n`);
    }else if(last.role==='user'&&last.content==='parallel calls'){
      const deltas=[
        {index:0,id:'parallel-a',type:'function',function:{name:'add_to_',arguments:'{"dishId":"D0001",'}},
        {index:0,id:'parallel-a',function:{name:'cart',arguments:'"quantity":1}'}},
        {index:0,id:'parallel-b',type:'function',function:{name:'add_to_',arguments:'{"dishId":"D0005",'}},
        {index:0,id:'parallel-b',function:{name:'cart',arguments:'"quantity":2}'}}
      ];
      for(const[index,call]of deltas.entries()){
        const extra_content=index===0?{google:{thought_signature:'parallel-a-signature'}}:
          index===2?{google:{thought_signature:'parallel-b-signature'}}:undefined;
        res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[call],...(extra_content?{extra_content}:{})},finish_reason:null}]})}\n\n`);
      }
      res.write(`data: ${JSON.stringify({choices:[{delta:{},finish_reason:'tool_calls'}]})}\n\n`);
    }else if(last.role==='user'&&last.content==='malformed call'){
      const call={index:0,id:'malformed-call',type:'function',function:{name:'view_cart',arguments:'{"broken":'}};
      res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}]})}\n\n`);
    }else{
      res.write(`data: ${JSON.stringify({choices:[{delta:{content:'Recovered.'},finish_reason:'stop'}]})}\n\n`);
    }
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve=>llm.listen(0,'127.0.0.1',resolve));
  const old={base:process.env.LLM_BASE_URL,key:process.env.LLM_API_KEY,model:process.env.LLM_MODEL};
  process.env.LLM_BASE_URL=`http://127.0.0.1:${llm.address().port}/v1`;
  process.env.LLM_API_KEY='test-llm-key';
  process.env.LLM_MODEL='test-model';
  try{
    for(const key of ['users','tokens','carts','orders','confirms'])c.db[key]={};
    const token=c.createUser({diet:'veg',allergens:[],city:'Bengaluru'});
    const send=async message=>fetch(`${commerceUrl}/api/chat`,{
      method:'POST',
      headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},
      body:JSON.stringify({message})
    });

    let response=await send('signature call');
    assert.equal(response.status,200);
    await response.text();
    const signatureHistory=seen.find(history=>history.some(item=>item.role==='assistant'&&item.tool_calls));
    const assistant=signatureHistory.find(item=>item.role==='assistant'&&item.tool_calls);
    const signatureCall=assistant.tool_calls[0];
    const system=signatureHistory.find(item=>item.role==='system').content;
    assert.match(system,/"city":"Bengaluru"/);
    assert.match(system,/"diet":"veg"/);
    assert.match(system,/"allergens":\[\]/);
    assert.match(system,/"budget":500/);
    assert.equal(signatureCall.extra_content.google.thought_signature,'signature-stays-exact');
    assert.equal(signatureCall.extra_content.google.other,'kept');
    assert.deepEqual(signatureCall.vendor_metadata,{source:'gemini'});
    assert.ok(signatureHistory.some(item=>item.role==='tool'&&item.tool_call_id===signatureCall.id));

    response=await send('malformed call');
    assert.equal(response.status,200);
    await response.text();
    const malformedHistory=seen.find(history=>history.some(item=>item.role==='assistant'&&item.tool_calls?.some(call=>call.id==='malformed-call')));
    const malformedCall=malformedHistory.flatMap(item=>item.role==='assistant'?item.tool_calls||[]:[]).find(call=>call.id==='malformed-call');
    assert.equal(malformedCall.function.arguments,'{}');
    assert.ok(malformedHistory.some(item=>item.role==='tool'&&item.tool_call_id==='malformed-call'));
    assert.match(malformedHistory.find(item=>item.role==='tool'&&item.tool_call_id==='malformed-call').content,/JSON/);

    const logged=[];
    const originalError=console.error;
    console.error=(...values)=>logged.push(values.join(' '));
    try{
      response=await send('trigger error');
      assert.equal(response.status,200);
      assert.match(await response.text(),/LLM request failed with status 400/);
    }finally{
      console.error=originalError;
    }
    assert.ok(logged.some(line=>line.includes('invalid mock request')));
    assert.ok(logged.every(line=>!line.includes('test-llm-key')));

    response=await send('retry after error');
    assert.equal(response.status,200);
    assert.match(await response.text(),/Recovered\./);
    const recoveryHistory=seen[seen.length-1];
    for(let i=0;i<recoveryHistory.length;i++){
      const item=recoveryHistory[i];
      if(item.role!=='assistant'||!item.tool_calls)continue;
      for(const call of item.tool_calls)
        assert.ok(recoveryHistory.slice(i+1).some(reply=>reply.role==='tool'&&reply.tool_call_id===call.id),`No tool response for ${call.id}`);
    }

    response=await send('parallel calls');
    assert.equal(response.status,200);
    await response.text();
    const parallelHistory=seen.find(history=>history.some(item=>item.role==='assistant'&&item.tool_calls?.some(call=>call.id==='parallel-a')));
    const parallelCalls=parallelHistory.flatMap(item=>item.role==='assistant'?item.tool_calls||[]:[]).filter(call=>call.id.startsWith('parallel-'));
    assert.equal(parallelCalls.length,2);
    assert.deepEqual(parallelCalls.map(call=>call.id),['parallel-a','parallel-b']);
    assert.deepEqual(parallelCalls.map(call=>call.function.name),['add_to_cart','add_to_cart']);
    assert.deepEqual(parallelCalls.map(call=>JSON.parse(call.function.arguments)),[
      {dishId:'D0001',quantity:1},
      {dishId:'D0005',quantity:2}
    ]);
    assert.equal(parallelCalls[0].extra_content.google.thought_signature,'parallel-a-signature');
    assert.equal(parallelCalls[1].extra_content.google.thought_signature,'parallel-b-signature');
    for(const call of parallelCalls)
      assert.equal(parallelHistory.filter(item=>item.role==='tool'&&item.tool_call_id===call.id).length,1);

    response=await send('I want Mysore Masala Dosa');
    const discoveryStream=await response.text();
    assert.equal(response.status,200);
    assert.match(discoveryStream,/search_restaurants/);
    assert.match(discoveryStream,/get_menu/);
    assert.match(discoveryStream,/Mysore Masala Dosa/);
    const discoveryHistory=seen.find(history=>history.some(item=>item.role==='user'&&item.content==='I want Mysore Masala Dosa'));
    const searchCall=discoveryHistory.flatMap(item=>item.tool_calls||[]).find(call=>call.function.name==='search_restaurants');
    assert.deepEqual(JSON.parse(searchCall.function.arguments),{city:'Bengaluru'});
    assert.equal(discoveryHistory.flatMap(item=>item.tool_calls||[]).filter(call=>call.function.name==='get_menu').length,1);
    for(const call of discoveryHistory.flatMap(message=>message.role==='assistant'?message.tool_calls||[]:[])){
      if(['search_restaurants','get_menu'].includes(call.function.name))
        assert.equal(call.extra_content.google.thought_signature,'skip_thought_signature_validator');
    }
  }finally{
    if(old.base===undefined)delete process.env.LLM_BASE_URL;else process.env.LLM_BASE_URL=old.base;
    if(old.key===undefined)delete process.env.LLM_API_KEY;else process.env.LLM_API_KEY=old.key;
    if(old.model===undefined)delete process.env.LLM_MODEL;else process.env.LLM_MODEL=old.model;
    await Promise.all([new Promise(resolve=>commerce.close(resolve)),new Promise(resolve=>llm.close(resolve))]);
  }
});
