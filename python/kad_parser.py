#!/usr/bin/env python3
"""Parse locally saved public KAD results. No HTTP, logins, browser control or Telegram calls."""
import argparse
import csv
from dataclasses import asdict, dataclass
from datetime import date
from email import policy
from email.parser import BytesParser
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import sys
import unicodedata
from urllib.parse import parse_qs, quote, urljoin, urlsplit
from uuid import UUID

HOST = "kad.arbitr.ru"
ROOT = f"https://{HOST}/"
NUMBER = re.compile(r"[АA](\d{1,3})\s*[-–—]\s*(\d{1,10})\s*/\s*(\d{4})", re.I)
DAY = re.compile(r"(?<!\d)(?:(\d{2})\.(\d{2})\.(\d{4})|(\d{4})-(\d{2})-(\d{2}))(?!\d)")
GUID = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
CARD_PATH = re.compile(rf"/card/({GUID})/?", re.I)
MAX_INPUT = 16 * 1024 * 1024
DATE_CLASSES = {"b-case-date", "case-date", "b-case-num-date", "case-number-date", "date_registration"}
HIDDEN = {"script", "style", "template", "noscript", "svg"}

class ParseError(ValueError):
    pass

@dataclass(frozen=True)
class Case:
    number: str
    registration_date: str
    url: str
    category: str | None = None

def squash(text: str) -> str:
    return " ".join(unicodedata.normalize("NFKC", text).split())

def num(text: str):
    m = NUMBER.fullmatch(squash(text))
    return f"А{m[1]}-{m[2]}/{m[3]}" if m else None

def card_link(href: str, expected_number: str | None = None):
    try:
        p = urlsplit(urljoin(ROOT, href))
        if p.hostname != HOST or p.scheme not in {"https", "http"} or p.username or p.password or p.port:
            return None
        match = CARD_PATH.fullmatch(p.path)
        if match:
            parsed = UUID(match[1])
        elif p.path.rstrip("/").lower() == "/card":
            params = {name.lower(): [value for k, vs in parse_qs(p.query, keep_blank_values=True).items()
                                     if k.lower() == name.lower() for value in vs]
                      for name in ("caseid", "number")}
            values, numbers = params["caseid"], params["number"]
            if numbers:
                n = num(numbers[0]) if len(numbers) == 1 else None
                if values or not n or (expected_number is not None and n != expected_number):
                    return None
                return f"{ROOT}Card?number={quote(n, safe='')}"
            if len(values) != 1 or not re.fullmatch(GUID, values[0], re.I):
                return None
            parsed = UUID(values[0])
        else:
            return None
        return f"{ROOT}Card/{parsed}" if parsed.int else None
    except (ValueError, UnicodeError):
        return None

def only_day(texts):
    found = set()
    for chunk in texts:
        for m in DAY.finditer(chunk):
            parts = (m[3], m[2], m[1]) if m[1] else (m[4], m[5], m[6])
            try:
                found.add(date(*(int(x) for x in parts)).isoformat())
            except ValueError:
                continue
    return next(iter(found)) if len(found) == 1 else None

