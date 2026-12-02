from datetime import datetime

import httpx
import pytest

from app import archive_years, config, db, monthly_export, passwords, security, server
from app.server import app

TZ = monthly_export.TASHKENT


@pytest.fixture
def isolated_db(tmp_path, monkeypatch):
    """Keep these tests out of the real data/reys.db."""
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(db, "_DB", tmp_path / "reys.db")
    monkeypatch.setattr(server, "_RATE", {})
    monkeypatch.setattr(config, "ADMIN_CREDENTIALS", {"years": passwords.hash_password("test-only")})


async def _report(name: str, when: datetime) -> int:
    rid = (await db.create_report(name))["id"]
    async with db._db() as c:
        await c.execute("UPDATE reports SET created_at = ? WHERE id = ?", (int(when.timestamp()), rid))
    return rid


@pytest.mark.parametrize("now, over", [
    (datetime(2026, 12, 31, 23, 58, 59, tzinfo=TZ), False),
    (datetime(2026, 12, 31, 23, 59, 0, tzinfo=TZ), True),
    (datetime(2027, 1, 1, 0, 0, tzinfo=TZ), True),
    (datetime(2025, 12, 31, 23, 59, tzinfo=TZ), False),
])
def test_year_closes_itself_at_2359(now, over):
    assert archive_years.is_over(2026, now) is over


@pytest.mark.asyncio
async def test_closing_and_reopening(isolated_db):
    await db.init()
    await _report("Old", datetime(2025, 5, 1, tzinfo=TZ))
    await _report("New", datetime(2026, 5, 1, tzinfo=TZ))
    before = datetime(2026, 12, 2, tzinfo=TZ)
    after = datetime(2027, 1, 1, tzinfo=TZ)

    async def closed(now):
        return await archive_years.closed_years(await db.list_reports(), now)

    assert await closed(before) == [{"year": 2025, "auto": True}]
    await archive_years.set_closed(2026, True, before)
    assert await closed(before) == [{"year": 2026, "auto": False}, {"year": 2025, "auto": True}]
    await archive_years.set_closed(2026, False, before)
    assert await closed(before) == [{"year": 2025, "auto": True}]
    # reopened by hand, still closes on its own
    assert await closed(after) == [{"year": 2026, "auto": True}, {"year": 2025, "auto": True}]
    with pytest.raises(archive_years.YearIsOver):
        await archive_years.set_closed(2025, False, before)
    with pytest.raises(archive_years.YearNotFound):
        await archive_years.set_closed(2030, True, before)


@pytest.mark.asyncio
async def test_year_follows_tashkent_time(isolated_db):
    await db.init()
    await _report("Edge", datetime(2027, 1, 1, 0, 30, tzinfo=TZ))  # still 2026 in UTC
    assert archive_years.years_of(await db.list_reports()) == {2027}


@pytest.mark.asyncio
async def test_endpoint(isolated_db, monkeypatch):
    await db.init()
    now = datetime.now(TZ)
    this_year = now.year
    monkeypatch.setattr(archive_years, "is_over", lambda year, _now=None: year < this_year)
    await _report("Now", now)
    await _report("Past", datetime(this_year - 1, 6, 1, tzinfo=TZ))
    url = f"/api/archive/years/{this_year}"
    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="https://testserver",
        headers={"Origin": "https://testserver"},
    ) as c:
        assert (await c.post(url, json={"closed": True})).status_code == 403
        c.cookies.set("reys_session", security.issue_session("years"))
        assert (await c.post(url, json={"closed": True}, headers={"Origin": "https://evil.example"})).status_code == 403

        for bad in ({}, {"closed": "yes"}, {"closed": 1}, []):
            assert (await c.post(url, json=bad)).status_code == 400, bad
        assert (await c.post("/api/archive/years/1999", json={"closed": True})).status_code == 404
        past = f"/api/archive/years/{this_year - 1}"
        assert (await c.post(past, json={"closed": False})).status_code == 409

        res = await c.post(url, json={"closed": True})
        assert res.status_code == 200
        expected = [{"year": this_year, "auto": False}, {"year": this_year - 1, "auto": True}]
        assert res.json()["closed_years"] == expected
        listing = (await c.get("/api/reports")).json()
        assert listing["closed_years"] == expected
        assert len(listing["reports"]) == 2  # closing a year never touches reports

        res = await c.post(url, json={"closed": False})
        assert res.json()["closed_years"] == expected[1:]
