import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {app} from '../src/server.js';
import {compactResult,needsClarification} from '../src/chat.js';
import * as c from '../src/core.js';

test('vague requests clarify but actionable constraints and existing context proceed',()=>{
  assert.equal(needsClarification('something nice',null,false,false),true);
  assert.equal(needsClarification('something spicy under 300',null,false,false),false);
  assert.equal(needsClarification('make it two',null,false,false),true);
  assert.equal(needsClarification('make it two',null,true,false),false);
});

test('generic cuisine requests resolve and retain safe affordable menu alternatives',()=>{
  const request=c.findFoodRequest('a dessert under 150');
  assert.deepEqual(request,{cuisine:'desserts'});
  const menu={open:true,dishes:[
    {id:'D1',name:'Fruit Custard',price:124,available:true,blockedReason:null},
    {id:'D2',name:'Rasmalai',price:100,available:true,blockedReason:'allergen'},
    {id:'D3',name:'Chocolate Brownie',price:99,available:true,blockedReason:'diet'},
    {id:'D4',name:'Gulab Jamun',price:148,available:true,blockedReason:null},
    {id:'D5',name:'Fruit Custard',price:151,available:true,blockedReason:null}
  ]};
  const compact=compactResult('get_menu',menu,request.dishQuery,'a dessert under 150',500);
  assert.deepEqual(compact.dishes.map(dish=>dish.id),['D1','D4']);
});

test('LLM menu copies prioritize requested dishes and prices after safety filtering',()=>{
  const dishes=[
    {id:'D1',name:'Paneer Curry',price:100,available:true,blockedReason:null},
    {id:'D2',name:'Paneer Tikka',price:200,available:true,blockedReason:null},
    {id:'D3',name:'Paneer Masala',price:300,available:true,blockedReason:null},
    {id:'D4',name:'Paneer Korma',price:360,available:true,blockedReason:null},
    {id:'D5',name:'Paneer Bhurji',price:400,available:true,blockedReason:null},
    {id:'D6',name:'Paneer Special',price:90,available:true,blockedReason:'allergen'},
    {id:'D7',name:'Paneer Combo',price:80,available:false,blockedReason:null},
    {id:'D8',name:'Masala Dosa',price:50,available:true,blockedReason:null},
    {id:'D9',name:'Paneer Feast',price:550,available:true,blockedReason:null}
  ];
  const menu={open:true,dishes};
  const compact=compactResult('get_menu',menu,'paneer','paneer under 500',600);
  assert.equal(menu.dishes.length,9);
  assert.deepEqual(compact.dishes.map(dish=>dish.id),['D1','D2','D3','D4']);
  assert.ok(compact.dishes.every(dish=>dish.available&&dish.blockedReason===null&&dish.price<=500));
});

