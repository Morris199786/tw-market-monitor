"""Network-free fixtures for official closing reports."""
import unittest
from datetime import date
from unittest.mock import patch

import market

DAY = '2026-06-01'


class MarketTests(unittest.TestCase):
    def setUp(self):
        self.index = {'fields': ['指數', '收盤指數'], 'data': [
            ['發行量加權股價報酬指數', '89,000'], ['發行量加權股價指數', '12,345.67']]}
        self.twse = {'stat': 'OK', 'date': '20260601', 'tables': [self.index, {
            'fields': ['證券名稱', '證券代號', '收盤價'], 'data': [
                ['模擬甲', '1234', '1,234.56'], ['參考', '00981A', '20.55'],
                ['模擬基金', '00992A', '10.5'], ['無報價', '4567', '--']]}]}
        self.otc = {'reportDate': '115/06/01', 'tables': [
            {'title': '其他', 'fields': ['代號','名稱','收盤'], 'data': [['9999','其他','1']]},
            {'title': '上櫃股票行情', 'fields': ['代號','名稱','收盤'], 'data': [['2345','模擬乙','7']]}]}
        self.enterContext(patch.dict(market.MINIMUM, {'twse': 1, 'tpex': 1}))
        self.enterContext(patch.object(market, 'close_cutoff', return_value=date.fromisoformat(DAY)))
        self.get = self.enterContext(patch.object(market, 'get_json', side_effect=lambda url, **kw:
            self.otc if url == market.TPEX_DAILY else self.twse))

    def test_dated_whole_market(self):
        result = market.load_market(DAY)
        self.assertEqual(set(result['quotes']), {'1234','2345','00981A','00992A'})
        self.assertEqual(result['quotes']['1234'], {'name':'模擬甲','close':1234.56,'session':DAY,'exchange':'TWSE'})
        self.assertEqual(result['quotes']['2345']['exchange'], 'TPEx')
        self.assertEqual(result['quotes']['00981A']['exchange'], 'TWSE')
        self.assertEqual((result['date'],result['taiex'],result['etf']), (DAY,12345.67,20.55))
        self.assertEqual([c.kwargs['params'] for c in self.get.call_args_list], [
            {'date':'20260601','type':'ALLBUT0999','response':'json'},
            {'date':'2026/06/01','id':'','response':'json'}])

    def test_unheld_secondary_etf_can_be_missing(self):
        self.twse['tables'][1]['data'].pop(2)
        self.assertNotIn('00992A', market.load_market(DAY)['quotes'])

    def test_refuses_unfinished_or_injected_requests(self):
        for day in ['2026-06-02', '2026-01-32', '20260601', None, DAY+'&x=1']:
            with self.assertRaises(RuntimeError):
                market.load_market(day)
        self.get.assert_not_called()

    def test_rejects_stale_and_incomplete_feeds(self):
        for obj, key, value in [
            (self.otc,'reportDate','115/05/29'), (self.twse,'date','20260529'),
            (self.twse['tables'][1],'date','20260529'), (self.index,'data',[]),
            (self.otc['tables'][1],'data',[]), (self.twse,'stat','未發布'),
            (self.twse['tables'][1],'data',self.twse['tables'][1]['data'][:1]),
            (market.MINIMUM,'twse',500), (market.MINIMUM,'tpex',300)
        ]:
            with patch.dict(obj,{key:value}), self.assertRaises(RuntimeError):
                market.load_market(DAY)

    def test_empty_tpex_uses_complete_dated_regular_close(self):
        self.otc['tables'][1]['data'] = []
        table = {'title': market.REGULAR_TITLE, 'date': '115/06/01',
                 'fields': ['代號', '名稱', '收盤 '], 'data': [['2345', '模擬乙', '9.7']]}
        regular = {'date': '20260601', 'stat': 'ok', 'tables': [table]}
        feeds = {market.TPEX_DAILY: self.otc, market.TPEX_REGULAR: regular}
        self.get.side_effect = lambda url, **kw: feeds.get(url, self.twse)
        quote = market.load_market(DAY)['quotes']['2345']
        self.assertEqual(quote, {'name':'模擬乙','close':9.7,'session':DAY,'exchange':'TPEx'})
        self.assertEqual(self.get.call_args.kwargs['params']['d'], '115/06/01')
        for obj, data in [(table, {'date':'115/05/29'}), (regular, {'date':'20260529'}),
                          (table, {'data':[]}), (table, {'data':table['data']*2}),
                          (regular, {'stat':'unpublished'}), (market.MINIMUM, {'tpex':700})]:
            with patch.dict(obj,data), self.assertRaises(RuntimeError):
                market.load_market(DAY)
