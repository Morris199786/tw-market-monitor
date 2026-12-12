#!/bin/bash
cd /home/user/tw-market-monitor
run() { CAPITAL=6000000 EXTRA="$2" ONLY=both_600 python3 research/newmodel/robust_mc.py /tmp/nm/dev_fix.npz data/master.json /tmp/nm/aln_$1.json 100 > /tmp/nm/aln_$1.log 2>&1; }
B='"jump_th":0,"cool":10,"cool_miss":0'
run base "{$B}" &
run a "{\"rm\":{\"mom_w\":0.5},$B}" &
run b "{\"rm\":{\"same_exit\":true},$B}" &
run c "{$B,\"guard_merge\":true}" &
run ab "{\"rm\":{\"mom_w\":0.5,\"same_exit\":true},$B}" &
run ac "{\"rm\":{\"mom_w\":0.5},$B,\"guard_merge\":true}" &
run bc "{\"rm\":{\"same_exit\":true},$B,\"guard_merge\":true}" &
run abc "{\"rm\":{\"mom_w\":0.5,\"same_exit\":true},$B,\"guard_merge\":true}" &
wait; echo done > /tmp/nm/aln_done