test('Gemini tool metadata is retained and every streamed call is answered',async()=>{
  const commerce=createServer(app);
  await new Promise(resolve=>commerce.listen(0,'127.0.0.1',resolve));
  const commerceUrl=`http://127.0.0.1:${commerce.address().port}`;
  app.locals.commerceApiUrl=commerceUrl;
  const seen=[];
  const requestBodies=[];
  const llmRequestStarts=[];
  const llm=createServer(async(req,res)=>{
    llmRequestStarts.push(Date.now());
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const requestBody=JSON.parse(raw);
    requestBodies.push(requestBody);
    const messages=requestBody.messages;
    const last=messages[messages.length-1];
    const lastUser=messages.filter(item=>item.role==='user').pop();
    seen.push(messages);

    if(last.role==='user'&&last.content==='trigger error'){
      res.writeHead(400,{'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'invalid mock request',echo:'test-llm-key'}));
    }
    if(last.role==='user'&&last.content==='usage unsupported'&&requestBody.stream_options){
      res.writeHead(400,{'Content-Type':'application/json'});
      return res.end(JSON.stringify({error:'stream_options include_usage is not supported'}));
    }

    res.writeHead(200,{'Content-Type':'text/event-stream'});
    if(lastUser?.content==='six tool rounds'){
      const priorCalls=messages.flatMap(item=>item.role==='assistant'?item.tool_calls||[]:[])
        .filter(call=>call.id.startsWith('round-limit-'));
      if(priorCalls.length<6){
        const call={index:0,id:`round-limit-${priorCalls.length+1}`,type:'function',function:{name:'view_cart',arguments:'{}'}};
        res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}]})}\n\n`);
      }else{
        res.write(`data: ${JSON.stringify({choices:[{delta:{content:'Completed after six tool rounds.'},finish_reason:'stop'}]})}\n\n`);
      }
    }else if(last.role==='user'&&last.content==='signature call'){
      const first={index:0,id:'signature-call',type:'function',vendor_metadata:{source:'gemini'},function:{name:'view_',arguments:'{' }};
      const next={index:0,extra_content:{google:{other:'kept'}},function:{name:'cart',arguments:'}'}};
      res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[first],extra_content:{google:{thought_signature:'signature-stays-exact'}}},finish_reason:null}]})}\n\n`);
      res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[next]},finish_reason:null}]})}\n\n`);
      res.write(`data: ${JSON.stringify({choices:[{delta:{},finish_reason:'tool_calls'}]})}\n\n`);
    }else if(last.role==='user'&&last.content==='menu compact'){
      const call={index:0,id:'menu-compact-call',type:'function',function:{name:'get_menu',arguments:'{"restaurantId":"R001"}'}};
      res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}]})}\n\n`);
    }else if(last.role==='user'&&last.content==='paced call'){
      const call={index:0,id:'paced-call',type:'function',function:{name:'view_cart',arguments:'{}'}};
      res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}]})}\n\n`);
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
    }else if(last.role==='user'&&last.content==='usage stream'){
      res.write(`data: ${JSON.stringify({choices:[{delta:{content:'Usage captured.'},finish_reason:'stop'}]})}\n\n`);
      res.write(`data: ${JSON.stringify({choices:[],usage:{prompt_tokens:17,completion_tokens:3,total_tokens:20}})}\n\n`);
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
    const sendAs=async(authToken,message,extraHeaders={})=>fetch(`${commerceUrl}/api/chat`,{
      method:'POST',
      headers:{Authorization:`Bearer ${authToken}`,'Content-Type':'application/json',...extraHeaders},
      body:JSON.stringify({message})
    });
    const send=message=>sendAs(token,message);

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

    const menuToken=c.createUser({diet:'veg',allergens:['peanut'],city:'Bengaluru',budget:500});
    response=await sendAs(menuToken,'menu compact');
    assert.equal(response.status,200);
    const menuStream=await response.text();
    const menuHistory=requestBodies.filter(body=>
      body.messages.some(item=>item.role==='user'&&item.content==='menu compact')
    ).pop().messages;
    const menuCall=menuHistory.flatMap(item=>item.role==='assistant'?item.tool_calls||[]:[])
      .find(call=>call.function.name==='get_menu'&&JSON.parse(call.function.arguments).restaurantId==='R001');
    const llmMenu=JSON.parse(menuHistory.find(item=>item.role==='tool'&&item.tool_call_id===menuCall.id).content);
    assert.equal(llmMenu.dishes.length,4);
    assert.ok(llmMenu.dishes.every(dish=>dish.available&&dish.blockedReason===null&&dish.price<=500));
    assert.deepEqual(llmMenu.dishes.map(dish=>dish.price),[228,286,286,286]);
    const menuEvents=menuStream.split(/\r?\n\r?\n/).flatMap(block=>{
      const line=block.split(/\r?\n/).find(item=>item.startsWith('data:'));
      if(!line)return[];
      try{return[JSON.parse(line.slice(5).trim())];}catch{return[];}
    });
    const fullTraceMenu=menuEvents.find(event=>event.type==='tool_result'&&event.name==='get_menu'&&event.toolCallId===menuCall.id);
    assert.equal(fullTraceMenu.result.dishes.length,25);
    assert.ok(fullTraceMenu.result.dishes.some(dish=>dish.blockedReason!==null));

    const pacedToken=c.createUser({diet:'veg',allergens:[],city:'Bengaluru'});
    const pacedRequestIndex=llmRequestStarts.length;
    response=await sendAs(pacedToken,'paced call',{'X-Eval-Paced':'true'});
    assert.equal(response.status,200);
    const pacedStream=await response.text();
    assert.ok(llmRequestStarts[pacedRequestIndex+1]-llmRequestStarts[pacedRequestIndex]>=4500);
    assert.ok(pacedStream.includes('"type":"rate_limit_wait"'));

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

    response=await send('usage stream');
    assert.equal(response.status,200);
    const usageStream=await response.text();
    assert.ok(requestBodies.some(body=>body.stream_options?.include_usage===true));
    assert.match(usageStream,/"type":"usage","usage":\{"prompt_tokens":17,"completion_tokens":3,"total_tokens":20\}/);

    response=await send('usage unsupported');
    assert.equal(response.status,200);
    assert.match(await response.text(),/Recovered\./);
    const usageFallback=requestBodies.filter(body=>
      body.messages.some(item=>item.role==='user'&&item.content==='usage unsupported')
    );
    assert.equal(usageFallback.length,2);
    assert.equal(usageFallback[0].stream_options.include_usage,true);
    assert.equal(usageFallback[1].stream_options,undefined);

    const roundToken=c.createUser({diet:'veg',allergens:[],city:'Bengaluru'});
    response=await fetch(`${commerceUrl}/api/chat`,{
      method:'POST',
      headers:{Authorization:`Bearer ${roundToken}`,'Content-Type':'application/json'},
      body:JSON.stringify({message:'six tool rounds'})
    });
    assert.equal(response.status,200);
    const roundStream=await response.text();
    assert.match(roundStream,/Completed after six tool rounds/);
    assert.match(roundStream,/"round":6/);
    const finalRoundRequest=requestBodies.filter(body=>
      body.messages.some(item=>item.role==='user'&&item.content==='six tool rounds')
    ).pop();
    const roundCalls=finalRoundRequest.messages.flatMap(item=>item.role==='assistant'?item.tool_calls||[]:[])
      .filter(call=>call.id.startsWith('round-limit-'));
    assert.equal(roundCalls.length,6);

    response=await send('I want Mysore Masala Dosa');
    const discoveryStream=await response.text();
    assert.equal(response.status,200);
    assert.match(discoveryStream,/search_restaurants/);
    assert.match(discoveryStream,/get_menu/);
    assert.match(discoveryStream,/Mysore Masala Dosa/);
    const discoveryHistory=seen.find(history=>history.some(item=>item.role==='user'&&item.content==='I want Mysore Masala Dosa'));
    const searchCall=discoveryHistory.flatMap(item=>item.tool_calls||[]).find(call=>call.function.name==='search_restaurants');
    assert.deepEqual(JSON.parse(searchCall.function.arguments),{city:'Bengaluru'});
    assert.equal(discoveryHistory.flatMap(item=>item.tool_calls||[]).filter(call=>call.function.name==='get_menu').length,0);
    assert.equal(discoveryHistory.some(item=>item.role==='tool'&&item.name==='get_menu'),false);
    assert.match(discoveryHistory.find(item=>item.role==='system').content,/Server-checked safe matching dishes/);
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
