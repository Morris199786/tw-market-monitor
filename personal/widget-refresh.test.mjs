import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('./public/M7.js',import.meta.url),'utf8');
const AsyncFunction=Object.getPrototypeOf(async function(){}).constructor;
const session='2026-12-21';
const stamp=t=>Date.parse(session+'T'+t+'+08:00');
const tick=()=>new Promise(resolve=>setImmediate(resolve));

function reply(model,ticker,time){
  const preview=time.startsWith('13:2')&&time<'13:25:00';
  return {session,model,status:'ready',updated:time.slice(0,5),
    orders:[{ticker:'2330',side:'sell',name:'測試',price:900,kind:'open',shares:1000,note:'開盤賣出'}],
    ...(preview?{tail:{status:'ready',session,asOf:time,expires:'13:25',exits:[],missing:0,
      rows:[{ticker,rank:1,name:'尾盤測試',price:100,shares:model==='VC-P2'?1000:1200,quoteTime:time}]}}:{})};
}

// Keep present() open while exercising actual Scriptable callback code.
async function detail(initial,time,exercise){
  const requests=[],timers=new Set();
  let now=stamp(time),response=typeof initial==='function'?initial:()=>initial,tables=0,shown=0;
  class Row{
    cells=[];
    addText(...labels){const cell={labels,rightAligned(){},leftAligned(){}};this.cells.push(cell);return cell}
    addButton(label){return this.addText(label)}
  }
  class Table{
    rows=[];reloads=0;
    constructor(){tables++}
    addRow(row){this.rows.push(row)}
    removeAllRows(){this.rows=[]}
    reload(){this.reloads++}
    async present(){
      shown++;
      const button=()=>{
        const cell=this.rows[0]?.cells.find(c=>typeof c.onTap==='function');
        assert.ok(cell,'expected a first-row refresh button');
        assert.match(cell.labels.join(' '),/更新|重試/);
        assert.equal(cell.dismissOnTap,false);
        return cell;
      };
      await exercise({table:this,button,requests,respond:fn=>{response=fn},time:t=>{now=stamp(t)},
        text:()=>this.rows.flatMap(r=>r.cells.flatMap(c=>c.labels)).join(' '),timers});
    }
  }
  const api={
    Date:class extends Date{constructor(...args){super(...(args.length?args:[now]))}static now(){return now}},
    Timer:{schedule(ms,repeats,callback){
      const timer={ms,repeats,callback,invalidate(){timers.delete(timer)}};
      timers.add(timer);return timer;
    }},
    Request:class{
      constructor(url){this.url=url}
      async loadJSON(){requests.push(this);this.response={statusCode:200};return structuredClone(await response())}
    },
    config:{runsInWidget:false},args:{queryParameters:{slot:'2',view:'orders'}},
    Keychain:{contains:key=>key==='m7.strategy.widget.v1.2',get:()=> 'test-token'},
    UITable:Table,UITableRow:Row,Color:class{},Font:{boldSystemFont(){},mediumSystemFont(){}},
    Script:{complete(){}}
  };
  await new AsyncFunction(...Object.keys(api),source)(...Object.values(api));
  assert.equal(tables,1);
  assert.equal(shown,1);
  assert.equal(timers.size,0,'dismissal must cancel pending callbacks');
  for(const r of requests){
    assert.equal(r.method??'GET','GET');
    assert.equal(r.url,'https://m7-personal.morris860910.workers.dev/api/widget/plan');
    assert.equal(r.headers.Authorization,'Bearer test-token');
    assert.equal(r.headers['X-M7-Plan'],'1');
    assert.equal(r.headers['X-M7-Tail'],'1');
    assert.equal(r.body,undefined);
  }
}

test('first request offline: retry restores the current plan without pairing again',async()=>{
  await detail(()=>{throw Error('offline')},'13:20:01',async ui=>{
    assert.match(ui.button().labels.join(' '),/重試/);
    assert.doesNotMatch(ui.text(),/重新配對|13:20:01/);
    ui.time('13:20:07');ui.respond(()=>reply('VC-P2','8272','13:20:06'));
    await ui.button().onTap();await tick();
    assert.equal(ui.requests.length,2);
    assert.match(ui.button().labels.join(' '),/更新/);
    assert.match(ui.text(),/2330/);
    assert.match(ui.text(),/8272/);
    assert.match(ui.text(),/13:20:07/);
  });
});

