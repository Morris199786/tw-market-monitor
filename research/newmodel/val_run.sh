#!/bin/bash
cd /home/user/tw-market-monitor
B='"cool":10,"cool_miss":0,"guard_merge":true,"jump_th":0,"vol_cap":0.05'
for v in v2n v3; do
 if [ $v = v3 ]; then RM='"rm":{"mom_w":0.5,"same_exit":true},'; else RM=''; fi
 for c in 2000000 6000000 20000000; do
  P=$(python3 -c "import json;p=json.load(open('/tmp/nm/v3rep_6000000.json'))['params'];p.update(rm={},capital=$c);p.update(json.loads('{$RM$B}'));print(json.dumps(p))")
  VAL=1 python3 research/newmodel/report_monthly.py /tmp/nm/val_fix.npz data/master.json /tmp/nm/valrep_${v}_$c.json "$P" 2023-01-01 2024-12-31 > /tmp/nm/valrep_${v}_$c.log 2>&1
  VAL=1 RAW=1 CAPITAL=$c EXTRA="{$RM$B}" ONLY=both_600 python3 research/newmodel/robust_mc.py /tmp/nm/val_fix.npz data/master.json /tmp/nm/valmc_${v}_$c.json 150 > /tmp/nm/valmc_${v}_$c.log 2>&1 &
 done
done
wait; echo done > /tmp/nm/val_done
