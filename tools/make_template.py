# 진도표 엑셀 양식(template.xlsx) 만들기
import datetime as dt
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment, Border, Side

wb = Workbook()
ws = wb.active
ws.title = "진도표"
ws.append(["날짜", "과목", "할 일"])
rows = [
    (dt.date(2027, 1, 4), "수학", "쎈 B단계 p.30~45"),
    (None, "영어", "단어 Day 1~2 외우기"),
    (None, "국어", "비문학 3지문 풀고 오답 정리"),
    (dt.date(2027, 1, 5), "수학", "쎈 B단계 p.46~60"),
    (None, "영어", "단어 Day 3~4 외우기"),
    (dt.date(2027, 1, 6), "과학", "개념서 1단원 정리"),
    (None, "수학", "1단원 오답 다시 풀기"),
]
for r in rows:
    ws.append(list(r))

head_fill = PatternFill("solid", fgColor="2F6FEB")
thin = Side(style="thin", color="D0D5DD")
for c in ws[1]:
    c.font = Font(bold=True, color="FFFFFF")
    c.fill = head_fill
    c.alignment = Alignment(horizontal="center")
for row in ws.iter_rows(min_row=1, max_row=ws.max_row):
    for c in row:
        c.border = Border(top=thin, bottom=thin, left=thin, right=thin)
for row in ws.iter_rows(min_row=2, max_col=1):
    for c in row:
        c.number_format = "yyyy-mm-dd"
ws.column_dimensions["A"].width = 14
ws.column_dimensions["B"].width = 10
ws.column_dimensions["C"].width = 48
ws.freeze_panes = "A2"

info = wb.create_sheet("작성 방법")
lines = [
    "진도표 작성 방법",
    "",
    "1. '진도표' 시트의 첫 줄(제목 줄: 날짜 / 과목 / 할 일)은 그대로 두세요.",
    "2. 한 줄에 할 일 하나씩 적어요. 하루에 할 일이 5개면 5줄이에요.",
    "3. 날짜 칸이 비어 있으면 바로 위 줄과 같은 날짜로 봐요. (날짜를 줄마다 다 적어도 괜찮아요)",
    "4. 날짜는 2027-01-04 처럼 적어요. 1/4, 1월 4일, 2027.1.4 도 읽을 수 있어요.",
    "5. 과목 칸은 비워도 돼요. 할 일 칸이 빈 줄은 무시해요.",
    "6. 할 일이 없는 날(휴식일)은 그 날짜를 아예 적지 않으면 돼요.",
    "7. 기간은 2027-01-04 ~ 2027-02-28 이에요.",
    "8. 예시 줄(1/4~1/6)은 지우고 내 진도로 바꿔 쓰세요.",
    "",
    "보상: 그날 할 일을 전부 체크받으면 1만 원, 80% 이상이면 5천 원, 그 아래는 0원.",
    "→ 하루 항목 수가 너무 많거나 너무 잘게 나뉘지 않게, 실제로 할 만한 단위로 적어 주세요.",
]
for l in lines:
    info.append([l])
info["A1"].font = Font(bold=True, size=14)
info.column_dimensions["A"].width = 100
wb.save("public/template.xlsx")
print("saved template.xlsx")
