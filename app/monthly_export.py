"""Monthly and yearly Excel exports: per-cargo totals summed over every report.

For each cargo two numbers are summed, exactly as they appear in the per-report
"Umumiy hisobot" sheet (`excel_export.build_umumiy_excel`):
- Toza ves     — column C (weight)
- Karobka plus — column E (weight + distributed box weight + kg_fix)
TOP is the exception: the sheet always shows 0 there, so it is taken from the
Obshiy ves "top" total, like the cross-report filter and the Word report.
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
from io import BytesIO

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.worksheet import Worksheet

from . import db, excel_export

# Months follow Tashkent time whatever the server clock is (no DST there).
TASHKENT = timezone(timedelta(hours=5))
UZ_MONTHS = (
    "Yanvar", "Fevral", "Mart", "Aprel", "May", "Iyun",
    "Iyul", "Avgust", "Sentabr", "Oktyabr", "Noyabr", "Dekabr",
)
# Row order of the "Umumiy hisobot" template; custom cargos follow alphabetically.
CARGO_ORDER = (
    "mandarin", "akb", "jet", "xabib", "navo", "izi", "jon", "oneway",
    "redwing", "triton", "top", "uzt",
)
# Not boxed-weight cargos in the sheet (D is empty), and non-cargo metric keys.
NON_DISTRIBUTED = frozenset({"izi", "triton"})
NON_CARGO_KEYS = frozenset({"karobka", "top", "bizda", "_h3"})

_MONTH_RE = re.compile(r"[0-9]{4}-(0[1-9]|1[0-2])")
_YEAR_RE = re.compile(r"[0-9]{4}")
_NUMBER_FORMAT = "0.00"
_FONT = "Calibri"

# cargo -> (toza ves, karobka plus)
Totals = dict[str, tuple[float, float]]


class InvalidPeriod(ValueError):
    """The period is neither `YYYY-MM` nor `YYYY`."""


class NoReports(Exception):
    """No active report was created in the requested period."""


def month_key(created_at: int) -> str:
    return datetime.fromtimestamp(created_at, TASHKENT).strftime("%Y-%m")


def month_label(key: str) -> str:
    year, month = key.split("-")
    return f"{UZ_MONTHS[int(month) - 1]} {year}"


async def _reports_by_month() -> dict[str, list[int]]:
    """Active report ids grouped by month, oldest month first."""
    groups: dict[str, list[int]] = {}
    for rep in await db.list_reports():
        groups.setdefault(month_key(rep["created_at"]), []).append(rep["id"])
    return dict(sorted(groups.items()))


async def report_totals(report_id: int) -> Totals:
    """Columns C and E of one report's "Umumiy hisobot" sheet, per cargo, plus TOP."""
    metrics = await excel_export.calculate_report_metrics(report_id)
    # Raw x-codes (x637, …) have their own metric but are part of `xabib` here.
    weights = {
        key: m["weight"] for key, m in metrics.items()
        if key not in NON_CARGO_KEYS and db.normalize_type_key(key) == key
    }

    box_total = metrics["karobka"]["weight"] if "karobka" in metrics else 0.0
    clean_total = sum(w for key, w in weights.items() if key not in NON_DISTRIBUTED)
    box_per_kg = box_total / clean_total if abs(clean_total) > 1e-9 else 0.0  # H3

    fixes: dict[str, float] = {}
    for key, delta in (await db.get_report_kg_fix_totals(report_id)).items():
        label = db.normalize_type_key(key)
        fixes[label] = fixes.get(label, 0.0) + delta

    totals: Totals = {}
    for key, weight in weights.items():
        if key not in CARGO_ORDER and not weight:
            continue  # the sheet has no row for an empty custom cargo
        box = 0.0 if key in NON_DISTRIBUTED else weight * box_per_kg
        totals[key] = (weight, weight + box + fixes.get(key, 0.0))
    totals["top"] = (metrics["top"]["weight"], metrics["top"]["total"])
    return totals


async def _sum_reports(report_ids: list[int]) -> Totals:
    out: Totals = {}
    for rid in report_ids:
        for key, (clean, total) in (await report_totals(rid)).items():
            prev_clean, prev_total = out.get(key, (0.0, 0.0))
            out[key] = (prev_clean + clean, prev_total + total)
    return {key: (round(clean, 4), round(total, 4)) for key, (clean, total) in out.items()}


def _cargo_rows(months: list[Totals]) -> list[str]:
    """Cargos with a non-zero number in any month, in sheet order."""
    used = {key for totals in months for key, values in totals.items() if any(values)}
    ordered = [key for key in CARGO_ORDER if key in used]
    return ordered + sorted(used.difference(CARGO_ORDER))


def _style_row(ws: Worksheet, row: int, columns: int, *, fill: str | None = None,
               color: str = "0F172A", bold: bool = False) -> None:
    side = Side(style="thin", color="CBD5E1")
    for col in range(1, columns + 1):
        cell = ws.cell(row, col)
        cell.font = Font(name=_FONT, size=11, bold=bold or col == 1, color=color)
        cell.border = Border(left=side, right=side, top=side, bottom=side)
        cell.alignment = Alignment(
            horizontal="left" if col == 1 else "right", vertical="center", wrap_text=True,
        )
        if fill:
            cell.fill = PatternFill("solid", fgColor=fill)
        if col > 1:
            cell.number_format = _NUMBER_FORMAT


