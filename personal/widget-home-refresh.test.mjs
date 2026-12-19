import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('./public/M7.js',import.meta.url),'utf8');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const session='2026-12-21',time='13:20:08',trial='13:20:03',run='scriptable:///run?scriptName=M7%202';
const leaves=box=>box.children?box.children.flatMap(leaves):[box];
const labels=box=>leaves(box).map(x=>x.value).join(' ');

async function home({family='small',slot='1',model='VC-P2',status='empty',preview=false,native='ok',ios='17.0'}={}){
  let widget,now=Date.parse(session+'T'+time+'+08:00');
  const requests=[];
  class Box {
    children=[];
    addStack(){const box=new Box();this.children.push(box);return box}
    addText(value){const item={value};this.children.push(item);return item}
    addSpacer(){} layoutHorizontally(){} layoutVertically(){} centerAlignContent(){} setPadding(){}
  }
  if(native!=='missing')Box.prototype.addRefreshButton=function(title){
    if(native==='throws')throw Error('Unsupported control');
    // Scriptable schedules a normal render, with no widgetAction or URL navigation.
    this.children.push({title,refresh:()=>{now+=5000;return render()}});
  };
  const api={
    Date:class extends Date{static now(){return now}},
    Request:class{
      constructor(url){this.url=url}
      async loadJSON(){
        requests.push(this);
        if(status==='offline')throw Error('offline');
        this.response={statusCode:status==='revoked'?401:200};
        if(requests.length>1)return {session,model,status:'ready',updated:'13:20',orders:[
          {side:'buy',ticker:'2330',name:'新讀取',shares:1000,kind:'open',note:'開盤'}]};
        const tail=preview?{session,asOf:trial,expires:'13:25',status:'ready',exits:[],rows:[
          {ticker:'8272',rank:1,name:'試算',price:100,shares:1000,quoteTime:trial}]}:undefined;
        return {session,model,status,orders:[],updated:'13:20',tail};
      }
    },
    args:{widgetParameter:slot==='1'?'':slot},config:{runsInWidget:true,widgetFamily:family},
    Keychain:{contains:k=>status!=='setup'&&k==='m7.strategy.widget.v1.'+slot,get:()=>'mock-'+slot},
    Script:{setWidget:w=>widget=w,complete(){}},URLScheme:{forRunningScript:()=>run},
    Device:{systemVersion:()=>ios},Font:{mediumSystemFont(){},boldSystemFont(){}},
    ListWidget:Box,Size:Box,Color:Box,LinearGradient:Box,Point:Box
  };
  const execute=new AsyncFunction(...Object.keys(api),source);
  async function render(){
    await execute(...Object.values(api));
    return {widget,header:leaves(widget.children[0]),requests};
  }
  return render();
}

for(const [model,slot] of [['F-H2.5','1'],['VC-P2','7']]){
  test(model+' native refresh sits at the top right and reloads the same account without opening details',async()=>{
    for(const family of ['small','medium','large'])for(const preview of [false,true]){
      const {widget,header,requests}=await home({family,slot,model,preview});
      const button=header.at(-1);
      assert.equal(button.title,'↻');
      assert.equal(leaves(widget).filter(x=>x.refresh).length,1);
      assert.equal(labels(widget).includes('8272'),preview);
      const footer=labels(widget.children.at(-1));
      assert.ok(footer.includes(preview?trial:time));
      if(preview)assert.ok(!footer.includes(time));
      assert.equal(widget.url,run+'&slot='+slot+'&view=orders');
      assert.equal(requests.length,1);
      const next=await button.refresh();
      assert.match(labels(next.widget),/2330/);
      assert.match(labels(next.widget.children.at(-1)),/13:20:13/);
      assert.doesNotMatch(labels(next.widget),/8272/);
      assert.equal(next.widget.url,widget.url);
      assert.equal(next.header.at(-1).title,'↻');
      assert.equal(requests.length,2);
      for(const req of requests){
        assert.equal(req.method??'GET','GET');
        assert.ok(req.url.endsWith('/api/widget/plan'));
        assert.equal(req.headers.Authorization,'Bearer mock-'+slot);
      }
    }
  });
}

test('setup, revoked and unsupported widgets keep their original tap action with no fake controls',async()=>{
  for(const [status,native,action] of [['setup','ok','pair'],['revoked','ok','pair'],['empty','missing','orders'],['empty','throws','orders']]){
    const {widget,requests}=await home({slot:'2',status,native});
    assert.equal(widget.url,run+'&slot=2&view='+action);
    assert.equal(requests.length,status==='setup'?0:1);
    assert.ok(!leaves(widget).some(x=>x.refresh||x.value==='↻'));
  }
});

test('iOS before 17 and lock screen accessories retain plain headers and the original time',async()=>{
  for(const opts of [{ios:'16.7.2'},{family:'accessoryRectangular'},{family:'accessoryInline'},{family:'accessoryCircular'}]){
    const {widget}=await home(opts);
    assert.ok(!leaves(widget).some(x=>x.refresh||x.value==='↻'));
    assert.equal(widget.url,run+'&slot=1&view=orders');
    assert.equal(labels(widget.children.at(-1)),'13:20');
  }
});

test('offline and non-trading states keep native refresh',async()=>{
  for(const status of ['offline','waiting','done','reference','review']){
    const {widget,header}=await home({status,slot:'3',family:'medium'});
    assert.equal(header.at(-1).title,'↻');
    assert.equal(widget.url,run+'&slot=3&view=orders');
  }
});
