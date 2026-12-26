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

test('confirmationId and over-limit ordering are enforced',async()=>{
  const token=await signup({diet:'veg',allergens:[],city:'Bengaluru',budget:500,address:'Test address'});
  let result=await api('/api/cart',{token,method:'POST',body:{dishId:'D0003',quantity:10}});
  assert.equal(result.response.status,200);
  const preview=await api('/api/orders/preview',{token,method:'POST'});
  assert.equal(preview.response.status,200);
  assert.ok(preview.data.confirmationId);
  assert.equal(preview.data.requiresExtraConfirmation,true);

  result=await api('/api/orders',{token,method:'POST',body:{confirmationId:preview.data.confirmationId}});
  assert.equal(result.response.status,400);
  assert.match(result.data.error,/Over limit/i);

  result=await api('/api/orders',{token,method:'POST',body:{confirmationId:preview.data.confirmationId,confirmedOverLimit:true}});
  assert.equal(result.response.status,200);
  assert.ok(result.data.orderId);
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
