import io
import re
from datetime import datetime

import httpx
import openpyxl
import pytest

from app import config, db, excel_export, monthly_export, passwords, security, server
from app.server import app

TZ = monthly_export.TASHKENT


@pytest.fixture
def isolated_db(tmp_path, monkeypatch):
    """Keep these tests out of the real data/reys.db."""
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(db, "_DB", tmp_path / "reys.db")
    monkeypatch.setattr(server, "_RATE", {})


async def _report(name: str, when: datetime) -> int:
    rid = (await db.create_report(name))["id"]
    async with db._db() as c:
        await c.execute("UPDATE reports SET created_at = ? WHERE id = ?", (int(when.timestamp()), rid))
    return rid


async def _reys(rid: int, cargo: str, kg: float) -> None:
    await db.add_reys(rid, "t", cargo, kg, 0, kg, 1)


async def _bizda(rid: int, kg: float, box: float) -> None:
    await db.add_obshiy(rid, "t", "bizda", "K1", kg, 0, kg, 1, box)


def _evaluate(ws, ref: str) -> float:
    """Evaluate the small formula subset the report sheets use."""
    value = ws[ref].value
    if not isinstance(value, str) or not value.startswith("="):
        return float(value or 0) if not isinstance(value, str) else 0.0
    expr = value[1:].replace("$", "").replace("SUM(A:A)", "A2")
    if expr.startswith("IF("):  # =IF(G3=0,0,C3/G3)
        return 0.0 if _evaluate(ws, "G3") == 0 else _evaluate(ws, "C3") / _evaluate(ws, "G3")
    m = re.fullmatch(r"SUM\(([A-Z]+)(\d+):[A-Z]+(\d+)\)", expr)
    if m:
        return sum(_evaluate(ws, f"{m[1]}{r}") for r in range(int(m[2]), int(m[3]) + 1))
    total = 0.0  # a sum of terms; a term is a cell, a number or a product of them
    for sign, term in re.findall(r"([+-]?)([^+-]+)", expr):
        product = -1.0 if sign == "-" else 1.0
        for factor in term.split("*"):
            product *= _evaluate(ws, factor) if factor[0].isalpha() else float(factor)
        total += product
    return total


async def _sheet_totals(rid: int) -> dict[str, tuple[float, float]]:
    """Columns C and E of the real per-report Umumiy hisobot Excel."""
    content, _ = await excel_export.build_umumiy_excel(rid)
    ws = openpyxl.load_workbook(io.BytesIO(content)).active
    out = {}
    for row in range(4, ws.max_row + 1):
        label = str(ws.cell(row, 2).value or "").strip().lower()
        if label and label != "top":  # always 0 in the sheet, checked separately
            out[label] = (_evaluate(ws, f"C{row}"), _evaluate(ws, f"E{row}"))
    return out


def _assert_same(actual: dict, expected: dict) -> None:
    for key in (set(actual) | set(expected)) - {"top"}:
        a, e = actual.get(key, (0, 0)), expected.get(key, (0, 0))
        assert a == pytest.approx(e, abs=0.001), key


async def _full_report(name: str, when: datetime) -> int:
    rid = await _report(name, when)
    await _bizda(rid, 300, 12.5)
    await db.add_obshiy(rid, "t", "top", "T1", 60, 0, 60, 1, 2)
    await db.add_obshiy(rid, "t", "topchiqgan", "T1", 10, 0, 10, 1)
    await db.add_obshiy(rid, "t", "chiqgan", "K1", 4, 0, 4, 1)
    for cargo, kg in (("AKB", 41.3), ("XABIB", 20), ("X637", 10), ("X657", 5.5), ("IZI", 30),
                      ("TRITON", 12), ("UZTEZ", 3.2), ("ONEWAY", 7), ("XON CARGO", 9), ("TOP", 4)):
        await _reys(rid, cargo, kg)
    for cargo, delta in (("AKB", 6), ("AKB", -2.5), ("X637", 7), ("XABIB", 1), ("MANDARIN", 0.5),
                         ("IZI", 2), ("TOP", 3), ("XON CARGO", -1), ("YANGI", 8)):
        await db.fix_report_kg(rid, "t", cargo, delta)
    return rid


