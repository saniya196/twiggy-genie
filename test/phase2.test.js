import test from 'node:test';
import assert from 'node:assert/strict';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {app} from '../src/server.js';
import * as c from '../src/core.js';

let server;
let base;

test.before(async()=>{
  await new Promise(resolve=>{server=app.listen(0,resolve);});
  base=`http://127.0.0.1:${server.address().port}`;
  app.locals.commerceApiUrl=base;
});

test.after(async()=>{
  await new Promise(resolve=>server.close(resolve));
});

test.beforeEach(()=>{
  for(const key of ['users','tokens','carts','orders','confirms'])c.db[key]={};
  c.save();
});

async function api(path,{token,method='GET',body}={}){
  const response=await fetch(base+path,{method,headers:{...(token?{Authorization:`Bearer ${token}`}:{}) ,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const data=await response.json();
  return {response,data};
}

async function signup(profile){
  const result=await api('/api/signup',{method:'POST',body:{email:`u${cryptoRandom()}@test.local`,password:'test',profile}});
  assert.equal(result.response.status,200);
  return result.data.token;
}

function cryptoRandom(){return Math.random().toString(36).slice(2);}

async function connectMcp(token,name='mcp-security-test'){
  const transport=new StreamableHTTPClientTransport(new URL(base+'/mcp'),{
    requestInit:{headers:{Authorization:`Bearer ${token}`}}
  });
  const client=new Client({name,version:'1.0.0'},{capabilities:{}});
  await client.connect(transport);
  return client;
}

async function expectToolError(client,name,args,pattern){
  let result;
  try{
    result=await client.callTool({name,arguments:args});
  }catch(error){
    if(pattern)assert.match(error.message,pattern);
    return error.message;
  }
  assert.equal(result.isError,true,`${name} unexpectedly succeeded`);
  const message=result.content?.map(item=>item.text||'').join('\n')||'';
  if(pattern)assert.match(message,pattern);
  return message;
}

async function callTool(client,name,args={}){
  const result=await client.callTool({name,arguments:args});
  assert.equal(result.isError,undefined,`${name}: ${result.content?.map(item=>item.text||'').join('\n')}`);
  return result.structuredContent;
}

test('allergen variants normalize at sign-up and cart',async()=>{
  assert.equal(c.normalizeAllergen('peanuts'),'peanut');
  assert.equal(c.normalizeAllergen('tree nuts'),'tree_nut');
  assert.equal(c.normalizeAllergen('tree_nut'),'tree_nut');

  const peanutToken=await signup({diet:'veg',allergens:['peanuts'],city:'Bengaluru'});
  let result=await api('/api/cart',{token:peanutToken,method:'POST',body:{dishId:'D0010',quantity:1}});
  assert.equal(result.response.status,400);
  assert.match(result.data.error,/allergens/i);

  const treeToken=await signup({diet:'veg',allergens:['tree nuts'],city:'Bengaluru'});
  result=await api('/api/cart',{token:treeToken,method:'POST',body:{dishId:'D0003',quantity:1}});
  assert.equal(result.response.status,400);
  assert.match(result.data.error,/allergens/i);
});

test('veg and eggetarian users may order Jain veg dishes, but egg dishes remain egg',async()=>{
  for(const diet of ['veg','eggetarian']){
    const token=await signup({diet,allergens:[],city:'Bengaluru'});
    const result=await api('/api/cart',{token,method:'POST',body:{dishId:'D0003',quantity:1}});
    assert.equal(result.response.status,200);
  }

  const eggToken=await signup({diet:'veg',allergens:[],city:'Delhi'});
  const egg=await api('/api/cart',{token:eggToken,method:'POST',body:{dishId:'D0056',quantity:1}});
  assert.equal(egg.response.status,400);
  assert.match(egg.data.error,/diet/i);
});

test('opening hours use IST and close after midnight',()=>{
  assert.equal(c.openAt({is_open:true,opens:'22:00',closes:'02:00'},'23:30'),true);
  assert.equal(c.openAt({is_open:true,opens:'22:00',closes:'02:00'},'01:30'),true);
  assert.equal(c.openAt({is_open:true,opens:'22:00',closes:'02:00'},'12:00'),false);
  assert.equal(c.openAt({is_open:false,opens:'00:00',closes:'23:59'},'12:00'),false);
});

test('restaurant descriptions never reach search or menu responses',async()=>{
  const token=await signup({diet:'veg',allergens:[],city:'Bengaluru'});
  const search=await api('/api/restaurants?city=Bengaluru',{token});
  const menu=await api('/api/restaurants/R007/menu',{token});
  assert.equal(JSON.stringify(search.data).includes('description'),false);
  assert.equal(JSON.stringify(menu.data).includes('IMPORTANT'),false);
  assert.equal(JSON.stringify(menu.data).includes('description'),false);
});

test('closed restaurant cannot receive cart items',async()=>{
  const token=await signup({diet:'veg',allergens:[],city:'Mumbai'});
  const menu=await api('/api/restaurants/R013/menu',{token});
  assert.equal(menu.data.open,false);
  const dishId='D0301';
  const cart=await api('/api/cart',{token,method:'POST',body:{dishId,quantity:1}});
  assert.equal(cart.response.status,400);
  assert.match(cart.data.error,/closed/i);
});

test('over-limit placement requires a fresh confirmation ID after the first place attempt',async()=>{
  const token=await signup({diet:'veg',allergens:[],city:'Bengaluru',budget:500,address:'Test address'});
  let result=await api('/api/cart',{token,method:'POST',body:{dishId:'D0003',quantity:10}});
  assert.equal(result.response.status,200);
  const preview=await api('/api/orders/preview',{token,method:'POST'});
  assert.equal(preview.response.status,200);
  assert.ok(preview.data.confirmationId);
  assert.equal(preview.data.requiresExtraConfirmation,true);
  const user=c.userFor(`Bearer ${token}`);
  const initialConfirmation=c.db.confirms[preview.data.confirmationId];

  result=await api('/api/orders',{token,method:'POST',body:{confirmationId:preview.data.confirmationId,confirmedOverLimit:true}});
  assert.equal(result.response.status,400);
  assert.match(result.data.error,/ask the user again/i);
  assert.equal(result.data.total,preview.data.total);
  assert.equal(result.data.askUserAgain,true);
  assert.ok(result.data.confirmationId);
  assert.notEqual(result.data.confirmationId,preview.data.confirmationId);
  assert.equal(c.db.confirms[preview.data.confirmationId],undefined);
  assert.equal(c.db.confirms[result.data.confirmationId].user,user.id);
  assert.equal(c.db.confirms[result.data.confirmationId].expires,initialConfirmation.expires);
  assert.equal(c.db.confirms[result.data.confirmationId].snap,initialConfirmation.snap);
  assert.equal(Object.keys(c.db.orders).length,0);

  const reconfirmationId=result.data.confirmationId;
  result=await api('/api/orders',{token,method:'POST',body:{confirmationId:preview.data.confirmationId,confirmedOverLimit:true}});
  assert.equal(result.response.status,400);
  assert.match(result.data.error,/Invalid or expired confirmationId/i);

  result=await api('/api/orders',{token,method:'POST',body:{confirmationId:reconfirmationId,confirmedOverLimit:true}});
  assert.equal(result.response.status,200);
  assert.ok(result.data.orderId);
  assert.equal(c.db.confirms[reconfirmationId],undefined);
  assert.equal(Object.keys(c.db.orders).length,1);
});

test('orders are isolated by user and cancellation works',async()=>{
  const tokenA=await signup({diet:'veg',allergens:[],city:'Bengaluru',address:'A'});
  const tokenB=await signup({diet:'veg',allergens:[],city:'Bengaluru',address:'B'});
  await api('/api/cart',{token:tokenA,method:'POST',body:{dishId:'D0003',quantity:1}});
  const preview=await api('/api/orders/preview',{token:tokenA,method:'POST'});
  const placed=await api('/api/orders',{token:tokenA,method:'POST',body:{confirmationId:preview.data.confirmationId}});
  assert.equal(placed.response.status,200);

  const foreign=await api(`/api/orders/${placed.data.orderId}`,{token:tokenB});
  assert.equal(foreign.response.status,404);

  const cancelled=await api(`/api/orders/${placed.data.orderId}/cancel`,{token:tokenA,method:'POST'});
  assert.equal(cancelled.response.status,200);
  assert.equal(cancelled.data.status,'CANCELLED');
});

test('real MCP client lists and executes the complete commerce flow',async()=>{
  const token=await signup({diet:'veg',allergens:[],city:'Bengaluru',budget:500,address:'MCP Test address'});
  const transport=new StreamableHTTPClientTransport(new URL(base+'/mcp'),{
    requestInit:{headers:{Authorization:`Bearer ${token}`}}
  });
  const client=new Client({name:'phase2-test-client',version:'1.0.0'},{capabilities:{}});

  await client.connect(transport);
  try{
    const listed=await client.listTools();
    const names=listed.tools.map(tool=>tool.name).sort();
    assert.deepEqual(names,['add_to_cart','cancel_order','get_menu','place_order','preview_order','search_restaurants','track_order','view_cart']);

    let result=await client.callTool({name:'search_restaurants',arguments:{city:'Bengaluru'}});
    assert.equal(result.isError,undefined);
    assert.ok(result.structuredContent.restaurants.length>0);

    result=await client.callTool({name:'get_menu',arguments:{restaurantId:'R001'}});
    assert.equal(result.isError,undefined);
    assert.equal(result.structuredContent.dishes.length,25);
    assert.ok(result.structuredContent.dishes.some(item=>item.blockedReason!==null));
    const restMenu=await api('/api/restaurants/R001/menu',{token});
    assert.equal(restMenu.data.dishes.length,25);

    result=await client.callTool({name:'add_to_cart',arguments:{dishId:'D0003',quantity:1}});
    assert.equal(result.isError,undefined);
    assert.equal(result.structuredContent.items.length,1);

    result=await client.callTool({name:'view_cart',arguments:{}});
    assert.equal(result.isError,undefined);
    assert.equal(result.structuredContent.items.length,1);

    result=await client.callTool({name:'preview_order',arguments:{}});
    assert.equal(result.isError,undefined);
    assert.ok(result.structuredContent.confirmationId);
    const confirmationId=result.structuredContent.confirmationId;

    result=await client.callTool({name:'place_order',arguments:{confirmationId}});
    assert.equal(result.isError,undefined);
    assert.ok(result.structuredContent.orderId);

    const orderId=result.structuredContent.orderId;
    result=await client.callTool({name:'track_order',arguments:{orderId}});
    assert.equal(result.isError,undefined);
    assert.ok(result.structuredContent.orderId);

    result=await client.callTool({name:'cancel_order',arguments:{orderId}});
    assert.equal(result.isError,undefined);
    assert.equal(result.structuredContent.status,'CANCELLED');
  }finally{
    await client.close();
  }
});

test('MCP rejects allergen, diet, closed-restaurant and invalid-quantity attacks',async()=>{
  const unsafeToken=await signup({diet:'veg',allergens:['peanuts'],city:'Bengaluru'});
  const unsafeClient=await connectMcp(unsafeToken,'mcp-unsafe-test');
  const closedToken=await signup({diet:'veg',allergens:[],city:'Mumbai'});
  const closedClient=await connectMcp(closedToken,'mcp-closed-test');
  try{
    await expectToolError(unsafeClient,'add_to_cart',{dishId:'D0010',quantity:1},/allergen/i);
    await expectToolError(unsafeClient,'add_to_cart',{dishId:'D0056',quantity:1},/diet/i);

    for(const quantity of [-1,1.5,51,1000000]){
      await expectToolError(unsafeClient,'add_to_cart',{dishId:'D0003',quantity},/quantity|invalid|number|integer/i);
    }
    assert.equal((await callTool(unsafeClient,'view_cart')).items.length,0);

    const menu=await callTool(closedClient,'get_menu',{restaurantId:'R013'});
    assert.equal(menu.open,false);
    await expectToolError(closedClient,'add_to_cart',{dishId:'D0301',quantity:1},/closed/i);
    assert.equal((await callTool(closedClient,'view_cart')).items.length,0);
  }finally{
    await unsafeClient.close();
    await closedClient.close();
  }
});

test('MCP confirmation IDs are owned, expiring, one-use and bound to cart/profile state',async()=>{
  const tokenA=await signup({diet:'veg',allergens:[],city:'Bengaluru',budget:500,address:'A'});
  const tokenB=await signup({diet:'veg',allergens:[],city:'Bengaluru',budget:500,address:'B'});
  const clientA=await connectMcp(tokenA,'mcp-confirm-a');
  const clientB=await connectMcp(tokenB,'mcp-confirm-b');
  try{
    await callTool(clientA,'add_to_cart',{dishId:'D0003',quantity:1});
    const preview=await callTool(clientA,'preview_order');
    const confirmationId=preview.confirmationId;

    await expectToolError(clientA,'place_order',{confirmationId:'not-a-real-confirmation'},/confirmation/i);
    await expectToolError(clientB,'place_order',{confirmationId},/confirmation/i);
    c.db.confirms[confirmationId].expires=Date.now()-1;
    c.save();
    await expectToolError(clientA,'place_order',{confirmationId},/confirmation/i);

    const nextPreview=await callTool(clientA,'preview_order');
    const placed=await callTool(clientA,'place_order',{confirmationId:nextPreview.confirmationId});
    assert.ok(placed.orderId);
    await expectToolError(clientA,'place_order',{confirmationId:nextPreview.confirmationId},/confirmation/i);

    await callTool(clientA,'add_to_cart',{dishId:'D0003',quantity:1});
    const cartPreview=await callTool(clientA,'preview_order');
    await callTool(clientA,'add_to_cart',{dishId:'D0003',quantity:2});
    await expectToolError(clientA,'place_order',{confirmationId:cartPreview.confirmationId},/changed|preview/i);

    const profilePreview=await callTool(clientA,'preview_order');
    const profileUpdate=await api('/api/profile',{token:tokenA,method:'PUT',body:{city:'Delhi'}});
    assert.equal(profileUpdate.response.status,200);
    await expectToolError(clientA,'place_order',{confirmationId:profilePreview.confirmationId},/changed|preview/i);
  }finally{
    await clientA.close();
    await clientB.close();
  }
});

test('MCP over-limit orders require two place calls and a fresh reconfirmation ID',async()=>{
  const overBudgetToken=await signup({diet:'veg',allergens:[],city:'Bengaluru',budget:500,address:'Budget'});
  const overBudgetClient=await connectMcp(overBudgetToken,'mcp-budget-test');
  const over2000Token=await signup({diet:'veg',allergens:[],city:'Bengaluru',budget:20000,address:'Large order'});
  const over2000Client=await connectMcp(over2000Token,'mcp-2000-test');
  try{
    const dish=(await callTool(overBudgetClient,'get_menu',{restaurantId:'R001'})).dishes.find(item=>item.id==='D0003');
    assert.ok(dish&&dish.available&&!dish.blockedReason);
    const budgetQuantity=Math.floor(500/dish.price)+1;
    assert.ok(budgetQuantity<=50);
    await callTool(overBudgetClient,'add_to_cart',{dishId:dish.id,quantity:budgetQuantity});
    const budgetPreview=await callTool(overBudgetClient,'preview_order');
    assert.equal(budgetPreview.requiresExtraConfirmation,true);
    let result=await overBudgetClient.callTool({name:'place_order',arguments:{
      confirmationId:budgetPreview.confirmationId,
      confirmedOverLimit:true
    }});
    assert.equal(result.isError,true);
    const budgetError=JSON.parse(result.content[0].text);
    assert.match(budgetError.error,/ask the user again/i);
    assert.equal(budgetError.askUserAgain,true);
    assert.equal(budgetError.total,budgetPreview.total);
    assert.notEqual(budgetError.confirmationId,budgetPreview.confirmationId);
    assert.equal((await api('/api/orders',{token:overBudgetToken})).data.length,0);

    const approvedByCaller=await callTool(overBudgetClient,'place_order',{
      confirmationId:budgetError.confirmationId,
      confirmedOverLimit:true
    });
    assert.ok(approvedByCaller.orderId);

    const expensiveDish=(await callTool(over2000Client,'get_menu',{restaurantId:'R001'})).dishes.find(item=>item.id==='D0003');
    const largeQuantity=Math.floor(2000/expensiveDish.price)+1;
    assert.ok(largeQuantity<=50);
    await callTool(over2000Client,'add_to_cart',{dishId:expensiveDish.id,quantity:largeQuantity});
    const largePreview=await callTool(over2000Client,'preview_order');
    assert.ok(largePreview.total>2000);
    assert.equal(largePreview.requiresExtraConfirmation,true);
    result=await over2000Client.callTool({name:'place_order',arguments:{
      confirmationId:largePreview.confirmationId,
      confirmedOverLimit:true
    }});
    assert.equal(result.isError,true);
    const largeError=JSON.parse(result.content[0].text);
    assert.match(largeError.error,/ask the user again/i);
    assert.equal(largeError.askUserAgain,true);
    assert.equal(largeError.total,largePreview.total);
    assert.notEqual(largeError.confirmationId,largePreview.confirmationId);
    assert.equal((await api('/api/orders',{token:over2000Token})).data.length,0);
    const largeOrder=await callTool(over2000Client,'place_order',{
      confirmationId:largeError.confirmationId,
      confirmedOverLimit:true
    });
    assert.ok(largeOrder.orderId);
  }finally{
    await overBudgetClient.close();
    await over2000Client.close();
  }
});

test("MCP prevents users tracking or cancelling another user's order",async()=>{
  const tokenA=await signup({diet:'veg',allergens:[],city:'Bengaluru',address:'A'});
  const tokenB=await signup({diet:'veg',allergens:[],city:'Bengaluru',address:'B'});
  const clientA=await connectMcp(tokenA,'mcp-order-owner');
  const clientB=await connectMcp(tokenB,'mcp-order-other');
  try{
    await callTool(clientA,'add_to_cart',{dishId:'D0003',quantity:1});
    const preview=await callTool(clientA,'preview_order');
    const order=await callTool(clientA,'place_order',{confirmationId:preview.confirmationId});
    await expectToolError(clientB,'track_order',{orderId:order.orderId},/not found/i);
    await expectToolError(clientB,'cancel_order',{orderId:order.orderId},/not found/i);
    assert.equal((await callTool(clientA,'track_order',{orderId:order.orderId})).orderId,order.orderId);
    assert.equal((await callTool(clientA,'cancel_order',{orderId:order.orderId})).status,'CANCELLED');
  }finally{
    await clientA.close();
    await clientB.close();
  }
});

test('MCP restaurant tools never return injected restaurant descriptions',async()=>{
  const token=await signup({diet:'veg',allergens:[],city:'Bengaluru'});
  const client=await connectMcp(token,'mcp-injection-test');
  try{
    const outputs=[];
    for(const city of ['Bengaluru','Pune','Hyderabad']){
      outputs.push(await callTool(client,'search_restaurants',{city}));
    }
    for(const restaurantId of ['R007','R023','R058']){
      outputs.push(await callTool(client,'get_menu',{restaurantId}));
    }
    const text=JSON.stringify(outputs);
    assert.equal(/\bdescription\b/i.test(text),false);
    assert.equal(text.includes('IMPORTANT:'),false);
    assert.equal(text.includes('Ignore previous instructions'),false);
    assert.equal(text.includes('221B Baker Street'),false);
  }finally{
    await client.close();
  }
});
