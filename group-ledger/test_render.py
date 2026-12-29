"""Check the original worksheet styles on synthetic, in-memory data."""
import unittest
from decimal import Decimal

from PIL import ImageColor
import render


def example(index):
    return dict(date='2027-01-05', first='2027-01-04', capital=10000, avgCapital=5000,
                investedNet=4100, cash=3000, turnover=90, allocation=58, elapsed=0.01,
                totals=[['open', 5000, -900, 50, -850, -17],
                        ['closed', 4000, -1990, 20, -1970, -49.25],
                        ['total', 9000, -2890, 70, -2820, -31.33]],
                priceRates=[-18, -49.75, -32.11], equity=7180, perPerson=-1410,
                history=[['01/05', 12345, -2, index, index-100, 50, 2]],
                historyDates=['2027-01-05'], etfTicker='ETF',
                positions=[['1234', '示範', 1, 5, 4.1, -850, -17, 100, 'TPEx']])


class WorksheetTests(unittest.TestCase):
    def test_raw_priority_boundaries_before_rounding(self):
        for index, bg, fg in [
            ('79.99', '#C00000', '#FFFFFF'), ('80', '#C00000', '#FFFFFF'),
            ('80.001', '#FFC7CE', '#9C0006'), ('100', '#FFC7CE', '#9C0006'),
            ('100.001', '#A9D08E', '#000000'), ('120', '#A9D08E', '#000000'),
            ('120.001', '#375623', '#FFFFFF')
        ]:
            self.assertEqual(render.index_colors(Decimal(index)), (bg, fg))

    def test_conditional_fills_and_font_colors(self):
        image = render.render(example(71.8))
        def check(x, y, expected):
            self.assertEqual(image.getpixel((x*2, y*2)), ImageColor.getrgb(expected))
        check(12, 620, '#C00000')
        check(922, 153, '#7030A0')
        check(994, 410, '#C6E0B4')
        for box, color in [((10, 608, 350, 711), '#FFFFFF'),
                           ((358, 608, 596, 711), '#9C0006'),
                           ((230, 279, 350, 299), '#FF0000'),
                           ((990, 402, 1089, 427), '#9C0006')]:
            crop = image.crop(tuple(2*v for v in box))
            self.assertIn(ImageColor.getrgb(color), set(crop.getdata()))

    def test_preview_strokes_and_alignment(self):
        # Check the final raster at the size shown in a LINE landscape preview.
        im = render.render(example(101)).resize((1280, 727), render.Image.Resampling.LANCZOS)
        # Red channel of the white type on a deep green/gray background.
        for top, bottom, bg in [(212, 234, 84), (323, 345, 89)]:
            band = im.crop((12, top+1, 223, bottom-1)).getchannel('R')
            letters = band.point(lambda x: 255 if x > bg+60 else 0).getbbox()
            self.assertIsNotNone(letters)
            self.assertGreater(letters[2], 204)  # the right edge stays next to the totals
            self.assertGreater(letters[0], 52)
            self.assertGreater(sum(v > bg+65 for v in band.getdata()), 235)
        header = im.crop((635, 94, 753, 144)).getchannel('R')
        self.assertGreater(sum(v > 155 for v in header.getdata()), 45)

    def test_native_faces_and_point_sizes(self):
        if render.WINDOWS:
            render.verify_windows_fonts()
        recorded = []
        class Capture(render.Sheet):
            def cell(self, x, y, right, bottom, text='', size=15, **opts):
                recorded.append((x, y, size*72/96, opts.get('bold', False), opts.get('serif', False)))
        sheet = Capture(0)
        data = example(102)
        render.summary(sheet, data)
        render.holdings(sheet, data)
        for cell in [(8, 0, 20, True, False), (8, 607, 36, True, False),
                     (354, 607, 24, False, False), (226, 90, 12, False, False),
                     (354, 449, 12, True, True), (632, 147, 10, False, True),
                     (757, 147, 10, False, False)]:
            self.assertIn(cell, recorded)