@pytest.mark.asyncio
async def test_report_totals_match_umumiy_sheet(isolated_db):
    await db.init()
    rid = await _full_report("Full", datetime(2026, 11, 5, tzinfo=TZ))
    totals = await monthly_export.report_totals(rid)
    _assert_same(totals, await _sheet_totals(rid))
    assert totals["top"] == pytest.approx((54, 57))  # 60 - 10 + 4, then kg_fix +3
    assert "yangi" not in totals  # an empty custom cargo has no row in the sheet


@pytest.mark.asyncio
@pytest.mark.parametrize("bizda,akb,box", [(0, 25, 0), (10, 25, 3), (25, 25, 2), (5, 0, 5), (3, 0, 8)])
async def test_totals_match_sheet_on_incomplete_reports(isolated_db, bizda, akb, box):
    """Missing or too small obshiy ves: G3 is zero or negative in the sheet."""
    await db.init()
    rid = await _report("Odd", datetime(2026, 11, 5, tzinfo=TZ))
    if bizda:
        await _bizda(rid, bizda, box)
    if akb:
        await _reys(rid, "AKB", akb)
    _assert_same(await monthly_export.report_totals(rid), await _sheet_totals(rid))


@pytest.mark.asyncio
async def test_month_excel_sums_reports(isolated_db):
    await db.init()
    a = await _full_report("A", datetime(2026, 11, 1, 0, 0, tzinfo=TZ))
    b = await _full_report("B", datetime(2026, 11, 30, 23, 59, tzinfo=TZ))
    await _full_report("Dec", datetime(2026, 12, 1, 0, 0, tzinfo=TZ))
    deleted = await _full_report("Deleted", datetime(2026, 11, 10, tzinfo=TZ))
    await db.delete_report(deleted)

    content, filename = await monthly_export.build_period_excel("2026-11")
    assert filename == "Noyabr 2026 OYLIK HISOBOT.xlsx"
    ws = openpyxl.load_workbook(io.BytesIO(content)).active
    assert ws["A1"].value == "Noyabr 2026 — 2 ta reys"
    assert [ws.cell(2, c).value for c in (1, 2, 3)] == ["Kargo", "Toza ves (kg)", "Karobka plus (kg)"]

    rows = {}
    last = ws.max_row
    for row in range(3, last):
        rows[ws.cell(row, 1).value.lower()] = (ws.cell(row, 2).value, ws.cell(row, 3).value)
    sheets = [await _sheet_totals(rid) for rid in (a, b)]
    expected = {k: (sum(s[k][0] for s in sheets), sum(s[k][1] for s in sheets)) for k in sheets[0]}
    _assert_same(rows, expected)
    assert rows["top"] == pytest.approx((108, 114))
    assert "navo" not in rows and "karobka" not in rows

    assert ws.cell(last, 1).value == "JAMI"
    assert ws.cell(last, 2).value == f"=SUM(B3:B{last - 1})"
    assert _evaluate(ws, f"C{last}") == pytest.approx(sum(v[1] for v in rows.values()))


