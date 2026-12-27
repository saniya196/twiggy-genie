import fs from 'fs'; import crypto from 'crypto';
const read=(f,d)=>fs.existsSync(f)?JSON.parse(fs.readFileSync(f)):d;
export const normalizeAllergen=a=>String(a||'').trim().toLowerCase().replace(/[_-]+/g,' ').replace(/\s+/g,' ').replace(/\btree nuts?\b/g,'tree_nut').replace(/\bpeanuts?\b/g,'peanut');
const low=a=>(Array.isArray(a)?a:String(a||'').split(/[,;|]/)).map(normalizeAllergen).filter(Boolean);
export const db=read('db.json',{users:{},tokens:{},carts:{},orders:{},confirms:{}});
export const save=()=>fs.writeFileSync('db.json',JSON.stringify(db));
export class Err extends Error{constructor(m,s=400,details){super(m);this.status=s;this.details=details}}

const DIET={veg:'veg',vegetarian:'veg',jain:'jain',egg:'egg',eggetarian:'egg'};
const D=read('data/dishes.json',[
  {id:'d1',restaurant_id:'r1',name:'Paneer Biryani',price:260,veg_type:'veg',jain_friendly:false,allergens:['dairy']},
  {id:'d2',restaurant_id:'r1',name:'Peanut Chaat',price:90,veg_type:'veg',jain_friendly:false,allergens:['peanuts']}
]).map(d=>{
  const vegType=String(d.veg_type??d.diet??(d.is_veg?'veg':'nonveg')).toLowerCase();
  const baseDiet=DIET[vegType]||'nonveg';
  const diet=d.jain_friendly===true&&baseDiet==='veg'? 'jain':baseDiet;
  return{id:String(d.id??d.dish_id),restaurantId:String(d.restaurant_id??d.restaurantId),name:d.name,price:+d.price,diet,allergens:d.allergens===undefined||d.allergens===null?[]:low(d.allergens),available:d.available??d.is_available??true,prep:+(d.prep_minutes??d.prep_time??25),spice:+(d.spice_level??0)};
});
const R=read('data/restaurants.json',[
  {id:'r1',name:'Sample Kitchen',city:'Hyderabad',cuisine:'Indian',rating:4.2,open_hours:'10:00-23:00',lat:17.39,lng:78.48,is_open:true}
]).map(r=>{
  const hours=String(r.open_hours??'').split('-');
  const restaurantDishes=D.filter(d=>d.restaurantId===String(r.id));
  const avgPrep=restaurantDishes.length?restaurantDishes.reduce((sum,d)=>sum+d.prep,0)/restaurantDishes.length:25;
  return{...r,id:String(r.id??r.restaurant_id),cuisines:low(r.cuisine??r.cuisines),lat:+(r.lat??r.latitude??0),lng:+(r.lng??r.longitude??0),prep:Math.round(avgPrep),opens:hours[0]?.trim()||null,closes:hours[1]?.trim()||null,is_open:r.is_open!==false};
});
const REQUEST_STOP_WORDS=new Set(['a','an','and','for','get','i','me','my','of','please','some','the','to','want','with','order','eat','food','dish','find','looking','recommend','something','under','over','make','serve','give','can','could','would','like','have','am','is','it','three','two','one','spicy','mild','hot','cheap','good','nice','best','available','anything','anything','nearby','today','dinner','lunch','breakfast','meal','hungry','deliver','delivery','veg','vegetarian','vegan','jain','eggetarian','nonveg']);
const MENU_QUERY_WORDS=new Set(D.flatMap(d=>String(d.name).toLowerCase().replace(/\([^)]*\)/g,' ').split(/[^a-z0-9]+/)).filter(w=>w.length>2&&!REQUEST_STOP_WORDS.has(w)));
const COMMON_FOOD_WORDS=new Set(['pizza','burger','pasta','sushi','taco','noodles','salad','sandwich','wrap','soup','steak','dessert','cake','fries','biryani','dosa','idli','rice','paneer','chicken','fish','prawn','curry','thali']);
const dishPhrases=[...new Set(D.map(d=>String(d.name).toLowerCase().replace(/\([^)]*\)/g,' ').replace(/[^a-z0-9]+/g,' ').trim()).filter(Boolean))].sort((a,b)=>b.length-a.length);
const cuisinePhrases=[...new Set(R.flatMap(r=>r.cuisines))].sort((a,b)=>b.length-a.length);
const phraseIn=(text,phrase)=>` ${text} `.includes(` ${phrase} `);
export function findFoodRequest(text){
  const normalized=String(text||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  if(!normalized)return null;
  const exactDish=dishPhrases.find(phrase=>phraseIn(normalized,phrase));
  if(exactDish)return{dishQuery:exactDish};
  const cuisine=cuisinePhrases.find(phrase=>
    phraseIn(normalized,phrase)||phraseIn(normalized,phrase.replace(/s$/,''))
  );
  if(cuisine)return{cuisine};
  const words=[...new Set(normalized.split(' ').filter(w=>MENU_QUERY_WORDS.has(w)||COMMON_FOOD_WORDS.has(w)))];
  if(words.length)return{dishQuery:words.join(' ')};
  return null;
}
const ALLOWED={jain:['jain'],veg:['veg','jain'],eggetarian:['veg','jain','egg'],nonveg:['veg','jain','egg','nonveg']};

export function createUser(p={},creds){
  const diet=p.diet||'nonveg'; if(!ALLOWED[diet])throw new Err('Unknown diet');
  const id=crypto.randomUUID();
  db.users[id]={id,...creds,profile:{diet,allergens:low(p.allergens),city:p.city||'Hyderabad',budget:+p.budget||500,address:p.address||''}};
  return issue(id);
}
export function issue(id){const t=crypto.randomBytes(24).toString('hex');db.tokens[t]=id;save();return t}
export const userFor=h=>db.users[db.tokens[(h||'').replace(/^Bearer /,'')]];

export const openAt=(r,time)=>{if(r.is_open===false)return false;if(!r.opens)return true;return r.opens<=r.closes?time>=r.opens&&time<r.closes:time>=r.opens||time<r.closes};
export const openRestaurant=r=>{if(r.is_open===false)return false;if(!r.opens)return true;const n=new Date().toLocaleTimeString('en-GB',{timeZone:'Asia/Kolkata'}).slice(0,5);return openAt(r,n)};
const open=r=>openRestaurant(r);
const km=(a,b)=>{const q=Math.PI/180,x=(b.lng-a.lng)*q*Math.cos((a.lat+b.lat)*q/2),y=(b.lat-a.lat)*q;return 6371*Math.hypot(x,y)};
const eta=(r,u)=>{const c=R.filter(x=>x.city===r.city),avg=k=>c.reduce((s,x)=>s+x[k],0)/c.length;const from=u.profile.lat?u.profile:{lat:avg('lat'),lng:avg('lng')};return Math.round(r.prep+km(from,r)/20*60)};
const rest=id=>R.find(r=>r.id===String(id));
function unsafe(u,d){const{diet,allergens}=u.profile;
  if(!ALLOWED[diet].includes(d.diet))return `${d.name} is not allowed for a ${diet} diet`;
  if(allergens.length&&d.allergens.some(a=>allergens.some(x=>normalizeAllergen(a)===normalizeAllergen(x))))return `${d.name} may contain your allergens`;
}

export function search(u,f={}){const city=(f.city||u.profile.city).toLowerCase();
  return{restaurants:R.filter(r=>r.city.toLowerCase()===city).map(r=>({id:r.id,name:r.name,cuisines:r.cuisines,rating:+r.rating,etaMinutes:eta(r,u),open:open(r)}))
  .filter(r=>(!f.cuisine||r.cuisines.includes(f.cuisine.toLowerCase()))&&(!f.minRating||r.rating>=f.minRating)&&(!f.maxEta||r.etaMinutes<=f.maxEta)
    &&D.some(d=>d.restaurantId===r.id&&d.available&&(!f.maxPrice||d.price<=f.maxPrice)&&(!f.vegOnly||['veg','jain'].includes(d.diet))))
  .sort((a,b)=>b.open-a.open||b.rating-a.rating).slice(0,20)}}
// Descriptions are never returned, so injected text cannot reach the model through them
export function menu(u,{restaurantId}){if(!rest(restaurantId))throw new Err('Restaurant not found',404);
  return{open:open(rest(restaurantId)),dishes:D.filter(d=>d.restaurantId===String(restaurantId)).map(d=>({...d,blockedReason:unsafe(u,d)||null}))}}
export function addToCart(u,{dishId,quantity}){const d=D.find(x=>x.id===String(dishId));
  if(!d)throw new Err('Dish not found',404);
  const cart=db.carts[u.id]||={};
  if(quantity===0){delete cart[d.id];save();return view(u)}
  const why=unsafe(u,d);if(why)throw new Err(why);
  if(!d.available)throw new Err('Dish unavailable');
  if(!open(rest(d.restaurantId)))throw new Err('Restaurant is closed');
  if(Object.keys(cart).some(id=>D.find(x=>x.id===id).restaurantId!==d.restaurantId))throw new Err('Cart has another restaurant. Remove those items first');
  cart[d.id]=quantity;save();return view(u)}
export function view(u){const items=Object.entries(db.carts[u.id]||{}).map(([id,quantity])=>{const d=D.find(x=>x.id===id);return{dishId:id,name:d.name,price:d.price,quantity}});
  return{items,total:items.reduce((s,i)=>s+i.price*i.quantity,0)}}
function check(u){const c=view(u);if(!c.items.length)throw new Err('Cart is empty');
  for(const i of c.items){const d=D.find(x=>x.id===i.dishId),why=unsafe(u,d);if(why)throw new Err(why);if(!d.available||!open(rest(d.restaurantId)))throw new Err('Item unavailable or restaurant closed')}
  return c}
const snap=(u,c)=>JSON.stringify([c.items,{
  diet:u.profile.diet,
  allergens:u.profile.allergens,
  city:u.profile.city,
  budget:u.profile.budget,
  address:u.profile.address
}]);
export function preview(u){const c=check(u),id=crypto.randomUUID();
  const extra=c.total>2000||c.total>u.profile.budget;
  db.confirms[id]={user:u.id,snap:snap(u,c),expires:Date.now()+3e5};save();
  return{...c,address:u.profile.address,confirmationId:id,requiresExtraConfirmation:extra,warning:extra?`Total ₹${c.total} is over your budget or ₹2000. Ask the user again.`:null}}
export function place(u,{confirmationId,confirmedOverLimit}){const k=db.confirms[confirmationId];
  if(!k||k.user!==u.id||k.expires<Date.now())throw new Err('Invalid or expired confirmationId');
  const c=check(u);if(k.snap!==snap(u,c))throw new Err('Cart changed. Preview again');
  if(c.total>2000||c.total>u.profile.budget){
    if(k.stage!=='reconfirm'){
      const nextId=crypto.randomUUID();
      db.confirms[nextId]={...k,stage:'reconfirm'};
      delete db.confirms[confirmationId];
      save();
      throw new Err('Over limit. Ask the user again before placing this order.',400,{
        confirmationId:nextId,
        total:c.total,
        askUserAgain:true
      });
    }
    if(!confirmedOverLimit)
      throw new Err('Over limit. Ask the user again before placing this order.',400,{
        confirmationId,
        total:c.total,
        askUserAgain:true
      });
  }
  const id=crypto.randomUUID();db.orders[id]={id,user:u.id,...c,createdAt:Date.now()};
  delete db.confirms[confirmationId];delete db.carts[u.id];save();return track(u,{orderId:id})}
const FLOW=['PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED'];
export function track(u,{orderId}){const o=db.orders[orderId];if(!o||o.user!==u.id)throw new Err('Order not found',404);
  return{orderId,total:o.total,status:o.cancelled?'CANCELLED':FLOW[Math.min(4,Math.floor((Date.now()-o.createdAt)/6e4))]}}
export function cancel(u,a){const s=track(u,a).status;if(!['PLACED','ACCEPTED'].includes(s))throw new Err(`Cannot cancel: ${s}`);
  db.orders[a.orderId].cancelled=true;save();return track(u,a)}
