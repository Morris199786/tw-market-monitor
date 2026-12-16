import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts' / 'report_line'))
import us_companies as uc  # noqa: E402


EVENT = {'tickers': ['STM', 'AMZN', 'COHR', 'LITE'], 'companies': [
    {'ticker': 'STM', 'name': '意法半導體', 'role': 'benefit', 'note': '拿到長約'},
    {'ticker': 'COHR', 'name': 'Coherent', 'role': 'hurt', 'note': '訂單可能被分走'},
    {'ticker': 'LITE', 'name': 'Lumentum', 'role': 'hurt', 'note': '訂單可能被分走'},
    {'ticker': 'AMZN', 'role': 'related'}]}


class UsCompanies(unittest.TestCase):
    def test_lines_split_roles_with_names(self):
        self.assertEqual(uc.lines(EVENT), [
            '👍 受惠：意法半導體 STM（拿到長約）',
            '⚠️ 可能受衝擊：Coherent COHR、Lumentum LITE（訂單可能被分走）',
            '👀 連帶觀察：亞馬遜 AMZN'])

    def test_chat_lines_use_plain_marks(self):
        self.assertEqual(uc.lines(EVENT, chat=True), [
            '▲ 受惠：意法半導體 STM（拿到長約）',
            '▼ 受衝擊：Coherent COHR、Lumentum LITE（訂單可能被分走）',
            '○ 觀察：亞馬遜 AMZN'])

    def test_old_entries_fall_back_to_named_tickers(self):
        self.assertEqual(uc.lines({'tickers': ['MU', '000660.KS', 'META']}, icons=False),
                         ['相關公司：美光 MU、SK海力士 韓股、Meta'])

    def test_annotate_skips_tickers_already_named(self):
        text = '意法半導體（STM）上漲，COHR 下跌，Lumentum（LITE）持平。'
        self.assertEqual(uc.annotate(text, EVENT), '意法半導體（STM）上漲，Coherent COHR 下跌，Lumentum（LITE）持平。')

    def test_label_fix_is_not_new_news(self):
        plain = dict(EVENT)
        plain.pop('companies')
        self.assertEqual(uc.strip_presentation([EVENT]), [plain])


if __name__ == '__main__':
    unittest.main()
