#!/usr/bin/env python3
"""Cabin RTM（需求可追溯矩阵）质量棘轮门禁。

强校验：
1. docs/ACCEPTANCE-MATRIX.md 表格结构合法、Req ID 无重复
2. 每条 `covered` 项绑定的「代码入口」文件在仓库中真实存在
3. 每条 `covered` 项绑定的「自动验收证据（file::symbol）」在对应文件中真实存在（防止假勾选）
4. 已覆盖数不得低于矩阵声明的棘轮基线（只升不降），且未闭环缺口为 0
"""

from __future__ import annotations

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
MATRIX_PATH = ROOT / "docs" / "ACCEPTANCE-MATRIX.md"

# 硬编码棘轮底线（即使有人试图改低 Markdown 里的基线数字也会被拦住）
HARD_FLOOR_COVERED = 147


def strip_ticks(text: str) -> str:
    return text.strip().strip("`").strip()


def main() -> int:
    if not MATRIX_PATH.exists():
        print(f"❌ 缺少需求可追溯矩阵: {MATRIX_PATH}")
        return 1

    content = MATRIX_PATH.read_text(encoding="utf-8")

    floor_match = re.search(r"基线下限[^`]*`(\d+)`", content)
    doc_floor = int(floor_match.group(1)) if floor_match else HARD_FLOOR_COVERED
    effective_floor = max(HARD_FLOOR_COVERED, doc_floor)

    rows: list[dict[str, str]] = []
    for line in content.splitlines():
        s = line.strip()
        if not s.startswith("| REQ-"):
            continue
        cols = [c.strip() for c in s.strip("|").split("|")]
        if len(cols) < 7:
            print(f"❌ 矩阵行格式非法（列数 < 7）: {s}")
            return 1
        rows.append(
            {
                "id": cols[0],
                "domain": cols[1],
                "criteria": cols[2],
                "code": strip_ticks(cols[3]),
                "evidence": strip_ticks(cols[4]),
                "layer": cols[5].strip(),
                "status": cols[6].strip().lower(),
            }
        )

    if not rows:
        print("❌ 未在 docs/ACCEPTANCE-MATRIX.md 中解析到任何 REQ-* 验收行")
        return 1

    seen_ids: set[str] = set()
    errors: list[str] = []
    covered = 0
    gaps = 0
    file_cache: dict[pathlib.Path, str] = {}

    def read_cached(p: pathlib.Path) -> str:
        if p not in file_cache:
            file_cache[p] = p.read_text(encoding="utf-8")
        return file_cache[p]

    for row in rows:
        rid = row["id"]
        if rid in seen_ids:
            errors.append(f"{rid}: Req ID 重复")
        seen_ids.add(rid)

        code_path = ROOT / row["code"]
        if not code_path.is_file():
            errors.append(f"{rid}: 代码入口不存在 -> {row['code']}")

        if row["status"] == "covered":
            covered += 1
            if "::" not in row["evidence"]:
                errors.append(f"{rid}: 验收证据必须使用 'path::symbol' 格式 -> {row['evidence']}")
                continue
            ev_rel, ev_sym = row["evidence"].split("::", 1)
            ev_path = ROOT / ev_rel.strip()
            ev_sym = ev_sym.strip()
            if not ev_path.is_file():
                errors.append(f"{rid}: 验收证据文件不存在 -> {ev_rel}")
                continue
            if not ev_sym or ev_sym not in read_cached(ev_path):
                errors.append(f"{rid}: 验收证据标识 '{ev_sym}' 未在 {ev_rel} 中找到（禁止空头勾选）")
        elif row["status"] == "gap":
            gaps += 1
            errors.append(f"{rid}: 存在未闭环缺口 (status=gap)")
        else:
            errors.append(f"{rid}: 未知状态 '{row['status']}'（仅允许 covered / gap）")

    if covered < effective_floor:
        errors.append(f"RTM 覆盖率棘轮回退: covered={covered} < floor={effective_floor}")

    if errors:
        print(f"❌ RTM 验收矩阵棘轮校验失败（{len(errors)} 项问题）：")
        for err in errors:
            print(f"   - {err}")
        return 1

    domains = len({r["domain"] for r in rows})
    print(
        f"    ✅ RTM 需求可追溯矩阵棘轮校验通过（{covered}/{len(rows)} 条全部闭环 · {domains} 个业务域 · 基线 ≥ {effective_floor} · 0 缺口）"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
