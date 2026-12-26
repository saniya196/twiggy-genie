const byId=id=>document.getElementById(id);
let token=localStorage.getItem('twiggyToken');
let busy=false;

function profileFrom(prefix=''){
  return{
    diet:byId(prefix+'diet').value,
    allergens:byId(prefix+'allergens').value.split(',').map(x=>x.trim()).filter(Boolean),
    city:byId(prefix+'city').value.trim(),
    budget:Number(byId(prefix+'budget').value),
    address:byId(prefix+'address').value.trim()
  };
}

function showLoggedIn(profile){
  byId('auth-panel').classList.add('hidden');
  for(const id of ['profile-panel','chat-panel','cart-panel'])byId(id).classList.remove('hidden');
  byId('account-label').textContent='Signed in';
  byId('profile-diet').value=profile.diet;
  byId('profile-allergens').value=(profile.allergens||[]).join(', ');
  byId('profile-city').value=profile.city||'';
  byId('profile-budget').value=profile.budget||500;
  byId('profile-address').value=profile.address||'';
}

async function request(path,options={}){
  const response=await fetch(path,{...options,headers:{...(options.headers||{}),...(token?{Authorization:`Bearer ${token}`}:{})}});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||`Request failed (${response.status})`);
  return data;
}

function showCart(cart){
  const items=cart?.items||[];
  byId('cart-items').replaceChildren();
  if(!items.length)byId('cart-items').textContent='Cart is empty.';
  for(const item of items){
    const row=document.createElement('div');row.className='cart-item';
    const title=document.createElement('span');title.textContent=`${item.quantity} × ${item.name}`;
    const price=document.createElement('span');price.textContent=`₹${item.price*item.quantity}`;
    row.append(title,price);byId('cart-items').append(row);
  }
  byId('cart-total').textContent=String(cart?.total||0);
}

function addTrace(text){
  const line=document.createElement('div');line.className='trace';line.textContent=text;
  byId('traces').prepend(line);
}

function clearApprovalControls(){
  document.querySelectorAll('.approval-controls').forEach(node=>node.remove());
}

function showApprovalControls(bubble,secondApproval=false){
  bubble.querySelector('.approval-controls')?.remove();
  const controls=document.createElement('div');controls.className='approval-controls';
  const confirm=document.createElement('button');confirm.type='button';confirm.textContent=secondApproval?'Confirm order':'Confirm';
  confirm.addEventListener('click',()=>sendChatMessage('yes'));
  const cancel=document.createElement('button');cancel.type='button';cancel.className='secondary';cancel.textContent='Cancel';
  cancel.addEventListener('click',()=>sendChatMessage('cancel'));
  controls.append(confirm,cancel);bubble.append(controls);
}

byId('auth-action').addEventListener('change',()=>{
  byId('signup-profile').classList.toggle('hidden',byId('auth-action').value==='login');
});

byId('auth-form').addEventListener('submit',async event=>{
  event.preventDefault();byId('auth-error').textContent='';
  const action=byId('auth-action').value;
  const body={email:byId('email').value,password:byId('password').value};
  if(action==='signup')body.profile=profileFrom();
  try{
    const result=await request(`/api/${action}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    token=result.token;localStorage.setItem('twiggyToken',token);
    showLoggedIn(action==='signup'?body.profile:await request('/api/profile'));
    showCart(await request('/api/cart'));
  }catch(error){byId('auth-error').textContent=error.message;}
});

byId('profile-form').addEventListener('submit',async event=>{
  event.preventDefault();byId('profile-status').textContent='';
  try{
    const updated=await request('/api/profile',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(profileFrom('profile-'))});
    byId('profile-status').textContent='Profile saved.';
  }catch(error){byId('profile-status').textContent=error.message;}
});

byId('logout').addEventListener('click',()=>{
  token=null;localStorage.removeItem('twiggyToken');location.reload();
});

async function sendChatMessage(text){
  if(busy)return;
  if(!text)return;
  busy=true;byId('status').textContent='Thinking…';
  const userBubble=document.createElement('div');userBubble.className='bubble user';userBubble.textContent=text;
  const assistant=document.createElement('div');assistant.className='bubble assistant';
  const assistantText=document.createElement('span');assistant.append(assistantText);
  byId('messages').append(userBubble,assistant);byId('messages').scrollTop=byId('messages').scrollHeight;
  try{
    const response=await fetch('/api/chat',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({message:text})});
    if(!response.ok){const error=await response.json();throw new Error(error.error||`Request failed (${response.status})`);}
    const reader=response.body.getReader();const decoder=new TextDecoder();let buffer='';
    while(true){
      const {done,value}=await reader.read();buffer+=decoder.decode(value||new Uint8Array(),{stream:!done});
      const events=buffer.split(/\r?\n\r?\n/);buffer=events.pop()||'';
      for(const eventText of events){
        const line=eventText.split(/\r?\n/).find(x=>x.startsWith('data:'));
        if(!line)continue;
        const event=JSON.parse(line.slice(5).trim());
        if(event.type==='token')assistantText.textContent+=event.text;
        else if(event.type==='tool_start')addTrace(`Calling ${event.name}\n${JSON.stringify(event.arguments)}`);
        else if(event.type==='tool_result')addTrace(`${event.isError?'Blocked/error':'Result'}: ${event.name}\n${JSON.stringify(event.result)}`);
        else if(event.type==='cart')showCart(event.cart);
        else if(event.type==='order_preview'){clearApprovalControls();showApprovalControls(assistant,event.secondApproval===true);}
        else if(event.type==='approval_required'){clearApprovalControls();showApprovalControls(assistant,true);}
        else if(event.type==='order_state')clearApprovalControls();
        else if(event.type==='error')throw new Error(event.message);
        byId('messages').scrollTop=byId('messages').scrollHeight;
      }
      if(done)break;
    }
    byId('status').textContent='';
  }catch(error){
    byId('status').textContent=error.message;
    assistant.classList.add('error');
  }finally{busy=false;}
}

byId('chat-form').addEventListener('submit',event=>{
  event.preventDefault();
  const text=byId('message').value.trim();
  byId('message').value='';
  sendChatMessage(text);
});

if(token){
  Promise.all([request('/api/profile'),request('/api/cart')]).then(([profile,cart])=>{
    showLoggedIn(profile);showCart(cart);
  }).catch(()=>{
    token=null;localStorage.removeItem('twiggyToken');byId('auth-panel').classList.remove('hidden');
  });
}
