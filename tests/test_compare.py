import io
import zipfile

import httpx
import openpyxl
import pytest

from app import compare, config, db, passwords, security, server
from app.server import app

ORIGIN = {"Origin": "https://testserver"}


@pytest.fixture
def isolated_db(tmp_path, monkeypatch):
    """Keep these tests out of the real data/reys.db."""
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(db, "_DB", tmp_path / "reys.db")
    monkeypatch.setattr(db, "_PHOTO_DIR", tmp_path / "photos")
    monkeypatch.setattr(server, "_RATE", {})
    monkeypatch.setattr(config, "ADMIN_CREDENTIALS", {"cmp": passwords.hash_password("test-only")})


def _book(blocks, *, merge: bool = True, extra=()) -> bytes:
    """A manifest like the real ones: header, then one merged J cell per box."""
    wb = openpyxl.Workbook()
    ws = wb.active
    row = 1
    for code, weight, goods in blocks:
        ws.cell(row, 9).value, ws.cell(row, 10).value = "包号", "重量"
        first = row + 1
        for r in range(first, first + goods):
            ws.cell(r, 1).value = "goods"
            ws.cell(r, 9).value = code
        ws.cell(first, 10).value = weight
        if merge and goods > 1:
            ws.merge_cells(start_row=first, end_row=first + goods - 1, start_column=10, end_column=10)
        row = first + goods
    for code, weight in extra:
        ws.cell(row, 9).value, ws.cell(row, 10).value = code, weight
        row += 1
    hidden = wb.create_sheet("hidden", 0)
    hidden.sheet_state = "hidden"
    hidden["I1"], hidden["J1"] = "99", 999
    wb.active = 1
    out = io.BytesIO()
    wb.save(out)
    return out.getvalue()


def _client(auth: bool = True) -> httpx.AsyncClient:
    client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver", headers=ORIGIN)
    if auth:
        client.cookies.set("reys_session", security.issue_session("cmp"))
    return client


async def _upload(client, rid, content, name="a.xlsx", **kw):
    return await client.post(f"/api/reports/{rid}/compare", files={"file": (name, content)}, **kw)


async def _entry(rid, section, code, kg):
    return (await db.add_obshiy(rid, "t", section, code, kg, 0, kg, 1))["entry_id"]


def test_merged_weight_counts_once_and_headers_are_skipped():
    boxes, skipped = compare.parse_boxes(_book([(1, 17.54, 41), (2, 16.54, 3), ("A 1", 5, 1)]))
    assert boxes == {"1": 17.54, "2": 16.54, "A 1": 5.0}
    assert skipped == 0


def test_codes_and_weights_are_normalized():
    extra = [(2.0, 1), ("2", "2,5"), (" a1 ", 3), ("A1", "4"), ("02", 7)]
    boxes, _ = compare.parse_boxes(_book([(2, 10, 2)], extra=extra))
    assert boxes == {"2": 13.5, "A1": 7.0, "02": 7.0}
    long = "X" * 60  # recorded codes are not cut either
    assert long in compare.parse_boxes(_book([(long, 1, 1)]))[0]


def test_oversized_cells_are_skipped():
    extra = [("9" * 5000, 5), ("3", "1" * 5000), ("4", 1e308), ("5", 1e308)]
    boxes, skipped = compare.parse_boxes(_book([(1, 10, 2)], extra=extra))
    assert boxes == {"1": 10.0}
    assert skipped == 4


def _rewrite(book: bytes, part: str, old: bytes, new: bytes) -> bytes:
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(book)) as src, zipfile.ZipFile(out, "w") as dst:
        for name in src.namelist():
            data = src.read(name)
            if name == part:
                assert old in data
                data = data.replace(old, new, 1)
            dst.writestr(name, data)
    return out.getvalue()


def test_dtd_and_sheet_floods_are_refused(monkeypatch):
    book = _book([(1, 10, 2)])
    bomb = _rewrite(book, "xl/workbook.xml", b"<workbook ", b'<!DOCTYPE x [<!ENTITY a "b">]><workbook ')
    with pytest.raises(compare.BadFile, match="qo'llab"):
        compare.parse_boxes(bomb)
    monkeypatch.setattr(compare, "MAX_SHEETS", 1)
    with pytest.raises(compare.BadFile, match="sahifa"):
        compare.parse_boxes(book)


def test_natural_order():
    codes = ["10", "2", "", "A10", "A2", "02", "9" * 5000]
    assert sorted(codes, key=compare._natural) == ["2", "02", "10", "9" * 5000, "A2", "A10", ""]


