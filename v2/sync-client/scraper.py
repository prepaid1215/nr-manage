"""
NRC 마이오피스 데이터 수집기
- 소비자 회선현황: 매일 자동 수집
- 본인매출내역: 버튼 클릭 시 수집
"""

import sys
import os
import json
import re
import time
from datetime import date, datetime, timedelta, timezone
from calendar import monthrange
from pathlib import Path

from platform_paths import data_root, is_mac_install
from dotenv import load_dotenv
from bs4 import BeautifulSoup
from playwright.sync_api import sync_playwright
from sync_version import COLLECTOR_VERSION
from work_guard import collection_activity

# Windows 콘솔 UTF-8 출력
if sys.stdout and hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except Exception:
        pass

load_dotenv()

BASE_URL = "https://www.nrcom.com:447"
USER_ID = os.getenv("NRC_USER_ID")
USER_PW = os.getenv("NRC_USER_PW")
DATA_DIR = (
    data_root() / "data"
    if getattr(sys, "frozen", False) or is_mac_install()
    else Path(__file__).parent / "data"
)
DATA_DIR.mkdir(parents=True, exist_ok=True)
NAVIGATION_TIMEOUT_MS = int(os.getenv("NRC_NAVIGATION_TIMEOUT_MS", "90000"))


def wait_for_page(page, timeout=12000):
    """동적 리소스가 계속 연결된 NRC 페이지에서도 본문 로드를 우선합니다."""
    try:
        page.wait_for_load_state("networkidle", timeout=timeout)
    except Exception:
        # NRC 페이지는 동기 스크립트나 광고 리소스 때문에 DOMContentLoaded도
        # 끝나지 않을 수 있다. 이후 locator가 필요한 요소를 직접 기다린다.
        page.wait_for_timeout(1500)


def open_page(page, path):
    page.goto(
        f"{BASE_URL}{path}",
        wait_until="commit",
        timeout=NAVIGATION_TIMEOUT_MS,
    )
    wait_for_page(page)