class ResultHTML(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.row = None
        self.cell = None
        self.anchor = None
        self.skip = []
        self.rows = []
        self.meta = {}
        self.readable = []
        self.challenge = False

    def handle_starttag(self, tag, attrib):
        if tag in HIDDEN:
            self.skip.append(tag)
            return
        if self.skip:
            return
        a = dict(attrib)
        classes = set((a.get("class") or "").lower().split())
        if tag == "input" and (a.get("id") or "").lower().startswith("documents"):
            self.meta[(a.get("id") or "").lower()] = a.get("value") or ""
        if "captcha-container" in classes or (a.get("id") or "").lower() in {"cf-challenge-running", "captcha-form"}:
            self.challenge = True
        if tag == "tr":
            self._flush_row()
            self.row = {"links": [], "cells": [], "categories": set()}
        elif tag == "td" and self.row is not None:
            self._flush_cell()
            self.cell = []
        elif tag == "a" and self.row is not None:
            self._flush_anchor()
            self.anchor = [a.get("href") or "", [], self.cell]
        if self.row is not None:
            labels = " ".join([a.get("title") or "", a.get("aria-label") or "", a.get("alt") or ""]).lower()
            for word in ("административное", "гражданское", "банкротное"):
                if re.search(rf"\b{word}\b", labels):
                    self.row["categories"].add(word)
            if self.cell is not None and (DATE_CLASSES & classes):
                # HTML fragments with an explicit date class still take their text from the case cell.
                self.row["cell_hint"] = self.cell

    def handle_endtag(self, tag):
        if self.skip:
            if tag == self.skip[-1]:
                self.skip.pop()
            return
        if tag == "a":
            self._flush_anchor()
        elif tag == "td":
            self._flush_cell()
        elif tag == "tr":
            self._flush_row()

    def handle_data(self, text):
        if self.skip:
            return
        if len(self.readable) < 40000:
            self.readable.append(text)
        if self.cell is not None:
            self.cell.append(text)
        if self.anchor is not None:
            self.anchor[1].append(text)

    def _flush_anchor(self):
        if self.anchor is not None and self.row is not None:
            self.row["links"].append(self.anchor)
        self.anchor = None

    def _flush_cell(self):
        self._flush_anchor()
        if self.cell is not None and self.row is not None:
            self.row["cells"].append(self.cell)
        self.cell = None

    def _flush_row(self):
        self._flush_cell()
        if self.row is not None:
            self.rows.append(self.row)
        self.row = None

    def close(self):
        super().close()
        self._flush_row()

def from_html(html: str, day: str):
    parsed = ResultHTML()
    parsed.feed(html)
    parsed.close()
    visible = squash(" ".join(parsed.readable)).lower()
    if parsed.challenge or re.search(r"подтвердите,? что вы не робот|verify (?:that )?you are human|access denied|доступ ограничен|just a moment", visible):
        raise ParseError("Вместо выдачи в файле проверка доступа или отказ.")
    cases, found, skipped = [], 0, 0
    for row in parsed.rows:
        for href, text, cell in row["links"]:
            n = num("".join(text))
            if not n:
                continue
            url = card_link(href, n)
            if not url:
                if n.startswith("А40-"):
                    skipped += 1
                continue
            found += 1
            if not n.startswith("А40-"):
                continue
            # The search shows the registration date alongside the case number.
            # A dedicated date cell is also supported if uniquely identifiable.
            d = only_day([" ".join(cell or [])]) or only_day([" ".join(row.get("cell_hint", []))])
            if not d:
                d = only_day([" ".join(x) for x in row["cells"]])
            if not d:
                skipped += 1
                continue
            if d == day:
                categories = row["categories"]
                cases.append(Case(n, d, url, next(iter(categories)) if len(categories) == 1 else None))
    if skipped:
        raise ParseError(f"Строк А40 с неполной датой/ссылкой: {skipped}. Выгрузка не считается проверенной.")
    def integer(name):
        x = parsed.meta.get(name, "")
        return int(x) if x.isascii() and x.isdigit() and len(x) < 9 else None
    page_count = integer("documentspagescount")
    page = integer("documentspage")
    total = integer("documentstotalcount")
    if not found and not (total == 0 and page_count in {0, 1} and re.search(
            r"по вашему запросу дел не найдено|дел по заданным параметрам не найдено", visible)):
        raise ParseError("В файле нет проверяемой таблицы результатов КАД. Сохраните страницу после поиска.")
    page_info = {"page": page, "pages": page_count, "total": total, "parsed_links": found}
    return cases, page_info

def decode_data(path: Path):
    with path.open("rb") as file:
        raw = file.read(MAX_INPUT + 1)
    if len(raw) > MAX_INPUT:
        raise ParseError("Один файл должен быть меньше 16 МиБ.")
    if path.suffix.lower() in {".mht", ".mhtml"}:
        mime = BytesParser(policy=policy.default).parsebytes(raw)
        part = mime.get_body(preferencelist=("html",))
        if not part:
            raise ParseError("В MHTML не найдена HTML-страница.")
        raw = part.get_payload(decode=True) or b""
        encoding = part.get_content_charset() or ""
    else:
        encoding = ""
    if not encoding:
        if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
            encoding = "utf-16"
        else:
            m = re.search(rb"""charset\s*=\s*['"]?([0-9a-z_-]+)""", raw[:8192], re.I)
            encoding = m[1].decode("ascii") if m else "utf-8-sig"
    try:
        return raw.decode(encoding)
    except (LookupError, UnicodeDecodeError) as err:
        if encoding.lower() in {"utf-8", "utf-8-sig"}:
            try:
                return raw.decode("cp1251")
            except UnicodeDecodeError:
                pass
        raise ParseError(f"Не удалось прочитать кодировку файла «{path.name}».") from err

def assemble(paths, day, require_all=False):
    results = {}
    counts = set()
    page_numbers = set()
    pages = []
    for path in paths:
        cases, info = from_html(decode_data(path), day)
        if info["pages"] is not None:
            counts.add(info["pages"])
        if info["page"] is not None:
            page_numbers.add(info["page"])
        pages.append(info)
        for case in cases:
            previous = results.get(case.number)
            if previous and previous.url != case.url:
                raise ParseError(f"Разные карточки для {case.number}. Проверьте выгрузку вручную.")
            if not previous or not previous.category:
                results[case.number] = case
    totals = {info["total"] for info in pages if info["total"] is not None}
    count = next(iter(counts)) if len(counts) == 1 else None
    expected_pages = set(range(1, count + 1)) if count and count <= 10000 else ({0} if page_numbers == {0} else {1})
    full = (
        count is not None and count <= 10000 and len(totals) == 1
        and all(info["pages"] == count and info["total"] in totals
                and info["page"] is not None for info in pages)
        and page_numbers == expected_pages
        and sum(next(info["parsed_links"] for info in pages if info["page"] == n)
                for n in page_numbers) == next(iter(totals))
    )
    if require_all and not full:
        raise ParseError("Не удалось подтвердить, что сохранены все страницы одной и той же выдачи.")
    return {"date":day,"scope":"Дела А40 из переданных HTML-файлов",
            "pagination_verified":full,"pages":pages,"count":len(results),
            "cases":[asdict(results[k]) for k in sorted(results, key=lambda x:int(x.split("-")[1].split("/")[0]))]}

def main(argv=None):
    p = argparse.ArgumentParser(description="Сохранённая выдача КАД → список московских дел А40.")
    p.add_argument("html", nargs="+", type=Path, help="Один или несколько .html/.mhtml файлов")
    p.add_argument("--date", required=True, help="Дата регистрации ГГГГ-ММ-ДД")
    p.add_argument("--require-all-pages", action="store_true", help="Ошибка, если нет всех страниц по метаданным КАД")
    p.add_argument("--out", type=Path, help="Путь для записи JSON, иначе вывод в консоль")
    p.add_argument("--csv", type=Path, help="Записать также CSV для Excel")
    opts = p.parse_args(argv)
    try:
        if len(opts.html)>60:
            raise ParseError("За один запуск можно разобрать до 60 файлов.")
        if date.fromisoformat(opts.date).isoformat() != opts.date:
            raise ParseError("Используйте формат ГГГГ-ММ-ДД.")
        inputs = {x.resolve() for x in opts.html}
        outputs = [x.resolve() for x in (opts.out,opts.csv) if x is not None]
        if len(set(outputs)) != len(outputs) or any(x in inputs for x in outputs):
            raise ParseError("Для входных файлов, JSON и CSV укажите разные пути.")
        result = assemble(opts.html, opts.date, opts.require_all_pages)
        text = json.dumps(result, indent=2, ensure_ascii=False)+"\n"
        if opts.out:
            opts.out.write_text(text, encoding="utf-8")
        else:
            print(text, end="")
        if opts.csv:
            with opts.csv.open("w", encoding="utf-8-sig", newline="") as file:
                w = csv.DictWriter(file, fieldnames=("number","registration_date","url","category"), delimiter=";")
                w.writeheader()
                w.writerows(result["cases"])
        if not result["pagination_verified"]:
            print("Полнота выдачи не подтверждена: обработаны только переданные файлы.", file=sys.stderr)
        return 0
    except (OSError, ValueError) as err:
        print(f"Ошибка: {err}", file=sys.stderr)
        return 1

if __name__ == "__main__":
    sys.exit(main())
