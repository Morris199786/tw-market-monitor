"""Offline regression checks, using only invented data."""
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import convert_invest as importer


def sample(previous=False):
    data = {
        'A4': '００１２３ｘ', 'B4': '11.5' if previous else '12', 'C4': '1.25',
        'D4': '14375' if previous else '15000', 'E4': '10',
        'J4': '待確認', 'K4': '20', 'L4': '0.5', 'M4': '10000', 'N4': '19',
        'D28': '100', 'M28': '200', 'V28': '300', 'M58': '400',
        'A36': '券商甲', 'J36': '券商乙', 'G57': '300', 'G58': '-25', 'G59': '50',
        'A64': '2010', 'A66': '2011', 'A68': '2012', 'D64': '2', 'G65': '-0.5',
        'T75': '24375' if previous else '25000', 'X75': '2375' if previous else '3000',
        'X76': '1000', 'X77': '25375' if previous else '26000',
        'M74': '1.77' if previous else '1.8325', 'M76': '0.0625',
    }
    formulas = {}
    for i, ref in enumerate(('D4+D5', 'M4', 'D6', 'D7', 'V4', 'V5', 'V6'), 66):
        formulas[f'T{i}'] = ref
        data[f'S{i}'] = f'類別{i}'
    return data, formulas, []


def example_book():
    return {
        '1': sample(), '2': sample(True),
        'Me': (dict(A2='2012-01-02', B4='甲', B5='200', B6='10', B7='40',
                    B8='1', A16='30', C18='500'), {}, []),
        'chart': (dict(B3='41000', C3='1.77', B4='41001', C4='1.83'), {}, []),
    }


class PrivateImportTests(unittest.TestCase):
    def test_snapshots_and_units(self):
        with patch.object(importer, 'sheets', return_value=example_book()):
            d = importer.convert(None)
        self.assertEqual(d['asOf'], importer.day('41001'))
        self.assertEqual(len(d['groups']), 5)
        self.assertEqual(d['groups'][0]['positions'][0], dict(
            ticker='00123X', name='00123X', shares=1250, mark=12, cost=10, category='類別66'))
        self.assertEqual(d['groups'][1]['positions'][0]['ticker'], '')
        self.assertEqual(d['groups'][3]['realized'], 325)
        self.assertEqual(d['history'][1]['amounts'], [0, -5000, 0, 0, 0])
        self.assertEqual(d['reserves']['items'][0]['deposit'], 40)
        self.assertEqual(d['previousPnl'], 17700)
        self.assertEqual(d['trend'][-1]['value'], 18300)
        self.assertEqual(d['previousBook']['trend'], d['trend'][:-1])
        self.assertEqual(d['previousBook']['asOf'], importer.day('41000'))
        self.assertEqual(d['previousBook']['groups'][0]['positions'][0]['mark'], 11.5)
        self.assertNotIn('previousBook', d['previousBook'])

    def test_symbol_matching_only_with_unique_names_or_explicit_confirmation(self):
        master = {'1432': {'name': '甲'}, '1478': {'name': '甲'}, '1278': {'name': '乙*'}}
        self.assertEqual(importer.symbols(master), {'乙': '1278'})
        with patch.object(importer, 'sheets', return_value=example_book()):
            result = importer.convert(None, master, aliases={'待確認': '00123x'})
        for ledger in (result, result['previousBook']):
            self.assertEqual(ledger['groups'][1]['positions'][0]['ticker'], '00123X')
        for bad in ({'甲': 1432}, {'甲': '123'}, {'乙': '1478'}):
            with self.assertRaises(ValueError):
                importer.symbols(master, bad)

    def test_explicit_alias_keeps_original_name_market_and_both_days(self):
        master = {'7788': {'name': '測試公司', 'market': 'esb'}}
        with patch.object(importer, 'sheets', return_value=example_book()):
            d = importer.convert(None, master, aliases={'待確認': '7788'})
            for statement in (d, d['previousBook']):
                pos = statement['groups'][1]['positions'][0]
                self.assertEqual((pos['ticker'], pos['name'], pos['officialName'], pos['market']),
                                 ('7788', '待確認', '測試公司', 'esb'))
            self.assertEqual(importer.convert(None, master)['groups'][1]['positions'][0]['ticker'], '')

    def test_worksheet_pools_follow_each_cells_denominator(self):
        source = example_book()
        source['1'][1].update({'H4': 'D4/(D$26+D$56)', 'Q4': 'M4/M$26'})
        source['1'][0]['D30'] = '15100'
        with patch.object(importer, 'sheets', return_value=source):
            groups = importer.convert(None)['groups']
            self.assertEqual(groups[0]['positions'][0]['weightGroups'], [0, 3])
            self.assertEqual(groups[1]['positions'][0]['weightGroups'], [1])
            source['1'][0]['D30'] = '15000'
            with self.assertRaises(ValueError):
                importer.convert(None)

    def test_invalid_ledger_fails_closed(self):
        for key, value in [('M76', '0'), ('D4', '10'), ('C4', '1.2505'),
                           ('A4', '123'), ('A4', '123x'), ('X76', 'NaN')]:
            source = example_book()
            source['1'][0][key] = value
            with patch.object(importer, 'sheets', return_value=source), self.assertRaises(ValueError):
                importer.convert(None)
        for expr in ('D4+D4', 'D4+INDIRECT("E7")'):
            source = example_book()
            source['1'][1]['T66'] = expr
            with patch.object(importer, 'sheets', return_value=source), self.assertRaises(ValueError):
                importer.convert(None)

    def test_source_cells_preserve_types_comments_and_shared_formulas(self):
        # Tiny in-memory XML fragments exercise the parser without opening a private file.
        stream = io.BytesIO()
        with ZipFile(stream, 'w') as fixture:
            fixture.writestr('xl/workbook.xml', '<workbook xmlns:r="r"><sheet name="1" r:id="x"/></workbook>')
            fixture.writestr('xl/_rels/workbook.xml.rels',
                             '<rels><r Id="x" Target="worksheets/a.xml"/></rels>')
            fixture.writestr('xl/sharedStrings.xml', '<sst><si><t>00123X</t></si></sst>')
            fixture.writestr('xl/worksheets/a.xml', '''<sheet>
                <c r="B1" t="s"><v>0</v></c>
                <c r="C1"><f t="shared" si="1">D1/$D$3</f><v>0.25</v></c>
                <c r="C2"><f t="shared" si="1"/><v>0.75</v></c>
                <c r="D3" t="inlineStr"><is><t>標籤</t></is></c>
                </sheet>''')
            fixture.writestr('xl/worksheets/_rels/a.xml.rels',
                             '<rels><r Type="r/comments" Target="../c.xml"/></rels>')
            fixture.writestr('xl/c.xml', '<comments><comment ref="C2"><t>附註</t></comment></comments>')
        cells = importer.sheets(stream)['1'][2]
        self.assertEqual(cells, [['B1', '00123X', '', ''], ['C1', 0.25, '=D1/$D$3', ''],
                                 ['C2', 0.75, '=D2/$D$3', '附註'], ['D3', '標籤', '', '']])

    def test_private_output_is_exclusive(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'sample.json'
            importer.write_private(path, {'a': 1})
            with self.assertRaises(FileExistsError):
                importer.write_private(path, {'a': 2})
            self.assertEqual(json.loads(path.read_text()), {'a': 1})
        with self.assertRaises(ValueError):
            importer.write_private(Path(__file__), {})


if __name__ == '__main__':
    unittest.main()
