"""Write data/name-scores/INS-name-scores.xlsx from the per-length CSV files, one sheet at a time.

Run with the Python of the virtual environment that has openpyxl 3.1.5:
    <venv>/bin/python tools/name-score/write_xlsx.py [csv_dir] [xlsx_path]

Input: <csv_dir>/scores-<group>.csv for group in 2, 3, 4, 5, 6, 7plus, as written by build.mjs.
Each CSV has at least the columns sheet_rank, name, length, score, grade, sorted by sheet_rank.
Only meaningful names are in these files; Common names (one shared lowest score) are never listed.

The owner opens the file while the build is running, so after every finished sheet the whole workbook is
written to a temporary file in the same folder and moved over the old one with os.replace: the file on
disk is always a complete workbook, never a half-written one.
"""
import csv
import json
import os
import sys
import time
from pathlib import Path

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parents[2]
GROUPS = [('2', '2 ký tự'), ('3', '3 ký tự'), ('4', '4 ký tự'), ('5', '5 ký tự'), ('6', '6 ký tự'),
          ('7plus', '7+ ký tự')]
EXCEL_MAX_ROWS = 1_048_576
HEAD_FILL = PatternFill('solid', fgColor='1F2937')
HEAD_FONT = Font(bold=True, color='FFFFFF')
GRADE_FILL = {'S': 'FDE68A', 'A': 'DDD6FE', 'B': 'BFDBFE', 'C': 'E5E7EB'}


def read_rows(path: Path) -> list[dict]:
    with open(path, encoding='utf-8', newline='') as f:
        rows = list(csv.DictReader(f))
    if not rows:
        raise ValueError(f'write_xlsx: {path} has no rows')
    for need in ('sheet_rank', 'name', 'length', 'score', 'grade'):
        if need not in rows[0]:
            raise ValueError(f'write_xlsx: {path} has no column {need!r}')
    return rows


def add_sheet(wb: Workbook, title: str, rows: list[dict], with_length: bool) -> None:
    if len(rows) + 1 > EXCEL_MAX_ROWS:
        raise ValueError(f'write_xlsx: sheet {title} would have {len(rows)} rows, more than Excel allows')
    ws = wb.create_sheet(title)
    head = ['Thứ hạng', 'Tên', 'Số ký tự', 'Điểm', 'Hạng'] if with_length else ['Thứ hạng', 'Tên', 'Điểm', 'Hạng']
    ws.append(head)
    prev = 0
    for r in rows:
        rank = int(r['sheet_rank'])
        if rank != prev + 1:
            # The battle rule needs a strict order: ranks must be 1, 2, 3... with no gap and no tie.
            raise ValueError(f'write_xlsx: sheet {title} rank {rank} follows {prev} (name {r["name"]})')
        prev = rank
        if with_length:
            ws.append([rank, r['name'], int(r['length']), int(r['score']), r['grade']])
        else:
            ws.append([rank, r['name'], int(r['score']), r['grade']])
    for c in range(1, len(head) + 1):
        cell = ws.cell(row=1, column=c)
        cell.fill, cell.font = HEAD_FILL, HEAD_FONT
        cell.alignment = Alignment(horizontal='center')
        ws.column_dimensions[get_column_letter(c)].width = 22 if head[c - 1] == 'Tên' else 11
    grade_col = len(head)
    # Colour only the S and A rows (a few percent of each sheet); colouring every row makes the file slow.
    for i, r in enumerate(rows, start=2):
        if r['grade'] in ('S', 'A'):
            ws.cell(row=i, column=grade_col).fill = PatternFill('solid', fgColor=GRADE_FILL[r['grade']])
    ws.freeze_panes = 'A2'
    ws.auto_filter.ref = f'A1:{get_column_letter(len(head))}{len(rows) + 1}'


def save_atomic(wb: Workbook, out: Path) -> None:
    tmp = out.with_name(out.stem + '.tmp-' + str(os.getpid()) + out.suffix)
    wb.save(tmp)
    os.replace(tmp, out)


def main() -> None:
    csv_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / 'data' / 'name-scores'
    out = Path(sys.argv[2]) if len(sys.argv) > 2 else ROOT / 'data' / 'name-scores' / 'INS-name-scores.xlsx'
    wb = Workbook()
    for default_sheet in list(wb.sheetnames):  # a new Workbook starts with one empty sheet named 'Sheet'
        del wb[default_sheet]
    info = csv_dir / 'build-info.json'
    if info.exists():
        version = json.loads(info.read_text(encoding='utf-8'))['version']
    else:
        version = 'unknown'
        print(f'write_xlsx: no {info}, the workbook will not carry a version', flush=True)
    wb.properties.title = f'INS name scores v{version}'
    wb.properties.subject = 'Điểm hiếm tên .itl, so trong cùng số ký tự'
    t0 = time.time()
    for group, title in GROUPS:
        path = csv_dir / f'scores-{group}.csv'
        if not path.exists():
            raise FileNotFoundError(f'write_xlsx: missing {path}')
        rows = read_rows(path)
        add_sheet(wb, title, rows, with_length=(group == '7plus'))
        save_atomic(wb, out)
        print(f'write_xlsx: {title}: {len(rows)} names, saved after {time.time() - t0:.1f}s', flush=True)
    check = load_workbook(out, read_only=True)
    names = check.sheetnames
    check.close()
    if names != [t for _, t in GROUPS]:
        raise ValueError(f'write_xlsx: re-read sheets {names}')
    print(f'write_xlsx: {out} {out.stat().st_size} bytes, sheets {names}')


if __name__ == '__main__':
    main()
