import sys; sys.argv=['x']
exec(open('research/newmodel/fz_redesign.py').read().split("if __name__")[0])
def sp(wsp):  # set speed weight, scale others to fill
    rest={a:b for a,b in W0.items() if a!='speed'}; t=sum(rest.values()); x={a:b/t*(1-wsp) for a,b in rest.items()}
    if wsp>0: x['speed']=wsp
    return x
C={}
for wsp in (0.35,0.2,0.1,0.0):
    for wb in (0,0.1,0.15,0.2):
        C[f'速度{int(wsp*100)}% 季線下{int(wb*100)}%']=(addb(sp(wsp),wb) if wb else sp(wsp),{})
out={}
for n,(w,kw) in C.items():
    out[n]=evalv(w,kw)
    print(show(n,out[n]))
print('--- reference periods ---')
for n in ('速度35% 季線下0%','速度0% 季線下0%','速度35% 季線下15%','速度0% 季線下15%','速度10% 季線下15%','速度0% 季線下10%','速度0% 季線下20%'):
    for p in ('2016-18','2019-24'): print(show(n,out[n],p))
json.dump(dict(combos=out,weights={n:w for n,(w,kw) in C.items()}),open('/tmp/nm/fz_redesign2.json','w'),ensure_ascii=False,indent=1)
