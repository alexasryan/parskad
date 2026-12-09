import csv
from email.message import EmailMessage
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from kad_parser import Case, ParseError, card_link, from_html, assemble, decode_data

DAY = "2026-12-08"
UID1 = "22cd5b7f-d7d0-417a-a22d-327baa153130"
UID2 = "a22d1e86-5247-49f4-a3ef-28563d49c9c4"
UID3 = "b22d1e86-5247-49f4-a3ef-28563d49c9c4"
UID4 = "c22d1e86-5247-49f4-a3ef-28563d49c9c4"

def row(number, uid, d="08.12.2026", href=None, new_cell=False):
    link = href if href is not None else f"/Card/{uid}"
    sep = '</td><td class="case-date">' if new_cell else '<br>'
    return (
        f'<tr><td class="b-case-num"><img title="Гражданское дело"><a class="num_case" href="{link}">'
        f'<span>{number}</span></a>{sep}<span class="b-case-date">{d}</span></td>'
        f'<td>Сторона: Тестовой организации</td><td>12.12.2026</td></tr>'
    )

def page(rows, n=1, pages=1, total=1):
    return (
        '<!doctype html><meta charset="utf-8"><table id="b-cases"><tbody>'+''.join(rows)+'</tbody></table>'+
        f'<input id="documentsPagesCount" value="{pages}"><input id="documentsPage" value="{n}">'+
        f'<input id="documentsTotalCount" value="{total}">'
    )

class ParserTests(unittest.TestCase):
    def test_exact_day_and_prefix_date_not_taken_from_hearing(self):
        html = page([row("А40-890001/2026", UID1),
                     row("А41-890001/2026", UID2),
                     row("А40-890002/2026", UID3, "07.12.2026"),
                     row("A40-890003/2026", UID4, DAY, new_cell=True)], total=4)
        cases, view = from_html(html, DAY)
        self.assertEqual([x.number for x in cases], ["А40-890001/2026","А40-890003/2026"])
        self.assertEqual({x.registration_date for x in cases}, {DAY})
        self.assertEqual(cases[0].category, "гражданское")
        self.assertEqual(view["parsed_links"], 4)

    def test_links_are_only_genuine_card_links(self):
        for x in ["javascript:alert(1)",f"https://evil.invalid/Card/{UID1}",
                  f"https://kad.arbitr.ru@evil.invalid/Card/{UID1}",
                  "https://kad.arbitr.ru/Card/00000000-0000-0000-0000-000000000000",
                  f"https://kad.arbitr.ru:8000/Card/{UID1}"]:
            self.assertIsNone(card_link(x))
        self.assertEqual(card_link(f"/Card?CaseId={UID1}"), f"https://kad.arbitr.ru/Card/{UID1}")

    def test_real_card_url_and_mismatched_number(self):
        actual = "https://kad.arbitr.ru/Card?number=%D0%9040-404707%2F2026"
        self.assertEqual(card_link(actual, "А40-404707/2026"), actual)
        self.assertIsNone(card_link(actual, "А40-12345/2026"))
        self.assertIsNone(card_link(actual + "&Number=А40-12345/2026"))
        self.assertIsNone(card_link(actual + "&caseId=" + UID1))
        here = Path(__file__).parent
        out = assemble([here/"real-example.html"], "2026-11-16", False)
        self.assertEqual(out["count"], 1)
        self.assertEqual(out["cases"][0]["number"], "А40-404707/2026")
        self.assertEqual(out["cases"][0]["url"], actual)
        self.assertFalse(out["pagination_verified"])

    def test_access_screen_and_unloaded_page_not_counted_as_empty(self):
        for x in ["<div id='captcha-form'>Verify you are human</div>",
                  "<body>Доступ ограничен</body>",
                  "<body>Укажите атрибуты дела для поиска<div hidden>По вашему запросу дел не найдено</div></body>"]:
            with self.subTest(x=x):
                with self.assertRaises(ParseError):
                    from_html(x, DAY)
        cases, _ = from_html(page([],pages=0,total=0)+"По вашему запросу дел не найдено", DAY)
        self.assertEqual(cases, [])

    def test_partial_or_malformed_rows_fail_closed(self):
        for x in [row("А40-890001/2026", UID1, "дата скрыта").replace("12.12.2026","судья"),
                  row("А40-890001/2026", UID1, href="#")]:
            with self.assertRaisesRegex(ParseError, "неполной датой/ссылкой"):
                from_html(page([x]), DAY)

    def test_duplicate_rows_across_files_and_pagination(self):
        with tempfile.TemporaryDirectory() as d:
            one, two = Path(d)/"1.html", Path(d)/"2.html"
            one.write_text(page([row("А40-890001/2026",UID1)],1,2,2), encoding="utf-8")
            two.write_text(page([row("А40-890002/2026",UID2)],2,2,2), encoding="utf-8")
            with self.assertRaisesRegex(ParseError, "все страницы"):
                assemble([one], DAY, True)
            result=assemble([one,one,two],DAY,True)
            self.assertTrue(result["pagination_verified"])
            self.assertEqual(result["count"],2)
            two.write_text(page([row("А40-890001/2026",UID3)],2,2,2), encoding="utf-8")
            with self.assertRaisesRegex(ParseError,"Разные карточки"):
                assemble([one,two],DAY,True)

    def test_mhtml_export(self):
        with tempfile.TemporaryDirectory() as d:
            p = Path(d)/"page.mhtml"
            msg = EmailMessage()
            msg.set_content("Test export")
            msg.add_alternative(page([row("А40-890001/2026",UID1)]), subtype="html")
            p.write_bytes(msg.as_bytes())
            cases, _ = from_html(decode_data(p), DAY)
            self.assertEqual(len(cases), 1)

    def test_cli_writes_both_formats_without_party_data(self):
        here=Path(__file__).parent
        with tempfile.TemporaryDirectory() as d:
            report,csv_out=Path(d)/"report.json",Path(d)/"report.csv"
            run=subprocess.run([sys.executable,str(here/"kad_parser.py"),str(here/"synthetic-test.html"),
                                "--date",DAY,"--require-all-pages","--out",str(report),"--csv",str(csv_out)],
                               capture_output=True,text=True,check=True)
            data=json.loads(report.read_text(encoding="utf-8"))
            self.assertEqual([x["number"] for x in data["cases"]], ["А40-890001/2026","А40-890003/2026"])
            with csv_out.open(encoding="utf-8-sig",newline="") as file:
                rows=list(csv.DictReader(file,delimiter=';'))
            self.assertEqual(len(rows),2)
            self.assertNotIn("Тестовой",csv_out.read_text(encoding="utf-8-sig"))

if __name__ == "__main__":
    unittest.main()
