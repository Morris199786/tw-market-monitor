/* Mobile-only view switch; existing data renderers remain unchanged. */
(()=>{'use strict';const page=document.getElementById('flows');if(!page)return;const grid=page.querySelector('.flow-rank-grid');const buttons=[...page.querySelectorAll('[data-flow-side]')];if(!grid||!buttons.length)return;for(const b of buttons)b.addEventListener('click',()=>{grid.dataset.flowView=b.dataset.flowSide;for(const x of buttons)x.setAttribute('aria-pressed',String(x===b));});})();

/* Native filter selects delegate to existing buttons; state restoration remains compatible. */
(()=>{'use strict';
const page=document.getElementById('flows');if(!page)return;
const toolbar=page.querySelector('.toolbar');if(!toolbar)return;
const groups=[['flow-rank','排行'],['period','期間'],['market','市場']];
const controls=document.createElement('div');controls.className='flow-filter-selects';
const syncs=[];
for(const [key,label] of groups){
 const buttons=[...toolbar.querySelectorAll('[data-'+key+']')];if(!buttons.length)continue;
 const group=buttons[0].parentElement;group.classList.add('flow-original-filter');
 const field=document.createElement('label');field.className='flow-filter-field';
 const name=document.createElement('span');name.textContent=label;
 const select=document.createElement('select');select.setAttribute('aria-label',label);
 for(const b of buttons){const opt=document.createElement('option');opt.value=b.getAttribute('data-'+key);opt.textContent=b.textContent.trim();select.append(opt);}
 const sync=()=>{const active=buttons.find(b=>b.classList.contains('active'));if(active)select.value=active.getAttribute('data-'+key);};
 select.addEventListener('change',()=>{buttons.find(b=>b.getAttribute('data-'+key)===select.value)?.click();sync();});
 const observer=new MutationObserver(sync);for(const b of buttons)observer.observe(b,{attributes:true,attributeFilter:['class','aria-pressed']});
 field.append(name,select);controls.append(field);syncs.push(sync);sync();
}
if(controls.children.length===3){toolbar.append(controls);toolbar.classList.add('flow-select-ready');}
})();
