import sys,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from minervini_patterns import clean_bars,pivots,rs_ranks,trend,setup_at,find_vcp,find_cup,find_power,find_ipo,hidden_swing,contractions,limit_companies,liquid_enough,unbroken_setup,analyze,separate_lists
class Patterns(unittest.TestCase):
 def bars(self,n=260):
  from datetime import date,timedelta
  return [dict(time=str(date(2025,1,1)+timedelta(days=i)),open=100+i,high=102+i,low=99+i,close=101+i,volume=1000) for i in range(n)]
 def test_future(self):
  b=self.bars();self.assertEqual(len(clean_bars(b,b[99]['time'])),100)
 def test_duplicate(self):
  b=self.bars();self.assertRaises(ValueError,clean_bars,b+[b[-1]],b[-1]['time'])
 def test_bad_ohlc(self):
  b=self.bars();b[-1]['low']=10000;self.assertEqual(len(clean_bars(b,b[-1]['time'])),259)
 def test_insufficient(self):self.assertEqual(trend(self.bars(200),90),[])
 def test_rs_ties(self):
  b=self.bars();r=rs_ranks({'a':b,'b':b});self.assertEqual(r['a'],r['b'])
 def test_trend(self):self.assertTrue(all(c['passed'] for c in trend(self.bars(),90)))
 def test_no_fake_swings(self):self.assertEqual([p[0] for p in pivots(self.bars(),0,260)],[])
 def test_flat_geometry(self):
  b=self.bars()
  for i in range(225,260):b[i].update(open=350,close=351,high=354 if i>225 else 360,low=345)
  candidates=[s for s in setup_at(b,260) if s['pattern']=='flat'];self.assertTrue(candidates)
  self.assertTrue(all(s['end']==259 and s['pivot']==360 for s in candidates))
class Limit(unittest.TestCase):
 def test_empty(self):self.assertEqual(limit_companies([]),[])
 def test_no_padding(self):self.assertEqual(len(limit_companies([{'ticker':'A'}])),1)
 def test_cap_unique(self):
  rows=[{'ticker':str(i)} for i in range(15)]+[{'ticker':'0'}]
  out=limit_companies(rows)
  self.assertEqual(len({x['ticker'] for x in out}),10)
  self.assertEqual(sum(x['ticker']=='0' for x in out),2)
class Audit(unittest.TestCase):
 def test_illiquid_rejected(self):
  b=Patterns().bars()
  self.assertFalse(liquid_enough(b))
  self.assertEqual(analyze(b,90),[])
 def test_prior_breakout_cannot_hide_in_base(self):
  b=Patterns().bars();s={'pivot_at':250,'pivot':355}
  self.assertFalse(unbroken_setup(b,s,260))
 def test_contracted_volume_required(self):
  from unittest.mock import patch
  b=Patterns().bars()
  for row in b:row['volume']=1000000
  setup={'segments':[], 'start':240,'pivot':1000,'pivot_at':240,'last_from':250,'stop':1,'steps':[]}
  with patch('minervini_patterns.setup_at',return_value=[setup]):
   self.assertEqual(analyze(b,90),[])
class Separate(unittest.TestCase):
 def test_qualified_and_watch_do_not_mix(self):
  rows=[{'ticker':'A','qualified':True,'status':'breakout'}, {'ticker':'A','qualified':False,'status':'forming'}, {'ticker':'B','qualified':False,'status':'near'}, {'ticker':'C','qualified':False,'status':'failed'}]
  q,w=separate_lists(rows)
  self.assertEqual([s['ticker'] for s in q],['A'])
  self.assertEqual([s['ticker'] for s in w],['B'])
 def test_no_minimum_and_separate_limits(self):
  self.assertEqual(separate_lists([]),([],[]))
  rows=[{'ticker':str(i),'qualified':i<12,'status':'breakout' if i<12 else 'forming'} for i in range(25)]
  q,w=separate_lists(rows)
  self.assertEqual(len(q),10);self.assertEqual(len(w),10)
 def test_missing_volume_becomes_observation_only(self):
  from unittest.mock import patch
  b=Patterns().bars()
  for row in b:row['volume']=1000000
  setup={'segments':[], 'start':240,'end':259,'pivot':1000,'pivot_at':240,'last_from':250,'steps':[],'stop':100,'pattern':'flat'}
  with patch('minervini_patterns.setup_at',side_effect=lambda *args:[dict(setup)]):
   self.assertEqual(analyze(b,90),[])
   observed=analyze(b,90,include_observations=True)
   self.assertEqual(len(observed),1)
   self.assertFalse(observed[0]['qualified'])
   self.assertEqual(observed[0]['bucket'],'observation')
   self.assertTrue(observed[0]['pending_reasons'])
def path(*points):
 """Bars walking in straight lines between (session, price) points."""
 from datetime import date,timedelta
 out=[]
 for (a,p),(b,q) in zip(points,points[1:]):
  for i in range(a,b):
   c=p+(q-p)*(i-a)/(b-a);out.append(dict(time=str(date(2024,1,1)+timedelta(days=i)),open=c,high=c*1.002,low=c*.998,close=c,volume=1000))
 return out