def test_unusable_weights():
    extra = [(None, 5), ("3", 0), ("4", -1), ("5", "nan"), ("6", True), ("7", None), ("8", "12 kg"), ("9", "1_0")]
    boxes, skipped = compare.parse_boxes(_book([(1, 10, 2)], extra=extra))
    assert boxes == {"1": 10.0, "7": 0.0}  # 7 has no weight: stays visible as 0
    assert skipped == 5


@pytest.mark.parametrize("content", [b"", b"not a zip", b"PK\x03\x04broken", _book([]), _book([], extra=[("1", None)])])
def test_bad_files(content):
    with pytest.raises(compare.BadFile):
        compare.parse_boxes(content)


def test_size_limits(monkeypatch):
    book = _book([(1, 10, 30)])
    monkeypatch.setattr(compare, "MAX_ROWS", 10)
    with pytest.raises(compare.BadFile):
        compare.parse_boxes(book)
    monkeypatch.setattr(compare, "MAX_UNPACKED_BYTES", 100)
    with pytest.raises(compare.BadFile):
        compare.parse_boxes(book)


@pytest.mark.asyncio
async def test_top_and_bizda_are_compared_together(isolated_db):
    await db.init()
    rid = (await db.create_report("R"))["id"]
    for section, code, kg in (("top", "2", 20), ("bizda", " 2 ", 16.8), ("top", "9", 8), ("bizda", "10", 5),
                              ("bizda", "", 3), ("topchiqgan", "2", 50), ("chiqgan", "2", 50)):
        await _entry(rid, section, code, kg)
    gone = await _entry(rid, "top", "2", 1000)
    await db.delete_entry(rid, gone)

    async with _client() as c:
        res = await c.get(f"/api/reports/{rid}/compare")
        assert res.json()["files"] == [] and res.json()["rows"] == []

        assert (await _upload(c, rid, _book([(2, 17, 3), (10, 6, 2), (5, 12, 1)]))).status_code == 200
        res = await _upload(c, rid, _book([(2, 20, 4)]), name="C:\\x\\b.xlsx")
        assert res.status_code == 200
        data = res.json()["compare"]
        assert [x["name"] for x in data["files"]] == ["a.xlsx", "b.xlsx"]
        assert [(r["code"], r["excel"], r["ours"], r["diff"], r["label"]) for r in data["rows"]] == [
            ("2", 37.0, 36.8, -0.2, "Teng"),
            ("5", 12.0, None, -12.0, "Hisobotda yo'q"),
            ("9", None, 8.0, 8.0, "Excelda yo'q"),
            ("10", 6.0, 5.0, -1.0, "Kam"),
            ("", None, 3.0, 3.0, "Excelda yo'q"),
        ]
        assert (data["excel_total"], data["ours_total"]) == (55.0, 52.8)

        # deleting a file takes its weights out again
        res = await c.delete(f"/api/reports/{rid}/compare/{data['files'][1]['id']}")
        assert res.json()["compare"]["rows"][0]["excel"] == 17.0


@pytest.mark.asyncio
async def test_old_per_section_copies_count_once(isolated_db):
    """Files uploaded to both tabs before Top and Bizda were merged."""
    await db.init()
    rid = (await db.create_report("R"))["id"]
    async with db._db() as c:
        for section in ("top", "bizda"):
            await c.execute(
                "INSERT INTO compare_files(report_id, section, name, sha256, boxes, created_at)"
                " VALUES(?, ?, 'a.xlsx', 'same', '{\"2\": 17.0}', 1)", (rid, section))
    data = await compare.compare(rid)
    assert len(data["files"]) == 1 and data["excel_total"] == 17.0
    with pytest.raises(db.DuplicateCompareFile):
        await db.add_compare_file(rid, "a.xlsx", "same", {"2": 17.0}, 5)
    await db.delete_compare_file(rid, data["files"][0]["id"])
    assert await db.list_compare_files(rid) == []
    with pytest.raises(db.CompareFileNotFound):
        await db.delete_compare_file(rid, data["files"][0]["id"])