def _write_body(ws: Worksheet, first_row: int, cargos: list[str], months: list[Totals],
                *, grand_total: bool) -> None:
    """Cargo rows (two columns per month) followed by the JAMI row."""
    month_cols = [2 + 2 * i for i in range(len(months))]
    last_col = 1 + 2 * len(months) + (2 if grand_total else 0)
    row = first_row
    for cargo in cargos:
        label = ws.cell(row, 1)
        label.value = cargo.upper()
        label.data_type = "s"  # an admin-typed name starting with "=" must stay text
        for col, totals in zip(month_cols, months):
            clean, total = totals.get(cargo, (0.0, 0.0))
            ws.cell(row, col).value = clean
            ws.cell(row, col + 1).value = total
        if grand_total:
            for offset in (0, 1):
                refs = "+".join(f"{get_column_letter(col + offset)}{row}" for col in month_cols)
                ws.cell(row, last_col - 1 + offset).value = f"={refs}"
        _style_row(ws, row, last_col)
        row += 1

    ws.cell(row, 1).value = "JAMI"
    for col in range(2, last_col + 1):
        letter = get_column_letter(col)
        ws.cell(row, col).value = f"=SUM({letter}{first_row}:{letter}{row - 1})" if cargos else 0
    _style_row(ws, row, last_col, fill="F1F5F9", bold=True)


def _write_header(ws: Worksheet, title: str, groups: list[str]) -> int:
    """Title, one merged group cell per month, column names. Returns next row."""
    last_col = 1 + 2 * len(groups)
    ws.cell(1, 1).value = title
    ws.merge_cells(start_row=1, start_column=1, end_row=1, end_column=last_col)
    ws.cell(1, 1).font = Font(name=_FONT, size=13, bold=True, color="0F172A")
    ws.cell(1, 1).alignment = Alignment(horizontal="left", vertical="center")
    ws.row_dimensions[1].height = 26

    name_row = 2
    if len(groups) > 1:
        name_row = 3
        _style_row(ws, 2, last_col, fill="1E293B", color="FFFFFF", bold=True)
        for i, label in enumerate(groups):
            col = 2 + 2 * i
            ws.cell(2, col).value = label
            ws.merge_cells(start_row=2, start_column=col, end_row=2, end_column=col + 1)
            ws.cell(2, col).alignment = Alignment(horizontal="center", vertical="center")

    ws.cell(name_row, 1).value = "Kargo"
    for i in range(len(groups)):
        ws.cell(name_row, 2 + 2 * i).value = "Toza ves (kg)"
        ws.cell(name_row, 3 + 2 * i).value = "Karobka plus (kg)"
    _style_row(ws, name_row, last_col, fill="1E293B", color="FFFFFF", bold=True)

    ws.column_dimensions["A"].width = 20
    for col in range(2, last_col + 1):
        ws.column_dimensions[get_column_letter(col)].width = 19
    ws.freeze_panes = ws.cell(name_row + 1, 2)
    return name_row + 1


def _to_bytes(wb: Workbook) -> bytes:
    wb.calculation.calcMode = "auto"
    wb.calculation.fullCalcOnLoad = True
    wb.calculation.forceFullCalc = True
    out = BytesIO()
    wb.save(out)
    return out.getvalue()


async def build_period_excel(period: str) -> tuple[bytes, str]:
    """`YYYY-MM` — one month, `YYYY` — every month of that year."""
    if _MONTH_RE.fullmatch(period):
        return await _build_month_excel(period)
    if _YEAR_RE.fullmatch(period):
        return await _build_year_excel(period)
    raise InvalidPeriod(period)


async def _build_month_excel(month: str) -> tuple[bytes, str]:
    """One month: a row per cargo with its two totals."""
    report_ids = (await _reports_by_month()).get(month)
    if not report_ids:
        raise NoReports(month)

    label = month_label(month)
    totals = await _sum_reports(report_ids)
    wb = Workbook()
    ws = wb.active
    ws.title = label
    first_row = _write_header(ws, f"{label} — {len(report_ids)} ta reys", [label])
    _write_body(ws, first_row, _cargo_rows([totals]), [totals], grand_total=False)
    return _to_bytes(wb), f"{label} OYLIK HISOBOT.xlsx"


async def _build_year_excel(year: str) -> tuple[bytes, str]:
    """The year's months side by side on one sheet, plus the grand total columns."""
    groups = {key: ids for key, ids in (await _reports_by_month()).items() if key.startswith(f"{year}-")}
    if not groups:
        raise NoReports(year)

    months = [await _sum_reports(ids) for ids in groups.values()]
    labels = [f"{month_label(key)} ({len(ids)} ta reys)" for key, ids in groups.items()]
    count = sum(len(ids) for ids in groups.values())
    wb = Workbook()
    ws = wb.active
    ws.title = f"{year}-yil"
    first_row = _write_header(ws, f"{year}-yil — {count} ta reys", [*labels, "JAMI"])
    _write_body(ws, first_row, _cargo_rows(months), months, grand_total=True)
    return _to_bytes(wb), f"{year} YILLIK HISOBOT.xlsx"
