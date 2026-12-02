import httpx
import pytest

from app import config, db, passwords, security, server
from app.server import app

HEADERS = {"Origin": "https://testserver"}


@pytest.fixture
def isolated_db(tmp_path, monkeypatch):
    """Keep these tests out of the real data/reys.db."""
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(db, "_DB", tmp_path / "reys.db")
    monkeypatch.setattr(db, "_PHOTO_DIR", tmp_path / "photos")
    monkeypatch.setattr(server, "_RATE", {})
    monkeypatch.setattr(config, "ADMIN_CREDENTIALS", {"boxes": passwords.hash_password("test-only")})


def _client(auth: bool = True) -> httpx.AsyncClient:
    client = httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver", headers=HEADERS)
    if auth:
        client.cookies.set("reys_session", security.issue_session("boxes"))
    return client


def _codes(res: httpx.Response) -> list[str]:
    assert res.status_code == 200, res.text
    return [b["code"] for b in res.json()["boxes"]]


@pytest.mark.asyncio
async def test_crud(isolated_db):
    await db.init()
    rid = (await db.create_report("R"))["id"]
    url = f"/api/reports/{rid}/needed-boxes"
    async with _client() as c:
        assert _codes(await c.get(url)) == []

        res = await c.post(url, json={"codes": ["12345", " a 1  2 ", "A 1 2", "01", "1"]})
        assert _codes(res) == ["12345", "A 1 2", "01", "1"]  # 01 and 1 are different codes
        assert res.json()["added"] == 4
        res = await c.post(url, json={"codes": ["12345", "7"]})
        assert res.json()["added"] == 1

        ids = {b["code"]: b["id"] for b in res.json()["boxes"]}
        res = await c.patch(f"{url}/{ids['7']}", json={"code": "x9"})
        assert _codes(res) == ["12345", "A 1 2", "01", "1", "X9"]
        res = await c.patch(f"{url}/{ids['7']}", json={"code": "X9"})  # unchanged is fine
        assert res.status_code == 200
        res = await c.patch(f"{url}/{ids['7']}", json={"code": "12345"})
        assert res.status_code == 409

        res = await c.delete(f"{url}/{ids['12345']}")
        assert _codes(res) == ["A 1 2", "01", "1", "X9"]
        assert (await c.delete(f"{url}/{ids['12345']}")).status_code == 404
        assert (await c.patch(f"{url}/99999", json={"code": "5"})).status_code == 404


@pytest.mark.asyncio
@pytest.mark.parametrize("body", [
    {}, {"codes": []}, {"codes": "12"}, {"codes": [""]}, {"codes": ["  "]}, {"codes": [12]},
    {"codes": [None]}, {"codes": ["x" * 41]}, {"codes": ["1"] * 501}, [], "x",
])
async def test_bad_add_stores_nothing(isolated_db, body):
    await db.init()
    rid = (await db.create_report("R"))["id"]
    async with _client() as c:
        res = await c.post(f"/api/reports/{rid}/needed-boxes", json=body)
        assert res.status_code == 400, res.text
    assert await db.list_needed_boxes(rid) == []


@pytest.mark.asyncio
async def test_limit_is_atomic(isolated_db):
    await db.init()
    rid = (await db.create_report("R"))["id"]
    await db.add_needed_boxes(rid, [str(i) for i in range(db.MAX_NEEDED_BOXES - 1)])
    async with _client() as c:
        res = await c.post(f"/api/reports/{rid}/needed-boxes", json={"codes": ["A", "B"]})
        assert res.status_code == 409
    assert len(await db.list_needed_boxes(rid)) == db.MAX_NEEDED_BOXES - 1


@pytest.mark.asyncio
async def test_reports_are_separate(isolated_db):
    await db.init()
    a = (await db.create_report("A"))["id"]
    b = (await db.create_report("B"))["id"]
    await db.add_needed_boxes(a, ["5"])
    await db.add_needed_boxes(b, ["5"])
    box = (await db.list_needed_boxes(a))[0]["id"]
    async with _client() as c:
        assert (await c.delete(f"/api/reports/{b}/needed-boxes/{box}")).status_code == 404
        assert (await c.patch(f"/api/reports/{b}/needed-boxes/{box}", json={"code": "6"})).status_code == 404
        await db.delete_report(b)
        assert (await c.get(f"/api/reports/{b}/needed-boxes")).status_code == 404
    assert [x["code"] for x in await db.list_needed_boxes(a)] == ["5"]


@pytest.mark.asyncio
async def test_auth_and_csrf(isolated_db):
    await db.init()
    rid = (await db.create_report("R"))["id"]
    url = f"/api/reports/{rid}/needed-boxes"
    async with _client(auth=False) as c:
        assert (await c.get(url)).status_code == 403
        assert (await c.post(url, json={"codes": ["1"]})).status_code == 403
        assert (await c.patch(f"{url}/1", json={"code": "1"})).status_code == 403
        assert (await c.delete(f"{url}/1")).status_code == 403
    async with _client() as c:
        evil = {"Origin": "https://evil.example"}
        assert (await c.post(url, json={"codes": ["1"]}, headers=evil)).status_code == 403
        assert (await c.delete(f"{url}/1", headers=evil)).status_code == 403
    assert await db.list_needed_boxes(rid) == []


@pytest.mark.asyncio
async def test_init_adds_table_to_an_existing_database(isolated_db):
    await db.init()
    rid = (await db.create_report("Old"))["id"]
    await db.add_reys(rid, "t", "AKB", 10, 0, 10, 1)
    async with db._db() as c:
        await c.execute("DROP TABLE needed_boxes")
    await db.init()
    await db.init()
    assert (await db.get_inventory(rid))["AKB"] == 10
    assert await db.add_needed_boxes(rid, ["1"]) == 1


@pytest.mark.asyncio
async def test_prune_removes_only_the_pruned_reports_boxes(isolated_db, monkeypatch):
    await db.init()
    monkeypatch.setattr(db, "MAX_REPORTS", 1)
    old = (await db.create_report("Old"))["id"]
    await db.add_needed_boxes(old, ["1"])
    new = (await db.create_report("New"))["id"]
    await db.add_needed_boxes(new, ["2"])
    assert await db.list_needed_boxes(old) == []
    assert [x["code"] for x in await db.list_needed_boxes(new)] == ["2"]
