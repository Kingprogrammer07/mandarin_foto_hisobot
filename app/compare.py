"""Solishtirish: uploaded box manifests vs the weights recorded in Top / Bizda.

A manifest lists goods row by row: column I is the box code (repeated on every
row of the box), column J the box weight, filled once per box (a merged cell).
Header rows may repeat before each box. Equal codes are summed, within one file
and across files; so are the recorded entries. Top and Bizda never mix.
"""
from __future__ import annotations

import math
import re
import zipfile
from io import BytesIO
from xml.parsers import expat

from openpyxl import load_workbook

from . import db

SECTIONS = ("top", "bizda")
MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_UNPACKED_BYTES = 25 * 1024 * 1024
MAX_SHEETS = 20
MAX_TEXT = 100  # longer code or weight text is not a box
MAX_BOX_KG = 1_000_000.0
MAX_ROWS = 50_000
MAX_FILES = 50  # per report and section
TOLERANCE_KG = 0.5

_CODE_COL, _WEIGHT_COL = 9, 10  # I, J


class BadFile(Exception):
    """The upload cannot be used; the message is shown to the admin."""


def _code(value: object) -> str:
    if isinstance(value, float) and value.is_integer():
        value = int(value)  # Excel may store 2 as 2.0
    return "" if value is None else db.normalize_box_code(str(value))


def _number(value: object) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    text = str(value).strip().replace(",", ".")
    if "_" in text:  # float() would read 1_0 as 10
        return None
    try:
        number = float(text)
    except ValueError:
        return None
    return number if math.isfinite(number) and abs(number) <= MAX_BOX_KG else None


def _check_archive(content: bytes) -> None:
    """Refuse archives that would expand far beyond their size while being parsed.

    openpyxl is only hardened when `defusedxml` happens to be installed, so DTDs
    (entity expansion) are refused here; many <sheet> entries may share one part.
    """
    sheets = 0

    def on_doctype(*_args: object) -> None:
        raise BadFile("Fayl formati qo'llab-quvvatlanmaydi")

    def on_element(name: str, _attrs: dict[str, str]) -> None:
        nonlocal sheets
        if name.rsplit(" ", 1)[-1] == "sheet":
            sheets += 1
            if sheets > MAX_SHEETS:
                raise BadFile(f"Faylda {MAX_SHEETS} tadan ko'p sahifa bor")

    try:
        with zipfile.ZipFile(BytesIO(content)) as archive:
            members = archive.infolist()
            if sum(info.file_size for info in members) > MAX_UNPACKED_BYTES:
                raise BadFile("Fayl juda katta")
            for info in members:
                parser = expat.ParserCreate(namespace_separator=" ")
                parser.StartDoctypeDeclHandler = on_doctype
                parser.StartElementHandler = on_element
                with archive.open(info) as part:
                    try:
                        parser.ParseFile(part)
                    except expat.ExpatError:
                        continue  # not XML (an image, say); openpyxl judges the rest
    except BadFile:
        raise
    except Exception as exc:  # zipfile and zlib raise many types on a damaged archive
        raise BadFile("Fayl .xlsx emas yoki buzilgan") from exc


def parse_boxes(content: bytes) -> tuple[dict[str, float], int]:
    """Box code -> total kg, and how many weights had no code or were not positive."""
    _check_archive(content)

    boxes: dict[str, float] = {}
    skipped = 0
    wb = None
    try:
        wb = load_workbook(BytesIO(content), read_only=True, data_only=True)
        sheet = next((ws for ws in wb.worksheets if ws.sheet_state == "visible"), None)
        if sheet is None:
            raise BadFile("Faylda ochiq sahifa yo'q")
        sheet.reset_dimensions()  # the stored size may be wrong
        rows = sheet.iter_rows(min_col=_CODE_COL, max_col=_WEIGHT_COL, values_only=True)
        for number, row in enumerate(rows, start=1):
            if number > MAX_ROWS:
                raise BadFile(f"Faylda {MAX_ROWS} tadan ko'p qator bor")
            raw_code, raw_weight = (*row, None, None)[:2]
            if any(isinstance(v, str) and len(v) > MAX_TEXT for v in (raw_code, raw_weight)):
                skipped += 1
                continue
            code, weight = _code(raw_code), _number(raw_weight)
            if weight is None:
                text = "" if raw_weight is None else str(raw_weight).strip()
                if not text and code:  # the rest of a box, or a box without a weight
                    boxes.setdefault(code, 0.0)
                elif any(ch.isdigit() for ch in text):  # "12 kg"; a header has no digits
                    skipped += 1
            elif not code or weight <= 0:
                skipped += 1
            else:
                boxes[code] = round(boxes.get(code, 0.0) + weight, 4)
    except BadFile:
        raise
    except Exception as exc:  # openpyxl raises many types on a damaged workbook
        raise BadFile("Excel faylni o'qib bo'lmadi") from exc
    finally:
        if wb is not None:
            wb.close()

    if not any(boxes.values()):
        raise BadFile("I va J ustunlarida karobka og'irliklari topilmadi")
    return boxes, skipped


def _status(excel: float | None, ours: float | None) -> str:
    if ours is None:
        return "missing"
    if excel is None:
        return "extra"
    diff = round(ours - excel, 4)
    if abs(diff) <= TOLERANCE_KG:
        return "ok"
    return "more" if diff > 0 else "less"


def _natural(code: str) -> list[tuple[int, int, str]]:
    """2 sorts before 10; entries without a code go last. No int(): codes may be huge."""
    if not code:
        return [(2, 0, "")]
    return [
        (0, len(part.lstrip("0")), part.lstrip("0")) if part[0] in "0123456789" else (1, 0, part)
        for part in re.findall(r"[0-9]+|[^0-9]+", code)
    ]


async def compare(report_id: int, section: str) -> dict:
    """Uploaded files of one section and, once there are any, the row-by-row result."""
    stored = await db.list_compare_files(report_id, section)
    excel: dict[str, float] = {}
    for item in stored:
        for code, weight in item["boxes"].items():
            excel[code] = round(excel.get(code, 0.0) + weight, 4)
    ours = await db.box_weights(report_id, section) if stored else {}

    rows = []
    for code in sorted({*excel, *ours}, key=_natural):
        left, right = excel.get(code), ours.get(code)
        rows.append({
            "code": code,
            "excel": left,
            "ours": right,
            "diff": round((right or 0.0) - (left or 0.0), 4),
            "status": _status(left, right),
        })
    return {
        "section": section,
        "tolerance": TOLERANCE_KG,
        "files": [
            {"id": f["id"], "name": f["name"], "created_at": f["created_at"],
             "boxes": len(f["boxes"]), "weight": round(sum(f["boxes"].values()), 4)}
            for f in stored
        ],
        "rows": rows,
        "excel_total": round(sum(excel.values()), 4),
        "ours_total": round(sum(ours.values()), 4),
    }