@pytest.mark.asyncio
async def test_year_excel(isolated_db):
    await db.init()
    await _full_report("Nov", datetime(2026, 11, 15, tzinfo=TZ))
    await _full_report("Dec", datetime(2026, 12, 1, 0, 0, tzinfo=TZ))
    only_nov = await _report("Nov2", datetime(2026, 11, 20, tzinfo=TZ))
    await _bizda(only_nov, 50, 1)
    await _reys(only_nov, "MEBEL", 20)

    await _full_report("Next year", datetime(2027, 1, 1, 0, 0, tzinfo=TZ))
    await _full_report("Last year", datetime(2025, 12, 31, 23, 59, tzinfo=TZ))

    content, filename = await monthly_export.build_period_excel("2026")
    assert filename == "2026 YILLIK HISOBOT.xlsx"
    ws = openpyxl.load_workbook(io.BytesIO(content)).active
    assert ws["A1"].value == "2026-yil — 3 ta reys"
    assert [ws.cell(2, c).value for c in (2, 4, 6)] == [
        "Noyabr 2026 (2 ta reys)", "Dekabr 2026 (1 ta reys)", "JAMI"]

    labels = {ws.cell(r, 1).value: r for r in range(4, ws.max_row + 1)}
    mebel = labels["MEBEL"]
    assert ws.cell(mebel, 4).value == 0  # nothing in December
    assert ws.cell(mebel, 6).value == f"=B{mebel}+D{mebel}"
    assert ws.cell(mebel, 7).value == f"=C{mebel}+E{mebel}"
    akb = labels["AKB"]
    assert _evaluate(ws, f"F{akb}") == pytest.approx(82.6)
    jami = labels["JAMI"]
    assert jami == ws.max_row
    assert _evaluate(ws, f"G{jami}") == pytest.approx(
        _evaluate(ws, f"C{jami}") + _evaluate(ws, f"E{jami}"), abs=0.001)


@pytest.mark.asyncio
async def test_cargo_name_is_never_a_formula(isolated_db):
    await db.init()
    rid = await _report("Formula", datetime(2026, 11, 15, tzinfo=TZ))
    await _bizda(rid, 50, 1)
    await _reys(rid, "=1+1", 20)
    content, _ = await monthly_export.build_period_excel("2026-11")
    ws = openpyxl.load_workbook(io.BytesIO(content)).active
    cell = next(c for c in ws["A"] if c.value == "=1+1")
    assert cell.data_type != "f"


@pytest.mark.asyncio
async def test_report_without_entries(isolated_db):
    await db.init()
    await _report("Empty", datetime(2026, 11, 15, tzinfo=TZ))
    content, _ = await monthly_export.build_period_excel("2026-11")
    ws = openpyxl.load_workbook(io.BytesIO(content)).active
    assert [ws.cell(3, c).value for c in (1, 2, 3)] == ["JAMI", 0, 0]


@pytest.mark.asyncio
async def test_monthly_endpoint(isolated_db, monkeypatch):
    await db.init()
    monkeypatch.setattr(config, "ADMIN_CREDENTIALS", {"monthly": passwords.hash_password("test-only")})
    transport = httpx.ASGITransport(app=app)
    url = "/api/export/monthly"
    async with httpx.AsyncClient(transport=transport, base_url="https://testserver") as client:
        assert (await client.get(url, params={"month": "2026"})).status_code == 403

        client.cookies.set("reys_session", security.issue_session("monthly"))
        assert (await client.get(url, params={"month": "2026"})).status_code == 404
        assert (await client.get(url, params={"month": "2026-11"})).status_code == 404
        for bad in ("", "2026-13", "2026-1", "2026-11-01", "noyabr", "all"):
            assert (await client.get(url, params={"month": bad})).status_code == 400, bad

        await _report("Nov", datetime(2026, 11, 15, tzinfo=TZ))
        server._RATE.clear()
        for month, name in (("2026-11", "Noyabr%202026"), ("2026", "2026%20YILLIK")):
            res = await client.get(url, params={"month": month})
            assert res.status_code == 200
            assert "spreadsheetml" in res.headers["content-type"]
            assert name in res.headers["content-disposition"]
            openpyxl.load_workbook(io.BytesIO(res.content))

        for _ in range(8):
            await client.get(url, params={"month": "2026-11"})
        assert (await client.get(url, params={"month": "2026-11"})).status_code == 429
