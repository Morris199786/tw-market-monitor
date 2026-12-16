import html, re, json, os, pathlib, subprocess, urllib.request, sys
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent/'report_line'))
import us_companies

def read(ref):
    if not ref or set(ref)=={'0'}: return {'reports':[]}
    return json.loads(subprocess.check_output(['git','show',ref+':data/us_daily_news.json'],text=True))

def key(r): return (r['date'],r['session'])
def validate(d):
    assert isinstance(d['reports'],list)
    keys=set()
    for r in d['reports']:
        assert r['session'] in ('pre','post') and len(r['date'])==10 and isinstance(r['events'],list)
        assert key(r) not in keys; keys.add(key(r))
        for e in r['events']:
            assert isinstance(e['tickers'],list) and e['title'] and e['analysis']
            assert e['sources'] and all(s['url'].startswith('https://') for s in e['sources'])
    return d

def main():
    current=validate(json.loads(pathlib.Path('data/us_daily_news.json').read_text()))
    before=read(os.environ.get('NEWS_BEFORE',''))
    old={key(r) for r in before['reports']}
    old_reports={key(r):r for r in before['reports']}
    target=os.environ.get('NEWS_TARGET','').strip()
    if target:
        new=[r for r in current['reports'] if '/'.join(key(r))==target]
        if len(new)!=1: raise ValueError('Target report not found')
    else:
        # A change to the companies list only (names, 受惠／受衝擊) is a label fix: do not send again.
        plain=us_companies.strip_presentation
        new=[r for r in current['reports'] if key(r) not in old or plain(r['events'])!=plain(old_reports[key(r)]['events'])]
    if not new: print('No new report'); return
    if len(new)!=1: raise ValueError('Expected one new session per commit')
    r=new[0]; label='盤前' if r['session']=='pre' else '盤後'
    messages=format_messages(r,label)
    if '--dry-run' in sys.argv:
        print('\n\n'.join(messages)); return
    token=os.environ['TELEGRAM_BOT_TOKEN']
    for msg in messages:
        body=json.dumps({'chat_id':os.environ['TELEGRAM_CHAT_ID'],'text':msg,'parse_mode':'HTML','link_preview_options':{'is_disabled':True}}).encode()
        req=urllib.request.Request(f'https://api.telegram.org/bot{token}/sendMessage',data=body,headers={'Content-Type':'application/json'})
        with urllib.request.urlopen(req,timeout=30) as response:
            result=json.load(response)
            if not result.get('ok'): raise RuntimeError('Telegram rejected message')
            print('Telegram sent message_id:',result.get('result',{}).get('message_id'))

def format_messages(r,label):
    esc=html.escape
    groups=[[],[],[]]
    for e in r['events']:
        impact=str(e['impact']).strip()
        i=1 if any(x in impact for x in ('利空','負面','風險','negative','bearish')) else 0 if any(x in impact for x in ('利多','正面','positive','bullish')) else 2
        groups[i].append(e)
    names=['🟢 利多消息','🔴 利空／風險消息','⚪ 中性／觀察消息']
    header=f"<b>🇺🇸 美股每日新聞｜{label}</b>\n{esc(r['date'])}｜新增 {len(r['events'])} 則\n🟢 利多 {len(groups[0])}　🔴 風險 {len(groups[1])}　⚪ 觀察 {len(groups[2])}"
    footer='\n\n<a href="https://tw-market-monitor.pages.dev/?page=reports&amp;usnews=1">查看完整研究與圖表</a>'
    blocks=[]
    n=0
    for name,events in zip(names,groups):
        for j,e in enumerate(events):
            n+=1
            who='\n'.join(esc(x) for x in us_companies.lines(e,icons=False))
            title=f"<b>{n:02d}｜{esc(e['title'])}</b>"+('\n'+who if who else '')
            analysis=us_companies.annotate(' '.join(e['analysis'].split()),e)
            sentences=re.findall(r'[^。！？；]+[。！？；]?',analysis)
            selected=[]
            for sentence in sentences:
                sentence=sentence.strip()
                if not sentence: continue
                if len(sentence)>260: break
                if sum(map(len,selected))+len(sentence)>340: break
                selected.append(sentence)
                if len(selected)==2: break
            summary='\n'.join('• '+esc(x) for x in selected)
            block=f"<b>{name}</b>\n\n{title}" if j==0 else title
            if summary: block+='\n'+summary
            blocks.append((name,block))
    messages=[]
    current=header
    for name,block in blocks:
        if len((current+'\n\n'+block+footer).encode('utf-16-le'))//2>3800:
            messages.append(current+footer)
            current=header+'\n\n<b>'+name+'（續）</b>'
        current+='\n\n'+block
    messages.append(current+footer)
    return messages

if __name__=='__main__': main()
