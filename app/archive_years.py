"""Closed archive years: a closed year's months are shown inside one year folder.

A year is closed when an admin closes it, or on its own from 31 December 23:59
Tashkent time. The automatic part is computed from the clock on every read, so
there is no scheduled job to miss. Reports themselves are never touched.
"""
from __future__ import annotations

from datetime import datetime

from . import db
from .monthly_export import TASHKENT, month_key


class YearNotFound(Exception):
    """No active report was created in that year."""


class YearIsOver(Exception):
    """A finished year cannot be reopened."""


def _setting_key(year: int) -> str:
    return f"archive_year_closed:{year}"


def is_over(year: int, now: datetime | None = None) -> bool:
    current = now or datetime.now(TASHKENT)
    return current >= datetime(year, 12, 31, 23, 59, tzinfo=TASHKENT)


def years_of(reports: list[dict]) -> set[int]:
    return {int(month_key(rep["created_at"])[:4]) for rep in reports}


async def closed_years(reports: list[dict], now: datetime | None = None) -> list[dict]:
    """Closed years among these reports, newest first. `auto` ones cannot be reopened."""
    out = []
    for year in sorted(years_of(reports), reverse=True):
        over = is_over(year, now)
        if over or await db.get_setting(_setting_key(year)) == "1":
            out.append({"year": year, "auto": over})
    return out


async def set_closed(year: int, closed: bool, now: datetime | None = None) -> None:
    if year not in years_of(await db.list_reports()):
        raise YearNotFound(year)
    if not closed and is_over(year, now):
        raise YearIsOver(year)
    await db.set_setting(_setting_key(year), "1" if closed else "0")
