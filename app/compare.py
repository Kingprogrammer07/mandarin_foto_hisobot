"""Solishtirish: uploaded box manifests vs the weights recorded in Top and Bizda.

A manifest lists goods row by row: column I is the box code (repeated on every
row of the box), column J the box weight, filled once per box (a merged cell).
Header rows may repeat before each box. Equal codes are summed, within one file
and across files; the recorded Top and Bizda entries of a code are summed too.
"""
from __future__ import annotations

import math
import re
import zipfile
from io import BytesIO
from xml.parsers import expat

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

from . import db

MAX_FILE_BYTES = 10 * 1024 * 1024
MAX_UNPACKED_BYTES = 25 * 1024 * 1024
MAX_SHEETS = 20
MAX_TEXT = 100  # longer code or weight text is not a box
MAX_BOX_KG = 1_000_000.0
MAX_ROWS = 50_000
MAX_FILES = 50  # per report
TOLERANCE_KG = 0.5

STATUS_LABELS = {
    "ok": "Teng",
    "less": "Kam",
    "more": "Ko'p",
    "missing": "Hisobotda yo'q",
    "extra": "Excelda yo'q",
}
NO_CODE_LABEL = "Kodsiz"

_CODE_COL, _WEIGHT_COL = 9, 10  # I, J


class BadFile(Exception):
    """The upload cannot be used; the message is shown to the admin."""


class NothingToCompare(Exception):
    """No manifest has been uploaded for the report."""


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


async def compare(report_id: int) -> dict:
    """Uploaded files and, once there are any, the row-by-row result."""
    stored = await db.list_compare_files(report_id)
    excel: dict[str, float] = {}
    for item in stored:
        for code, weight in item["boxes"].items():
            excel[code] = round(excel.get(code, 0.0) + weight, 4)
    ours = await db.box_weights(report_id) if stored else {}

    rows = []
    for code in sorted({*excel, *ours}, key=_natural):
        left, right = excel.get(code), ours.get(code)
        status = _status(left, right)
        rows.append({
            "code": code,
            "excel": left,
            "ours": right,
            "diff": round((right or 0.0) - (left or 0.0), 4),
            "status": status,
            "label": STATUS_LABELS[status],
        })
    return {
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


def _filename(report_name: str) -> str:
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', " ", report_name)
    return f"{' '.join(name.split()) or 'Hisobot'} SOLISHTIRISH.xlsx"


async def build_excel(report_id: int) -> tuple[bytes, str]:
    """The comparison as a sheet: code, Excel kg, recorded kg, live difference, status."""
    data = await compare(report_id)
    if not data["files"]:
        raise NothingToCompare(report_id)
    report_name = await db.report_name(report_id) or "Hisobot"

    wb = Workbook()
    ws = wb.active
    ws.title = "Solishtirish"
    side = Side(style="thin", color="CBD5E1")
    border = Border(left=side, right=side, top=side, bottom=side)

    def put(row: int, col: int, value: object, *, bold: bool = False, color: str = "0F172A",
            fill: str | None = None) -> None:
        cell = ws.cell(row, col)
        cell.value = value
        cell.font = Font(name="Calibri", size=11, bold=bold, color=color)
        cell.border = border
        cell.alignment = Alignment(horizontal="left" if col in (1, 5) else "right", vertical="center")
        if col in (2, 3, 4):
            cell.number_format = "0.00"
        if fill:
            cell.fill = PatternFill("solid", fgColor=fill)
        if col in (1, 5):
            cell.data_type = "s"  # a code starting with "=" must stay text

    title = ws.cell(1, 1)
    title.value = f"{report_name}: solishtirish ({len(data['files'])} ta Excel, {TOLERANCE_KG:g} kg gacha farq teng)"
    title.data_type = "s"
    title.font = Font(name="Calibri", size=13, bold=True, color="0F172A")
    ws.merge_cells("A1:E1")
    for col, header in enumerate(("Karobka kodi", "Excel (kg)", "Hisobot (kg)", "Farq (kg)", "Holat"), start=1):
        put(2, col, header, bold=True, color="FFFFFF", fill="1E293B")

    row = 3
    for item in data["rows"]:
        fill = None if item["status"] == "ok" else "FEF3C7" if item["status"] in ("less", "more") else "FEE2E2"
        put(row, 1, item["code"] or NO_CODE_LABEL, bold=True, fill=fill)
        put(row, 2, item["excel"], fill=fill)
        put(row, 3, item["ours"], fill=fill)
        put(row, 4, f"=C{row}-B{row}", bold=True, fill=fill)
        put(row, 5, item["label"], fill=fill)
        row += 1
    last = row - 1
    put(row, 1, "JAMI", bold=True, fill="F1F5F9")
    for col, letter in ((2, "B"), (3, "C"), (4, "D")):
        put(row, col, f"=SUM({letter}3:{letter}{last})", bold=True, fill="F1F5F9")
    put(row, 5, "", fill="F1F5F9")

    for letter, width in (("A", 22), ("B", 15), ("C", 15), ("D", 15), ("E", 20)):
        ws.column_dimensions[letter].width = width
    ws.freeze_panes = "A3"
    ws.auto_filter.ref = f"A2:E{last}"
    wb.calculation.fullCalcOnLoad = True
    out = BytesIO()
    wb.save(out)
    return out.getvalue(), _filename(report_name)