class Shapes(unittest.TestCase):
 def test_vcp_counts_contractions(self):
  b=path((0,50),(200,100),(215,75),(230,96),(238,84),(246,94),(251,89),(256,93))
  s=find_vcp(b,len(b));self.assertEqual(len(s['segments']),3)
  self.assertAlmostEqual(s['pivot'],94,delta=1)
 def test_widening_swings_are_not_vcp(self):
  b=path((0,50),(200,100),(210,92),(220,99),(235,78),(250,95),(256,94))
  self.assertIsNone(find_vcp(b,len(b)))
 def test_hidden_swing(self):
  b=path((0,100),(20,65),(40,95),(60,68),(80,96),(90,90))
  seg=[dict(start=0,end=20,depth_pct=35),dict(start=80,end=89,depth_pct=6)]
  self.assertTrue(hidden_swing(b,seg))
 def test_cup_with_handle_and_cheat_differ_by_height(self):
  cup=path((0,50),(200,100),(220,78),(240,75),(265,98),(272,93),(276,96))
  self.assertEqual([s['pattern'] for s in find_cup(cup,len(cup))],['cup'])
  cheat=path((0,50),(200,100),(220,78),(240,75),(255,88),(262,84),(266,86))
  self.assertEqual([s['pattern'] for s in find_cup(cheat,len(cheat))],['cheat'])
 def test_left_rim_must_be_a_real_high(self):
  b=path((0,50),(180,140),(200,100),(220,78),(240,75),(265,98),(272,93),(276,96))
  self.assertFalse([s for s in find_cup(b,len(b)) if s['start']==200])
 def test_power_needs_a_double(self):
  def flag(top):
   b=path((0,50),(100,50),(130,top),(140,top*.9),(150,top*.96))
   for x in b[100:131]:x['volume']=4000
   return b
  self.assertEqual(find_power(flag(110),150)['pattern'],'power')
  self.assertIsNone(find_power(flag(80),150))
 def test_first_base_only(self):
  b=path((0,50),(50,80),(65,68),(80,78));self.assertEqual(find_ipo(b,80)['pattern'],'ipo')
  b=path((0,50),(30,80),(50,68),(70,90),(85,78),(100,88));self.assertIsNone(find_ipo(b,100))
class QualityReview(unittest.TestCase):
 def flat(self):
  from datetime import date,timedelta
  closes=[92]*15+[92,93,92,92,93,93,93]
  bars=[dict(time=str(date(2024,1,5)+timedelta(weeks=i)),open=p,close=p,
             high=94,low=(86 if i<19 else 91),volume=50000,sessions=5,complete=True)
        for i,p in enumerate(closes)]
  for b in bars[-2:]:b['volume']=25000
  return bars,dict(kind='flat',start=15,end=21,pivot=94,dry=True)

 def test_finished_base_does_not_depend_on_breakout_or_future_price(self):
  from pattern_quality import assess
  bars,s=self.flat()
  result=assess(bars,s,weekly=True)
  self.assertEqual(result['tier'],'ready')
  future=dict(bars[-1],high=150,close=143,volume=5000000)
  self.assertEqual(assess(bars+[future],s,weekly=True),result)

 def test_one_week_rebound_does_not_make_a_flat_base(self):
  from pattern_quality import assess
  bars,s=self.flat()
  # 2535 week ending Dec 24, 2026. The upper edge reappears only on the last bar.
  rows=[(92.6,88.6,92.4),(94,83,83),(90.1,81.4,86.5),(88.5,86.1,86.7),
        (86.8,84.3,85.2),(87,81,86.1),(93.9,86.1,92.6)]
  for b,(hi,lo,c) in zip(bars[-7:],rows):b.update(high=hi,low=lo,close=c,open=c)
  bars[-1].update(volume=2100000,sessions=4)
  s['dry']=False
  result=assess(bars,s,weekly=True)
  self.assertEqual(result['tier'],'weak')
  failures={c['id'] for c in result['checks'] if not c['passed']}
  self.assertTrue({'maturity','tests','lows','tight','spike','dry'}<=failures)
  self.assertTrue(all(s['start']<=i<=s['end'] for c in result['checks'] for i in c['indices']))
  self.assertEqual(result['primary'],'maturity')

 def test_short_week_uses_daily_average_for_abnormal_volume(self):
  from pattern_quality import assess
  bars,s=self.flat()
  bars[-1].update(volume=40000,sessions=1)
  bars[-2]['volume']=50000
  q=assess(bars,s,weekly=True)
  self.assertTrue(next(c for c in q['checks'] if c['id']=='spike')['critical'])
  self.assertEqual(q['tier'],'weak')

 def test_price_wick_is_not_a_vcp_close_recovery(self):
  from pattern_quality import assess
  bars=[dict(time=f'2026-01-{i+1:02d}',high=h,low=l,close=c,volume=10000)
        for i,(h,l,c) in enumerate([(100,95,97),(95,85,90),(87,80,84),(87,83,85),
                                     (91,86,88),(89,85,87),(90,87,90)])]
  s=dict(pattern='vcp',start=0,end=6,segments=[dict(start=0,end=2),dict(start=4,end=5)])
  q=assess(bars,s,dry=True)
  self.assertFalse(next(c for c in q['checks'] if c['id']=='geo_recovery')['passed'])
  self.assertNotEqual(q['tier'],'ready')

if __name__=='__main__':unittest.main()
