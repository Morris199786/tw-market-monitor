#!/bin/bash
cd /home/user/tw-market-monitor
X='{"cool":10,"cool_miss":0,"guard_merge":true,"jump_th":0}'
for c in 2000000 6000000 20000000; do
 P=$(python3 -c "import json;p=json.load(open('/tmp/nm/v3rep_6000000.json'))['params'];p.update(rm={},capital=$c,**json.loads('$X'));print(json.dumps(p))")
 python3 research/newmodel/report_monthly.py /tmp/nm/dev_fix.npz data/master.json /tmp/nm/v2nrep_$c.json "$P" 2019-01-02 > /tmp/nm/v2nrep_$c.log 2>&1 &
 CAPITAL=$c EXTRA="$X" ONLY=both_600 python3 research/newmodel/robust_mc.py /tmp/nm/dev_fix.npz data/master.json /tmp/nm/v2nmc_$c.json 150 > /tmp/nm/v2nmc_$c.log 2>&1 &
done
wait; echo done > /tmp/nm/v2n_done