test('dismissal while loading: late response cannot redraw the table or schedule timers',async()=>{
  let release,request,view,reloads;
  const pending=new Promise(resolve=>{release=resolve});
  await detail(reply('F-H2.5','8272','13:20:07'),'13:20:07',async ui=>{
    view=ui;
    ui.respond(()=>pending);
    request=ui.button().onTap();await tick();
    assert.equal(ui.requests.length,2);
    assert.doesNotMatch(ui.text(),/8272/);
    reloads=ui.table.reloads;
  });
  release(reply('F-H2.5','6231','13:20:07'));
  await request;await tick();
  assert.equal(view.table.reloads,reloads);
  assert.equal(view.timers.size,0);
  assert.doesNotMatch(view.text(),/6231/);
});

test('a queued expiry callback cannot replace fresher results',async()=>{
  await detail(reply('VC-P2','8272','13:20:01'),'13:20:01',async ui=>{
    const [oldTimer]=ui.timers;
    ui.time('13:21:30');ui.respond(()=>reply('VC-P2','6231','13:21:30'));
    await ui.button().onTap();await tick();
    assert.equal(ui.timers.size,1);
    assert.ok(!ui.timers.has(oldTimer));
    ui.time('13:21:32');
    await oldTimer.callback();await tick();
    assert.match(ui.text(),/6231/);
    assert.doesNotMatch(ui.text(),/8272|過期/);
    assert.equal(ui.requests.length,2);
  });
});

for(const model of ['F-H2.5','VC-P2']){
  test(model+' in-place refresh: one read per tap, concurrent taps coalesce, failures allow retry',async()=>{
    await detail(reply(model,'3100','13:19:55'),'13:19:55',async ui=>{
      assert.match(ui.text(),/13:19:55/);
      assert.match(ui.text(),/2330/);
      assert.equal(ui.requests.length,1);
      let release;
      const pending=new Promise(resolve=>{release=resolve});
      ui.time('13:20:05');ui.respond(()=>pending);
      const button=ui.button();
      const first=button.onTap(),second=button.onTap();
      await tick();
      assert.equal(ui.requests.length,2);
      ui.time('13:20:08');
      release(reply(model,'8272','13:20:05'));
      await Promise.all([first,second]);await tick();
      assert.equal(ui.requests.length,2);
      assert.ok(ui.table.reloads>0);
      assert.match(ui.text(),/8272/);
      assert.match(ui.text(),/13:20:08/);
      assert.match(ui.text(),/13:20:05/);
      assert.match(ui.text(),model==='VC-P2'?/1 張/:/1,200 股/);
      ui.time('13:20:20');ui.respond(()=>{throw Error('offline')});
      await ui.button().onTap();await tick();
      assert.doesNotMatch(ui.text(),/8272|13:20:05/);
      assert.match(ui.text(),/失敗|重試|暫時無法|網路/);
      assert.match(ui.button().labels.join(' '),/重試/);
      ui.time('13:20:32');ui.respond(()=>reply(model,'6231','13:20:32'));
      await ui.button().onTap();await tick();
      assert.equal(ui.requests.length,4);
      assert.match(ui.text(),/6231/);
      assert.doesNotMatch(ui.text(),/8272/);
      assert.match(ui.text(),/2330/);
    });
  });

  for(const [time,quote,delay,expired] of [
    ['13:21:30','13:20:15',15000,'13:21:46'],
    ['13:24:58','13:24:50',2000,'13:25:00']
  ]){
    test(model+' drops stale preview at '+expired+' without a second request',async()=>{
      const data=reply(model,'8272',time);
      data.tail.rows[0].quoteTime=quote;
      await detail(data,time,async ui=>{
        assert.match(ui.text(),/8272/);
        assert.equal(ui.timers.size,1);
        const [timer]=ui.timers;
        assert.equal(timer.repeats,false);
        assert.ok(Math.abs(timer.ms-delay)<100,'timer must honor the earliest deadline');
        ui.time(expired);
        ui.timers.delete(timer);
        await timer.callback();await tick();
        assert.doesNotMatch(ui.text(),/8272/);
        assert.match(ui.text(),/2330/);
        assert.equal(ui.requests.length,1);
        assert.ok(ui.table.reloads>0);
        ui.button();
      });
    });
  }

  test(model+' a refresh started before cutoff cannot reintroduce an old preview after 13:25',async()=>{
    await detail(reply(model,'8272','13:24:58'),'13:24:58',async ui=>{
      assert.match(ui.text(),/8272/);
      ui.time('13:24:59');
      ui.respond(()=>{ui.time('13:25:01');return reply(model,'6231','13:24:59')});
      await ui.button().onTap();await tick();
      assert.equal(ui.requests.length,2);
      assert.doesNotMatch(ui.text(),/8272|6231/);
      assert.match(ui.text(),/2330/);
    });
  });
}