def save_json(filename, data):
    path = DATA_DIR / filename
    with open(path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    print(f"💾 저장 완료: {path}")
    return path


def login(page, user_id=None, password=None):
    print("🔐 로그인 중...")
    open_page(page, "/myofficePlus/os/2/user/osLogin")

    page.wait_for_selector('input[type="text"]', state="attached", timeout=45000)
    page.wait_for_selector('input[type="password"]', state="attached", timeout=45000)
    page.fill('input[type="text"]', user_id or USER_ID)
    page.fill('input[type="password"]', password or USER_PW)
    page.click('a[href="javascript:go_loginProc();"]')

    try:
        page.wait_for_url(f"**osMain**", timeout=15000)
        print("✅ 로그인 성공")
    except Exception:
        # 비밀번호 변경 페이지로 리다이렉트되는 경우 처리
        if "osPassWdChange" in page.url:
            open_page(page, "/myofficePlus/os/2/main/osMain")
            print("✅ 로그인 성공 (비번변경 페이지 우회)")
        else:
            raise Exception(f"로그인 실패. 현재 URL: {page.url}")


def parse_table(html, headers):
    soup = BeautifulSoup(html, "html.parser")
    rows = []
    for tr in soup.select("table tbody tr, table tr"):
        cells = [td.get_text(strip=True) for td in tr.select("td")]
        if len(cells) >= len(headers):
            row = dict(zip(headers, cells[:len(headers)]))
            rows.append(row)
    return rows


def scrape_consumer_lines(page, *, save=True, allow_empty=False):
    print("📱 소비자 회선현황 수집 중...")
    open_page(page, "/myofficePlus/os/2/mybiz/osLinePresent")

    # The NRC page fills the two policy tables after navigation commits. Wait for
    # both tables to have actual data rows; networkidle alone can return while
    # the page still shows its temporary "processing" table.
    if hasattr(page, "wait_for_function"):
        page.wait_for_function(
            r"""(allowEmpty) => {
              const text = document.body.innerText;
              const empty = network => allowEmpty && new RegExp(
                '소비자\\s*정책\\s*회선관리\\s*\\(\\s*' + network +
                '\\s*\\)(?:(?!회선관리)[\\s\\S])*?소비자\\s*정책\\s*회선\\s*\\(총\\s*0\\s*건\\)'
              ).test(text);
              const rows = Array.from(document.querySelectorAll('table tbody tr'));
              const hasRows = prefix => rows.some(row =>
                row.cells.length >= 9 && (row.cells[1]?.innerText.trim() || '').startsWith(prefix)
              );
              return (hasRows('K망') || empty('KT')) && (hasRows('L망') || empty('LG'));
            }""",
            arg=allow_empty, timeout=20000,
        )

    html = page.content()
    soup = BeautifulSoup(html, "html.parser")

    result = {
        "수집일시": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "KT망": [],
        "LG망": []
    }

    tables = soup.select("table")
    page_text = soup.get_text(" ", strip=True)
    if not tables or not re.search(r"(?:KT|K망)", page_text, re.I) or not re.search(r"(?:LG|L망)", page_text, re.I):
        raise RuntimeError("소비자 회선현황의 KT·LG 표를 모두 확인하지 못했습니다.")

    networks_seen = set()
    for table in tables:
        table_text = table.get_text(" ", strip=True)
        table_network = "KT" if re.search(r"(?:KT|K망)", table_text, re.I) else "LG" if re.search(r"(?:LG|L망)", table_text, re.I) else None
        if table_network:
            networks_seen.add(table_network)
        for tr in table.select("tbody tr, tr"):
            cells = [td.get_text(strip=True) for td in tr.select("td")]
            if len(cells) < 9:
                continue
            # NRC renders the table header as a <tr> with <td> cells. The
            # network fallback below would otherwise classify that header as a
            # real line whenever the table contains K망/L망 rows.
            if cells[0] in ("회원번호", "구분") or cells[1] == "구분":
                continue

            row_text = " ".join(cells)
            network = "KT" if re.search(r"K망", row_text, re.I) else "LG" if re.search(r"L망", row_text, re.I) else table_network
            if network not in ("KT", "LG"):
                continue
            networks_seen.add(network)

            # KT 표에는 기본 9개 항목 뒤 장려금 열이 붙고, LG 표에는 유효기간 열이 추가된다.
            if network == "LG" and len(cells) >= 10:
                plan_index = 7
            else:
                plan_index = 6
            if len(cells) <= plan_index + 2:
                continue
            row = {
                "망": network,
                "회원번호": cells[0],
                "구분": cells[1],
                "전화번호": cells[2],
                "소비자이름": cells[3],
                "등록일자": cells[4],
                "잔액": cells[5],
                "요금제": cells[plan_index],
                "회선상태": cells[plan_index + 1],
                "내용": cells[plan_index + 2],
            }
            result["KT망" if network == "KT" else "LG망"].append(row)

    # The page prints each network's total immediately before its table. Refuse
    # a partial parse so a successful job cannot silently replace current data.
    for network, label in (("KT", "KT"), ("LG", "LG")):
        match = re.search(
            rf"소비자\s*정책\s*회선관리\s*\(\s*{label}\s*\)(?:(?!회선관리).)*?소비자\s*정책\s*회선\s*\(총\s*([\d,]+)\s*건\)",
            page_text,
            re.S,
        )
        actual = len(result[f"{network}망"])
        if not actual and not (allow_empty and match):
            raise RuntimeError("소비자 회선현황 상세 행이나 빈 표의 합계를 확인하지 못했습니다.")
        if match:
            expected = int(match.group(1).replace(",", ""))
            if actual != expected:
                raise RuntimeError(f"소비자 회선 {network} 표 행 수가 화면 합계와 달라 저장을 중단했습니다.")
            if allow_empty and expected == 0:
                networks_seen.add(network)
    if networks_seen != {"KT", "LG"}:
        raise RuntimeError("소비자 회선현황의 KT·LG 표를 모두 확인하지 못했습니다.")

    total = len(result["KT망"]) + len(result["LG망"])
    print(f"  → KT망 {len(result['KT망'])}건, LG망 {len(result['LG망'])}건 (총 {total}건)")

    if save:
        save_json("consumer_lines.json", result)
    return result


def collect_consumer_accounts(browser, accounts):
    """Read each seller in a fresh browser context. Return only approved error codes."""
    results = {}
    for account in accounts:
        account_id = account["id"]
        credentials = account.get("credentials") or {}
        if account.get("error") or not credentials.get("loginId") or not credentials.get("password"):
            results[account_id] = {"error": account.get("error") or "CREDENTIALS_UNAVAILABLE"}
            continue
        page = None
        try:
            page = browser.new_page()
            try:
                login(page, credentials["loginId"], credentials["password"])
            except Exception:
                results[account_id] = {"error": "LOGIN_FAILED"}
                continue
            lines = scrape_consumer_lines(page, save=False, allow_empty=True)
            results[account_id] = {"lines": {key: lines[key] for key in ("KT망", "LG망")}}
        except Exception:
            results[account_id] = {"error": "READ_FAILED"}
        finally:
            if page is not None:
                try:
                    page.close()
                except Exception:
                    pass
    return results


@collection_activity
def run_consumer_batch(accounts):
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        try:
            return collect_consumer_accounts(browser, accounts)
        finally:
            browser.close()


def scrape_sales(page, period="당월"):
    """
    period: '당월' | '전월' | '전체' | {'start': 'YYYY-MM-DD', 'end': 'YYYY-MM-DD'}
    """
    print(f"💰 본인매출내역 수집 중... ({period})")
    open_page(page, "/myofficePlus/os/2/order/osOrdProdSearch")

    # 기간 버튼 클릭
    if period == "당월":
        page.click("text=당월")
    elif period == "전월":
        page.click("text=전월")
    elif period == "전체":
        year = datetime.now().strftime("%Y")
        page.click(f"text={year}년 전체")
    elif isinstance(period, dict):
        # 커스텀 날짜: {'start': '2026-08-01', 'end': '2026-08-18'}
        start = period["start"].split("-")
        end = period["end"].split("-")
        page.select_option("select[name='schStrtYy'], select:nth-of-type(1)", start[0])
        page.select_option("select[name='schStrtMm'], select:nth-of-type(2)", start[1])
        page.select_option("select[name='schStrtDd'], select:nth-of-type(3)", start[2])
        page.select_option("select[name='schEndYy'], select:nth-of-type(4)", end[0])
        page.select_option("select[name='schEndMm'], select:nth-of-type(5)", end[1])
        page.select_option("select[name='schEndDd'], select:nth-of-type(6)", end[2])
        page.click("text=검색")

    wait_for_page(page)

    # 100건씩 표시
    try:
        page.select_option("select", "100")
        wait_for_page(page)
    except Exception:
        pass

    html = page.content()
    soup = BeautifulSoup(html, "html.parser")

    headers = ["접수일자", "상품명", "수량", "상품가격", "NV", "공제증권번호", "매출분류"]
    rows = []
    for tr in soup.select("table tbody tr, table tr"):
        cells = [td.get_text(strip=True) for td in tr.select("td")]
        if len(cells) >= 5 and re.match(r"\d{4}-\d{2}-\d{2}", cells[0]):
            rows.append(dict(zip(headers, cells[:len(headers)])))

    # 합계 행 찾기
    total_nv = 0
    for tr in soup.select("table tr"):
        if "합계" in tr.get_text():
            nums = re.findall(r"[\d,]+", tr.get_text())
            if nums:
                total_nv = int(nums[-1].replace(",", ""))
            break

    result = {
        "수집일시": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "기간": period if isinstance(period, str) else f"{period['start']} ~ {period['end']}",
        "총NV": total_nv,
        "건수": len(rows),
        "내역": rows
    }

    print(f"  → {len(rows)}건, 총 NV: {total_nv:,}")

    filename = f"sales_{datetime.now().strftime('%Y%m%d_%H%M%S')}.json"
    save_json(filename, result)
    save_json("sales_latest.json", result)  # 항상 최신 파일도 따로 저장
    return result


KST = timezone(timedelta(hours=9))


def closing_week(day):
    ends = (8, 15, 23, monthrange(day.year, day.month)[1])
    index = next(i for i, end in enumerate(ends) if day.day <= end)
    start = day.replace(day=1 if index == 0 else ends[index - 1] + 1)
    end = day.replace(day=ends[index])
    return start, end, f"{index + 1}주차 {start:%m/%d} ~ {end:%m/%d}"


def scrape_closing_reviews(page, closing_dates):
    """Read requested historical weeks from the headquarters dashboard in one session."""
    targets = {date.fromisoformat(value) for value in closing_dates}
    if not targets:
        return []
    today = datetime.now(KST).date()
    start, end, heading = closing_week(today)
    if any(closing_week(day)[1] != day or day >= start for day in targets):
        raise ValueError("이미 끝난 마감 주차만 확인할 수 있습니다.")
    open_page(page, "/myofficePlus/os/2/main/osMain")
    heading_text = "expected => document.querySelector('#weekTxt')?.innerText.trim().replace(/\\s+/g, ' ') === expected"
    page.wait_for_function(heading_text, arg=heading, timeout=15000)
    reviews = []
    while targets:
        start, end, heading = closing_week(start - timedelta(days=1))
        page.wait_for_load_state("networkidle", timeout=20000)
        page.locator('#weekTxt img[src$="week_pre.png"]').click(timeout=10000)
        page.wait_for_function(heading_text, arg=heading, timeout=15000)
        if end not in targets:
            continue
        # The dated update line is replaced along with the historical values. It also disambiguates years.
        page.get_by_text(re.compile(r"최종업데이트\s*:\s*" + end.isoformat())).wait_for(timeout=15000)
        # NRC updates the date before its separate rank request has finished.
        page.wait_for_load_state("networkidle", timeout=20000)
        soup = BeautifulSoup(page.content(), "html.parser")
        def rank(selector, label):
            node = soup.select_one(selector)
            value = node.get_text(" ", strip=True).removeprefix(label).strip() if node else ""
            if not re.fullmatch(r"[A-Z]{1,5}|회원", value):
                raise ValueError(f"{heading} {label}을 확인하지 못했습니다.")
            return value

        def lines(label):
            cell = soup.find(lambda el: el.name in ("th", "td") and el.get_text(strip=True) == label)
            row = cell.find_parent("tr") if cell else None
            values = row.find_all("td") if row else []
            text = values[-1].get_text(" ", strip=True) if values else ""
            match = re.fullmatch(r"\s*\(?\s*([\d,]+)(?:\s*/\s*[\d,]+)?\s*\)?\s*", text)
            if not match:
                raise ValueError(f"{heading} {label}을 확인하지 못했습니다.")
            return int(match[1].replace(",", ""))

        reviews.append({"closingDate": end.isoformat(), "checkedAt": datetime.now(KST).isoformat(),
                        "rank": rank("#topRankNewNameInfo", "현재직급"),
                        "certified": rank("#topRankMaxNameInfo", "인증직급"),
                        "totalLines": lines("총회선"), "realLines": lines("실회선")})
        targets.remove(end)
    return reviews


def closing_main_codes(genealogy, tracked=()):
    """계보·등록 회원에서 본코드(같은 이름의 +1·+2 서브코드가 모두 있는 코드)를 찾는다. 기록 탭 labelCodes와 같은 규칙."""
    rows = {}
    for row in list(genealogy) + list(tracked or ()):
        code = str(row.get("userId") or "")
        if code.isdigit():
            rows.setdefault(code, row)
    mains, taken = [], set()
    for code in sorted(rows, key=int):
        if code in taken:
            continue
        a, b = str(int(code) + 1), str(int(code) + 2)
        name = rows[code].get("userName")
        if a in rows and b in rows and a not in taken and b not in taken and name \
                and rows[a].get("userName") == name and rows[b].get("userName") == name:
            mains.append(code)
            taken.update((code, a, b))
    return mains


def add_closing_sub_ranks(page, reviews, genealogy, tracked=()):
    """Resolve the dated headquarters period before reading each subcode's rank."""
    root = genealogy[0]
    root_id = str(root["userId"])
    by_id = {str(row["userId"]): row for row in genealogy}
    subs = []
    for offset in (1, 2):
        row = by_id.get(str(int(root_id) + offset))
        if row and row.get("userName") == root.get("userName") and root.get("userName"):
            subs.append(row)
    for review in reviews:
        review["subRanks"] = []
        end = date.fromisoformat(review["closingDate"])
        round_no = 1 + sum(end.day > day for day in (8, 15, 23))
        period, = get_closing_periods(page, end.year, end.month, (round_no,))
        ctx = read_search_context(page)
        if ctx.get("myUserId") != root_id or not period["payDate"]:
            raise ValueError("전회차 하위마감매출의 본인 회원번호 또는 마감차수를 확인하지 못했습니다.")
        ctx["payDate"] = period["payDate"]
        # 본인 직급은 메인 화면(주차 막대를 넘긴 뒤 늦게 갱신됨)이 아니라 같은 마감차수의 하위마감매출 값으로 확정한다.
        mine = fetch_member_sales(page, ctx, root_id, RANK_NAME_TO_CD.get(root.get("rankName"), "25"), root.get("userName"))
        if str(mine["memberNo"]).strip() not in (root_id, "*" + root_id[1:]) or not all(
            re.fullmatch(r"[A-Z]{1,5}|회원", mine[key] or "") for key in ("rankNewName", "rankMaxName")
        ):
            raise ValueError(f"{period['label']} 본인 회원번호 또는 직급을 확인하지 못했습니다.")
        review["rank"], review["certified"] = mine["rankNewName"], mine["rankMaxName"]
        # 기록표 "본" 열용: 그 마감차수의 본코드 직급(직급은 마감차수마다 달라지므로 하위마감매출 값으로 읽는다). 못 읽은 사람은 빼고 계속한다.
        review["mainRanks"] = [{"memberNo": root_id, "rank": mine["rankNewName"], "certified": mine["rankMaxName"]}]
        rows_by_id = {str(r["userId"]): r for r in list(genealogy) + list(tracked or ())}
        for code in closing_main_codes(genealogy, tracked):
            if code == root_id:
                continue
            row = rows_by_id[code]
            try:
                sales = fetch_member_sales(page, ctx, code, RANK_NAME_TO_CD.get(row.get("rankName"), "25"), row.get("userName"))
                if str(sales["memberNo"]).strip() not in (code, "*" + code[1:]) or not all(
                    re.fullmatch(r"[A-Z]{1,5}|회원", sales[key] or "") for key in ("rankNewName", "rankMaxName")
                ):
                    continue
                review["mainRanks"].append({"memberNo": code, "rank": sales["rankNewName"], "certified": sales["rankMaxName"]})
            except Exception:
                continue
        for row in subs:
            code = str(row["userId"])
            sales = fetch_member_sales(page, ctx, code, RANK_NAME_TO_CD.get(row["rankName"], "25"), row["userName"])
            member = str(sales["memberNo"]).strip()
            if member not in (code, "*" + code[1:]) or not all(
                re.fullmatch(r"[A-Z]{1,5}|회원", sales[key] or "") for key in ("rankNewName", "rankMaxName")
            ):
                raise ValueError(f"{period['label']} 서브 회원번호 또는 직급을 확인하지 못했습니다.")
            review["subRanks"].append({
                "memberNo": code, "rank": sales["rankNewName"], "certified": sales["rankMaxName"],
            })


def scrape_main_stats(page):
    """메인 페이지의 실적 요약 (대실적, 소실적, 소비자 현황 총계)"""
    print("📊 메인 실적 요약 수집 중...")
    open_page(page, "/myofficePlus/os/2/main/osMain")

    html = page.content()
    soup = BeautifulSoup(html, "html.parser")
    text = soup.get_text()

    result = {
        "수집일시": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
    }

    # 대실적/소실적 추출
    m = re.search(r"대실적\s*([\d,]+)", text)
    if m:
        result["대실적NV"] = int(m.group(1).replace(",", ""))

    m = re.search(r"소실적\s*([\d,]+)", text)
    if m:
        result["소실적NV"] = int(m.group(1).replace(",", ""))

    # 소비자 현황 총회선
    m = re.search(r"총회선\s*\((\d+)\s*/\s*(\d+)\)", text)
    if m:
        result["총회선"] = int(m.group(1))
        result["실인증회선"] = int(m.group(2))

    m = re.search(r"실회선\s*(\d+)", text)
    if m:
        result["실회선"] = int(m.group(1))

    # 직급
    m = re.search(r"현재직급\s*(\w+)", text)
    if m:
        result["현재직급"] = m.group(1)

    m = re.search(r"인증직급\s*(\w+)", text)
    if m:
        result["인증직급"] = m.group(1)

    print(f"  → 대실적: {result.get('대실적NV', 0):,} NV, 소실적: {result.get('소실적NV', 0):,} NV")

    save_json("main_stats.json", result)
    return result


@collection_activity
def run_daily():
    """매일 자동 실행: 소비자현황 + 메인실적요약"""
    print(f"\n{'='*50}")
    print(f"🚀 일일 자동 수집 시작: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}")
    print(f"{'='*50}")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        try:
            login(page)
            scrape_main_stats(page)
            scrape_consumer_lines(page)
            print("✅ 일일 수집 완료")
        except Exception as e:
            print(f"❌ 오류 발생: {e}")
        finally:
            browser.close()


@collection_activity
def run_sales_now(period="당월"):
    """매출내역 즉시 수집 (버튼 클릭 시 호출)"""
    print(f"\n{'='*50}")
    print(f"💰 매출내역 즉시 수집: {period}")
    print(f"{'='*50}")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        try:
            login(page)
            result = scrape_sales(page, period)
            print("✅ 매출내역 수집 완료")
            return result
        except Exception as e:
            print(f"❌ 오류 발생: {e}")
            return None
        finally:
            browser.close()


RANK_CODE_MAP = {
    '01': '회원', '05': '회원', '10': '회원',
    '15': 'DT', '20': 'DT',
    '25': 'GD', '30': 'GD',
    '35': 'RD', '40': 'RD',
    '45': 'ED', '50': 'ED',
    '55': 'DD', '60': 'DD',
    '65': 'SDD', '70': 'SDD',
    '75': 'CDD', '80': 'CDD',
    '85': 'PM', '90': 'PM',
    '95': 'IM', '99': 'IM',
}

# rankName → rankCd (현재직급 기준 하위 코드 선택)
RANK_NAME_TO_CD = {
    '회원': '10', 'DT': '20', 'GD': '25', 'RD': '35',
    'ED': '45', 'DD': '55', 'SDD': '65', 'CDD': '75',
    'PM': '85', 'IM': '95',
}


def _post_json(page, path, form_data):
    """page 세션 쿠키를 사용한 인증 POST"""
    resp = page.request.post(f"{BASE_URL}{path}", form=form_data)
    return resp.json()


def _parse_genealogy_from_json(data) -> list:
    """
    osRankBoxFamTreeData.json 응답 → rstLst 변환
    응답 형식: {rstLst:[{userId,userName,rankCd,rankName,rankMaxName,ppId,rrId,abPos,regDate,status,...}]}
    또는 {rstSalesMap:[...]} 같은 다른 래퍼 형태일 수 있음
    """
    rows = None
    for key in ('rstLst', 'list', 'data', 'result'):
        val = data.get(key)
        if isinstance(val, list) and val:
            rows = val
            break
    if rows is None and isinstance(data, list):
        rows = data
    if not rows:
        return []

    rstLst = []
    for row in rows:
        uid_ = str(row.get('userId') or row.get('id') or '')
        if not uid_:
            continue
        rank_name = row.get('rankName') or RANK_CODE_MAP.get(str(row.get('rankCd', '')), '회원')
        lv = int(row.get('lv') or row.get('level') or row.get('depth') or 0)
        rstLst.append({
            'lv': lv,
            'userId': uid_,
            'userName': str(row.get('userName') or row.get('name') or ''),
            'rankName': rank_name,
            'rankMaxName': str(row.get('rankMaxName') or row.get('rankCertName') or rank_name),
            'regDate': str(row.get('regDate') or ''),
            'status': str(row.get('status') or '1'),
            'abPos': int(row.get('abPos') or row.get('pos') or 0),
            'ppId': str(row.get('ppId') or row.get('parentId') or ''),
            'rrId': str(row.get('rrId') or row.get('rootId') or uid_),
        })
    return rstLst


def _parse_genealogy_from_html(html: str) -> list:
    """계보도 HTML에서 계보 파싱 (폴백)"""
    click_pattern = re.compile(
        r"funcNameClick\('(\d+)','([^']+)','(\d+)','(\d+)','(\d+)','(\d+)'\)"
    )
    detail_pattern = re.compile(r"funcDetailSearch\('(\d+)','([^']+)'\)")

    click_rows = {}
    for m in click_pattern.finditer(html):
        uid_, uname, rcode, ppid, rrid, ssid = m.groups()
        click_rows[uid_] = {
            'userId': uid_, 'userName': uname,
            'rankCode': rcode, 'ppId': ppid, 'rrId': rrid,
        }

    all_detail = {}
    for m in detail_pattern.finditer(html):
        uid_, uname = m.groups()
        all_detail[uid_] = uname

    all_ids = list(all_detail.keys())
    child_ids = set(click_rows.keys())
    root_candidates = [i for i in all_ids if i not in child_ids]
    root_id = root_candidates[0] if root_candidates else (all_ids[0] if all_ids else None)
    if not root_id:
        return []

    parent_child_order: dict[str, list[str]] = {}
    for uid_, row in click_rows.items():
        ppid = row['ppId']
        parent_child_order.setdefault(ppid, []).append(uid_)

    level_map = {root_id: 0}
    queue = [root_id]
    while queue:
        cur = queue.pop(0)
        for child_id in parent_child_order.get(cur, []):
            level_map[child_id] = level_map[cur] + 1
            queue.append(child_id)

    rstLst = [{
        'lv': 0, 'userId': root_id, 'userName': all_detail.get(root_id, ''),
        'rankName': '회원', 'rankMaxName': '회원', 'regDate': '',
        'status': '1', 'abPos': 0, 'ppId': '', 'rrId': root_id,
    }]
    for uid_, row in click_rows.items():
        ppid = row['ppId']
        siblings = parent_child_order.get(ppid, [])
        abpos = siblings.index(uid_) + 1 if uid_ in siblings else 1
        rank_name = RANK_CODE_MAP.get(row['rankCode'], '회원')
        rstLst.append({
            'lv': level_map.get(uid_, 1), 'userId': uid_,
            'userName': row['userName'], 'rankName': rank_name,
            'rankMaxName': rank_name, 'regDate': '',
            'status': '1', 'abPos': abpos,
            'ppId': ppid, 'rrId': row['rrId'],
        })
    return rstLst


def extract_line_metrics(data):
    """NRC 회원 상세 항목을 읽는다. 누락과 실제 0회선을 구분한다."""
    numbers = []

    def walk(value, path=()):
        if isinstance(value, dict):
            for key, child in value.items():
                walk(child, (*path, str(key)))
        elif path and not isinstance(value, bool):
            try:
                text = str(int(value)) if isinstance(value, float) and value.is_integer() else str(value).strip().replace(',', '')
                if re.fullmatch(r'[0-9]+(?:\s*회선)?', text):
                    count = int(re.sub(r'\s*회선$', '', text))
                    key = re.sub(r'[^a-z0-9가-힣]', '', path[-1].lower())
                    numbers.append((path, key, count))
            except (ValueError, TypeError):
                pass

    walk(data)
    # Prefer the selected member's summary, not similarly named values in other response sections.
    aliases = {
        'consumerTotalLines': ['totalLineCnt', 'consumerTotalLineCnt', 'consumerLineCnt', 'custTotalLineCnt', 'custLineCnt', 'cnsmrLineCnt', 'totLineCnt', 'consumerCnt', '소비자총회선'],
        'realLines': ['telCnt', 'realLineCnt', 'actualLineCnt', 'realCnt', '실회선'],
        'ownSalesLines': ['acGrpCnt', 'ownSalesLineCnt', 'ownLineCnt', 'myLineCnt', 'ordLineCnt', '본인매출회선'],
        'regularDeliveryLines': ['autoCnt', 'regularDeliveryLineCnt', 'deliveryLineCnt', 'regularLineCnt', 'autoshipLineCnt', '정기배송회선'],
    }
    values = {}
    for field, names in aliases.items():
        accepted = [re.sub(r'[^a-z0-9가-힣]', '', name.lower()) for name in names]
        candidates = [(0 if 'rstSalesMap' in path[:-1] else 1, accepted.index(key), count)
                      for path, key, count in numbers if key in accepted]
        values[field] = min(candidates, key=lambda match: match[:2])[2] if candidates else None
    return {**values, 'lineMetricsVersion': 2,
            'lineMetricsAvailable': {field: value is not None for field, value in values.items()},
            'lineMetricsFound': any(value is not None for value in values.values())}


def scrape_genealogy(page, depth=10):
    """
    계보도 수집 → rstLst 형식
    JSON API(osRankBoxFamTreeData.json) 우선, 실패시 HTML 파싱 폴백
    """
    print(f"🌳 계보도 수집 중... (표시단계={depth})")
    open_page(page, "/myofficePlus/os/2/member/osRankBoxFamTree")

    # ── JSON API 시도 ──────────────────────────────────────────────────────────
    try:
        pay_date = page.evaluate(
            '() => { var el = document.querySelector("#payDate"); return el ? el.value : ""; }'
        )
        if not pay_date:
            pay_date = datetime.now().strftime("%Y%m%d")

        json_data = _post_json(page, "/myofficePlus/os/member/osRankBoxFamTreeData.json", {
            "searchDepth": str(depth),
            "payDate": pay_date,
            "schGubun": "1",
        })
        rstLst = _parse_genealogy_from_json(json_data)
        if rstLst:
            print(f"  (JSON API) → 총 {len(rstLst)}명 계보 추출")
            return rstLst
        print("  JSON API 응답 비어있음, HTML 파싱으로 전환")
    except Exception as e:
        print(f"  JSON API 실패 ({e}), HTML 파싱으로 전환")

    # ── HTML 파싱 폴백 ─────────────────────────────────────────────────────────
    # schDepth는 readonly라서 JS로 강제 설정 → goSearch() 호출 (AJAX 방식)
    # wait_for_load_state("networkidle")만 사용하면 이미 idle인 페이지에서 즉시
    # 반환해, AJAX 결과가 DOM에 반영되기 전의 기본 5단계 HTML을 읽게 된다.
    before_node_count = page.evaluate("""() =>
        (document.body.innerHTML.match(/funcDetailSearch\\(/g) || []).length
    """)
    try:
        page.evaluate(f"""() => {{
            var el = document.getElementById('schDepth') || document.querySelector('[name="schDepth"]');
            if (el) {{ el.removeAttribute('readonly'); el.value = '{depth}'; }}
            if (typeof goSearch === 'function') goSearch();
        }}""")
        page.wait_for_function(
            """before =>
                (document.body.innerHTML.match(/funcDetailSearch\\(/g) || []).length > before
            """,
            arg=before_node_count,
            timeout=30000,
        )
    except Exception:
        # 실제 조직이 5단계 이하이면 노드 수가 늘지 않을 수 있다. 이 경우에도
        # 현재 DOM을 정상적인 결과로 사용한다.
        pass

    rstLst = _parse_genealogy_from_html(page.content())
    print(f"  (HTML 파싱) → 총 {len(rstLst)}명 계보 추출")
    return rstLst


SEARCH_VIEW_LABELS = {
    '성명': 'userName', '회원번호': 'memberNo',
    '현재직급': 'rankNewName', '인증직급': 'rankMaxName',
    '정산적용NV': 'settleNv', '소실적적용NV': 'minApplyNv',
    '소실적적용NV+소실적(실시간)': 'minApplyRealtimeNv',
    '대실적(실시간)': 'maxPvRealtime', '소실적(실시간)': 'minPvRealtime',
    '대실적': 'maxPv', '소실적': 'minPv',
    '소비자총회선': 'consumerTotalLines', '실회선': 'realLines',
    '본인매출회선': 'ownSalesLines', '정기배송회선': 'regularDeliveryLines',
}
SEARCH_VIEW_TEXT_FIELDS = {'userName', 'memberNo', 'rankNewName', 'rankMaxName'}
SEARCH_VIEW_LINE_FIELDS = ('consumerTotalLines', 'realLines', 'ownSalesLines', 'regularDeliveryLines')


def _search_view_number(text):
    text = re.sub(r'[\s,]', '', str(text or ''))
    return int(text) if re.fullmatch(r'-?\d+', text) else None


def parse_member_search_view(html):
    """'하위마감매출 현황'의 본인 매출 현황 표를 항목 이름 기준으로 읽는다.

    화면에 없는 항목은 None, 화면에 표시된 0은 숫자 0으로 구분한다.
    """
    soup = BeautifulSoup(html, "html.parser")
    found = {}
    for tr in soup.find_all("tr"):
        cells = tr.find_all(["th", "td"], recursive=False)
        for index, cell in enumerate(cells[:-1]):
            label = re.sub(r'\s+', '', cell.get_text())
            value = cells[index + 1].get_text(" ", strip=True)
            if label == '본인매출NV/DT그룹매출NV':
                parts = [_search_view_number(part) for part in value.split('/')]
                if len(parts) == 2:
                    found['ordPv'], found['groupPv'] = parts
                continue
            closing = re.fullmatch(r'(\d+)마감(대실적|소실적)', label)
            if closing:
                found['closingRound'] = int(closing.group(1))
                found['closingMaxPv' if closing.group(2) == '대실적' else 'closingMinPv'] = _search_view_number(value)
                continue
            field = SEARCH_VIEW_LABELS.get(label)
            if field and field not in found:
                found[field] = value if field in SEARCH_VIEW_TEXT_FIELDS else _search_view_number(value)
    if not found.get('memberNo'):
        return None
    available = {field: found.get(field) is not None for field in SEARCH_VIEW_LINE_FIELDS}
    return {
        **{field: None for field in SEARCH_VIEW_LINE_FIELDS},
        **found,
        'lineMetricsVersion': 2,
        'lineMetricsAvailable': available,
        'lineMetricsFound': any(available.values()),
    }


def scrape_member_by_search(page, user_id, user_name="", rank_cd="25", pay_date=None,
                            my_user_id=None, my_rank_cd=None, timeout=20000):
    """osFolderTree 화면의 검색 버튼(goSearch)으로 한 회원을 조회해 표를 읽는다.

    회원 검색 팝업이 채우는 값(schUserId2/schRankCd2/schUserName)을 직접 입력하므로
    동명이인이 있어도 회원번호로 정확히 조회한다. 조회 뒤 화면의 회원번호가 요청한
    회원과 같은지 확인하고, 다르면 None을 돌려준다.
    """
    suffix = re.sub(r'\D', '', str(user_id))
    if not suffix:
        return None
    page.evaluate(
        """({userId, rankCd, name, payDate}) => {
            const set = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
            set('schUserId2', userId); set('schRankCd2', rankCd); set('schUserName', name);
            const select = document.getElementById('selectEndCnt');
            if (select && payDate) select.value = payDate;
        }""",
        {"userId": str(user_id), "rankCd": str(rank_cd), "name": user_name or "", "payDate": pay_date or ""},
    )
    page.evaluate("() => goSearch()")
    try:
        page.wait_for_load_state("domcontentloaded", timeout=timeout)
    except Exception:
        pass
    page.wait_for_function(
        """(suffix) => [...document.querySelectorAll('td, th')].some(
            (el) => el.textContent.replace(/\\s+/g, '') === '회원번호'
                && el.nextElementSibling
                && el.nextElementSibling.textContent.replace(/\\D/g, '').endsWith(suffix))""",
        arg=suffix, timeout=timeout,
    )
    result = parse_member_search_view(page.content())
    if not result or not re.sub(r'\D', '', result.get('memberNo', '')).endswith(suffix):
        return None
    return result


def member_from_search_view(view, row):
    """검색 화면 결과를 scrape_member_nv의 회원 형식으로 바꾼다."""
    rank_name = row.get('rankName', '회원')
    return {
        'userId': row['userId'],
        'ordPv': view.get('ordPv') or 0,
        'maxPv': view.get('maxPv') or 0,
        'minPv': view.get('minPv') or 0,
        'rankNewName': view.get('rankNewName') or rank_name,
        'rankMaxName': view.get('rankMaxName') or row.get('rankMaxName', rank_name),
        'dormant': row.get('status') == '2',
        'status': row.get('status', '1'),
        **{key: view.get(key) for key in SEARCH_VIEW_LINE_FIELDS},
        'lineMetricsVersion': view['lineMetricsVersion'],
        'lineMetricsAvailable': view['lineMetricsAvailable'],
        'lineMetricsFound': view['lineMetricsFound'],
    }


def label_member_roles(members):
    """같은 이름으로 검색된 회원을 본코드·서브1·서브2로 구분한다.

    본코드 번호 N의 N+1, N+2가 같은 검색 결과에 모두 있으면 N은 본, N+1은 서브1, N+2는 서브2다.
    (기록 탭이 쓰는 묶음 규칙과 같다.) 어디에도 속하지 않으면 '단독'.
    반환: {userId: (역할, 묶음 기준 번호)}
    """
    ids = {str(m.get('userId')) for m in members}
    mains = {i for i in ids if i.isdigit() and str(int(i) + 1) in ids and str(int(i) + 2) in ids}
    roles = {}
    for user_id in ids:
        number = int(user_id) if user_id.isdigit() else None
        if user_id in mains:
            roles[user_id] = ('본', user_id)
        elif number is not None and str(number - 1) in mains:
            roles[user_id] = ('서브1', str(number - 1))
        elif number is not None and str(number - 2) in mains:
            roles[user_id] = ('서브2', str(number - 2))
        else:
            roles[user_id] = ('단독', user_id)
    return roles


def search_members_by_name(page, name, pay_date=None, max_rows=20):
    """회원검색 팝업이 쓰는 osPopupMemberList.json으로 내 산하 회원을 이름으로 찾는다.

    10단계 계보에 보이지 않는 깊은 하위 회원도 찾을 수 있다. 내 회원번호·직급코드는
    화면의 숨은 값(schUserId2, schRankCd2)에서 읽는다.
    """
    name = (name or '').strip()
    if not name:
        raise ValueError("검색할 이름을 입력하세요.")
    open_page(page, "/myofficePlus/os/2/member/osFolderTree")
    ctx = page.evaluate(
        """() => {
            const value = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };
            return { myUserId: value('schUserId2'), myRankCd: value('schRankCd2'), payDate: value('payDate') };
        }"""
    )
    if not ctx.get('myUserId'):
        raise RuntimeError("하위마감매출 현황 화면에서 내 회원번호를 읽지 못했습니다.")
    pay_date = pay_date or ctx.get('payDate') or '-'
    data = _post_json(page, "/myofficePlus/os/member/osPopupMemberList.json", {
        "nowPage": "1",
        "parmKind": "schUserId2:userId|schRankCd2:rankCd|schUserName:userName|schFlg:F",
        "schGubun": "", "schFlg": "F",
        "payDate": pay_date,
        "schUserName": name,
        "schUserId": ctx['myUserId'],
        "selectRank": "",
        "maxRow": str(int(max_rows)),
    })
    found = [
        {
            'userId': str(row.get('userId') or ''),
            'userName': row.get('userName') or '',
            'rankCd': str(row.get('rankCd') or ''),
            'rankName': row.get('rankName') or '',
            'sponsorName': row.get('ppName') or '',
            'sponsorId': str(row.get('ppId') or ''),
        }
        for row in (data.get('rstLst') or []) if row.get('userId')
    ]
    return {**ctx, 'payDate': pay_date, 'members': found,
            'total': int((data.get('rstTot') or {}).get('totCnt') or len(found))}


def _to_int(value):
    try:
        return int(str(value).replace(',', '') or '0')
    except (ValueError, TypeError):
        return 0


def fetch_member_sales(page, ctx, user_id, rank_cd, user_name=''):
    """회원번호로 osPersonallySales.json을 불러 대실적·소실적·본인NV·회선 값을 읽는다.

    ctx: {'myUserId','myRankCd','payDate'} (하위마감매출 현황 화면의 숨은 값). 실패하면 예외.
    """
    data = _post_json(page, "/myofficePlus/os/member/osPersonallySales.json", {
        "payDate": ctx['payDate'],
        "schRankCd": str(rank_cd or ''),
        "schUserId": str(user_id),
        "schGubun": "2",
        "schRankCdTmp": "", "schUserIdTmp": "", "schPayDateTmp": "",
        "selectEndCnt": ctx['payDate'],
        "schUserName": user_name or '',
        "schUserId2": ctx['myUserId'],
        "schRankCd2": ctx['myRankCd'],
    })
    sales = data.get('rstSalesMap') or {}
    if not sales:
        raise ValueError("매출 응답이 비어 있습니다.")
    return {
        'memberNo': sales.get('userId') or '',
        'userName': sales.get('userName') or user_name or '',
        'ordPv': _to_int(sales.get('ordPv')),
        'maxPv': _to_int(sales.get('maxPv')),
        'minPv': _to_int(sales.get('minPv')),
        'rankNewName': sales.get('rankNewName') or '',
        'rankMaxName': sales.get('rankMaxName') or '',
        **extract_line_metrics(data),
    }


def read_search_context(page):
    """하위마감매출 현황 화면의 숨은 값(내 회원번호·직급코드·정산기준일)을 읽는다. 화면이 아니면 빈 값."""
    return page.evaluate(
        """() => {
            const value = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };
            return { myUserId: value('schUserId2'), myRankCd: value('schRankCd2'), payDate: value('payDate') };
        }"""
    )


# 수집 작업이 전달하는 '표에 등록한 하위 회원'. 통합 수집이 함께 조회한다(없으면 빈 목록).
TRACKED_MEMBERS = []
# 진행 상황을 서버 작업 메시지로 알리는 함수(문장 하나를 받는다). 없으면 알리지 않는다.
PROGRESS = None


def report_progress(text):
    """진행 상황을 알린다. 알리지 못해도 수집은 계속한다."""
    callback = PROGRESS
    if not callback:
        return
    try:
        callback(text)
    except Exception:
        pass


def scrape_tracked_members(page, tracked, skip_ids=(), limit=150):
    """표에 등록한 10단계 밖 하위 회원을 회원번호로 직접 조회한다.

    한 명이 실패해도 건너뛰고, 어떤 오류도 기존 수집을 막지 않는다. 이미 계보에 있는 번호는 중복 조회하지 않는다.
    반환: 통합 JSON의 trackedMembers 항목 목록(userId·userName·rankName과 값).
    """
    skip = {str(i) for i in skip_ids}
    todo = [t for t in (tracked or []) if str(t.get('userId', '')).isdigit() and str(t.get('userId')) not in skip][:limit]
    if not todo:
        return []
    print(f"🔎 등록한 하위 회원 {len(todo)}개 조회 중...")
    ctx = read_search_context(page)
    if not ctx.get('myUserId'):
        # 앞 단계 뒤에 화면이 바뀌었으면 하위마감매출 현황을 다시 연다.
        open_page(page, "/myofficePlus/os/2/member/osFolderTree")
        ctx = read_search_context(page)
    if not ctx.get('myUserId'):
        print("  ⚠ 하위마감매출 현황에서 내 회원번호를 읽지 못해 등록 회원 조회를 건너뜁니다.")
        return []
    ctx['payDate'] = ctx.get('payDate') or datetime.now().strftime("%Y%m%d")
    results = []
    report_progress(f"등록 회원 매출 읽는 중 (0/{len(todo)}명)")
    for index, item in enumerate(todo, 1):
        user_id = str(item['userId'])
        try:
            sales = fetch_member_sales(page, ctx, user_id, item.get('rankCd'), item.get('userName', ''))
            results.append({
                'userId': user_id,
                'userName': item.get('userName') or sales['userName'],
                'rankName': item.get('rankName') or sales['rankNewName'],
                'dormant': False, 'status': '1',
                **{k: v for k, v in sales.items() if k not in ('userName', 'memberNo')},
            })
        except Exception as exc:
            print(f"    ⚠ 등록 회원 {user_id} 조회 실패: {exc}")
        report_progress(f"등록 회원 매출 읽는 중 ({index}/{len(todo)}명)")
    print(f"  → 등록 회원 {len(results)}/{len(todo)}개 조회 완료")
    return results


def lookup_member_sales(page, name, pay_date=None, max_rows=20):
    """이름으로 찾은 산하 회원들의 매출 데이터(대실적·소실적·본인NV·회선)를 가져온다."""
    found = search_members_by_name(page, name, pay_date, max_rows)
    roles = label_member_roles(found['members'])

    members = []
    for member in found['members']:
        role, group = roles.get(member['userId'], ('단독', member['userId']))
        entry = {**member, 'role': role, 'group': group}
        try:
            sales = fetch_member_sales(page, found, member['userId'], member['rankCd'], member['userName'])
            sales.pop('userName', None)
            sales['rankNewName'] = sales['rankNewName'] or member['rankName']
            entry.update(sales)
        except Exception as exc:  # 한 명이 실패해도 나머지는 보여 준다.
            entry['error'] = str(exc)
        members.append(entry)
    order = {'본': 0, '서브1': 1, '서브2': 2, '단독': 3}
    members.sort(key=lambda item: (item['group'], order.get(item['role'], 3)))
    return {'name': (name or '').strip(), 'payDate': found['payDate'], 'total': found['total'], 'members': members}


def _subtree_root_first(rows, user_id):
    """기준 회원을 맨 앞에 두고, 기준 회원이 응답에 없으면 None(다른 사람 기준으로 응답한 경우)."""
    user_id = str(user_id)
    root = next((row for row in rows if str(row.get('userId')) == user_id), None)
    if not root:
        return None
    return [root] + [row for row in rows if row is not root]


def scrape_subtree(page, user_id, rank_cd, user_name="", depth=10, timeout=30000):
    """계보도 화면에서 다른 회원(내 산하)을 기준으로 depth단계 계보를 가져온다 → rstLst.

    NRC 계보도의 회원검색 팝업은 선택한 회원을 숨은 칸 schUserId/schRankCd/schUserName에 넣고
    goSearch()로 osRankBoxFamTreeData.json을 부른다. 같은 칸을 직접 채우고 goSearch()를 불러
    그 응답을 그대로 읽는다(보내는 값 이름을 추측하지 않는다). 화면 방식이 실패하면 같은 칸 이름으로
    JSON을 직접 부른다. 응답에 기준 회원이 없으면 오류.
    """
    user_id = re.sub(r'\D', '', str(user_id))
    if not user_id:
        raise ValueError("기준 회원번호가 올바르지 않습니다.")
    rank_cd = re.sub(r'\D', '', str(rank_cd or '')) or '25'
    open_page(page, "/myofficePlus/os/2/member/osRankBoxFamTree")
    pay_date = page.evaluate('() => { var el = document.querySelector("#payDate"); return el ? el.value : ""; }') \
        or datetime.now().strftime("%Y%m%d")

    rows = []
    try:
        with page.expect_response(lambda r: 'osRankBoxFamTreeData.json' in r.url, timeout=timeout) as info:
            page.evaluate(
                """({userId, rankCd, name, depth}) => {
                    const set = (id, v) => {
                        const el = document.getElementById(id) || document.querySelector(`[name="${id}"]`);
                        if (el) { el.removeAttribute('readonly'); el.value = v; }
                    };
                    set('schUserId', userId); set('schRankCd', rankCd); set('schUserName', name);
                    set('schFlg', 'F'); set('schDepth', String(depth));
                    goSearch();
                }""",
                {"userId": user_id, "rankCd": rank_cd, "name": user_name or "", "depth": int(depth)},
            )
        rows = _subtree_root_first(_parse_genealogy_from_json(info.value.json()), user_id) or []
    except Exception as exc:
        print(f"  기준 회원 계보(화면 검색) 실패: {exc}")

    if not rows:
        data = _post_json(page, "/myofficePlus/os/member/osRankBoxFamTreeData.json", {
            "searchDepth": str(depth), "payDate": pay_date, "schGubun": "1",
            "schUserId": user_id, "schRankCd": rank_cd, "schUserName": user_name or "", "schFlg": "F",
        })
        rows = _subtree_root_first(_parse_genealogy_from_json(data), user_id) or []
    if not rows:
        raise RuntimeError("NRC 계보도가 이 회원을 기준으로 응답하지 않았습니다.")
    return rows, pay_date


def subtree_member_sales(page, rows, limit=200, budget_seconds=150):
    """기준 계보 회원들의 매출(대·소실적·본인NV·회선)을 위 단계부터 차례로 읽는다.

    시간·인원 한도 안에서만 읽고, 못 읽은 사람은 값 없이 둔다(박스에는 이름만 나온다).
    """
    open_page(page, "/myofficePlus/os/2/member/osFolderTree")
    ctx = read_search_context(page)
    if not ctx.get('myUserId'):
        print("  ⚠ 하위마감매출 현황에서 내 회원번호를 읽지 못해 매출은 건너뜁니다.")
        return []
    ctx['payDate'] = ctx.get('payDate') or datetime.now().strftime("%Y%m%d")
    started = time.time()
    members = []
    for row in sorted(rows, key=lambda r: int(r.get('lv') or 0))[:limit]:
        if time.time() - started > budget_seconds:
            break
        rank_cd = RANK_NAME_TO_CD.get(row.get('rankName') or '회원', '25')
        try:
            sales = fetch_member_sales(page, ctx, row['userId'], rank_cd, row.get('userName', ''))
            sales.pop('userName', None)
            sales.pop('memberNo', None)
            members.append({'userId': row['userId'], 'dormant': False, 'status': '1', **sales})
        except Exception as exc:
            print(f"    ⚠ {row['userId']} 매출 조회 실패: {exc}")
    return members


class NrcSession:
    """찾기·계보 작업이 이어질 때 NRC 로그인을 한 번만 하도록 로그인된 브라우저를 잠시 열어 둔다.

    같은 NRC 계정의 작업이 IDLE_SECONDS 안에 다시 오면 그 페이지를 그대로 쓴다(로그인·브라우저 시작 생략).
    다른 계정이거나 오래 쉬었으면 닫고 새로 연다. 열어 둔 페이지로 실패하면(세션 만료 등) 한 번 새로 로그인해
    다시 시도한다. 입력이 잘못된 경우(ValueError)는 다시 하지 않는다. 한 스레드(수집 대기열)에서만 쓴다.
    """

    IDLE_SECONDS = 120

    def __init__(self, launcher=None, login_fn=None):
        self._launcher = launcher or (lambda: sync_playwright().start())
        self._login = login_fn or login
        self._pw = self._browser = self._page = None
        self.login_id = None
        self.last_used = 0.0
        self.logins = 0

    @property
    def warm(self):
        return self._page is not None and time.time() - self.last_used < self.IDLE_SECONDS

    def close(self):
        for closer in (lambda: self._browser and self._browser.close(), lambda: self._pw and self._pw.stop()):
            try:
                closer()
            except Exception:
                pass
        self._pw = self._browser = self._page = None
        self.login_id = None

    def close_if_idle(self):
        if self._page is not None and not self.warm:
            self.close()

    def _open(self, login_id, password):
        self.close()
        self._pw = self._launcher()
        self._browser = self._pw.chromium.launch(headless=True)
        self._page = self._browser.new_page()
        self._login(self._page, login_id, password)
        self.login_id = login_id
        self.logins += 1

    def run(self, login_id, password, work):
        fresh = False
        if not (self.warm and self.login_id == login_id):
            self._open(login_id, password)
            fresh = True
        else:
            print("♻️ 로그인된 NRC 화면을 이어서 씁니다")
        try:
            result = work(self._page)
        except ValueError:
            self.last_used = time.time()
            raise
        except Exception:
            if fresh:
                self.close()
                raise
            print("↻ 이어 쓰던 NRC 화면에서 실패해 다시 로그인합니다")
            self._open(login_id, password)
            try:
                result = work(self._page)
            except ValueError:
                self.last_used = time.time()
                raise
            except Exception:
                self.close()
                raise
        self.last_used = time.time()
        return result


def _subtree_result(page, user_id, rank_cd, user_name, depth):
    rows, pay_date = scrape_subtree(page, user_id, rank_cd, user_name, depth)
    print(f"🌳 기준 회원 {user_id} 계보 {len(rows)}명")
    members = subtree_member_sales(page, rows)
    return {'kind': 'subtree', 'rootId': str(rows[0]['userId']), 'rootName': rows[0].get('userName', ''),
            'payDate': pay_date, 'depth': int(depth), 'rstLst': rows, 'members': members,
            'salesCount': len(members), 'total': len(rows)}


@collection_activity
def run_subtree_lookup(user_id, rank_cd, user_name, login_id, password, depth=10, session=None):
    """NRC에 로그인해 산하 회원 한 명을 기준으로 계보(10단계)와 매출을 가져온다. 저장·업로드는 하지 않는다.
    session(NrcSession)을 주면 로그인된 화면을 이어 쓴다."""
    if session is not None:
        return session.run(login_id, password, lambda page: _subtree_result(page, user_id, rank_cd, user_name, depth))
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        try:
            login(page, login_id, password)
            return _subtree_result(page, user_id, rank_cd, user_name, depth)
        finally:
            browser.close()


@collection_activity
def run_member_lookup(name, login_id, password, pay_date=None, session=None):
    """NRC에 로그인해 이름으로 산하 회원을 찾고 매출 데이터를 돌려준다. 저장·업로드는 하지 않는다.
    session(NrcSession)을 주면 로그인된 화면을 이어 쓴다."""
    if session is not None:
        return session.run(login_id, password, lambda page: lookup_member_sales(page, name, pay_date))
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        try:
            login(page, login_id, password)
            return lookup_member_sales(page, name, pay_date)
        finally:
            browser.close()


def scrape_member_nv(page, rstLst, pay_date=None):
    """
    각 회원의 osPersonallySales.json 호출 → members NV 데이터 수집
    importCompanySales() 기대 형식:
    {userId, ordPv, maxPv, minPv, rankNewName, rankMaxName, dormant, status}
    schGubun=2: 확장프로그램과 동일한 방식 (하위 회원 조회용)
    """
    print("💹 회원별 NV 데이터 수집 중...")
    open_page(page, "/myofficePlus/os/2/member/osFolderTree")

    # 정산기준일 추출
    pay_date = pay_date or page.evaluate('() => { var el = document.querySelector("#payDate"); return el ? el.value : ""; }')
    if not pay_date:
        pay_date = datetime.now().strftime("%Y%m%d")
    print(f"  정산기준일: {pay_date}")

    root = rstLst[0] if rstLst else {}
    my_user_id = root.get('userId', USER_ID)
    my_rank_cd = RANK_NAME_TO_CD.get(root.get('rankName', '회원'), '25')

    def to_int(v):
        if v is None:
            return 0
        try:
            return int(str(v).replace(',', '') or '0')
        except (ValueError, TypeError):
            return 0

    members = []
    missed = []
    for row in rstLst:
        user_id = row['userId']
        rank_name = row.get('rankName', '회원')
        rank_cd = RANK_NAME_TO_CD.get(rank_name, '25')
        try:
            form = {
                "payDate": pay_date,
                "schRankCd": rank_cd,
                "schUserId": user_id,
                "schGubun": "2",
                "schRankCdTmp": "",
                "schUserIdTmp": "",
                "schPayDateTmp": "",
                "selectEndCnt": pay_date,
                "schUserName": row.get('userName', ''),
                "schUserId2": my_user_id,
                "schRankCd2": my_rank_cd,
            }
            data, sm = {}, {}
            for attempt in range(2):
                data = _post_json(page, "/myofficePlus/os/member/osPersonallySales.json", form)
                sm = data.get('rstSalesMap') if isinstance(data, dict) else None
                if sm:
                    break
                time.sleep(1)
            if not sm:
                # 응답은 왔는데 매출 항목이 비어 있으면 0으로 채우지 않고 검색 방식으로 다시 읽는다.
                raise ValueError("매출 응답이 비어 있습니다")
            line_metrics = extract_line_metrics(data)
            members.append({
                'userId': user_id,
                'ordPv': to_int(sm.get('ordPv')),
                'maxPv': to_int(sm.get('maxPv')),
                'minPv': to_int(sm.get('minPv')),
                'rankNewName': sm.get('rankNewName') or rank_name,
                'rankMaxName': sm.get('rankMaxName') or row.get('rankMaxName', rank_name),
                'dormant': row.get('status') == '2',
                'status': row.get('status', '1'),
                **line_metrics,
            })
        except Exception as e:
            print(f"    ⚠ {user_id} NV 조회 실패: {e} → 검색 버튼 방식으로 재시도")
            try:
                view = scrape_member_by_search(
                    page, user_id, row.get('userName', ''), rank_cd, pay_date, my_user_id, my_rank_cd)
            except Exception as search_error:
                print(f"    ⚠ {user_id} 검색 방식도 실패: {search_error}")
                view = None
            if view:
                members.append(member_from_search_view(view, row))
                continue
            missed.append(user_id)
            members.append({
                'userId': user_id, 'ordPv': 0, 'maxPv': 0, 'minPv': 0,
                'rankNewName': rank_name,
                'rankMaxName': row.get('rankMaxName', rank_name),
                'dormant': False, 'status': row.get('status', '1'),
                **extract_line_metrics({}),
            })

    nv_found = sum(1 for m in members if m['maxPv'] > 0 or m['ordPv'] > 0)
    print(f"  → {len(members)}명 수집 완료 (유효 NV: {nv_found}명)")
    if missed:
        print(f"  ⚠ 매출을 읽지 못해 0으로 둔 회원 {len(missed)}명: {', '.join(missed[:20])}")
    return members


def get_closing_periods(page, year, month, rounds=(1, 2, 3, 4)):
    """NRC 선택 목록에서 해당 연월의 마감차수와 정산기준일을 찾는다."""
    open_page(page, "/myofficePlus/os/2/member/osFolderTree")
    options = page.eval_on_selector_all(
        "#selectEndCnt option",
        "els => els.map(e => ({value: e.value, text: e.textContent.trim()}))",
    )
    wanted = set(int(r) for r in rounds)
    periods = []
    pattern = re.compile(rf"^{int(year)}년0?{int(month)}월([1-4])차$")
    for option in options:
        match = pattern.match(option.get("text", ""))
        if match and int(match.group(1)) in wanted:
            periods.append({"round": int(match.group(1)), "label": option["text"], "payDate": option["value"]})
    periods.sort(key=lambda item: item["round"])
    missing = sorted(wanted - {item["round"] for item in periods})
    if missing:
        raise ValueError(f"{year}년 {month}월 마감차수를 찾지 못했습니다: {missing}")
    return periods


def scrape_monthly_closings(page, year, month, rounds=(1, 2, 3, 4), depth=10):
    """한 달의 차수별 계보 NV를 한 파일로 저장한다."""
    print(f"📅 {year}년 {month}월 차수별 마감 수집 중...")
    rstLst = scrape_genealogy(page, depth=depth)
    if not rstLst:
        raise RuntimeError("계보 데이터가 없습니다.")
    periods = get_closing_periods(page, year, month, rounds)
    closings = []
    for period in periods:
        print(f"\n[{period['label']}] 정산기준일 {period['payDate']}")
        members = scrape_member_nv(page, rstLst, pay_date=period["payDate"])
        closings.append({**period, "members": members})
    result = {
        "createdAt": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "year": int(year), "month": int(month), "depth": int(depth),
        "rstLst": rstLst, "closings": closings,
    }
    filename = f"closings_{int(year):04d}_{int(month):02d}.json"
    save_json(filename, result)
    save_json("closings_latest.json", result)
    print(f"✅ {year}년 {month}월 {len(closings)}개 마감차수 저장 완료")
    return result


@collection_activity
def run_closings(year, month, rounds=(1, 2, 3, 4), depth=10):
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        try:
            login(page)
            return scrape_monthly_closings(page, year, month, rounds, depth)
        except Exception as e:
            print(f"❌ 마감차수 수집 오류: {e}")
            import traceback; traceback.print_exc()
            return None
        finally:
            browser.close()


def scrape_combined_json(page, closing_dates=()):
    """
    계보도 + NV 통합 JSON 생성
    NV 계보도 시뮬레이터의 '계보+NV 통합 JSON' 버튼으로 바로 불러올 수 있는 형식
    """
    print(f"\n{'='*50}")
    print(f"🔗 계보+NV 통합 JSON 생성 시작")
    print(f"{'='*50}")

    report_progress("계보 읽는 중")
    rstLst = scrape_genealogy(page)
    if not rstLst:
        print("❌ 계보 데이터 없음. 중단.")
        return None

    report_progress(f"계보 {len(rstLst)}명 매출 읽는 중")
    members = scrape_member_nv(page, rstLst)

    # 표에 등록한 10단계 밖 하위 회원도 함께 조회한다. 실패해도 기존 수집은 계속한다.
    tracked_members = []
    try:
        tracked_members = scrape_tracked_members(page, TRACKED_MEMBERS, {str(r.get('userId') or '') for r in rstLst})
    except Exception as exc:
        print(f"⚠️ 등록 회원 조회를 건너뜁니다: {exc}")

    report_progress("소비자회선 읽는 중")
    # 같은 로그인 세션에서 메인 소비자회선 총계와 KT/LG 목록도 함께 갱신한다.
    # 상세 회선은 PC에만 저장하고 Supabase 통합 JSON에는 집계값만 넣는다.
    main_stats = {}
    consumer_lines = {"KT망": [], "LG망": []}
    consumer_lines_available = False
    try:
        main_stats = scrape_main_stats(page) or {}
    except Exception as exc:
        print(f"⚠️ 메인 소비자회선 총계 수집 실패: {exc}")
    consumer_lines = scrape_consumer_lines(page)
    consumer_lines_available = True

    consumer_by_member = {}
    genealogy_ids = [str(row.get('userId') or '') for row in rstLst]
    for network_key in ('KT망', 'LG망'):
        for line in consumer_lines.get(network_key, []):
            masked_member_no = str(line.get('회원번호') or '').strip()
            member_suffix = re.sub(r'\D', '', masked_member_no)
            if not member_suffix:
                continue
            matches = [user_id for user_id in genealogy_ids if user_id.endswith(member_suffix)]
            member_no = matches[0] if len(matches) == 1 else masked_member_no
            summary = consumer_by_member.setdefault(member_no, {'총회선': 0, 'KT망': 0, 'LG망': 0})
            summary['총회선'] += 1
            summary[network_key] += 1

    # NV 데이터의 실제 직급으로 rstLst 보정 (funcNameClick에 없는 루트 등)
    member_rank_map = {m['userId']: m for m in members}
    for r in rstLst:
        mv = member_rank_map.get(r['userId'])
        if mv:
            if r['rankName'] == '회원' and mv['rankNewName'] and mv['rankNewName'] != '회원':
                r['rankName'] = mv['rankNewName']
            if r['rankMaxName'] == '회원' and mv['rankMaxName'] and mv['rankMaxName'] != '회원':
                r['rankMaxName'] = mv['rankMaxName']

    combined = {
        'collectorVersion': COLLECTOR_VERSION,
        'createdAt': datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        'sourceAccountId': USER_ID,
        'rstLst': rstLst,
        'members': members,
        # 계보에 없는 등록 회원. 조직도가 쓰는 members/rstLst와 분리해 두고 일일 기록만 읽는다.
        'trackedMembers': tracked_members,
        'mainStats': main_stats,
        'consumerSummary': {
            '총회선': main_stats.get('총회선', len(consumer_lines.get('KT망', [])) + len(consumer_lines.get('LG망', []))),
            '실인증회선': main_stats.get('실인증회선', 0),
            '실회선': main_stats.get('실회선', 0),
            'KT망': len(consumer_lines.get('KT망', [])),
            'LG망': len(consumer_lines.get('LG망', [])),
        },
        'consumerByMember': consumer_by_member,
        'consumerLinesAvailable': consumer_lines_available,
    }

    if closing_dates:
        combined["closingReviews"] = scrape_closing_reviews(page, closing_dates)
        add_closing_sub_ranks(page, combined["closingReviews"], rstLst, TRACKED_MEMBERS)
    save_json("combined_latest.json", combined)
    print(f"\n✅ 통합 JSON 생성 완료")
    print(f"   계보: {len(rstLst)}명 / NV 데이터: {len(members)}명 / 소비자회선: {combined['consumerSummary']['총회선']}개")
    print(f"   → NV 계보도 시뮬레이터에서 '계보+NV 통합 JSON' 버튼으로 불러오세요")
    return combined


@collection_activity
def run_combined(closing_dates=()):
    """계보+NV 통합 JSON 즉시 생성"""
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page()
        try:
            login(page)
            scrape_combined_json(page, closing_dates)
        except Exception as e:
            print(f"❌ 오류: {e}")
            import traceback; traceback.print_exc()
            raise
        finally:
            browser.close()


if __name__ == "__main__":
    import sys
    if len(sys.argv) > 1 and sys.argv[1] == "closings":
        now = datetime.now()
        year = int(sys.argv[2]) if len(sys.argv) > 2 else now.year
        month = int(sys.argv[3]) if len(sys.argv) > 3 else now.month
        rounds = tuple(int(x) for x in sys.argv[4].split(",")) if len(sys.argv) > 4 else (1, 2, 3, 4)
        run_closings(year, month, rounds)
    elif len(sys.argv) > 1 and sys.argv[1] == "sales":
        period = sys.argv[2] if len(sys.argv) > 2 else "당월"
        run_sales_now(period)
    elif len(sys.argv) > 1 and sys.argv[1] == "combined":
        run_combined()
    else:
        run_daily()
