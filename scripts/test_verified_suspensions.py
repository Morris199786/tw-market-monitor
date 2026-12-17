"""Offline coverage for session-bound TPEx suspension verification."""
import unittest
from unittest.mock import patch
import verified_suspensions as suspensions

DAY = '2026-12-17'
ROW = {'Date': '1151217', 'SecuritiesCompanyCode': '6870', 'CompanyName': '騰雲',
       'SuspensionOfTrading': 'Ｙ', 'AlteredTrading': '', 'ManagedStock': ''}


class SuspensionTests(unittest.TestCase):
    def test_archived_evidence_checks_actual_suspension_flag(self):
        with patch.object(suspensions, '_load_tpex', side_effect=AssertionError('unexpected live lookup')):
            verified = suspensions.verified_suspensions(DAY, {'6870','2067'})
            self.assertEqual(set(verified), {'6870'})
            self.assertEqual(verified['6870']['name'], '騰雲')
            self.assertEqual(verified['6870']['date'], DAY)

    def test_missing_only_and_roc_date(self):
        for flag in ('Ｙ', 'Y'):
            rows = [dict(ROW, SuspensionOfTrading=flag), dict(ROW, SecuritiesCompanyCode='8084')]
            with patch.object(suspensions, '_load_tpex', return_value=rows):
                self.assertEqual(suspensions.live_suspensions(DAY, {'6870','2330'}),
                                 {'6870': {'ticker':'6870', 'date':DAY, 'market':'tpex',
                                           'source':'https://www.tpex.org.tw/openapi/v1/tpex_cmode',
                                           'name':'騰雲'}})

    def test_empty_holds_do_not_fetch(self):
        with patch.object(suspensions, '_load_tpex') as get:
            self.assertEqual(suspensions.live_suspensions(DAY, set()), {})
            get.assert_not_called()

    def test_invalid_or_mixed_evidence_rejected(self):
        wrong = dict(ROW, Date='1151216')
        for rows in ([], None, {}, ['6870'], [wrong], [ROW, wrong], [ROW, ROW],
                     [dict(ROW, CompanyName='')], [dict(ROW, SecuritiesCompanyCode=6870)],
                     [dict(ROW, Date='20261217')], [dict(ROW, Date='11512170')]):
            with self.subTest(rows=rows):
                self.assertEqual(suspensions.parse_tpex_suspensions(DAY, {'6870'}, rows), {})
        for day in ('20261217', '2026-12-16', '2026-12-18', '2026-12-32', None):
            self.assertEqual(suspensions.parse_tpex_suspensions(day, {'6870'}, [ROW]), {})

    def test_other_flags_do_not_imply_a_halt(self):
        for flag in ('', 'Ｎ', 'YESTERDAY', 'y', '1', None, True):
            row = dict(ROW, SuspensionOfTrading=flag, AlteredTrading='Ｙ', ManagedStock='Ｙ')
            self.assertEqual(suspensions.parse_tpex_suspensions(DAY, {'6870'}, [row]), {})

    def test_network_failure_is_not_proof(self):
        with patch.object(suspensions, '_load_tpex', side_effect=RuntimeError('unavailable')):
            self.assertEqual(suspensions.live_suspensions(DAY, {'6870'}), {})


if __name__ == '__main__':
    unittest.main()