@pytest.mark.asyncio
async def test_excel_export(isolated_db):
    await db.init()
    rid = (await db.create_report('=M1/"x"'))["id"]
    for section, code, kg in (("top", "2", 10), ("bizda", "2", 6), ("top", "=1+1", 4)):
        await _entry(rid, section, code, kg)
    async with _client() as c:
        await _upload(c, rid, _book([(2, 17, 3), (5, 12, 1)]))
        res = await c.get(f"/api/reports/{rid}/compare/excel")
    assert res.status_code == 200
    assert "SOLISHTIRISH.xlsx" in res.headers["content-disposition"]
    assert compare._filename('=M1/"x"') == "=M1 x SOLISHTIRISH.xlsx"
    ws = openpyxl.load_workbook(io.BytesIO(res.content)).active
    rows = list(ws.iter_rows(values_only=True))
    assert rows[0][0].startswith('=M1/"x": solishtirish (1 ta Excel')
    assert rows[1] == ("Karobka kodi", "Excel (kg)", "Hisobot (kg)", "Farq (kg)", "Holat")
    assert rows[2] == ("2", 17, 16, "=C3-B3", "Kam")
    assert rows[3] == ("5", 12, None, "=C4-B4", "Hisobotda yo'q")
    assert rows[4] == ("=1+1", None, 4, "=C5-B5", "Excelda yo'q")
    assert rows[5][:4] == ("JAMI", "=SUM(B3:B5)", "=SUM(C3:C5)", "=SUM(D3:D5)")
    assert ws["A1"].data_type == ws["A5"].data_type == "s"


@pytest.mark.parametrize("ours, status", [(10.5, "ok"), (9.5, "ok"), (10.51, "more"), (9.49, "less")])
def test_tolerance(ours, status):
    assert compare._status(10.0, ours) == status


@pytest.mark.asyncio
async def test_upload_validation(isolated_db, monkeypatch):
    await db.init()
    rid = (await db.create_report("R"))["id"]
    book = _book([(1, 10, 2)])
    async with _client() as c:
        assert (await _upload(c, rid, book, name="a.xls")).status_code == 400
        assert (await _upload(c, rid, b"junk")).status_code == 400
        assert (await _upload(c, 9999, book)).status_code == 404
        assert (await c.post(f"/api/reports/{rid}/compare", data={"x": "y"})).status_code == 422
        assert (await c.get(f"/api/reports/{rid}/compare/excel")).status_code == 404  # nothing uploaded

        assert (await _upload(c, rid, book)).status_code == 200
        assert (await _upload(c, rid, book, name="renamed.xlsx")).status_code == 409  # same file twice

        monkeypatch.setattr(compare, "MAX_FILES", 1)
        assert (await _upload(c, rid, _book([(3, 1, 1)]))).status_code == 409
        monkeypatch.setattr(compare, "MAX_FILE_BYTES", 10)
        assert (await _upload(c, rid, book)).status_code == 413


@pytest.mark.asyncio
async def test_auth_csrf_and_ownership(isolated_db):
    await db.init()
    a = (await db.create_report("A"))["id"]
    b = (await db.create_report("B"))["id"]
    book = _book([(1, 10, 2)])
    async with _client(auth=False) as c:
        assert (await c.get(f"/api/reports/{a}/compare")).status_code == 403
        assert (await c.get(f"/api/reports/{a}/compare/excel")).status_code == 403
        assert (await _upload(c, a, book)).status_code == 403
        assert (await c.delete(f"/api/reports/{a}/compare/1")).status_code == 403
    async with _client() as c:
        evil = {"Origin": "https://evil.example"}
        assert (await _upload(c, a, book, headers=evil)).status_code == 403
        fid = (await _upload(c, a, book)).json()["compare"]["files"][0]["id"]
        assert (await c.delete(f"/api/reports/{a}/compare/{fid}", headers=evil)).status_code == 403
        assert (await c.delete(f"/api/reports/{b}/compare/{fid}")).status_code == 404
        assert (await c.delete(f"/api/reports/{a}/compare/{fid}")).status_code == 200


@pytest.mark.asyncio
async def test_existing_database_and_prune(isolated_db, monkeypatch):
    await db.init()
    old = (await db.create_report("Old"))["id"]
    await db.add_reys(old, "t", "AKB", 10, 0, 10, 1)
    async with db._db() as c:
        await c.execute("DROP TABLE compare_files")
    await db.init()
    assert (await db.get_inventory(old))["AKB"] == 10

    await db.add_compare_file(old, "a.xlsx", "x", {"1": 1.0}, 5)
    monkeypatch.setattr(db, "MAX_REPORTS", 1)
    new = (await db.create_report("New"))["id"]
    await db.add_compare_file(new, "a.xlsx", "x", {"1": 1.0}, 5)
    assert await db.list_compare_files(old) == []
    assert len(await db.list_compare_files(new)) == 1
