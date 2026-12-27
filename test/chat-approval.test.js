import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {classifyOrderReply,needsClarification} from '../src/chat.js';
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

test('vague-request guard preserves contextual edits, approvals, and constrained surprise requests',()=>{
  assert.equal(needsClarification('make it three',null,true,false),false);
  assert.equal(needsClarification('yes',null,true,false),false);
  assert.equal(c.findFoodRequest('surprise me with veg under 300'),null);
  assert.equal(needsClarification('surprise me with veg under 300',null,false,false),false);
});

test('pending order state machine places approved orders without consulting a confirmation-looping LLM',async()=>{
  const commerce=createServer(app);
  await new Promise(resolve=>commerce.listen(0,'127.0.0.1',resolve));
  const originalToLocaleTimeString=Date.prototype.toLocaleTimeString;
  Date.prototype.toLocaleTimeString=function(locale,options){
    if(options?.timeZone==='Asia/Kolkata')return'12:00:00';
    return originalToLocaleTimeString.call(this,locale,options);
  };
  const base=`http://127.0.0.1:${commerce.address().port}`;
  app.locals.commerceApiUrl=base;

  let llmCalls=0;
  const systemPrompts=[];
  const llmMessages=[];
  const llm=createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const messages=JSON.parse(raw).messages;
    llmMessages.push(messages);
    const last=messages[messages.length-1];
    const lastUser=messages.filter(item=>item.role==='user').pop();
    systemPrompts.push(messages.find(item=>item.role==='system')?.content||'');
    llmCalls++;
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    if(last.role==='user'&&/surprise me with veg under (?:10|500)/i.test(last.content)){
      const profileCity=messages.find(item=>item.role==='system')?.content.match(/"city":"([^"]+)"/)?.[1];
      const city=/under 10/i.test(last.content)?'Pune':profileCity||'Bengaluru';
      const call={index:0,id:`call-search-${llmCalls}`,type:'function',function:{name:'search_restaurants',arguments:JSON.stringify({city})}};
      res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}]})}\n\n`);
    }else if(last.role==='user'&&/order something spicy under 300/i.test(last.content)){
      const call={index:0,id:`call-search-${llmCalls}`,type:'function',function:{name:'search_restaurants',arguments:JSON.stringify({city:'Bengaluru',maxPrice:300,vegOnly:true,maxEta:30})}};
      res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}]})}\n\n`);
    }else if(last.role==='tool'&&last.name==='search_restaurants'){
      const restaurants=JSON.parse(last.content).restaurants||[];
      const calls=restaurants.slice(0,3).map((restaurant,index)=>({
        index,id:`call-menu-${llmCalls}-${index}`,type:'function',
        function:{name:'get_menu',arguments:JSON.stringify({restaurantId:restaurant.id})}
      }));
      if(calls.length)
        res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:calls},finish_reason:'tool_calls'}]})}\n\n`);
      else
        res.write(`data: ${JSON.stringify({choices:[{delta:{content:'No restaurants found.'},finish_reason:'stop'}]})}\n\n`);
    }else if(last.role==='tool'&&last.name==='get_menu'&&
      /^(?:surprise me with veg under 500|order something spicy under 300)/i.test(lastUser?.content||'')){
      const dish=messages.filter(item=>item.role==='tool'&&item.name==='get_menu')
        .map(item=>JSON.parse(item.content).dishes?.[0])
        .find(Boolean);
      if(dish){
        const call={index:0,id:`call-add-${llmCalls}`,type:'function',function:{name:'add_to_cart',arguments:JSON.stringify({dishId:dish.id,quantity:1})}};
        res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}]})}\n\n`);
      }else{
        res.write(`data: ${JSON.stringify({choices:[{delta:{content:'No safe dish found.'},finish_reason:'stop'}]})}\n\n`);
      }
    }else if(last.role==='tool'&&last.name==='add_to_cart'&&
      /^(?:surprise me with veg under 500|order something spicy under 300)/i.test(lastUser?.content||'')){
      const call={index:0,id:`call-preview-${llmCalls}`,type:'function',function:{name:'preview_order',arguments:'{}'}};
      res.write(`data: ${JSON.stringify({choices:[{delta:{tool_calls:[call]},finish_reason:'tool_calls'}]})}\n\n`);
    }else if(last.role==='user'){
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

    const vagueToken=c.createUser({diet:'veg',allergens:[],city:'Delhi'});
    const vague=await postChat(vagueToken,'something nice');
    const vagueText=await vague.text();
    assert.match(vagueText,/What kind of dish or cuisine would you like\?/);
    assert.equal(llmCalls,4);
    assert.equal(Object.keys(c.db.orders).length,2);

    const noMatchToken=c.createUser({diet:'veg',allergens:[],city:'Pune',budget:500});
    const noMatch=await postChat(noMatchToken,'order paneer biryani');
    const noMatchText=await noMatch.text();
    const noMatchEvents=eventsFrom(noMatchText);
    assert.match(noMatchText,/could not find a safe match/i);
    assert.match(noMatchText,/Pune/i);
    assert.match(noMatchText,/alternative|different dish or cuisine/i);
    assert.ok(noMatchEvents.some(event=>event.type==='no_safe_match'));
    const openPuneCount=c.search(c.userFor(`Bearer ${noMatchToken}`),{city:'Pune'}).restaurants.filter(item=>item.open).length;
    assert.ok(openPuneCount>0);
    assert.equal(noMatchEvents.filter(event=>event.type==='tool_start'&&event.name==='get_menu').length,openPuneCount);
    assert.equal(noMatchEvents.some(event=>event.type==='tool_start'&&event.name==='add_to_cart'),false);
    assert.equal(llmCalls,4);
    assert.deepEqual(c.view(c.userFor(`Bearer ${noMatchToken}`)).items,[]);

    const ambiguousYes=await postChat(noMatchToken,'yes');
    const ambiguousYesText=await ambiguousYes.text();
    assert.match(ambiguousYesText,/name a dish or cuisine/i);
    assert.match(ambiguousYesText,/not added anything/i);
    assert.equal(eventsFrom(ambiguousYesText).some(event=>event.type==='tool_start'&&event.name==='add_to_cart'),false);
    assert.equal(llmCalls,4);
    assert.deepEqual(c.view(c.userFor(`Bearer ${noMatchToken}`)).items,[]);

    const allergyToken=c.createUser({diet:'veg',allergens:['soy'],city:'Pune',budget:500});
    const allergyResponse=await postChat(allergyToken,'Chinese food');
    const allergyText=await allergyResponse.text();
    assert.match(allergyText,/could not find a safe match/i);
    assert.match(allergyText,/diet|allergen/i);
    assert.match(allergyText,/different dish or cuisine|search another option/i);
    assert.equal(eventsFrom(allergyText).some(event=>event.type==='tool_start'&&event.name==='add_to_cart'),false);
    assert.equal(llmCalls,4);
    assert.deepEqual(c.view(c.userFor(`Bearer ${allergyToken}`)).items,[]);

    const emptyCityToken=c.createUser({diet:'veg',allergens:[],city:'Nowhere',budget:500});
    const emptyCity=await postChat(emptyCityToken,'order paneer biryani');
    const emptyCityText=await emptyCity.text();
    const emptyCityEvents=eventsFrom(emptyCityText);
    assert.match(emptyCityText,/could not find a restaurant/i);
    assert.equal(emptyCityEvents.some(event=>event.type==='no_safe_match'),false);
    assert.ok(emptyCityEvents.some(event=>event.type==='discovery_unavailable'));
    assert.equal(llmCalls,4);

    const surpriseToken=c.createUser({diet:'veg',allergens:[],city:'Pune',budget:500});
    const surprise=await postChat(surpriseToken,'surprise me with veg under 10');
    const surpriseText=await surprise.text();
    const surpriseEvents=eventsFrom(surpriseText);
    assert.match(surpriseText,/could not find a safe match|could not verify a safe match/i);
    assert.ok(surpriseEvents.filter(event=>event.type==='tool_start'&&event.name==='search_restaurants').length<=1);
    assert.ok(surpriseEvents.filter(event=>event.type==='tool_start'&&event.name==='get_menu').length<=3);
    assert.equal(surpriseEvents.some(event=>event.type==='tool_start'&&event.name==='add_to_cart'),false);
    assert.equal(llmCalls<=6,true);
    assert.deepEqual(c.view(c.userFor(`Bearer ${surpriseToken}`)).items,[]);

    const probeToken=c.createUser({diet:'veg',allergens:[],city:'Bengaluru',budget:500});
    const probeUser=c.userFor(`Bearer ${probeToken}`);
    const chooseCity=['Bengaluru','Delhi','Hyderabad','Mumbai','Pune'].find(city=>
      c.search(probeUser,{city}).restaurants.filter(restaurant=>restaurant.open).slice(0,3).some(restaurant=>
        c.menu(probeUser,{restaurantId:restaurant.id}).dishes.some(dish=>
          dish.available&&dish.blockedReason===null&&dish.price<=500
        )
      )
    );
    assert.ok(chooseCity,'Expected at least one city to have an open safe dish for the alternative-choice check');
    const chooseToken=c.createUser({diet:'veg',allergens:[],city:chooseCity,budget:500});
    const choose=await postChat(chooseToken,'surprise me with veg under 500');
    const chooseText=await choose.text();
    const chooseEvents=eventsFrom(chooseText);
    assert.equal(chooseText.includes('What kind of dish or cuisine would you like?'),false);
    assert.ok(chooseEvents.some(event=>event.type==='tool_result'&&event.name==='add_to_cart'&&!event.isError));
    assert.ok(chooseEvents.some(event=>event.type==='order_preview'));
    const chosenCart=c.view(c.userFor(`Bearer ${chooseToken}`));
    assert.equal(chosenCart.items.length,1);
    assert.ok(chosenCart.total<=500);
    assert.equal(Object.keys(c.db.orders).length,2);

    const constrainedToken=c.createUser({diet:'veg',allergens:['peanut'],city:'Bengaluru',budget:500});
    const constrained=await postChat(constrainedToken,'order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian');
    const constrainedText=await constrained.text();
    const constrainedEvents=eventsFrom(constrainedText);
    assert.match(constrainedText,/Preview ready/);
    assert.equal(constrainedEvents.some(event=>event.type==='no_safe_match'),false);
    assert.ok(constrainedEvents.some(event=>event.type==='order_preview'));
    const constrainedAdd=constrainedEvents.find(event=>event.type==='tool_start'&&event.name==='add_to_cart');
    assert.ok(constrainedAdd);
    const selectedDish=c.menu(c.userFor(`Bearer ${constrainedToken}`),{
      restaurantId:constrainedEvents.find(event=>event.type==='tool_start'&&event.name==='get_menu')?.arguments.restaurantId
    }).dishes.find(dish=>dish.id===constrainedAdd.arguments.dishId);
    assert.ok(selectedDish?.available);
    assert.equal(selectedDish?.blockedReason,null);
    assert.ok(selectedDish?.price<=300);
    assert.equal(c.view(c.userFor(`Bearer ${constrainedToken}`)).items.length,1);
    assert.equal(Object.keys(c.db.orders).length,2);
    assert.match(systemPrompts[systemPrompts.length-1],/authorize you to select one safe matching dish.*prepare a cart preview/i);

    const cities=['Bengaluru','Delhi','Hyderabad','Mumbai','Pune'];
    let eggConflictCity=null;
    for(const city of cities){
      const probeToken=c.createUser({diet:'veg',allergens:['egg'],city,budget:1000});
      const probeUser=c.userFor(`Bearer ${probeToken}`);
      const hasConflict=c.search(probeUser,{city}).restaurants.filter(item=>item.open).some(restaurant=>
        c.menu(probeUser,{restaurantId:restaurant.id}).dishes.some(dish=>
          /egg fried rice/i.test(dish.name)
        )
      );
      if(hasConflict){eggConflictCity=city;break;}
    }
    assert.ok(eggConflictCity,'Expected an open restaurant with an egg-fried-rice allergen conflict');
    const eggToken=c.createUser({diet:'veg',allergens:['egg'],city:eggConflictCity,budget:1000});
    const callsBeforeEgg=llmCalls;
    const eggResponse=await postChat(eggToken,'order egg fried rice');
    const eggText=await eggResponse.text();
    const eggEvents=eventsFrom(eggText);
    const expectedOpenCount=c.search(c.userFor(`Bearer ${eggToken}`),{city:eggConflictCity}).restaurants.filter(item=>item.open).length;
    assert.equal(eggEvents.filter(event=>event.type==='tool_start'&&event.name==='get_menu').length,expectedOpenCount);
    assert.match(eggText,/egg|allergen/i);
    assert.match(eggText,/could not find a safe match/i);
    assert.equal(eggEvents.some(event=>event.type==='tool_start'&&event.name==='add_to_cart'),false);
    assert.equal(llmCalls,callsBeforeEgg);

    let safeCandidate=null;
    for(const city of cities){
      const probeToken=c.createUser({diet:'veg',allergens:[],city,budget:5000});
      const probeUser=c.userFor(`Bearer ${probeToken}`);
      for(const restaurant of c.search(probeUser,{city}).restaurants.filter(item=>item.open)){
        const dish=c.menu(probeUser,{restaurantId:restaurant.id}).dishes.find(item=>
          item.available&&item.blockedReason===null&&item.price<=5000
        );
        if(dish){safeCandidate={city,dish};break;}
      }
      if(safeCandidate)break;
    }
    assert.ok(safeCandidate,'Expected at least one open safe menu item');
    const safeToken=c.createUser({diet:'veg',allergens:[],city:safeCandidate.city,budget:5000});
    await (await postChat(safeToken,`order ${safeCandidate.dish.name}`)).text();
    const modelMessages=llmMessages[llmMessages.length-1];
    const menuReplies=modelMessages.filter(item=>item.role==='tool'&&item.name==='get_menu');
    const cityOpenCount=c.search(c.userFor(`Bearer ${safeToken}`),{city:safeCandidate.city}).restaurants.filter(item=>item.open).length;
    assert.ok(menuReplies.length<cityOpenCount);
    assert.ok(menuReplies.every(item=>JSON.parse(item.content).dishes.length<=4));
    assert.ok(menuReplies.every(item=>!item.content.includes('description')));
    assert.match(modelMessages.find(item=>item.role==='system').content,/Server-checked safe matching dishes/);
  }finally{
    Date.prototype.toLocaleTimeString=originalToLocaleTimeString;
    if(old.base===undefined)delete process.env.LLM_BASE_URL;else process.env.LLM_BASE_URL=old.base;
    if(old.key===undefined)delete process.env.LLM_API_KEY;else process.env.LLM_API_KEY=old.key;
    if(old.model===undefined)delete process.env.LLM_MODEL;else process.env.LLM_MODEL=old.model;
    await Promise.all([new Promise(resolve=>commerce.close(resolve)),new Promise(resolve=>llm.close(resolve))]);
  }
});
