import test from 'node:test';
import assert from 'node:assert/strict';
import {searchRestaurantsWithFallback} from '../src/chat.js';

test('filtered empty or closed searches retry with city plus diet and verify city-wide status',async()=>{
  const calls=[];
  const responses=[
    [{id:'filtered-closed',open:false}],
    [],
    [{id:'city-open',open:true}]
  ];
  const client={async callTool({name,arguments:args}){
    calls.push({name,arguments:args});
    return{structuredContent:{restaurants:responses.shift()}};
  }};
  const events=[];
  const response={write(text){events.push(JSON.parse(text.slice(6)));}};

  const result=await searchRestaurantsWithFallback(
    client,
    {city:'Chennai',cuisine:'chinese',maxEta:30},
    {city:'Chennai',diet:'veg'},
    response
  );

  assert.deepEqual(calls.map(call=>call.arguments),[
    {city:'Chennai',cuisine:'chinese',maxEta:30},
    {city:'Chennai',vegOnly:true},
    {city:'Chennai'}
  ]);
  assert.deepEqual(result.retries,[{city:'Chennai',vegOnly:true},{city:'Chennai'}]);
  assert.deepEqual(result.result.structuredContent.restaurants,[{id:'city-open',open:true}]);
  assert.equal(events.filter(event=>event.type==='search_retry').length,2);
});

test('filtered search with open matches does not broaden needlessly',async()=>{
  const calls=[];
  const client={async callTool({arguments:args}){
    calls.push(args);
    return{structuredContent:{restaurants:[{id:'open',open:true}]}};
  }};
  const result=await searchRestaurantsWithFallback(
    client,
    {city:'Delhi',cuisine:'biryani'},
    {city:'Delhi',diet:'jain'},
    {write(){}}
  );

  assert.deepEqual(calls,[{city:'Delhi',cuisine:'biryani'}]);
  assert.deepEqual(result.retries,[]);
});
