/**
 * 오사카챌린지 · 13주 일별 기록 웹앱 — JSON API 서버 (Google Apps Script)
 * ------------------------------------------------------------------
 * · GitHub Pages(index.html)에서 fetch 로 호출하는 API 전용 코드입니다.
 *   doGet  : 전체 상태 JSON          (ContentService / MimeType.JSON)
 *   doPost : 일별 거리 저장·설정·복원·인원 추가 (JSON 본문, text/plain 응답 → CORS preflight 없음)
 * · 스프레드시트: 바운드 스프레드시트가 있으면 그것을, 없으면 SS_ID 를 사용합니다.
 * · 저장 시트: '웹앱_일별데이터' (13주 × N명 × 7일) — 참가자 목록도 이 시트에서 읽습니다.
 * · 요약 시트: '주간_대시보드'  (B5 목표 km, B6 벌금, B7 전체주차 / 개인 누적 요약 / 주차별 블록)
 * · PIN 시트: '웹앱_PIN' (이름 / PIN_HASH / 설정일시) — 개인별 4자리 PIN 의 SHA-256 해시만 보관합니다.
 *   웹앱은 pinSet(불리언 배열)만 받고, 저장 요청은 그 사람 PIN 해시와 맞을 때만 통과합니다.
 * · 참가자 수는 고정이 아닙니다. addPerson 이 두 시트에 행을 끼워 넣고 수식·서식을 기존 행에 맞춥니다.
 * · 벌금 규칙: 달성(0원) = 주간 25km 이상 AND 오운완 5회 이상.
 *   마감된 주는 둘 중 하나라도 미달이면 $B$6 전액, 진행 중인 주의 예상 벌금은 웹앱이 계산합니다.
 * · 오운완 1회 = 그날 0km 초과 달리기 기록, 또는 기타운동(계단오르기·천국의계단·실내자전거) 30분 이상.
 *   기타운동은 거리 0km(주간 25km 누적에 더하지 않음)로 저장하고 '웹앱_일별데이터' M~S열(오운완 월~일)에 1을 적습니다.
 *   그래서 0km 기록·빈칸(오운완 없음)과 기타운동 30분 이상(0km + 오운완 1회)을 구분할 수 있습니다.
 * · 모든 쓰기는 LockService 로 직렬화하고, 마감(23:59:59 KST) 판정은 서버 시간으로 재검증합니다.
 *
 * · PASS 시트: '웹앱_PASS' (이름/주차/요일/날짜/사용일시) — 주 2회, 당일 11:59:59 KST 마감.
 * · 정정 로그: '웹앱_정정로그' — 마감 후 운영자 정정(correctDay, 관리자 키 필요)의 감사 기록.
 * · 인증 토큰: setPin/verifyPin 성공 시 발급(30일 만료). saveDay/usePass 는 pin 대신 token 도 받는다.
 *   addPerson/saveSettings/syncDash 는 token 또는 (authName+pin) 또는 admin 을 받으며,
 *   자격증명이 왔는데 틀리면 거부한다. 프론트가 토큰을 보내기 시작하면
 *   REQUIRE_AUTH_FOR_ADMIN_ACTIONS 를 true 로 바꿔 미인증 호출까지 거부할 수 있다.
 *
 * · 사진 전용 · 무료 OCR (v5): 참가자가 운동 화면 사진을 올리면 Google Drive 고급 서비스(Drive API)
 *   OCR 로 글자를 읽어 km·분·날짜를 판독한다(비용 0원 · 별도 API 키 없음).
 *   parsePhoto(사진 저장 + OCR + 후보 추출) → confirmPhotoDay(후보 확정 저장) 또는
 *   flagPhotoReview(오인식 · 관리자 확인 요청). 사진 원본은 Drive 폴더 '오사카챌린지_인증사진' 에
 *   비공개로 보관하고, 모든 판독·저장 이력은 '웹앱_사진인증로그' 시트에 남긴다.
 *   PHOTO_ONLY_MODE = true 이면 직접 수동 저장(saveDay)을 거부한다(관리자 키 또는 photoId 예외).
 *
 * · 사진 3요소 필수(v5.1): 달리기 = 날짜(선택한 날짜와 일치) + 거리(km) + 시간 모두 필수,
 *   기타운동(계단오르기·천국의계단·실내자전거) = 날짜(일치) + 시간(30분 이상) 필수(거리는 있으면 표시·선택).
 *   parseRunningText_ 가 hasDate·hasDistance·hasTime·missingFields·validationOk 를 계산하고,
 *   confirmPhotoDay 가 같은 규칙을 서버에서 강제한다(클라이언트 비활성화를 우회해도 거부).
 *   '30 m'(고도·미터) · 오전/오후 시계 시각 · 'MM:SS /km' 페이스는 운동 시간으로 보지 않는다.
 *
 * · v5.2: Drive API v2 OCR 수정 — Drive.Files.insert(v2) 의 resource.mimeType 은 '입력 파일'의 실제
 *   이미지 MIME(blob.getContentType())을 넘기고, { ocr:true, ocrLanguage:'ko' } 로 문서 변환+OCR 을 맡긴다.
 *   (v2 에 application/vnd.google-apps.document 를 넘기면 'OCR is not supported' 로 거절됨)
 *   v3(Drive.Files.create) 는 기존대로 출력 MIME application/vnd.google-apps.document 를 쓴다.
 *
 * · v5.3: 사진 필수 + 숫자 직접 입력 병행(임시 우회) — MANUAL_ENTRY_WITH_PHOTO = true.
 *   PHOTO_ONLY_MODE = true 유지(사진 없이 숫자만 저장하는 요청은 여전히 차단).
 *   사진은 그대로 Drive 에 저장하고(photoId 필수) Drive OCR 을 시도하되, OCR 이 실패
 *   ('User rate limit exceeded for OCR' 등)하거나 일부 항목이 미감지여도 parsePhoto 는 ok:true ·
 *   photoId · photoUrl · manualEntryAllowed:true 를 돌려준다. 사용자는 판독 카드에서 사진을 첨부한 채
 *   숫자(달리기 km · 기타운동 분)를 직접 입력해 confirmPhotoDay 로 저장한다.
 *   confirmPhotoDay 는 photoId 필수 · (w,p,d) 일치 · PIN/토큰 · 값 범위(달리기 0 < km <= 200,
 *   기타운동 30 <= 분 <= 1440)를 그대로 엄격히 검증하고, MANUAL_ENTRY_WITH_PHOTO === true 일 때만
 *   photoRequirementGate_ 의 OCR 3요소/날짜 불일치 차단을 우회한다.
 *   '웹앱_사진인증로그' 상태: OCR 3요소 검증·후보 일치 건 = '확인완료', OCR 실패·미감지·수동 입력 건 =
 *   '확인완료(수동입력)'. MANUAL_ENTRY_WITH_PHOTO = false 로 되돌리면 v5.1 3요소 필수 강제가 그대로 복구된다.
 *
 * ES5 문법만 사용합니다(Apps Script V8 / 구형 런타임 모두 호환).
 */

/* ═══════════════════════ 상수 ═══════════════════════ */

var SS_ID = '1Y1tPNEDYO7aP5Jici9zq3XyWLbC-mlJOKXzN_-meUq8';

/* API 키(선택). 값을 넣으면 요청 본문의 key 가 같아야 쓰기가 허용된다.
   비워 두면 누구나 호출할 수 있다(공개 페이지에서 쓰는 구성). */
var API_KEY = '';

/* 관리자 키(선택). 'import'·'reset' 처럼 전체 기록을 덮어쓰는 동작은 웹앱에서 쓰지 않는다.
   비워 두면 두 동작은 잠기고, 스프레드시트 메뉴(오사카챌린지)에서만 실행된다.
   굳이 API 로 실행하려면 여기에 값을 넣고 요청 본문에 admin 값을 함께 보낸다. */
var ADMIN_KEY = '';

var SHEET_DAILY = '웹앱_일별데이터';
var SHEET_DASH = '주간_대시보드';
var SHEET_PIN = '웹앱_PIN';
var SHEET_PASS = '웹앱_PASS';
var SHEET_LOG = '웹앱_정정로그';

/* 프론트가 addPerson 등에 토큰을 보내기 전에는 false 여야 기존 화면이 깨지지 않는다.
   true 로 바꾸면 토큰/(authName+pin)/admin 없는 addPerson·saveSettings·syncDash 를 거부한다. */
var REQUIRE_AUTH_FOR_ADMIN_ACTIONS = false;
var TOKEN_TTL_MS = 30 * 86400000;   /* 인증 토큰 유효 기간 30일 */
var TOKEN_KEY_PREFIX = 'osaka-token-v1:';

/* 시트를 처음 만들 때만 쓰는 기본 참가자. 이후 기준은 '웹앱_일별데이터' 시트의 이름 열이다. */
var DEFAULT_PEOPLE = ['김연아', '박금숙', '안주형', '임나은', '한승철'];
var SEED_WEEK1 = [2.22, 8.64, 5.11, 8.43, 5.1];   /* 2026-11-30(월) 시드값 */

var WEEK_COUNT = 13;
var DAYS = 7;
var MAX_PEOPLE = 20;      /* 안전 상한 — 시트가 무한정 길어지지 않게 */
var MAX_NAME_LEN = 20;

var START_YEAR = 2026;
var START_MONTH = 11;   /* 1~12 */
var START_DAY = 30;

var DEFAULT_TARGET = 25;      /* 주간 목표 km */
var DEFAULT_FINE = 10000;     /* 주간 미달 벌금 원 */

var TZ = 'Asia/Seoul';
var DAY_MS = 86400000;
var KST_OFFSET_MS = 9 * 3600000;   /* 한국 표준시는 서머타임 없음 */

var DASH_GOAL_CELL = 'B5';
var DASH_FINE_CELL = 'B6';
var DASH_WEEKS_CELL = 'B7';
var DASH_FIRST_ROW = 22;      /* 폴백: 1주차 1번째 사람 */
var DASH_ROW_STEP = 9;        /* 폴백: 주차 간격 */
var DASH_COL = 2;             /* B열 — 주차별 거리/합계 */

var LOCK_WAIT_MS = 10000;

/* PIN 시트 열: 1 이름 / 2 PIN_HASH(SHA-256 hex) / 3 설정일시(KST) */
var PIN_HEADER = ['이름', 'PIN_HASH', '설정일시(KST)'];
var PIN_FIRST_ROW = 2;
var PIN_KEY_PREFIX = 'osaka-pin-v1:';
var PIN_RE = /^\d{4}$/;

/* 일별 시트 열: 1 주차 / 2 기간 / 3 이름 / 4~10 월~일 / 11 주합계 / 12 최종수정 / 13~19 오운완 월~일 */
var COL_WEEK = 1;
var COL_PERIOD = 2;
var COL_NAME = 3;
var DAY_COL_START = 4;
var COL_WEEK_SUM = 11;
var COL_UPDATED = 12;
/* 오운완 표시 열(M~S) — 기타운동 30분 이상 = 거리 0km + 이 열에 1.
   달리기 0km 초과 기록은 이 열 없이도 오운완으로 센다(이 열이 생기기 전 기록 호환). */
var COL_OW_START = 13;
var OW_DAYS = 7;
var OW_MARK = 1;
var OW_HEADER = ['오운완(월)', '오운완(화)', '오운완(수)', '오운완(목)', '오운완(금)', '오운완(토)', '오운완(일)'];
var DAILY_COLS = 19;
var DAILY_HEADER_ROW = 1;
var DAILY_FIRST_ROW = 2;

/* 대시보드 열 */
var D_COL_NAME = 1;
var D_COL_KM = 2;
var D_COL_RATE = 3;
var D_COL_FINE = 4;
var D_COL_STATE = 5;
var D_COL_HITS = 5;
var D_COL_MISS = 6;
var D_COL_WAIT = 7;

var DOW = ['월', '화', '수', '목', '금', '토', '일'];

var MAX_KM = 200;   /* 하루 입력 상한 km — 초과는 자르지 않고 거부한다 */
var PASS_WEEK_LIMIT = 2;
var PASS_RULE_START = { y: 2026, m: 12, d: 18 };   /* 도입일 — 이전 날짜 소급 없음 */
var PASS_HEADER = ['이름', '주차', '요일', '날짜', '사용일시(KST)'];
var LOG_HEADER = ['일시(KST)', '이름', '주차', '날짜', '기존값(km)', '기존오운완', '정정값(km)', '정정오운완', '사유'];

/* ── 사진 전용 · 무료 OCR (v5) ── */
var PHOTO_ONLY_MODE = true;            /* true = 사진 인증만 허용(직접 km/분 입력 차단) */
/* v5.3: 사진 첨부 필수 + 숫자 직접 입력 병행(임시 우회).
   true = 사진이 있으면 OCR 이 실패·미감지여도 사용자가 직접 입력한 숫자로 저장 허용(confirmPhotoDay 의 OCR 3요소 게이트 우회).
   false = v5.1 그대로 — OCR 로 날짜·거리·시간 3요소가 확인된 사진만 저장된다. */
var MANUAL_ENTRY_WITH_PHOTO = true;
var SHEET_PHOTO_LOG = '웹앱_사진인증로그';
var PHOTO_FOLDER_NAME = '오사카챌린지_인증사진';
var PHOTO_MAX_BYTES = 1800000;         /* base64 문자열 길이 안전 상한 (~1.8MB) */
var PHOTO_MIN_MINUTES = 30;            /* 기타운동 인정 최소 시간(분) */
var PHOTO_MAX_MINUTES = 1440;          /* 기타운동 하루 최대(분) */
var PHOTO_PENDING_PREFIX = 'osaka-photo-v1:';
var PHOTO_PENDING_TTL_MS = 2 * 3600000;   /* 판독 결과 대기 유효 시간 2시간 */
var PHOTO_LOG_HEADER = ['일시(KST)', '이름', '주차', '요일', '날짜', '운동종류', '저장값', 'photoId', '사진링크', '상태', 'OCR원문요약', '메모'];
var PHOTO_MIME_ALLOWED = ['image/jpeg', 'image/png', 'image/webp'];
var SPORT_NAMES_KO = { run: '달리기', stairs: '계단오르기', heaven: '천국의계단', bike: '실내자전거' };
var SPORT_CROSS_KEYS = { stairs: true, heaven: true, bike: true };

/* 이름 비교용 구분자 — 주차·이름 색인 키에 쓴다 */
var KEY_SEP = '\u0000';

/* ═══════════════════════ 웹앱 서빙 ═══════════════════════ */

/**
 * GET — 전체 상태 JSON. GitHub Pages(웹앱)가 fetch 로 읽는다.
 *   https://script.google.com/macros/s/…/exec
 *   https://script.google.com/macros/s/…/exec?action=get
 * 응답: {ok, version, target, penalty, people[], daily[13][N][7], serverTime, serverTimeText}
 */
function doGet(e) {
  var payload;
  try {
    payload = getData();
  } catch (err) {
    payload = { ok: false, error: describe_(err), serverTime: new Date().getTime() };
  }
  return jsonOut_(payload, false);
}

/**
 * POST — 쓰기 API. 본문은 text/plain 으로 온 JSON 문자열.
 *   {action:'saveDay', weekIdx, personIdx, dayIdx, value, pin}
 *   {action:'saveSettings', target, penalty}
 *   {action:'setPin', name|p, pin}
 *   {action:'verifyPin', name|p, pin}
 *   {action:'syncDash'}
 *   {action:'addPerson', name, token?|authName+pin?|admin?}
 *   {action:'usePass', weekIdx, personIdx, dayIdx, pin|token}
 *   {action:'resetPin', name|p, admin}            ← 관리자 키 필요
 *   {action:'correctDay', weekIdx, personIdx|name, dayIdx, value, owunwan, reason, admin}
 *   {action:'import', daily}  · {action:'reset'}   ← 관리자 키 또는 시트 메뉴에서만
 * 처리 결과와 최신 상태(state)를 함께 돌려준다.
 * 응답을 text/plain 으로 보내야 브라우저 CORS preflight(OPTIONS) 없이 동작한다.
 */
function doPost(e) {
  var payload;
  try {
    var req = parseRequest_(e);
    if (API_KEY && String(req.key === undefined ? '' : req.key) !== String(API_KEY)) {
      payload = { ok: false, error: 'API 키가 맞지 않습니다.', serverTime: new Date().getTime() };
    } else {
      payload = mergeResult_(handleAction_(req));
    }
  } catch (err) {
    payload = { ok: false, error: describe_(err), serverTime: new Date().getTime() };
  }
  return jsonOut_(payload, true);
}

/** action 이름 → 실제 서버 함수 실행 */
function handleAction_(req) {
  var action = String(req.action === undefined ? '' : req.action).replace(/\s/g, '');
  if (action === 'get') {
    return { action: 'get', result: getData() };
  }
  if (action === 'saveDay' || action === 'saveDayDistance' || action === 'save') {
    var v = (typeof req.value === 'undefined') ? null : req.value;
    if (PHOTO_ONLY_MODE && !adminAllowed_(req)) {
      var photoGate = photoPendingForSave_(req);
      if (!photoGate.ok) { return { action: 'saveDay', result: photoGate }; }
      var photoSave = saveDayDistance(req.weekIdx, req.personIdx, req.dayIdx, v, req.pin, req.owunwan, req.token);
      if (photoSave && photoSave.ok) { consumePhotoPending_(photoGate.photoId); }
      return { action: 'saveDay', result: photoSave };
    }
    return { action: 'saveDay', result: saveDayDistance(req.weekIdx, req.personIdx, req.dayIdx, v, req.pin, req.owunwan, req.token) };
  }
  if (action === 'parsePhoto') {
    return { action: action, result: parsePhoto(req) };
  }
  if (action === 'confirmPhotoDay') {
    return { action: action, result: confirmPhotoDay(req) };
  }
  if (action === 'flagPhotoReview') {
    return { action: action, result: flagPhotoReview(req) };
  }
  if (action === 'setPin') {
    return { action: 'setPin', result: setPinFor_(req.name, req.p, req.pin) };
  }
  if (action === 'verifyPin') {
    return { action: 'verifyPin', result: verifyPinFor_(req.name, req.p, req.pin) };
  }
  if (action === 'usePass') {
    return { action: action, result: usePass(req.weekIdx, req.personIdx, req.dayIdx, req.pin, req.token) };
  }
  if (action === 'resetPin') {
    if (!adminAllowed_(req)) { return { action: action, result: adminOnly_() }; }
    return { action: action, result: resetPinFor_(req.name, req.p) };
  }
  if (action === 'correctDay') {
    if (!adminAllowed_(req)) { return { action: action, result: adminOnly_() }; }
    return { action: action, result: correctDay(req) };
  }
  if (action === 'saveSettings') {
    var authS = checkAdminActionAuth_(req);
    if (!authS.ok) { return { action: action, result: authS }; }
    return { action: action, result: saveSettings(req.target, req.penalty) };
  }
  if (action === 'import') {
    if (!adminAllowed_(req)) { return { action: action, result: adminOnly_() }; }
    return { action: action, result: importDaily(req.daily, req.ow) };
  }
  if (action === 'reset') {
    if (!adminAllowed_(req)) { return { action: action, result: adminOnly_() }; }
    return { action: action, result: resetAll() };
  }
  if (action === 'syncDash') {
    var authD = checkAdminActionAuth_(req);
    if (!authD.ok) { return { action: action, result: authD }; }
    return { action: action, result: syncDashboardAll() };
  }
  if (action === 'addPerson') {
    var authA = checkAdminActionAuth_(req);
    if (!authA.ok) { return { action: action, result: authA }; }
    return { action: action, result: addPerson(req.name) };
  }
  return { action: action, result: { ok: false, error: '알 수 없는 action 입니다: ' + action } };
}

/** 처리 결과 + 최신 상태(다른 사람 값 포함)를 한 객체로 합친다 */
function mergeResult_(handled) {
  var out = {};
  var res = (handled && handled.result) ? handled.result : {};
  var k;
  for (k in res) {
    if (res.hasOwnProperty(k)) { out[k] = res[k]; }
  }
  out.action = handled ? handled.action : '';
  if (typeof out.ok === 'undefined') { out.ok = false; }
  var st;
  try {
    st = getData();
  } catch (eState) {
    st = { ok: false, error: describe_(eState) };
  }
  if (st && st.ok) {
    out.target = st.target;
    out.penalty = st.penalty;
    out.serverTime = st.serverTime;
    out.serverTimeText = st.serverTimeText;
    out.people = st.people;
    out.pinSet = st.pinSet;
    out.pass = st.pass;
    out.passSupported = st.passSupported;
    out.ocrSupported = st.ocrSupported;
    out.photoOnlyMode = st.photoOnlyMode;
    out.driveServiceEnabled = st.driveServiceEnabled;
    out.state = {
      target: st.target,
      penalty: st.penalty,
      people: st.people,
      daily: st.daily,
      ow: st.ow,
      owSupported: st.owSupported,
      pass: st.pass,
      passSupported: st.passSupported,
      pinSet: st.pinSet,
      ocrSupported: st.ocrSupported,
      photoOnlyMode: st.photoOnlyMode,
      driveServiceEnabled: st.driveServiceEnabled,
      serverTime: st.serverTime,
      serverTimeText: st.serverTimeText
    };
  }
  return out;
}

/** POST 본문 → 객체. JSON 이 아니면 폼 인코딩으로 한 번 더 시도한다. */
function parseRequest_(e) {
  var raw = '';
  if (e && e.postData && typeof e.postData.contents === 'string') { raw = e.postData.contents; }
  raw = String(raw === null || raw === undefined ? '' : raw).replace(/^\uFEFF/, '').trim();
  if (!raw && e && e.parameter && e.parameter.payload) {
    raw = String(e.parameter.payload).trim();
  }
  if (!raw) { return {}; }
  if (raw.charAt(0) !== '{') {
    var q = {};
    var parts = raw.split('&');
    var i, kv;
    for (i = 0; i < parts.length; i++) {
      kv = parts[i].split('=');
      if (!kv[0]) { continue; }
      q[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] === undefined ? '' : kv[1]);
    }
    return q;
  }
  var obj = JSON.parse(raw);
  if (!obj || typeof obj !== 'object') { throw new Error('요청 본문이 JSON 객체가 아닙니다.'); }
  return obj;
}

/** ContentService 응답 — plainText=true 면 text/plain (CORS preflight 없음) */
function jsonOut_(obj, plainText) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(plainText ? ContentService.MimeType.TEXT : ContentService.MimeType.JSON);
}

/* 스프레드시트 메뉴 — 손으로 대시보드를 고칠 때 쓰는 복구 도구 */
function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('오사카챌린지')
      .addItem('주간 대시보드 전체 동기화', 'menuSyncDashboard')
      .addItem('웹앱 주소 확인', 'menuShowWebAppUrl')
      .addItem('PIN 초기화 (참가자 이름 입력)', 'menuResetPin')
      .addItem('기록 초기화 (시드 복원)', 'menuResetAll')
      .addToUi();
  } catch (e) {
    /* 웹앱에서 실행되거나 UI 가 없는 컨텍스트면 조용히 넘어간다 */
  }
}

function menuSyncDashboard() {
  var res = syncDashboardAll();
  var msg = res && res.ok
    ? '주간_대시보드 ' + res.cells + '칸을 일별 데이터로 다시 계산했습니다.'
    : '동기화 실패: ' + (res && res.error ? res.error : '알 수 없는 오류');
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) {}
  return res;
}

function menuShowWebAppUrl() {
  var url = '';
  try { url = ScriptApp.getService().getUrl(); } catch (e) { url = ''; }
  try { SpreadsheetApp.getUi().alert(url ? '웹앱 주소\n' + url : '아직 배포되지 않았습니다.'); } catch (e2) {}
  return url;
}

/**
 * 기록 초기화 — 웹앱 화면에서는 뺐다(참가자가 누르면 모두의 기록이 지워지므로).
 * 시트 메뉴에서 직접 확인을 거친 뒤에만 실행된다. 참가자 목록과 PIN 은 유지된다.
 */
function menuResetAll() {
  var go = true;
  try {
    var ui = SpreadsheetApp.getUi();
    var answer = ui.alert('기록 초기화',
      '참가자 목록은 그대로 두고 모든 기록을 지운 뒤 11/30 시드값만 남깁니다. 되돌릴 수 없습니다.',
      ui.ButtonSet.OK_CANCEL);
    go = (answer === ui.Button.OK);
  } catch (e) {
    go = true;   /* UI 가 없는 컨텍스트(트리거 등)에서는 그대로 진행 */
  }
  if (!go) { return { ok: false, error: '취소했습니다.' }; }
  var res = resetAll();
  try {
    SpreadsheetApp.getUi().alert(res && res.ok ? '기록을 초기화했습니다.' : '초기화 실패: ' + (res && res.error ? res.error : '알 수 없는 오류'));
  } catch (e2) {}
  return res;
}

/**
 * 운영자 PIN 초기화 — 시트 메뉴에서 이름 입력 후 그 사람 PIN_HASH 를 비운다.
 * 이후 본인이 웹앱에서 새 PIN 을 다시 설정할 수 있다.
 */
function menuResetPin() {
  var ui = SpreadsheetApp.getUi();
  var resp = ui.prompt('PIN 초기화', 'PIN을 초기화할 참가자 이름을 입력하세요.', ui.ButtonSet.OK_CANCEL);
  if (resp.getSelectedButton() !== ui.Button.OK) { return { ok: false, error: '취소했습니다.' }; }
  var res = resetPinFor_(resp.getResponseText(), null);
  ui.alert(res && res.ok ? res.name + ' 님 PIN을 초기화했습니다. 본인이 새 PIN을 설정할 수 있습니다.'
    : '초기화 실패: ' + (res && res.error ? res.error : '알 수 없는 오류'));
  return res;
}

/* ═══════════════════════ 읽기 ═══════════════════════ */

/**
 * 클라이언트 최초 동기화 / 새로고침용 전체 데이터.
 * 참가자 목록은 '웹앱_일별데이터' 시트의 이름 열에서 읽는다(동적 인원).
 * @return {{ok:boolean, target:number, penalty:number, people:Array, daily:Array, serverTime:number}}
 */
function getData() {
  var lock = LockService.getScriptLock();
  var locked = false;
  try {
    lock.waitLock(5000);
    locked = true;
  } catch (eLock) {
    locked = false;   /* 잠금을 못 잡아도 읽기는 진행한다 */
  }
  try {
    var ctx = loadContext_();
    var now = new Date();
    return {
      ok: true,
      version: 5,
      target: readTarget_(ctx.dash),
      penalty: readFine_(ctx.dash),
      people: ctx.people,
      daily: dailyFromTable_(ctx.dtable),
      /* 오운완 표시(13×N×7) — 기타운동 30분 이상(0km) 인증을 빈칸·0km 와 구분해 내보낸다 */
      ow: owFromTable_(ctx.dtable),
      owSupported: true,
      /* PASS 표시(13×N×7) — 일일 벌금 판정의 진실 소스 */
      pass: passFromTable_(ctx),
      passSupported: true,
      /* PIN 잠금 상태만 내보낸다 — 해시도 평문 PIN 도 응답에 담지 않는다 */
      pinSet: pinSetArray_(ctx.people, ctx.pins),
      /* 사진 전용 · 무료 OCR(v5) — 프론트는 ocrSupported && photoOnlyMode 일 때 사진 전용 UI 를 켠다 */
      ocrSupported: true,
      photoOnlyMode: PHOTO_ONLY_MODE,
      driveServiceEnabled: driveServiceEnabled_(),
      /* v5.1: 사진 3요소(날짜·거리·시간) 필수 — 달리기=셋 다, 기타운동=날짜+시간(30분 이상) */
      requireDateDistTime: true,
      /* v5.3: 사진 필수 + 숫자 직접 입력 병행(임시 우회) — OCR 실패·미감지 시 직접 입력으로 저장 허용 */
      manualEntryWithPhoto: !!MANUAL_ENTRY_WITH_PHOTO,
      serverTime: now.getTime(),
      serverTimeText: Utilities.formatDate(now, TZ, 'yyyy-MM-dd HH:mm:ss')
    };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    if (locked) { try { lock.releaseLock(); } catch (e2) {} }
  }
}

/**
 * 이번 요청에서 쓸 시트·참가자·행 색인을 한 번에 읽어 온다.
 * @return {{ss:Object, daily:Object, dash:Object, dtable:Object, people:Array, dashtable:Object}}
 */
function loadContext_() {
  var ss = getSS_();
  var dailySheet = ensureDailySheet_(ss);
  var dash = ensureDashSheet_(ss);
  var dtable = readDailyTable_(dailySheet);
  var people = dtable.people;
  var pinSheet = ensurePinSheet_(ss);
  var passSheet = ensurePassSheet_(ss);
  return {
    ss: ss,
    daily: dailySheet,
    dash: dash,
    pinSheet: pinSheet,
    passSheet: passSheet,
    passTable: readPassTable_(passSheet),
    pins: readPinTable_(pinSheet),
    dtable: dtable,
    people: people,
    dashtable: readDashTable_(dash, people)
  };
}

/* ═══════════════════════ 쓰기 ═══════════════════════ */

/**
 * 하루치 거리 저장. 여러 명이 동시에 눌러도 덮어쓰지 않도록 스크립트 잠금 안에서 처리한다.
 * 그 사람의 PIN_HASH 가 설정되어 있으면 요청의 pin 이 해시와 맞을 때만 저장한다.
 * 기타운동 30분 이상은 value 0 + owunwan true 로 들어온다 — 거리는 0km 로 남기고
 * '오운완' 표시 열(COL_OW_START)에 1을 적어 빈칸·0km 달리기와 구분한다.
 * 달리기는 value(km) 로만 판정한다 — 0km 초과 기록이면 오운완 1회이고 표시 열은 쓰지 않는다.
 * @param {number} weekIdx 0~WEEK_COUNT-1
 * @param {number} personIdx 0~N-1 (시트 이름 열 순서)
 * @param {number} dayIdx 0~6
 * @param {number|null} value km (null/'' 면 칸을 비운다)
 * @param {string=} pin 그 사람의 4자리 PIN
 * @param {boolean=} owunwan 오운완 1회로 인정(기타운동 30분 이상)
 * @return {{ok:boolean, error:string=, code:string=, sum:number=, ow:number=, serverTime:number=}}
 */
function saveDayDistance(weekIdx, personIdx, dayIdx, value, pin, owunwan, token) {
  var w = toInt_(weekIdx);
  var p = toInt_(personIdx);
  var d = toInt_(dayIdx);
  if (!inRange_(w, WEEK_COUNT) || !inRange_(d, DAYS)) {
    return { ok: false, error: '잘못된 위치입니다.' };
  }
  var ow = parseFlag_(owunwan);
  var v = parseKm_(value);
  if (v === undefined) {
    return { ok: false, code: 'VALUE_INVALID', error: '0 이상 ' + MAX_KM + ' 이하의 숫자만 입력할 수 있습니다.' };
  }
  /* 기타운동 인정은 거리 0km 기록으로 남긴다 */
  if (ow && v === null) { v = 0; }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (eLock) {
    return { ok: false, error: '저장이 몰렸습니다. 잠시 후 다시 시도하세요.' };
  }
  try {
    /* 서버 시간(Asia/Seoul) 기준 마감 재검증 — 브라우저 조작으로도 과거 날짜는 못 쓴다 */
    if (isDeadlinePassed_(w, d)) {
      return { ok: false, code: 'DEADLINE_PASSED', error: '마감된 날짜입니다.' };
    }
    /* 미래 날짜 저장 거부 — 오늘(KST) 이후 날짜는 쓸 수 없다 */
    if (isFutureDate_(w, d)) {
      return { ok: false, code: 'FUTURE_DATE', error: '미래 날짜에는 입력할 수 없습니다.' };
    }

    var ctx = loadContext_();
    if (!inRange_(p, ctx.people.length)) {
      return { ok: false, error: '잘못된 위치입니다.' };
    }
    /* 본인 확인 — PIN 이 설정된 사람은 해시가 맞아야만 쓸 수 있다 */
    var pinCheck = checkPinOrToken_(ctx, ctx.people[p], pin, token);
    if (!pinCheck.ok) { return pinCheck; }
    var row = dailyRowOf_(ctx.dtable, w, ctx.people[p]);
    if (!row) {
      return { ok: false, error: '시트에서 해당 참가자 행을 찾지 못했습니다.' };
    }

    /* 일별 셀·오운완 표시·최종수정·주간 대시보드 동기화 (confirmPhotoDay 와 공용) */
    var week = writeDayRecord_(ctx, row, w, p, d, v, ow);

    return {
      ok: true,
      weekIdx: w,
      personIdx: p,
      dayIdx: d,
      value: v,
      owunwan: ow,
      sum: week.sum,
      ow: week.ow,
      entered: week.count,
      target: readTarget_(ctx.dash),
      penalty: readFine_(ctx.dash),
      serverTime: new Date().getTime()
    };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/**
 * 하루 기록을 실제로 시트·대시보드에 쓴다 (saveDayDistance · confirmPhotoDay 공용 · 호출자가 잠금 보유).
 *  v = null 이면 칸을 비운다. ow = true 이면 오운완 표시 열(기타운동 30분 이상)에 1을 적는다.
 * @return {{sum:number, count:number, ow:number, any:boolean}}
 */
function writeDayRecord_(ctx, row, w, p, d, v, ow) {
  var cell = ctx.daily.getRange(row, DAY_COL_START + d);
  if (v === null) {
    cell.clearContent();
  } else {
    cell.setValue(v);
  }
  /* 오운완 표시 — 기타운동 30분 이상만 1, 그 밖의 기록은 지운다(달리기는 0km 초과로 센다) */
  var owCell = ctx.daily.getRange(row, COL_OW_START + d);
  if (ow) {
    owCell.setValue(OW_MARK);
  } else {
    owCell.clearContent();
  }
  ctx.daily.getRange(row, COL_UPDATED).setValue(Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss'));

  /* 주간 대시보드 실시간 동기화 */
  var week = readWeekRow_(ctx.daily, row);
  ctx.daily.getRange(row, COL_WEEK_SUM).setValue(week.any ? week.sum : '');
  writeDashCell_(ctx, w, p, week);
  return week;
}

/**
 * 주간 목표 / 벌금 저장 (주간_대시보드 B5, B6).
 * @param {number} goal 주간 목표 km
 * @param {number} fine 주간 미달 벌금 원
 */
function saveSettings(goal, fine) {
  var g = parseNumber_(goal);
  var f = parseNumber_(fine);
  if (g === null || !(g > 0) || g > 1000) {
    return { ok: false, error: '주당 목표는 0보다 크고 1000 이하로 입력하세요.' };
  }
  if (f === null || f < 0 || f > 10000000) {
    return { ok: false, error: '벌금은 0 이상 10,000,000 이하로 입력하세요.' };
  }
  g = round2_(g);
  f = Math.round(f);

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (eLock) {
    return { ok: false, error: '저장이 몰렸습니다. 잠시 후 다시 시도하세요.' };
  }
  try {
    var dash = ensureDashSheet_(getSS_());
    dash.getRange(DASH_GOAL_CELL).setValue(g);
    dash.getRange(DASH_FINE_CELL).setValue(f);
    return { ok: true, target: g, penalty: f, serverTime: new Date().getTime() };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/**
 * JSON 백업 복원. 마감된 날짜는 서버 규칙대로 건너뛴다.
 * @param {Array} daily 13 × N × 7 중첩 배열 (인원 순서는 getData 의 people 순서)
 * @param {Array=} owArr 13 × N × 7 오운완 표시(기타운동 30분 이상) — 없으면 모두 지운다
 */
function importDaily(daily, owArr) {
  if (!daily || !daily.length) {
    return { ok: false, error: '가져올 데이터가 없습니다.' };
  }
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (eLock) {
    return { ok: false, error: '저장이 몰렸습니다. 잠시 후 다시 시도하세요.' };
  }
  try {
    var ctx = loadContext_();
    var applied = 0;
    var skipped = 0;
    var stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
    var w, p, d, row, val, cells, cur;

    for (w = 0; w < WEEK_COUNT; w++) {
      for (p = 0; p < ctx.people.length; p++) {
        row = dailyRowOf_(ctx.dtable, w, ctx.people[p]);
        if (!row) { continue; }
        cells = ctx.daily.getRange(row, DAY_COL_START, 1, DAYS).getValues()[0];
        var flags = ctx.daily.getRange(row, COL_OW_START, 1, OW_DAYS).getValues()[0];
        for (d = 0; d < DAYS; d++) {
          val = null;
          if (daily[w] && daily[w][p]) { val = parseKm_(daily[w][p][d]); }
          if (val === undefined) { val = null; }
          cur = toNumOrNull_(cells[d]);
          if (isDeadlinePassed_(w, d) || isFutureDate_(w, d)) {
            if ((val === null ? null : val) !== cur) { skipped++; }
            continue;
          }
          cells[d] = (val === null) ? '' : val;
          flags[d] = (owArr && owArr[w] && owArr[w][p] && parseFlag_(owArr[w][p][d])) ? OW_MARK : '';
          applied++;
        }
        ctx.daily.getRange(row, DAY_COL_START, 1, DAYS).setValues([cells]);
        ctx.daily.getRange(row, COL_OW_START, 1, OW_DAYS).setValues([flags]);
        ctx.daily.getRange(row, COL_UPDATED).setValue(stamp);
        var week = readWeekRow_(ctx.daily, row);
        ctx.daily.getRange(row, COL_WEEK_SUM).setValue(week.any ? week.sum : '');
        writeDashCell_(ctx, w, p, week);
      }
    }
    return { ok: true, applied: applied, skipped: skipped, serverTime: new Date().getTime() };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/**
 * 전체 초기화 — 참가자 목록은 그대로 두고 모든 기록을 지운 뒤 11/30 시드값만 되돌린다. 되돌릴 수 없다.
 * 참가자별 PIN('웹앱_PIN')은 건드리지 않는다 — 기록만 지우고 다시 남의 PIN 을 설정할 수 있게 하지 않는다.
 * 웹앱 화면에서는 부르지 않고(관리자 키 없으면 거부) 시트 메뉴에서만 실행한다.
 */
function resetAll() {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (eLock) {
    return { ok: false, error: '저장이 몰렸습니다. 잠시 후 다시 시도하세요.' };
  }
  try {
    var ctx = loadContext_();
    var w, p, d, row, seed;
    var blank = [];
    for (d = 0; d < DAYS; d++) { blank.push(''); }

    for (w = 0; w < WEEK_COUNT; w++) {
      for (p = 0; p < ctx.people.length; p++) {
        row = dailyRowOf_(ctx.dtable, w, ctx.people[p]);
        if (!row) { continue; }
        seed = (w === 0) ? seedFor_(ctx.people[p]) : null;
        var cells = blank.slice();
        if (seed !== null) { cells[0] = seed; }
        ctx.daily.getRange(row, DAY_COL_START, 1, DAYS).setValues([cells]);
        ctx.daily.getRange(row, COL_OW_START, 1, OW_DAYS).clearContent();
        var week = readWeekRow_(ctx.daily, row);
        ctx.daily.getRange(row, COL_WEEK_SUM).setValue(week.any ? week.sum : '');
        writeDashCell_(ctx, w, p, week);
      }
    }
    /* PASS 기록도 함께 지운다 — 기록 초기화 후 옛 PASS 가 벌금을 막지 않게 */
    if (ctx.passSheet && ctx.passSheet.getLastRow() > 1) {
      ctx.passSheet.getRange(2, 1, ctx.passSheet.getLastRow() - 1, PASS_HEADER.length).clearContent();
    }
    return { ok: true, people: ctx.people, serverTime: new Date().getTime() };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/** 기본 참가자의 11/30 시드값 (없으면 null) */
function seedFor_(name) {
  var i = indexOfName_(DEFAULT_PEOPLE, name);
  if (i < 0 || i >= SEED_WEEK1.length) { return null; }
  return SEED_WEEK1[i];
}

/**
 * 주간_대시보드 전체를 일별 시트 값으로 다시 계산한다(수동 복구용).
 */
function syncDashboardAll() {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (eLock) {
    return { ok: false, error: '저장이 몰렸습니다. 잠시 후 다시 시도하세요.' };
  }
  try {
    var ctx = loadContext_();
    var w, p, cells = 0;
    for (w = 0; w < WEEK_COUNT; w++) {
      for (p = 0; p < ctx.people.length; p++) {
        var row = dailyRowOf_(ctx.dtable, w, ctx.people[p]);
        if (!row) { continue; }
        writeDashCell_(ctx, w, p, readWeekRow_(ctx.daily, row));
        cells++;
      }
    }
    /* 벌금 차감 규칙이 바뀌었을 때 기존 행 수식도 새 규칙으로 다시 쓴다 */
    var formulas = refreshWeekFormulas_(ctx);
    return { ok: true, cells: cells, formulas: formulas, people: ctx.people, serverTime: new Date().getTime() };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/**
 * 주차별 사람 행의 달성률·벌금·상태 수식을 지금 규칙으로 다시 쓴다.
 * (달리기 인증 횟수 차감을 위해 일별 시트 D~J 행을 참조한다)
 * @return {number} 다시 쓴 행 수
 */
function refreshWeekFormulas_(ctx) {
  var t = ctx && ctx.dashtable;
  if (!t || !t.weekRows) { return 0; }
  var n = 0, w, p, row, dRow;
  for (w = 0; w < WEEK_COUNT; w++) {
    for (p = 0; p < ctx.people.length; p++) {
      row = t.weekRows[w] && t.weekRows[w][p];
      if (!row) { continue; }
      dRow = dailyRowOf_(ctx.dtable, w, ctx.people[p]);
      ctx.dash.getRange(row, D_COL_RATE).setFormula(weekRateFormula_(row));
      ctx.dash.getRange(row, D_COL_FINE).setFormula(weekFineFormula_(row, dRow));
      ctx.dash.getRange(row, D_COL_STATE).setFormula(weekStateFormula_(row, dRow));
      n++;
    }
  }
  return n;
}

/* ═══════════════════════ 인원 추가 ═══════════════════════ */

/**
 * 참가자 추가 — '웹앱_일별데이터' 13개 주차 블록과 '주간_대시보드'에 새 행을 끼워 넣고
 * 주합계·달성률·벌금 수식을 기존 행과 같은 모양으로 채운다.
 * @param {string} rawName 사용자가 입력한 이름
 * @return {{ok:boolean, name:string=, personIdx:number=, people:Array=, error:string=}}
 */
function addPerson(rawName) {
  var name = normalizePersonName_(rawName);
  var problem = validatePersonName_(name);
  if (problem) {
    return { ok: false, error: problem };
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (eLock) {
    return { ok: false, error: '추가 요청이 몰렸습니다. 잠시 후 다시 시도하세요.' };
  }
  try {
    var ctx = loadContext_();
    var people = ctx.people;
    if (findNameIndex_(people, name) >= 0) {
      return { ok: false, error: '이미 있는 이름입니다: ' + name };
    }
    if (people.length >= MAX_PEOPLE) {
      return { ok: false, error: '참가자는 최대 ' + MAX_PEOPLE + '명까지 추가할 수 있습니다.' };
    }

    /* ① 일별 시트 — 각 주차의 마지막 인원 행 뒤에 새 행 삽입 (아래 주차부터)
       삽입 직후 주차·이름만 적어 둔다. 나머지 값은 모든 삽입이 끝난 뒤 실제 행 번호로 채운다. */
    var anchors = [];
    var w, p, row, rowsW, nr;
    for (w = 0; w < WEEK_COUNT; w++) {
      rowsW = [];
      for (p = 0; p < people.length; p++) {
        row = dailyRowOf_(ctx.dtable, w, people[p]);
        if (row) { rowsW.push(row); }
      }
      if (rowsW.length) {
        anchors.push({ w: w, after: Math.max.apply(null, rowsW) });
      } else if (w > 0 && anchors.length) {
        anchors.push({ w: w, after: anchors[anchors.length - 1].after });
      }
    }
    anchors.sort(function (a, b) { return b.after - a.after; });
    var i;
    for (i = 0; i < anchors.length; i++) {
      ctx.daily.insertRowAfter(anchors[i].after);
      nr = anchors[i].after + 1;
      ctx.daily.getRange(nr, COL_WEEK).setValue(anchors[i].w + 1);
      ctx.daily.getRange(nr, COL_NAME).setValue(name);
    }

    /* ② 대시보드 — 주차 블록(아래부터) + 개인 누적 요약(팀 합계 바로 위) */
    var dt = ctx.dashtable;
    var dashAnchors = [];
    for (w = 0; w < WEEK_COUNT; w++) {
      rowsW = [];
      for (p = 0; p < people.length; p++) {
        if (dt.weekRows[w] && dt.weekRows[w][p]) { rowsW.push(dt.weekRows[w][p]); }
      }
      if (!rowsW.length) { continue; }
      dashAnchors.push({
        w: w,
        after: Math.max.apply(null, rowsW),
        label: nameCellFor_(ctx.dash, rowsW, w, name)
      });
    }
    dashAnchors.sort(function (a, b) { return b.after - a.after; });
    for (i = 0; i < dashAnchors.length; i++) {
      ctx.dash.insertRowAfter(dashAnchors[i].after);
      ctx.dash.getRange(dashAnchors[i].after + 1, D_COL_NAME).setValue(dashAnchors[i].label);
    }
    var summaryAfter = 0;
    for (p = 0; p < people.length; p++) {
      if (dt.summaryRows[p]) { summaryAfter = Math.max(summaryAfter, dt.summaryRows[p]); }
    }
    if (summaryAfter) {
      ctx.dash.insertRowAfter(summaryAfter);
      ctx.dash.getRange(summaryAfter + 1, D_COL_NAME).setValue(name);
    }

    /* ③ 새 행 채우기 — 삽입이 끝난 뒤 시트를 다시 읽어 실제 행 번호로 쓴다 */
    var after = loadContext_();
    var idx = findNameIndex_(after.people, name);
    if (idx < 0) { throw new Error('새 행을 찾지 못했습니다.'); }

    for (w = 0; w < WEEK_COUNT; w++) {
      row = dailyRowOf_(after.dtable, w, name);
      if (!row) { continue; }
      after.daily.getRange(row, COL_PERIOD).setValue(periodText_(w));
      after.daily.getRange(row, COL_WEEK_SUM).setFormula(weekSumFormula_(row));
    }

    fillDashPersonFormulas_(after, name, idx);

    return {
      ok: true,
      name: name,
      personIdx: idx,
      people: after.people,
      serverTime: new Date().getTime()
    };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/** 새 참가자의 대시보드 행(주차별 + 개인 누적 요약) 수식과 팀 합계를 다시 쓴다 */
function fillDashPersonFormulas_(ctx, name, idx) {
  var t = ctx.dashtable;
  var dash = ctx.dash;
  var n = ctx.people.length;
  var w, p, row;

  for (w = 0; w < WEEK_COUNT; w++) {
    var rowsW = t.weekRows[w] || [];
    if (rowsW[idx]) {
      row = rowsW[idx];
      dash.getRange(row, D_COL_NAME).setValue(nameCellFor_(dash, rowsW, w, name));
      dash.getRange(row, D_COL_RATE).setFormula(weekRateFormula_(row));
      dash.getRange(row, D_COL_FINE).setFormula(weekFineFormula_(row, dailyRowOf_(ctx.dtable, w, name)));
      dash.getRange(row, D_COL_STATE).setFormula(weekStateFormula_(row, dailyRowOf_(ctx.dtable, w, name)));
    }
    /* 주간 합계 — 새 사람 행까지 범위를 늘린다 */
    var sumRow = t.weekSumRow[w];
    var first = 0, last = 0, q;
    for (q = 0; q < n; q++) {
      if (rowsW[q]) {
        if (!first || rowsW[q] < first) { first = rowsW[q]; }
        if (!last || rowsW[q] > last) { last = rowsW[q]; }
      }
    }
    if (sumRow && first && last) {
      dash.getRange(sumRow, D_COL_KM).setFormula(weekTotalFormula_(first, last));
      dash.getRange(sumRow, D_COL_RATE).setFormula('=IFERROR(B' + sumRow + '/COUNT(B' + first + ':B' + last + ')/$B$5,"")');
      dash.getRange(sumRow, D_COL_FINE).setFormula('=SUM(D' + first + ':D' + last + ')');
      dash.getRange(sumRow, D_COL_STATE).setFormula(weekTotalStateFormula_(first, last));
    }
  }

  /* 개인 누적 요약 */
  var srow = t.summaryRows[idx];
  if (srow) {
    var list = [];
    for (w = 0; w < WEEK_COUNT; w++) {
      if (t.weekRows[w] && t.weekRows[w][idx]) { list.push('B' + t.weekRows[w][idx]); }
    }
    if (list.length) {
      var joined = list.join(',');
      var hits = [];
      for (w = 0; w < t.weekRows.length; w++) {
        if (t.weekRows[w] && t.weekRows[w][idx]) { hits.push('COUNTIF(E' + t.weekRows[w][idx] + ',"달성")'); }
      }
      dash.getRange(srow, D_COL_NAME).setValue(name);
      dash.getRange(srow, D_COL_KM).setFormula('=SUM(' + joined + ')');
      dash.getRange(srow, D_COL_RATE).setFormula('=COUNT(' + joined + ')');
      dash.getRange(srow, 4).setFormula('=IFERROR(AVERAGE(' + joined + ')/$B$5,"")');
      dash.getRange(srow, D_COL_HITS).setFormula(hits.length ? '=' + hits.join('+') : '=0');
      dash.getRange(srow, D_COL_MISS).setFormula('=IF(C' + srow + '=0,0,C' + srow + '-E' + srow + ')');
      dash.getRange(srow, D_COL_WAIT).setFormula('=$B$7-C' + srow);
    }
  }

  /* 팀 합계 — 사람 행 범위를 새 사람까지 */
  if (t.teamRow) {
    var tr = t.teamRow;
    var firstS = 0, lastS = 0, q2;
    for (q2 = 0; q2 < n; q2++) {
      if (t.summaryRows[q2]) {
        if (!firstS || t.summaryRows[q2] < firstS) { firstS = t.summaryRows[q2]; }
        if (!lastS || t.summaryRows[q2] > lastS) { lastS = t.summaryRows[q2]; }
      }
    }
    if (firstS && lastS) {
      dash.getRange(tr, D_COL_KM).setFormula('=SUM(B' + firstS + ':B' + lastS + ')');
      dash.getRange(tr, D_COL_RATE).setFormula('=SUM(C' + firstS + ':C' + lastS + ')');
      dash.getRange(tr, 4).setFormula('=IFERROR(B' + tr + '/C' + tr + '/$B$5,"")');
      dash.getRange(tr, D_COL_HITS).setFormula('=SUM(E' + firstS + ':E' + lastS + ')');
      dash.getRange(tr, D_COL_MISS).setFormula('=SUM(F' + firstS + ':F' + lastS + ')');
      dash.getRange(tr, D_COL_WAIT).setFormula('=SUM(G' + firstS + ':G' + lastS + ')');
    }
  }
}

/** 새 사람 행의 A열 — 기존 블록이 "이름" 형식인지 "N주차 · 이름" 형식인지에 맞춘다 */
function nameCellFor_(dash, rowsW, w, name) {
  var ref = 0, i;
  for (i = 0; i < rowsW.length; i++) {
    if (rowsW[i]) { ref = rowsW[i]; break; }
  }
  var text = ref ? cellText_(dash.getRange(ref, D_COL_NAME).getValue()) : '';
  if (text && text.indexOf('·') >= 0 && /^\d+\s*주차/.test(text)) {
    return (w + 1) + '주차 · ' + name;
  }
  return name;
}

/* ═══════════════════════ 개인별 4자리 PIN ═══════════════════════ */

/**
 * '웹앱_PIN' 시트를 확보한다. 없으면 만들고 머리글(이름 / PIN_HASH / 설정일시)을 적는다.
 * PIN 은 평문이 아니라 SHA-256 해시로만 보관되므로 시트를 열어도 남의 PIN 을 알 수 없다.
 * 관리자가 PIN_HASH 셀을 비우면 그 사람 PIN 은 초기화되어 다시 설정할 수 있다.
 */
function ensurePinSheet_(ss) {
  var sh = ss.getSheetByName(SHEET_PIN);
  var created = false;
  if (!sh) {
    try {
      sh = ss.insertSheet(SHEET_PIN);
      created = true;
    } catch (eCreate) {
      sh = ss.getSheetByName(SHEET_PIN);
    }
  }
  if (!sh) { throw new Error("'" + SHEET_PIN + "' 시트를 만들 수 없습니다."); }
  if (created || sh.getLastRow() < PIN_FIRST_ROW) {
    sh.getRange(1, 1, 1, PIN_HEADER.length).setValues([PIN_HEADER]);
    try { sh.setFrozenRows(1); } catch (e) {}
  }
  return sh;
}

/**
 * '웹앱_PIN' 표 읽기.
 * @return {{hashOf:Object, rowOf:Object}} 사람 키(공백 제거) → 해시 / 행 번호
 */
function readPinTable_(sh) {
  var t = { hashOf: {}, rowOf: {} };
  if (!sh) { return t; }
  var last = sh.getLastRow();
  if (last < PIN_FIRST_ROW) { return t; }
  var vals = sh.getRange(PIN_FIRST_ROW, 1, last - PIN_FIRST_ROW + 1, 2).getValues();
  var i, nm, key, h;
  for (i = 0; i < vals.length; i++) {
    nm = cellText_(vals[i][0]);
    key = personKey_(nm);
    if (!key) { continue; }
    if (t.rowOf[key] === undefined) { t.rowOf[key] = PIN_FIRST_ROW + i; }
    h = String(vals[i][1] === null || vals[i][1] === undefined ? '' : vals[i][1]).trim();
    if (h && t.hashOf[key] === undefined) { t.hashOf[key] = h; }
  }
  return t;
}

/**
 * PIN 해시 — Utilities.computeDigest(SHA_256, 'osaka-pin-v1:' + 이름키 + ':' + pin) 를 hex 로.
 * 이름키는 공백을 지운 값이라 '김 연아' 와 '김연아' 가 같은 사람으로 묶인다.
 */
function pinHash_(name, pin) {
  var text = PIN_KEY_PREFIX + personKey_(name) + ':' + String(pin);
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text);
  var out = '', i, b;
  for (i = 0; i < raw.length; i++) {
    b = raw[i];
    if (b < 0) { b += 256; }
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

/** people 순서와 같은 pinSet 배열 — 등록된 PIN 이 있는 사람만 true */
function pinSetArray_(people, pins) {
  var out = [], i;
  for (i = 0; i < people.length; i++) {
    out.push(!!pinHashOf_(pins, people[i]));
  }
  return out;
}

/** 그 사람의 저장된 해시 (미설정이면 '') */
function pinHashOf_(pins, name) {
  if (!pins || !pins.hashOf) { return ''; }
  var h = pins.hashOf[personKey_(name)];
  return (h === undefined || h === null) ? '' : String(h);
}

/**
 * 저장 요청의 본인 확인. PIN 이 없으면 세팅을 먼저, 틀리면 재입력을 요구한다.
 * @return {{ok:boolean, code:string=, error:string=}}
 */
function checkPin_(ctx, name, pin) {
  var stored = pinHashOf_(ctx && ctx.pins, name);
  if (!stored) {
    return { ok: false, code: 'PIN_REQUIRED', error: '먼저 4자리 PIN을 설정해 주세요.' };
  }
  var code = String(pin === undefined || pin === null ? '' : pin).trim();
  if (!PIN_RE.test(code) || pinHash_(name, code) !== stored) {
    return { ok: false, code: 'PIN_MISMATCH', error: 'PIN 번호가 일치하지 않습니다.' };
  }
  return { ok: true };
}

/** name 또는 p(순번) 로 참가자 이름을 찾는다. 못 찾으면 '' */
function resolvePersonName_(ctx, name, pIdx) {
  if (name !== undefined && name !== null && String(name).trim() !== '') {
    var idx = findNameIndex_(ctx.people, name);
    return idx >= 0 ? ctx.people[idx] : '';
  }
  var p = toInt_(pIdx);
  return inRange_(p, ctx.people.length) ? ctx.people[p] : '';
}

/**
 * 최초 1회 PIN 등록. 이미 해시가 있으면 거부한다(타인이 남의 PIN 을 바꾸지 못하게).
 * 관리자는 시트에서 PIN_HASH 를 비워 초기화할 수 있다.
 */
function setPinFor_(name, pIdx, pin) {
  var code = String(pin === undefined || pin === null ? '' : pin).trim();
  if (!PIN_RE.test(code)) {
    return { ok: false, code: 'PIN_INVALID', error: '4자리 숫자 PIN을 입력하세요.' };
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (eLock) {
    return { ok: false, error: '요청이 몰렸습니다. 잠시 후 다시 시도하세요.' };
  }
  try {
    var ctx = loadContext_();
    var nm = resolvePersonName_(ctx, name, pIdx);
    if (!nm) { return { ok: false, error: '참가자를 찾지 못했습니다.' }; }
    if (pinHashOf_(ctx.pins, nm)) {
      return { ok: false, code: 'PIN_EXISTS', error: '이미 PIN이 설정되어 있습니다.' };
    }
    var hash = pinHash_(nm, code);
    var stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
    var row = ctx.pins.rowOf[personKey_(nm)];
    if (row) {
      ctx.pinSheet.getRange(row, 1, 1, 3).setValues([[nm, hash, stamp]]);
    } else {
      var nextRow = Math.max(ctx.pinSheet.getLastRow() + 1, PIN_FIRST_ROW);
      ctx.pinSheet.getRange(nextRow, 1, 1, 3).setValues([[nm, hash, stamp]]);
    }
    return {
      ok: true,
      name: nm,
      personIdx: findNameIndex_(ctx.people, nm),
      hasPin: true,
      token: issueToken_(nm, hash),
      tokenExpiresAt: new Date().getTime() + TOKEN_TTL_MS,
      serverTime: new Date().getTime()
    };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/**
 * PIN 확인만 한다 — 잠금 해제 요청이 서버 값과 맞는지 볼 때 쓴다.
 * 응답에는 match(일치 여부)만 담고 해시·평문은 절대 넣지 않는다.
 */
function verifyPinFor_(name, pIdx, pin) {
  try {
    var ctx = loadContext_();
    var nm = resolvePersonName_(ctx, name, pIdx);
    if (!nm) { return { ok: false, error: '참가자를 찾지 못했습니다.' }; }
    var stored = pinHashOf_(ctx.pins, nm);
    var code = String(pin === undefined || pin === null ? '' : pin).trim();
    var match = !!(stored && PIN_RE.test(code) && pinHash_(nm, code) === stored);
    var out = {
      ok: true,
      name: nm,
      set: !!stored,
      match: match,
      serverTime: new Date().getTime()
    };
    if (match) {
      out.token = issueToken_(nm, stored);
      out.tokenExpiresAt = new Date().getTime() + TOKEN_TTL_MS;
    }
    return out;
  } catch (e) {
    return { ok: false, error: describe_(e) };
  }
}

/** import·reset 처럼 전체를 덮어쓰는 동작은 관리자 키가 있어야 실행한다 */
function adminAllowed_(req) {
  if (!ADMIN_KEY) { return false; }
  var given = String(req && req.admin !== undefined && req.admin !== null ? req.admin : '');
  return given === String(ADMIN_KEY);
}

function adminOnly_() {
  return {
    ok: false,
    code: 'ADMIN_ONLY',
    error: '관리자 전용 동작입니다. 스프레드시트 메뉴 「오사카챌린지」에서 실행하세요.'
  };
}

/* ═══════════════════════ 수식 템플릿 ═══════════════════════ */

/** 오운완 기준 — 그날 달리기 0km 초과 기록, 또는 기타운동 30분 이상(시트에는 0km + 오운완 표시 열 1) */
/** 주간 오운완 목표 횟수 */
var OWUNWAN_GOAL = 5;

/**
 * '주간_대시보드' D·E열의 오운완 조건 — 그 주에 오운완 5회 이상인지.
 * 오운완 1회 = 그날 달리기 0km 초과 기록(거리 무관) 이거나 기타운동 30분 이상(0km + 오운완 표시 열 1).
 * dailyRow 가 없으면(행을 찾지 못함) 항상 거짓으로 두어 "미달" 처리한다.
 */
function owunwanExpr_(dailyRow) {
  if (!dailyRow) { return 'FALSE'; }
  return '(COUNTIF(\'' + SHEET_DAILY + '\'!D' + dailyRow + ':J' + dailyRow + ',">0")'
    + '+COUNTIF(\'' + SHEET_DAILY + '\'!M' + dailyRow + ':S' + dailyRow + ',">0"))>=' + OWUNWAN_GOAL;
}

function weekSumFormula_(row) {
  return '=IF(COUNT(D' + row + ':J' + row + ')=0,"",SUM(D' + row + ':J' + row + '))';
}
function weekRateFormula_(row) {
  return '=IF(ISBLANK(B' + row + '),"",B' + row + '/$B$5)';
}
function weekFineFormula_(row, dailyRow) {
  /* 확정 벌금 — 주간 목표($B$5) 이상과 오운완 5회 이상을 모두 채워야 0,
     둘 중 하나라도 미달이면 $B$6 전액. (진행 중인 주의 예상 벌금은 웹앱이 계산한다) */
  return '=IF(B' + row + '="",0,IF(AND(B' + row + '>=$B$5,' + owunwanExpr_(dailyRow) + '),0,$B$6))';
}
function weekStateFormula_(row, dailyRow) {
  return '=IF(ISBLANK(B' + row + '),"대기",IF(AND(B' + row + '>=$B$5,' + owunwanExpr_(dailyRow) + '),"달성","미달"))';
}
function weekTotalFormula_(first, last) {
  return '=IF(COUNT(B' + first + ':B' + last + ')=0,"",SUM(B' + first + ':B' + last + '))';
}
function weekTotalStateFormula_(first, last) {
  return '=IF(COUNT(B' + first + ':B' + last + ')=0,"입력 없음",'
    + 'COUNTIF(E' + first + ':E' + last + ',"달성")&"명 달성 · "'
    + '&COUNTIF(E' + first + ':E' + last + ',"미달")&"명 미달")';
}

/* ═══════════════════════ 이름 처리 ═══════════════════════ */

function cellText_(v) {
  if (v === null || v === undefined) { return ''; }
  return String(v).replace(/\u00a0/g, ' ').trim();
}

function normalizePersonName_(v) {
  return String(v === null || v === undefined ? '' : v).replace(/\s+/g, ' ').trim();
}

/** 공백을 모두 지운 비교용 키 — '김 연아' 와 '김연아' 를 같은 이름으로 본다 */
function personKey_(name) {
  return String(name === null || name === undefined ? '' : name).replace(/\s/g, '');
}

function validatePersonName_(name) {
  var key = personKey_(name);
  if (!key) { return '이름을 입력하세요.'; }
  if (name.length > MAX_NAME_LEN) { return '이름은 ' + MAX_NAME_LEN + '자 이내로 입력하세요.'; }
  if (name.indexOf('·') >= 0) { return '이름에 "·" 는 쓸 수 없습니다.'; }
  if (/^\d+\s*주차$/.test(name)) { return '쓸 수 없는 이름입니다.'; }
  var reserved = ['이름', '팀 합계', '주간 합계', '주차', '기간'];
  var i;
  for (i = 0; i < reserved.length; i++) {
    if (personKey_(reserved[i]) === key) { return '쓸 수 없는 이름입니다: ' + name; }
  }
  return '';
}

function findNameIndex_(people, name) {
  var key = personKey_(name);
  var i;
  for (i = 0; i < people.length; i++) {
    if (personKey_(people[i]) === key) { return i; }
  }
  return -1;
}

function indexOfName_(people, name) {
  var i;
  for (i = 0; i < people.length; i++) {
    if (people[i] === name) { return i; }
  }
  return -1;
}

/* ═══════════════════════ 스프레드시트 / 시트 ═══════════════════════ */

function getSS_() {
  var ss = null;
  try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) { ss = null; }
  if (!ss) { ss = SpreadsheetApp.openById(SS_ID); }
  if (!ss) { throw new Error('스프레드시트를 열 수 없습니다. SS_ID 와 접근 권한을 확인하세요.'); }
  return ss;
}

function ensureDailySheet_(ss) {
  var sh = ss.getSheetByName(SHEET_DAILY);
  var created = false;
  if (!sh) {
    /* 여러 명이 동시에 처음 접속해도 시트 생성이 충돌하지 않도록 */
    try {
      sh = ss.insertSheet(SHEET_DAILY);
      created = true;
    } catch (eCreate) {
      sh = ss.getSheetByName(SHEET_DAILY);
    }
  }
  if (!sh) { throw new Error("'" + SHEET_DAILY + "' 시트를 만들 수 없습니다."); }
  if (created || sh.getLastRow() < DAILY_FIRST_ROW + 1) {
    initDailySheet_(sh);
    syncDashboardFrom_(ss, sh);
  }
  /* 기존 시트에 오운완 표시 열(M~S)이 없으면 머리글만 덧붙인다(값은 그대로 둔다) */
  ensureOwHeader_(sh);
  return sh;
}

/** '웹앱_일별데이터' M~S열(오운완 월~일) 머리글이 없으면 만든다. 이미 있으면 건드리지 않는다. */
function ensureOwHeader_(sh) {
  var head = sh.getRange(DAILY_HEADER_ROW, COL_OW_START, 1, OW_DAYS).getValues()[0];
  var i;
  for (i = 0; i < OW_DAYS; i++) {
    if (cellText_(head[i]) !== '') { return false; }
  }
  sh.getRange(DAILY_HEADER_ROW, COL_OW_START, 1, OW_DAYS).setValues([OW_HEADER]);
  return true;
}

function initDailySheet_(sh) {
  var header = ['주차', '기간', '이름'];
  var i, w, p, d, rows = [], row;

  for (i = 0; i < DAYS; i++) { header.push(DOW[i]); }
  header.push('주합계(km)');
  header.push('최종수정(KST)');
  for (i = 0; i < OW_DAYS; i++) { header.push(OW_HEADER[i]); }
  sh.getRange(DAILY_HEADER_ROW, 1, 1, header.length).setValues([header]);

  for (w = 0; w < WEEK_COUNT; w++) {
    for (p = 0; p < DEFAULT_PEOPLE.length; p++) {
      row = ['', '', ''];
      row[0] = (w + 1);
      row[1] = periodText_(w);
      row[2] = DEFAULT_PEOPLE[p];
      for (d = 0; d < DAYS; d++) {
        row.push((w === 0 && d === 0) ? SEED_WEEK1[p] : '');
      }
      row.push((w === 0) ? round2_(SEED_WEEK1[p]) : '');   /* 주합계 */
      row.push('');                                        /* 최종수정 */
      for (d = 0; d < OW_DAYS; d++) { row.push(''); }       /* 오운완 표시(월~일) */
      rows.push(row);
    }
  }
  sh.getRange(DAILY_FIRST_ROW, 1, rows.length, header.length).setValues(rows);
  try { sh.setFrozenRows(1); } catch (e) {}
}

function ensureDashSheet_(ss) {
  var sh = ss.getSheetByName(SHEET_DASH);
  if (sh) { return sh; }

  try {
    sh = ss.insertSheet(SHEET_DASH);
  } catch (eCreate) {
    sh = ss.getSheetByName(SHEET_DASH);
    if (sh) { return sh; }
    throw eCreate;
  }
  buildDashLayout_(sh);
  return sh;
}

/**
 * 대시보드를 처음부터 만든다(시트가 없을 때 1회).
 * 구조: 1 제목 / 2 부제 / 4 설정 / 9 개인 누적 요약 / 18 주차별 기록 /
 *       주차 블록 w = 라벨 20+9w, 머리글 21+9w, 인원 22+9w…, 주간 합계 (22+9w+N)
 */
function buildDashLayout_(sh) {
  var people = DEFAULT_PEOPLE;
  var n = people.length;
  var w, p, i;

  sh.getRange(1, 1).setValue('🏃 오사카챌린지 주간 대시보드');
  sh.getRange(2, 1).setValue('2026-11-30(월) ~ 2027-02-28(일) · ' + WEEK_COUNT + '주 · 주당 목표 '
    + DEFAULT_TARGET + 'km · 미달 시 주당 ' + DEFAULT_FINE + '원 (달리기 인증 1회당 '
    + Math.round(DEFAULT_FINE / 5) + '원 차감 · 5회 이상 0원)');
  sh.getRange(4, 1).setValue('⚙ 설정  (아래 값만 바꾸면 전체 수식이 따라 바뀝니다)');
  sh.getRange(5, 1).setValue('주당 목표 (km)');
  sh.getRange(5, DASH_COL).setValue(DEFAULT_TARGET);
  sh.getRange(6, 1).setValue('주간 벌금 (원)');
  sh.getRange(6, DASH_COL).setValue(DEFAULT_FINE);
  sh.getRange(7, 1).setValue('전체 주차');
  sh.getRange(7, DASH_COL).setValue(WEEK_COUNT);

  sh.getRange(9, 1).setValue('📊 개인별 누적 요약  ·  ' + WEEK_COUNT + '주 전체');
  sh.getRange(10, 1, 1, 7).setValues([['이름', '누적 거리(km)', '입력 주차', '평균 달성률', '달성 주수', '미달 주수', '대기 주수']]);

  for (p = 0; p < n; p++) {
    var srow = 11 + p;
    sh.getRange(srow, D_COL_NAME).setValue(people[p]);
    writeSummaryFormulas_(sh, srow, p, n);
  }
  var teamRow = 11 + n;
  sh.getRange(teamRow, D_COL_NAME).setValue('팀 합계');
  writeTeamFormulas_(sh, teamRow, 11, 10 + n);

  sh.getRange(18, 1).setValue('📅 주차별 기록 (1주차 ~ ' + WEEK_COUNT + '주차)');
  sh.getRange(19, 1).setValue("입력 방법: 각 주차의 '거리(km)' 칸에 숫자만 넣으세요. 달성률·벌금·상태·주간 합계는 수식이 자동으로 채웁니다. 벌금은 주 25km 이상과 오운완 5회(0km 초과 달리기 또는 기타운동 30분 이상 — 기타운동은 거리 0km 로 주간 누적에 들지 않음)를 모두 채워야 0원이고, 둘 중 하나라도 미달이면 10,000원 전액입니다. 진행 중인 주의 예상 벌금은 오운완 1회당 2,000원씩 차감한 금액입니다(5회 이상 0원).");

  for (w = 0; w < WEEK_COUNT; w++) {
    var label = 20 + (w * DASH_ROW_STEP);
    sh.getRange(label, 1).setValue((w + 1) + '주차 · ' + periodText_(w));
    sh.getRange(label + 1, 1, 1, 5).setValues([['이름', '거리 (km)', '달성률', '벌금 (원)', '상태']]);
    for (p = 0; p < n; p++) {
      var row = label + 2 + p;
      sh.getRange(row, D_COL_NAME).setValue(people[p]);
      sh.getRange(row, D_COL_RATE).setFormula(weekRateFormula_(row));
      sh.getRange(row, D_COL_FINE).setFormula(weekFineFormula_(row, DAILY_FIRST_ROW + (w * n) + p));
      sh.getRange(row, D_COL_STATE).setFormula(weekStateFormula_(row, DAILY_FIRST_ROW + (w * n) + p));
    }
    var sumRow = label + 2 + n;
    var first = label + 2;
    var last = label + 1 + n;
    sh.getRange(sumRow, D_COL_NAME).setValue('주간 합계');
    sh.getRange(sumRow, D_COL_KM).setFormula(weekTotalFormula_(first, last));
    sh.getRange(sumRow, D_COL_RATE).setFormula('=IFERROR(B' + sumRow + '/COUNT(B' + first + ':B' + last + ')/$B$5,"")');
    sh.getRange(sumRow, D_COL_FINE).setFormula('=SUM(D' + first + ':D' + last + ')');
    sh.getRange(sumRow, D_COL_STATE).setFormula(weekTotalStateFormula_(first, last));
  }
  try { sh.setFrozenRows(2); } catch (e) {}
}

/** 개인 누적 요약 한 줄의 수식 (p번째 사람, n명) */
function writeSummaryFormulas_(sh, srow, p, n) {
  var list = [], hits = [], w;
  for (w = 0; w < WEEK_COUNT; w++) {
    var row = DASH_FIRST_ROW + (w * DASH_ROW_STEP) + p;
    list.push('B' + row);
    hits.push('COUNTIF(E' + row + ',"달성")');
  }
  var joined = list.join(',');
  sh.getRange(srow, D_COL_KM).setFormula('=SUM(' + joined + ')');
  sh.getRange(srow, D_COL_RATE).setFormula('=COUNT(' + joined + ')');
  sh.getRange(srow, 4).setFormula('=IFERROR(AVERAGE(' + joined + ')/$B$5,"")');
  sh.getRange(srow, D_COL_HITS).setFormula('=' + hits.join('+'));
  sh.getRange(srow, D_COL_MISS).setFormula('=IF(C' + srow + '=0,0,C' + srow + '-E' + srow + ')');
  sh.getRange(srow, D_COL_WAIT).setFormula('=$B$7-C' + srow);
}

function writeTeamFormulas_(sh, row, first, last) {
  sh.getRange(row, D_COL_KM).setFormula('=SUM(B' + first + ':B' + last + ')');
  sh.getRange(row, D_COL_RATE).setFormula('=SUM(C' + first + ':C' + last + ')');
  sh.getRange(row, 4).setFormula('=IFERROR(B' + row + '/C' + row + '/$B$5,"")');
  sh.getRange(row, D_COL_HITS).setFormula('=SUM(E' + first + ':E' + last + ')');
  sh.getRange(row, D_COL_MISS).setFormula('=SUM(F' + first + ':F' + last + ')');
  sh.getRange(row, D_COL_WAIT).setFormula('=SUM(G' + first + ':G' + last + ')');
}

/** 시트가 새로 만들어졌을 때 대시보드를 채운다 */
function syncDashboardFrom_(ss, dailySheet) {
  var dash = ensureDashSheet_(ss);
  var dtable = readDailyTable_(dailySheet);
  var ctx = { ss: ss, daily: dailySheet, dash: dash, dtable: dtable, people: dtable.people };
  ctx.dashtable = readDashTable_(dash, ctx.people);
  var w, p, row;
  for (w = 0; w < WEEK_COUNT; w++) {
    for (p = 0; p < ctx.people.length; p++) {
      row = dailyRowOf_(dtable, w, ctx.people[p]);
      if (!row) { continue; }
      writeDashCell_(ctx, w, p, readWeekRow_(dailySheet, row));
    }
  }
}

/* ═══════════════════════ 시트 읽기 (동적 인원) ═══════════════════════ */

/**
 * '웹앱_일별데이터'를 한 번에 읽어 주차·이름 → 행 번호 색인을 만든다.
 * @return {{people:Array.<string>, rowOf:Object, raw:Array, rows:number}}
 */
function readDailyTable_(sh) {
  var last = sh.getLastRow();
  var t = { people: [], rowOf: {}, raw: [], rows: 0 };
  if (last < DAILY_FIRST_ROW) { return t; }
  t.rows = last - DAILY_FIRST_ROW + 1;
  t.raw = sh.getRange(DAILY_FIRST_ROW, 1, t.rows, DAILY_COLS).getValues();

  var seenOrder = {};
  var byWeek = [];
  var w, i, k;
  for (w = 0; w < WEEK_COUNT; w++) { byWeek.push([]); }

  for (i = 0; i < t.raw.length; i++) {
    var wk = toInt_(t.raw[i][COL_WEEK - 1]) - 1;
    var nm = cellText_(t.raw[i][COL_NAME - 1]);
    if (wk < 0 || wk >= WEEK_COUNT || !nm) { continue; }
    byWeek[wk].push(nm);
    k = wk + KEY_SEP + nm;
    if (t.rowOf[k] === undefined) { t.rowOf[k] = DAILY_FIRST_ROW + i; }
  }

  /* 인원 순서: 1주차부터 차례로 등장하는 순서 */
  for (w = 0; w < WEEK_COUNT; w++) {
    for (i = 0; i < byWeek[w].length; i++) {
      nm = byWeek[w][i];
      if (!seenOrder[nm]) {
        seenOrder[nm] = true;
        t.people.push(nm);
      }
    }
  }
  return t;
}

function dailyRowOf_(table, w, name) {
  if (!table || !table.rowOf) { return 0; }
  var row = table.rowOf[w + KEY_SEP + name];
  return row === undefined ? 0 : row;
}

/** 일별 시트 표 → daily[13][N][7] */
function dailyFromTable_(table) {
  var people = table.people;
  var out = [];
  var w, p, d, row, rec;
  for (w = 0; w < WEEK_COUNT; w++) {
    out.push([]);
    for (p = 0; p < people.length; p++) {
      var dd = [];
      row = dailyRowOf_(table, w, people[p]);
      rec = row ? table.raw[row - DAILY_FIRST_ROW] : null;
      for (d = 0; d < DAYS; d++) {
        dd.push(rec ? toNumOrNull_(rec[DAY_COL_START - 1 + d]) : null);
      }
      out[w].push(dd);
    }
  }
  return out;
}

/**
 * 일별 시트 표 → ow[13][N][7] (오운완 1회 인정 여부)
 *  = 그날 달리기 0km 초과 기록 또는 기타운동 30분 이상(오운완 표시 열 1)
 */
function owFromTable_(table) {
  var people = table.people;
  var out = [];
  var w, p, d, row, rec, v;
  for (w = 0; w < WEEK_COUNT; w++) {
    out.push([]);
    for (p = 0; p < people.length; p++) {
      var dd = [];
      row = dailyRowOf_(table, w, people[p]);
      rec = row ? table.raw[row - DAILY_FIRST_ROW] : null;
      for (d = 0; d < DAYS; d++) {
        v = rec ? toNumOrNull_(rec[DAY_COL_START - 1 + d]) : null;
        dd.push(!!(rec && parseFlag_(rec[COL_OW_START - 1 + d])) || (v !== null && v > 0));
      }
      out[w].push(dd);
    }
  }
  return out;
}

/**
 * '주간_대시보드'에서 인원별 행 위치를 찾는다.
 * A열이 이름이거나 "N주차 · 이름" 인 행을 사람 행으로, '주간 합계' 를 주차 합계 행으로 본다.
 * @return {{summaryRows:Array, teamRow:number, weekRows:Array, weekSumRow:Array, weekLabelRow:Array}}
 */
function readDashTable_(dash, people) {
  var t = { summaryRows: [], teamRow: 0, weekRows: [], weekSumRow: [], weekLabelRow: [] };
  var w, p;
  for (w = 0; w < WEEK_COUNT; w++) {
    var rows = [];
    for (p = 0; p < people.length; p++) { rows.push(0); }
    t.weekRows.push(rows);
    t.weekSumRow.push(0);
    t.weekLabelRow.push(0);
  }
  if (!people.length) { return t; }

  var last = Math.max(dash.getLastRow(), DASH_FIRST_ROW);
  var vals = dash.getRange(1, 1, last, 5).getValues();
  var curWeek = -1;
  var i;

  for (i = 0; i < vals.length; i++) {
    var row = i + 1;
    var a = cellText_(vals[i][0]);
    if (!a) { continue; }

    if (a === '팀 합계') {
      if (!t.teamRow) { t.teamRow = row; }
      continue;
    }
    if (a === '주간 합계') {
      if (curWeek >= 0 && !t.weekSumRow[curWeek]) { t.weekSumRow[curWeek] = row; }
      continue;
    }
    var pi = dashPersonIndex_(a, people);
    if (pi >= 0) {
      if (curWeek < 0) {
        if (!t.summaryRows[pi]) { t.summaryRows[pi] = row; }
      } else if (!t.weekRows[curWeek][pi]) {
        t.weekRows[curWeek][pi] = row;
      }
      continue;
    }
    var m = /^(\d+)\s*주차/.exec(a);
    if (m) {
      var wi = toInt_(m[1]) - 1;
      if (wi >= 0 && wi < WEEK_COUNT) {
        curWeek = wi;
        if (!t.weekLabelRow[wi]) { t.weekLabelRow[wi] = row; }
      }
    }
  }
  return t;
}

/** A열 문자열이 몇 번째 참가자인지 — "이름" 또는 "N주차 · 이름" 둘 다 인정 */
function dashPersonIndex_(text, people) {
  var s = String(text === null || text === undefined ? '' : text).trim();
  if (!s) { return -1; }
  var i, nm, head;
  for (i = 0; i < people.length; i++) {
    nm = people[i];
    if (!nm) { continue; }
    if (s === nm) { return i; }
    if (s.length > nm.length && s.slice(s.length - nm.length) === nm) {
      head = s.slice(0, s.length - nm.length).replace(/[·\s]+$/, '');
      if (/^\d+\s*주차$/.test(head)) { return i; }
    }
  }
  return -1;
}

/* ═══════════════════════ 셀 읽기 / 쓰기 ═══════════════════════ */

/** 그 주 7일 합계 (빈칸이면 any=false) — 0km 기타운동 기록도 '입력한 날' 로 센다 */
function readWeekRow_(sh, row) {
  var vals = sh.getRange(row, DAY_COL_START, 1, DAYS).getValues()[0];
  var flags = sh.getRange(row, COL_OW_START, 1, OW_DAYS).getValues()[0];
  var sum = 0, count = 0, ow = 0, d, v;
  for (d = 0; d < DAYS; d++) {
    v = toNumOrNull_(vals[d]);
    if (v !== null) { sum += v; count++; }
    /* 오운완 1회 = 0km 초과 달리기 기록 또는 기타운동 30분 이상 표시 */
    if ((v !== null && v > 0) || parseFlag_(flags[d])) { ow++; }
  }
  return {
    sum: round2_(sum),
    count: count,
    ow: ow,
    any: count > 0
  };
}

/** 주간_대시보드의 그 사람 그 주 칸 — 7일 모두 비면 칸을 비운다 */
function writeDashCell_(ctx, w, p, week) {
  var row = dashRowFor_(ctx, w, p);
  if (!row) { return; }
  var cell = ctx.dash.getRange(row, DASH_COL);
  if (!week || !week.any) {
    cell.clearContent();
  } else {
    cell.setValue(week.sum);
  }
}

/** 대시보드에서 그 주·그 사람의 행 (찾지 못하면 고정 간격으로 계산) */
function dashRowFor_(ctx, w, p) {
  var t = ctx && ctx.dashtable;
  if (t && t.weekRows && t.weekRows[w] && t.weekRows[w][p]) { return t.weekRows[w][p]; }
  return DASH_FIRST_ROW + (w * DASH_ROW_STEP) + p;
}

function readTarget_(dash) {
  var n = parseNumber_(dash.getRange(DASH_GOAL_CELL).getValue());
  if (n === null || !(n > 0)) { return DEFAULT_TARGET; }
  return round2_(n);
}

function readFine_(dash) {
  var n = parseNumber_(dash.getRange(DASH_FINE_CELL).getValue());
  if (n === null || n < 0) { return DEFAULT_FINE; }
  return Math.round(n);
}

/* ═══════════════════════ 날짜 / 마감 ═══════════════════════ */

/** w주차 d요일의 날짜를 UTC 달력값으로 계산 (한국 날짜와 동일) */
function dateParts_(w, d) {
  var ms = Date.UTC(START_YEAR, START_MONTH - 1, START_DAY) + (((w * DAYS) + d) * DAY_MS);
  var t = new Date(ms);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

/** 그 날짜 23:59:59.999 KST 의 epoch(ms) */
function deadlineMs_(w, d) {
  var t = dateParts_(w, d);
  return Date.UTC(t.y, t.m - 1, t.d, 23, 59, 59, 999) - KST_OFFSET_MS;
}

/** 서버 현재 시각 기준 마감 여부 */
function isDeadlinePassed_(w, d) {
  return new Date().getTime() > deadlineMs_(w, d);
}

/** 그 날짜 11:59:59.999 KST 의 epoch(ms) — PASS 마감 */
function passDeadlineMs_(w, d) {
  var t = dateParts_(w, d);
  return Date.UTC(t.y, t.m - 1, t.d, 11, 59, 59, 999) - KST_OFFSET_MS;
}

/** 그 날짜 00:00:00 KST 의 epoch(ms) */
function dayStartMs_(w, d) {
  var t = dateParts_(w, d);
  return Date.UTC(t.y, t.m - 1, t.d, 0, 0, 0, 0) - KST_OFFSET_MS;
}

/** 오늘(KST)보다 미래 날짜인지 */
function isFutureDate_(w, d) {
  return dayStartMs_(w, d) > kstTodayStartMs_(new Date().getTime());
}

/** epoch(ms) 가 속한 KST 날짜의 00:00 epoch(ms) */
function kstTodayStartMs_(nowMs) {
  var kst = new Date(nowMs + KST_OFFSET_MS);
  return Date.UTC(kst.getUTCFullYear(), kst.getUTCMonth(), kst.getUTCDate()) - KST_OFFSET_MS;
}

/** w주차 d요일이 PASS 도입일(2026-12-18) 이후인지 */
function isPassRuleDate_(w, d) {
  var t = dateParts_(w, d);
  if (t.y !== PASS_RULE_START.y) { return t.y > PASS_RULE_START.y; }
  if (t.m !== PASS_RULE_START.m) { return t.m > PASS_RULE_START.m; }
  return t.d >= PASS_RULE_START.d;
}

function dateText_(w, d) {
  var t = dateParts_(w, d);
  return t.y + '-' + pad2_(t.m) + '-' + pad2_(t.d);
}

function periodText_(w) {
  var a = dateParts_(w, 0);
  var b = dateParts_(w, DAYS - 1);
  return (a.m) + '/' + pad2_(a.d) + ' ~ ' + (b.m) + '/' + pad2_(b.d);
}

function pad2_(n) {
  return (n < 10 ? '0' : '') + n;
}

/* ═══════════════════════ 값 정규화 ═══════════════════════ */

function toInt_(v) {
  var n = Number(v);
  if (!isFinite(n)) { return -1; }
  return Math.floor(n);
}

function inRange_(n, len) {
  return typeof n === 'number' && n >= 0 && n < len && Math.floor(n) === n;
}

function parseNumber_(v) {
  if (typeof v === 'number') { return isFinite(v) ? v : null; }
  if (typeof v === 'string') {
    /* 쉼표는 소수점으로도 천단위 구분으로도 쓰인다:
       '7,5' → 7.5 / '1,234' → 1234 (소수점이 없고 쉼표가 하나면 소수점으로 본다) */
    var s = v.replace(/\s/g, '');
    if (s === '') { return null; }
    var commas = s.split(',').length - 1;
    if (commas === 1 && s.indexOf('.') < 0) { s = s.replace(',', '.'); }
    else if (commas > 0) { s = s.replace(/,/g, ''); }
    var n = Number(s);
    return isFinite(n) ? n : null;
  }
  return null;
}

/**
 * 입력 거리 → 0 이상 숫자(소수 2자리) / null(빈칸)
 * 숫자가 아니면 undefined 를 돌려 오류로 처리한다.
 */
function parseKm_(v) {
  if (v === null || v === '' || typeof v === 'undefined') { return null; }
  var n = parseNumber_(v);
  if (n === null || n < 0) { return undefined; }
  if (n > MAX_KM) { return undefined; }   /* 상한 초과는 자르지 않고 거부 */
  return round2_(n);
}

function toNumOrNull_(v) {
  if (typeof v === 'number' && isFinite(v) && v >= 0) { return round2_(v); }
  if (typeof v === 'string' && v !== '') {
    var n = parseNumber_(v);
    if (n !== null && n >= 0) { return round2_(n); }
  }
  return null;
}

/** 오운완 표시 셀 값 → 불리언 (1 · '1' · true · 'TRUE' · 'Y') */
function parseFlag_(v) {
  if (v === true) { return true; }
  if (typeof v === 'number') { return isFinite(v) && v > 0; }
  var s = String(v === null || v === undefined ? '' : v).replace(/\s/g, '').toUpperCase();
  return (s === '1' || s === 'TRUE' || s === 'Y' || s === 'YES' || s === 'O' || s === '✓');
}

function round2_(n) {
  return Math.round(n * 100) / 100;
}

function describe_(e) {
  if (!e) { return '알 수 없는 오류'; }
  if (e.message) { return String(e.message); }
  return String(e);
}


/* ═══════════════════════ 인증 토큰 ═══════════════════════ */

/**
 * 토큰 = 이름키 + '.' + 만료epoch + '.' + SHA256(접두사+이름키+만료+저장된 PIN 해시)
 * PIN 을 바꾸면(초기화 후 재설정) 해시가 달라져 옛 토큰은 자동 무효가 된다.
 * 이름키에 '.' 가 들어가면 파싱이 깨지므로 발급·검증 모두 마지막 두 '.' 기준으로 나눈다.
 */
function sha256Hex_(text) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text);
  var out = '', i, b;
  for (i = 0; i < raw.length; i++) {
    b = raw[i];
    if (b < 0) { b += 256; }
    out += (b < 16 ? '0' : '') + b.toString(16);
  }
  return out;
}

function issueToken_(name, storedHash) {
  var exp = new Date().getTime() + TOKEN_TTL_MS;
  var key = personKey_(name);
  var sig = sha256Hex_(TOKEN_KEY_PREFIX + key + ':' + exp + ':' + storedHash);
  return key + '.' + exp + '.' + sig;
}

/** 토큰 검증 — 유효하면 참가자 이름, 아니면 '' */
function verifyToken_(ctx, token) {
  var t = String(token === undefined || token === null ? '' : token).trim();
  if (!t) { return ''; }
  var lastDot = t.lastIndexOf('.');
  var prevDot = lastDot > 0 ? t.lastIndexOf('.', lastDot - 1) : -1;
  if (prevDot <= 0) { return ''; }
  var key = t.slice(0, prevDot);
  var exp = Number(t.slice(prevDot + 1, lastDot));
  var sig = t.slice(lastDot + 1);
  if (!isFinite(exp) || exp < new Date().getTime()) { return ''; }
  var idx = findNameIndex_(ctx.people, key);
  if (idx < 0) { return ''; }
  var stored = pinHashOf_(ctx.pins, ctx.people[idx]);
  if (!stored) { return ''; }
  var expect = sha256Hex_(TOKEN_KEY_PREFIX + key + ':' + exp + ':' + stored);
  return (sig === expect) ? ctx.people[idx] : '';
}

/** pin 또는 token 중 하나로 본인 확인 (saveDay·usePass 공용) */
function checkPinOrToken_(ctx, name, pin, token) {
  if (token !== undefined && token !== null && String(token).trim() !== '') {
    if (verifyToken_(ctx, token) === name) { return { ok: true }; }
    return { ok: false, code: 'TOKEN_INVALID', error: '인증이 만료됐습니다. PIN을 다시 입력해 주세요.' };
  }
  return checkPin_(ctx, name, pin);
}

/**
 * addPerson·saveSettings·syncDash 의 자격증명 검사.
 * admin 키 / 유효 토큰 / (authName+pin) 중 하나가 맞으면 통과.
 * 자격증명이 왔는데 틀리면 거부. 아무것도 없으면 REQUIRE_AUTH_FOR_ADMIN_ACTIONS 설정에 따른다
 * (현재 프론트는 이 액션들에 자격증명을 보내지 않으므로 기본값 false = 기존 동작 유지).
 */
function checkAdminActionAuth_(req) {
  var hasCred = !!(req && ((req.token && String(req.token).trim() !== '')
    || (req.authName && String(req.authName).trim() !== '')
    || (req.admin !== undefined && req.admin !== null && String(req.admin) !== '')));
  if (!hasCred) {
    if (REQUIRE_AUTH_FOR_ADMIN_ACTIONS) {
      return { ok: false, code: 'AUTH_REQUIRED', error: '본인 PIN 인증 후 사용할 수 있습니다.' };
    }
    return { ok: true };
  }
  if (adminAllowed_(req)) { return { ok: true }; }
  try {
    var ctx = loadContext_();
    if (req.token && verifyToken_(ctx, req.token)) { return { ok: true }; }
    if (req.authName) {
      var nm = resolvePersonName_(ctx, req.authName, null);
      if (nm && checkPin_(ctx, nm, req.pin).ok) { return { ok: true }; }
    }
  } catch (e) {
    return { ok: false, error: describe_(e) };
  }
  return { ok: false, code: 'AUTH_INVALID', error: '인증 정보가 맞지 않습니다.' };
}

/** 운영자 PIN 초기화 — PIN_HASH 를 비워 본인이 새 PIN 을 설정할 수 있게 한다 */
function resetPinFor_(name, pIdx) {
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (eLock) {
    return { ok: false, error: '요청이 몰렸습니다. 잠시 후 다시 시도하세요.' };
  }
  try {
    var ctx = loadContext_();
    var nm = resolvePersonName_(ctx, name, pIdx);
    if (!nm) { return { ok: false, error: '참가자를 찾지 못했습니다.' }; }
    var row = ctx.pins.rowOf[personKey_(nm)];
    if (row) {
      ctx.pinSheet.getRange(row, 2).clearContent();
      ctx.pinSheet.getRange(row, 3).clearContent();
    }
    return {
      ok: true,
      name: nm,
      personIdx: findNameIndex_(ctx.people, nm),
      hasPin: false,
      serverTime: new Date().getTime()
    };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/* ═══════════════════════ PASS ═══════════════════════ */

/** '웹앱_PASS' 시트 확보 — 없으면 만들고 머리글을 적는다 */
function ensurePassSheet_(ss) {
  var sh = ss.getSheetByName(SHEET_PASS);
  var created = false;
  if (!sh) {
    try {
      sh = ss.insertSheet(SHEET_PASS);
      created = true;
    } catch (eCreate) {
      sh = ss.getSheetByName(SHEET_PASS);
    }
  }
  if (!sh) { throw new Error("'" + SHEET_PASS + "' 시트를 만들 수 없습니다."); }
  if (created || sh.getLastRow() < 1) {
    sh.getRange(1, 1, 1, PASS_HEADER.length).setValues([PASS_HEADER]);
    try { sh.setFrozenRows(1); } catch (e) {}
  }
  return sh;
}

/**
 * '웹앱_PASS' 표 읽기.
 * @return {{used:Object, countByWeek:Object}} "주차|이름키|요일" → true / "주차|이름키" → 횟수
 */
function readPassTable_(sh) {
  var t = { used: {}, countByWeek: {} };
  if (!sh) { return t; }
  var last = sh.getLastRow();
  if (last < 2) { return t; }
  var vals = sh.getRange(2, 1, last - 1, 3).getValues();
  var i, key, w, d, cellKey, weekKey;
  for (i = 0; i < vals.length; i++) {
    key = personKey_(cellText_(vals[i][0]));
    w = toInt_(vals[i][1]) - 1;
    d = toInt_(vals[i][2]);
    if (!key || !inRange_(w, WEEK_COUNT) || !inRange_(d, DAYS)) { continue; }
    cellKey = w + KEY_SEP + key + KEY_SEP + d;
    if (t.used[cellKey]) { continue; }   /* 중복 행은 한 번만 센다 */
    t.used[cellKey] = true;
    weekKey = w + KEY_SEP + key;
    t.countByWeek[weekKey] = (t.countByWeek[weekKey] || 0) + 1;
  }
  return t;
}

/** pass[13][N][7] 불리언 배열 */
function passFromTable_(ctx) {
  var out = [], w, p, d, key;
  for (w = 0; w < WEEK_COUNT; w++) {
    out.push([]);
    for (p = 0; p < ctx.people.length; p++) {
      key = personKey_(ctx.people[p]);
      var dd = [];
      for (d = 0; d < DAYS; d++) {
        dd.push(!!(ctx.passTable && ctx.passTable.used[w + KEY_SEP + key + KEY_SEP + d]));
      }
      out[w].push(dd);
    }
  }
  return out;
}

/**
 * PASS 사용 — 당일 11:59:59(KST)까지, 주 2회까지, 오운완 있는 날·이미 PASS 한 날은 불가.
 * 서버 시간으로 판정하므로 기기 시계 조작으로 마감을 넘길 수 없다.
 */
function usePass(weekIdx, personIdx, dayIdx, pin, token) {
  var w = toInt_(weekIdx);
  var p = toInt_(personIdx);
  var d = toInt_(dayIdx);
  if (!inRange_(w, WEEK_COUNT) || !inRange_(d, DAYS)) {
    return { ok: false, error: '잘못된 위치입니다.' };
  }
  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (eLock) {
    return { ok: false, error: '요청이 몰렸습니다. 잠시 후 다시 시도하세요.' };
  }
  try {
    var now = new Date().getTime();
    if (!isPassRuleDate_(w, d)) {
      return { ok: false, code: 'PASS_NOT_STARTED', error: 'PASS는 2026-12-18부터 사용할 수 있습니다.' };
    }
    if (dayStartMs_(w, d) !== kstTodayStartMs_(now)) {
      return { ok: false, code: 'PASS_NOT_TODAY', error: 'PASS는 당일에만 사용할 수 있습니다.' };
    }
    if (now > passDeadlineMs_(w, d)) {
      return { ok: false, code: 'PASS_DEADLINE', error: 'PASS 마감(11:59:59)이 지나 사용할 수 없습니다.' };
    }
    var ctx = loadContext_();
    if (!inRange_(p, ctx.people.length)) {
      return { ok: false, error: '잘못된 위치입니다.' };
    }
    var name = ctx.people[p];
    var pinCheck = checkPinOrToken_(ctx, name, pin, token);
    if (!pinCheck.ok) { return pinCheck; }

    var key = personKey_(name);
    if (ctx.passTable.used[w + KEY_SEP + key + KEY_SEP + d]) {
      return { ok: false, code: 'PASS_ALREADY', error: '오늘은 이미 PASS를 사용했습니다.' };
    }
    var usedCount = ctx.passTable.countByWeek[w + KEY_SEP + key] || 0;
    if (usedCount >= PASS_WEEK_LIMIT) {
      return { ok: false, code: 'PASS_LIMIT', error: '이번 주 PASS ' + PASS_WEEK_LIMIT + '회를 모두 사용했습니다.' };
    }
    /* 오운완 있는 날은 PASS 불필요 — 거리 0km 초과 또는 기타운동 표시 */
    var row = dailyRowOf_(ctx.dtable, w, name);
    if (row) {
      var rec = ctx.dtable.raw[row - DAILY_FIRST_ROW];
      var v = rec ? toNumOrNull_(rec[DAY_COL_START - 1 + d]) : null;
      var owMark = rec ? parseFlag_(rec[COL_OW_START - 1 + d]) : false;
      if ((v !== null && v > 0) || owMark) {
        return { ok: false, code: 'PASS_HAS_OWUNWAN', error: '오늘은 오운완이 있어 PASS가 필요 없습니다.' };
      }
    }

    var stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
    var nextRow = Math.max(ctx.passSheet.getLastRow() + 1, 2);
    ctx.passSheet.getRange(nextRow, 1, 1, PASS_HEADER.length)
      .setValues([[name, w + 1, d, dateText_(w, d), stamp]]);
    return {
      ok: true,
      weekIdx: w,
      personIdx: p,
      dayIdx: d,
      passUsed: usedCount + 1,
      passLeft: PASS_WEEK_LIMIT - usedCount - 1,
      serverTime: now
    };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/* ═══════════════════════ 마감 후 정정 (운영자) ═══════════════════════ */

/** '웹앱_정정로그' 시트 확보 */
function ensureLogSheet_(ss) {
  var sh = ss.getSheetByName(SHEET_LOG);
  var created = false;
  if (!sh) {
    try {
      sh = ss.insertSheet(SHEET_LOG);
      created = true;
    } catch (eCreate) {
      sh = ss.getSheetByName(SHEET_LOG);
    }
  }
  if (!sh) { throw new Error("'" + SHEET_LOG + "' 시트를 만들 수 없습니다."); }
  if (created || sh.getLastRow() < 1) {
    sh.getRange(1, 1, 1, LOG_HEADER.length).setValues([LOG_HEADER]);
    try { sh.setFrozenRows(1); } catch (e) {}
  }
  return sh;
}

/**
 * 마감 후 정정 — 관리자 키가 있을 때만 handleAction_ 에서 호출된다.
 * {weekIdx, personIdx|name, dayIdx, value, owunwan, reason, admin}
 * 기존 값·정정 값·사유를 '웹앱_정정로그'에 남기고 일별 시트·대시보드에 반영한다.
 */
function correctDay(req) {
  var w = toInt_(req.weekIdx);
  var d = toInt_(req.dayIdx);
  if (!inRange_(w, WEEK_COUNT) || !inRange_(d, DAYS)) {
    return { ok: false, error: '잘못된 위치입니다.' };
  }
  var reason = String(req.reason === undefined || req.reason === null ? '' : req.reason).trim();
  if (!reason) {
    return { ok: false, code: 'REASON_REQUIRED', error: '정정 사유를 입력하세요.' };
  }
  var ow = parseFlag_(req.owunwan);
  var v = parseKm_(typeof req.value === 'undefined' ? null : req.value);
  if (v === undefined) {
    return { ok: false, code: 'VALUE_INVALID', error: '0 이상 ' + MAX_KM + ' 이하의 숫자만 입력할 수 있습니다.' };
  }
  if (ow && v === null) { v = 0; }
  if (isFutureDate_(w, d)) {
    return { ok: false, code: 'FUTURE_DATE', error: '미래 날짜는 정정할 수 없습니다.' };
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (eLock) {
    return { ok: false, error: '요청이 몰렸습니다. 잠시 후 다시 시도하세요.' };
  }
  try {
    var ctx = loadContext_();
    var name = resolvePersonName_(ctx, req.name, req.personIdx);
    if (!name) { return { ok: false, error: '참가자를 찾지 못했습니다.' }; }
    var p = findNameIndex_(ctx.people, name);
    var row = dailyRowOf_(ctx.dtable, w, name);
    if (!row) { return { ok: false, error: '시트에서 해당 참가자 행을 찾지 못했습니다.' }; }

    var rec = ctx.dtable.raw[row - DAILY_FIRST_ROW];
    var oldV = rec ? toNumOrNull_(rec[DAY_COL_START - 1 + d]) : null;
    var oldOw = rec ? parseFlag_(rec[COL_OW_START - 1 + d]) : false;

    var cell = ctx.daily.getRange(row, DAY_COL_START + d);
    if (v === null) { cell.clearContent(); } else { cell.setValue(v); }
    var owCell = ctx.daily.getRange(row, COL_OW_START + d);
    if (ow) { owCell.setValue(OW_MARK); } else { owCell.clearContent(); }
    var stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
    ctx.daily.getRange(row, COL_UPDATED).setValue(stamp);

    var week = readWeekRow_(ctx.daily, row);
    ctx.daily.getRange(row, COL_WEEK_SUM).setValue(week.any ? week.sum : '');
    writeDashCell_(ctx, w, p, week);

    var logSheet = ensureLogSheet_(ctx.ss);
    var nextRow = Math.max(logSheet.getLastRow() + 1, 2);
    logSheet.getRange(nextRow, 1, 1, LOG_HEADER.length).setValues([[
      stamp, name, w + 1, dateText_(w, d),
      (oldV === null ? '' : oldV), oldOw ? 1 : 0,
      (v === null ? '' : v), ow ? 1 : 0,
      reason
    ]]);

    return {
      ok: true,
      weekIdx: w,
      personIdx: p,
      dayIdx: d,
      name: name,
      oldValue: oldV,
      value: v,
      owunwan: ow,
      sum: week.sum,
      ow: week.ow,
      serverTime: new Date().getTime()
    };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/* ═══════════════════════ 사진 전용 · 무료 OCR (v5) ═══════════════════════ */

/** Google Drive 고급 서비스(Drive API) 사용 가능 여부 */
function driveServiceEnabled_() {
  try {
    return !!(typeof Drive !== 'undefined' && Drive && Drive.Files);
  } catch (e) {
    return false;
  }
}

/** Drive 폴더 '오사카챌린지_인증사진' 확보(없으면 생성). 공개 공유는 하지 않는다. */
function getOrCreatePhotoFolder_() {
  var it = DriveApp.getFoldersByName(PHOTO_FOLDER_NAME);
  if (it.hasNext()) { return it.next(); }
  return DriveApp.createFolder(PHOTO_FOLDER_NAME);
}

/** 사진 원본을 Drive 폴더에 저장(소유자 비공개 · 링크 공개 안 함) */
function savePhotoToDrive_(bytes, mimeType, fileName) {
  var folder = getOrCreatePhotoFolder_();
  var blob = Utilities.newBlob(bytes, mimeType, fileName);
  var file = folder.createFile(blob);
  return { id: file.getId(), url: file.getUrl() };
}

/**
 * Google Drive 고급 서비스로 이미지 → 임시 Google 문서 OCR → 텍스트 추출 → 임시 문서 휴지통.
 * v2(Drive.Files.insert + ocr:true) / v3(Drive.Files.create) 둘 다 지원한다.
 * 임시 문서는 성공·실패와 무관하게 finally 에서 반드시 휴지통으로 보낸다.
 * @return {{ok:boolean, text:string, error:string}}
 */
function runDriveOcr_(blob, fileName) {
  if (!driveServiceEnabled_()) {
    return { ok: false, text: '', error: 'Google Drive 고급 서비스(Drive API)가 켜져 있지 않습니다. Apps Script 편집기 → 서비스에서 Drive API를 추가해 주세요.' };
  }
  var usedV2 = (typeof Drive.Files.insert === 'function');
  var tempId = '';
  var text = '';
  try {
    var created;
    if (usedV2) {
      /* Drive API v2 는 resource.mimeType 을 '입력 파일'의 MIME 타입으로 본다.
         v2 에서 application/vnd.google-apps.document 를 넘기면 OCR 불가로 거절된다.
         실제 이미지 타입을 넘기고 ocr:true 옵션이 문서 변환+OCR 을 수행한다. */
      var v2Mime = (blob && typeof blob.getContentType === 'function' && blob.getContentType()) ? String(blob.getContentType()) : 'image/jpeg';
      created = Drive.Files.insert({ title: 'ocr-' + (fileName || 'photo'), mimeType: v2Mime }, blob, { ocr: true, ocrLanguage: 'ko' });
    } else if (typeof Drive.Files.create === 'function') {
      /* Drive API v3 는 resource.mimeType 이 '출력' MIME 타입이다. */
      created = Drive.Files.create({ name: 'ocr-' + (fileName || 'photo'), mimeType: 'application/vnd.google-apps.document' }, blob, { ocrLanguage: 'ko' });
    } else {
      return { ok: false, text: '', error: 'Google Drive 고급 서비스(Drive API)를 찾지 못했습니다.' };
    }
    tempId = (created && created.id) ? String(created.id) : '';
    if (!tempId) {
      return { ok: false, text: '', error: 'OCR 임시 문서를 만들지 못했습니다.' };
    }
    try {
      text = DocumentApp.openById(tempId).getBody().getText() || '';
    } catch (eRead) {
      /* OCR 문서가 아직 준비되지 않은 경우 잠시 후 한 번 더 시도 */
      Utilities.sleep(800);
      text = DocumentApp.openById(tempId).getBody().getText() || '';
    }
    return { ok: true, text: String(text), error: '' };
  } catch (e) {
    return { ok: false, text: '', error: 'OCR 실패: ' + describe_(e) };
  } finally {
    if (tempId) {
      try {
        if (usedV2 && typeof Drive.Files.trash === 'function') { Drive.Files.trash(tempId); }
        else if (typeof Drive.Files.update === 'function') { Drive.Files.update({ trashed: true }, tempId); }
        else if (typeof Drive.Files.remove === 'function') { Drive.Files.remove(tempId); }
        else if (typeof Drive.Files.trash === 'function') { Drive.Files.trash(tempId); }
      } catch (eTrash) { /* 휴지통 실패는 무시 */ }
    }
  }
}

/* ── OCR 텍스트 판독 (순수 함수 · 순수 ES5 · GAS 의존 없음) ── */

/** OCR 원문 정리 — 특수 공백·중복 공백·빈 줄 정리 */
function ocrNormalizeText_(rawText) {
  var s = String(rawText === null || rawText === undefined ? '' : rawText);
  s = s.replace(/\u00a0/g, ' ');
  s = s.replace(/\r\n?/g, '\n');
  s = s.replace(/[ \t]+/g, ' ');
  s = s.replace(/\n{2,}/g, '\n');
  return s.replace(/^\s+|\s+$/g, '');
}

/** OCR 숫자 토큰 보정 — O/o → 0, I/l/| → 1, 쉼표 → 소수점. 숫자가 아니면 null */
function ocrToNumber_(tok) {
  var s = String(tok === null || tok === undefined ? '' : tok);
  s = s.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1').replace(/,/g, '.');
  var parts = s.split('.');
  if (parts.length > 2) { s = parts[0] + '.' + parts.slice(1).join(''); }
  var n = Number(s);
  return isFinite(n) ? n : null;
}

/** 후보 목록에 값 추가 — 같은 값은 더 높은 점수만 남긴다 */
function ocrAddCandidate_(list, scoreOf, value, score) {
  if (value === null || !isFinite(value)) { return; }
  var rv = Math.round(value * 100) / 100;
  var key = String(rv);
  if (!scoreOf.hasOwnProperty(key)) {
    scoreOf[key] = score;
    list.push({ value: rv, score: score });
    return;
  }
  if (score > scoreOf[key]) {
    scoreOf[key] = score;
    var i;
    for (i = 0; i < list.length; i++) {
      if (String(list[i].value) === key) { list[i].score = score; break; }
    }
  }
}

/** 후보 정렬 — 점수 높은 순, 같으면 값 오름차순 */
function ocrSortCandidates_(list) {
  list.sort(function (a, b) {
    if (b.score !== a.score) { return b.score - a.score; }
    return a.value - b.value;
  });
  return list;
}

/** 거리(km) 후보 추출 — '5.12 km' · '5,12km' · '거리 5.12' 등. 0 < km <= 200 */
function ocrExtractKm_(text) {
  var list = [], scoreOf = {}, m, n, score;
  var reKm = /(\d[\dOoIl|]*(?:[.,]\d[\dOoIl|]*)?)\s*(?:km|kms|krn|k[mrn]|킬로미터|킬로|키로|kilometers?|kilometres?|kilo)(?![가-힣a-zA-Z])/gi;
  while ((m = reKm.exec(text)) !== null) {
    n = ocrToNumber_(m[1]);
    if (n === null || !(n > 0) || n > 200) { continue; }
    score = 3;
    if (/[.,]/.test(m[1])) { score += 1; }
    if (!/[OoIl|]/.test(m[1])) { score += 1; }
    ocrAddCandidate_(list, scoreOf, n, score);
  }
  /* '거리 5.12' 라벨 뒤 숫자 — 단, '거리 95 bpm'(심박수)처럼 다른 단위 숫자는 거리로 보지 않는다 */
  var reDist = /(?:거리|distance|dist\.?)\s*[:：]?\s*(\d[\dOoIl|]*(?:[.,]\d[\dOoIl|]*)?)(?![\d.,])(?!\s*(?:bpm|kcal|spm|분|시간|초|회|%|bpm|ms|sec|심박|칼로리|케이던스))/gi;
  while ((m = reDist.exec(text)) !== null) {
    n = ocrToNumber_(m[1]);
    if (n === null || !(n > 0) || n > 200) { continue; }
    score = 2;
    if (/[.,]/.test(m[1])) { score += 1; }
    ocrAddCandidate_(list, scoreOf, n, score);
  }
  return ocrSortCandidates_(list);
}

/**
 * 시계 시각 제거 — '오전 10:57' · '오후 12:24' · 'AM 10:57' · 날짜 바로 뒤 '10:57' 은 운동 시간이 아니다.
 * (운동 화면의 날짜 줄에 붙는 현재 시각이 MM:SS 운동 시간으로 오인식되는 것을 막는다)
 */
function ocrStripClockTimes_(text) {
  var s = String(text === null || text === undefined ? '' : text);
  /* 오전/오후 10:57 · 오전 10시 57분 */
  s = s.replace(/(?:오전|오후)\s*\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2})?/g, ' ');
  s = s.replace(/(?:오전|오후)\s*\d{1,2}\s*시(?:\s*\d{1,2}\s*분)?/g, ' ');
  /* AM/PM 10:57 · 10:57 AM */
  s = s.replace(/(?:am|pm|a\.m\.|p\.m\.)\.?\s*\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2})?/gi, ' ');
  s = s.replace(/\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)\.?/gi, ' ');
  /* 날짜 바로 뒤 시각 — '2026-12-26 10:57' · '2026년 12월 26일 (토) 10:57' · '12월 26일 @ 10:57' */
  s = s.replace(/((?:\d{4}\s*(?:년|[.\-\/])\s*)?\d{1,2}\s*(?:월|[.\-\/])\s*\d{1,2}\s*일?(?:\s*\([가-힣A-Za-z·.]{1,4}\))?)\s*(?:@|·|-|,)?\s*\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2})?/g, '$1 ');
  return s;
}

/** 초 → 표시용 시간 문자열 ('34분 55초' · '1시간 52분 48초' · '35분' · '1시간') */
function ocrFormatDuration_(secs) {
  var total = Math.round(Number(secs));
  if (!isFinite(total) || total < 0) { return ''; }
  var h = Math.floor(total / 3600);
  var mm = Math.floor((total % 3600) / 60);
  var ss = total % 60;
  var out = '';
  if (h > 0) {
    out += h + '시간';
    if (mm > 0) { out += ' ' + mm + '분'; }
    if (ss > 0) { out += ' ' + ss + '초'; }
    return out;
  }
  if (mm > 0) { out += mm + '분'; }
  if (ss > 0) { out += (out ? ' ' : '') + ss + '초'; }
  return out || '0초';
}

/** 시간 후보 추가 — value=분(정수 반올림, 기존 후보 호환) · seconds=정확한 초 · text=표시 문자열 */
function ocrAddTimeCandidate_(list, scoreOf, seconds, score, sourceText) {
  var secs = Math.round(Number(seconds));
  if (!isFinite(secs) || secs < 1) { return; }
  var minsRounded = Math.round(secs / 60);
  if (minsRounded < 1 || minsRounded > 600) { return; }
  var key = String(minsRounded);
  var text = sourceText || ocrFormatDuration_(secs);
  if (!scoreOf.hasOwnProperty(key)) {
    scoreOf[key] = score;
    list.push({ value: minsRounded, score: score, seconds: secs, text: text });
    return;
  }
  if (score > scoreOf[key]) {
    scoreOf[key] = score;
    var i;
    for (i = 0; i < list.length; i++) {
      if (String(list[i].value) === key) {
        list[i].score = score;
        list[i].seconds = secs;
        list[i].text = text;
        break;
      }
    }
  }
}

/** 페이스 문맥('12:07 /km' · "06'56\" /km" · '평균 페이스 12:07')인지 — 시간 후보에서 제외 */
function ocrIsPaceMatch_(before, after) {
  var b = String(before || ''), a = String(after || '');
  if (/^\s*(?:\/\s*|per\s*)?km(?![a-zA-Z])/i.test(a)) { return true; }
  if (/^\s*["'′’″]\s*(?:\/\s*)?(?:per\s*)?km(?![a-zA-Z])/i.test(a)) { return true; }
  if (/(?:페이스|pace|配速)\s*[:：]?\s*$/i.test(b)) { return true; }
  return false;
}

/**
 * 운동 시간(분) 후보 추출.
 *  · 인정 표기: '35분' · '34분 55초' · '1시간 5분' · 'H:MM:SS' · 'MM:SS' · '35 min' · '1시간'
 *  · 제외: 맨숫자 m('30 m' = 미터/고도) · 오전/오후·AM/PM 시계 시각 · 'MM:SS /km' 페이스
 * 후보 항목: { value: 분(정수 반올림), score, seconds: 정확한 초, text: '34분 55초' }
 */
function ocrExtractMinutes_(text) {
  var s = ocrStripClockTimes_(text);
  var list = [], scoreOf = {}, m, v, h, mm, ss, end, before, after;
  var reHm = /(\d[\dOoIl|]*)\s*(?:시간|hours?|hrs?)(?![가-힣a-zA-Z])\s*(\d[\dOoIl|]*)\s*(?:분|minutes?|mins?)(?![가-힣a-zA-Z])(?:\s*(\d[\dOoIl|]*)\s*초)?/gi;
  while ((m = reHm.exec(s)) !== null) {
    h = ocrToNumber_(m[1]); mm = ocrToNumber_(m[2]);
    if (h === null || mm === null) { continue; }
    ss = (m[3] === undefined) ? 0 : ocrToNumber_(m[3]);
    if (ss === null) { ss = 0; }
    v = Math.round(h * 3600 + mm * 60 + ss);
    if (v >= 60 && v <= 36000) { ocrAddTimeCandidate_(list, scoreOf, v, 5, ''); }
  }
  var reH = /(\d[\dOoIl|]*)\s*(?:시간|hours?|hrs?)(?![가-힣a-zA-Z])/gi;
  while ((m = reH.exec(s)) !== null) {
    h = ocrToNumber_(m[1]);
    if (h === null) { continue; }
    v = Math.round(h * 3600);
    if (v >= 60 && v <= 36000) { ocrAddTimeCandidate_(list, scoreOf, v, 3, ''); }
  }
  var reMinSec = /(\d[\dOoIl|]*)\s*분\s*(\d[\dOoIl|]*)\s*초/g;
  while ((m = reMinSec.exec(s)) !== null) {
    mm = ocrToNumber_(m[1]); ss = ocrToNumber_(m[2]);
    if (mm === null || ss === null) { continue; }
    v = Math.round(mm * 60 + ss);
    if (v >= 1 && v <= 36000) { ocrAddTimeCandidate_(list, scoreOf, v, 4, ''); }
  }
  var reMin = /(\d[\dOoIl|]*)\s*(?:분|minutes?|mins?)(?![가-힣a-zA-Z])/gi;
  while ((m = reMin.exec(s)) !== null) {
    v = ocrToNumber_(m[1]);
    if (v === null) { continue; }
    if (v >= 1 && v <= 600) { ocrAddTimeCandidate_(list, scoreOf, Math.round(v * 60), 3, ''); }
  }
  /* H:MM:SS / HH:MM:SS — 한 자리 시간(1:52:48)도 인정, MM:SS 보다 우선(점수 4 > 2) */
  var reHms = /(?:^|[^\d:])(\d{1,2})\s*:\s*(\d{2})\s*:\s*(\d{2})(?=$|[^\d:])/g;
  while ((m = reHms.exec(s)) !== null) {
    h = Number(m[1]); mm = Number(m[2]); ss = Number(m[3]);
    if (!(mm < 60 && ss < 60)) { continue; }
    v = h * 3600 + mm * 60 + ss;
    if (v >= 1 && v <= 36000) { ocrAddTimeCandidate_(list, scoreOf, v, 4, ''); }
  }
  var reMs = /(?:^|[^\d:])(\d{1,3})\s*:\s*(\d{2})(?=$|[^\d:])/g;
  while ((m = reMs.exec(s)) !== null) {
    mm = Number(m[1]); ss = Number(m[2]);
    if (!(ss < 60) || mm < 1) { continue; }
    end = m.index + m[0].length;
    after = s.slice(end, end + 14);
    before = s.slice(Math.max(0, m.index - 18), m.index + 1);
    if (ocrIsPaceMatch_(before, after)) { continue; }
    v = mm * 60 + ss;
    if (v >= 1 && v <= 36000) { ocrAddTimeCandidate_(list, scoreOf, v, 2, ''); }
  }
  return ocrSortCandidates_(list);
}

/** 달력 날짜 유효성 (y 가 null 이면 월·일만 검사) */
function ocrValidYmd_(y, m, d) {
  if (!(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) { return false; }
  if (y === null) { return true; }
  var t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** OCR 원문에서 날짜 추출 — YYYY.MM.DD / YYYY-MM-DD / YYYY년 MM월 DD일 / MM월 DD일 / M/D */
function ocrExtractDate_(text, expectedYmd) {
  var ey = null;
  if (expectedYmd && /^\d{4}-\d{2}-\d{2}$/.test(expectedYmd)) {
    ey = Number(expectedYmd.slice(0, 4));
  }
  if (ey === null) {
    var kt = new Date(new Date().getTime() + KST_OFFSET_MS);
    ey = kt.getUTCFullYear();
  }
  var m, y, mo, dd;
  var reYmd = /(\d{4})\s*[.\-\/년]\s*(\d{1,2})\s*[.\-\/월]\s*(\d{1,2})\s*일?/;
  if ((m = reYmd.exec(text)) !== null) {
    y = Number(m[1]); mo = Number(m[2]); dd = Number(m[3]);
    if (ocrValidYmd_(y, mo, dd)) { return { ymd: y + '-' + pad2_(mo) + '-' + pad2_(dd), hasYear: true, text: m[0] }; }
  }
  var reMd = /(\d{1,2})\s*월\s*(\d{1,2})\s*일/;
  if ((m = reMd.exec(text)) !== null) {
    mo = Number(m[1]); dd = Number(m[2]);
    if (ocrValidYmd_(null, mo, dd)) { return { ymd: ey + '-' + pad2_(mo) + '-' + pad2_(dd), hasYear: false, text: m[0] }; }
  }
  var reSlash = /(?:^|[^\d])(\d{1,2})\s*\/\s*(\d{1,2})(?:[^\d]|$)/;
  if ((m = reSlash.exec(text)) !== null) {
    mo = Number(m[1]); dd = Number(m[2]);
    if (mo >= 1 && mo <= 12 && dd >= 1 && dd <= 31 && ocrValidYmd_(null, mo, dd)) {
      return { ymd: ey + '-' + pad2_(mo) + '-' + pad2_(dd), hasYear: false, text: m[0] };
    }
  }
  return { ymd: '', hasYear: false, text: '' };
}

/**
 * OCR 원문 → 거리·시간·날짜 후보, 신뢰도, 3요소 필수 검증 결과(v5.1).
 *  · 달리기(run): 날짜(선택한 날짜와 일치) + 거리(km) + 시간 모두 필수 → validationOk
 *  · 기타운동(cross: stairs/heaven/bike): 날짜(일치) + 시간(30분 이상) 필수, 거리는 있으면 표시(선택)
 *  · missingFields 예: ['날짜'] · ['날짜 불일치'] · ['거리'] · ['시간'] · ['시간 30분 이상']
 * @param {string} rawText OCR 원문
 * @param {string=} sport 선택된 운동 종류 키 (run / stairs / heaven / bike). 비우면 sportGuess 로 판정
 * @param {string=} expectedYmd 선택한 날짜 'YYYY-MM-DD' (날짜 불일치 판정용)
 * @return {{sportGuess:string, effectiveSport:string, kmCandidates:Array, detectedKm:number,
 *   minutesCandidates:Array, detectedMinutes:number, detectedTimeSeconds:number, detectedTimeText:string,
 *   detectedDate:string, detectedDateText:string, dateMismatch:boolean,
 *   hasDate:boolean, hasDistance:boolean, hasTime:boolean, missingFields:Array, validationOk:boolean,
 *   confidence:string, ocrTextSnippet:string}}
 */
function parseRunningText_(rawText, sport, expectedYmd) {
  var text = ocrNormalizeText_(rawText);
  var isCrossSelected = !!SPORT_CROSS_KEYS[sport];
  var kmList = ocrExtractKm_(text);
  var minList = ocrExtractMinutes_(text);
  var dateInfo = ocrExtractDate_(text, expectedYmd);
  var detectedDate = dateInfo.ymd || '';
  var detectedDateText = dateInfo.text || '';
  var dateMismatch = !!(detectedDate && expectedYmd && detectedDate !== expectedYmd);
  var kmCandidates = [], minutesCandidates = [], i;
  for (i = 0; i < kmList.length; i++) { kmCandidates.push(kmList[i].value); }
  for (i = 0; i < minList.length; i++) { minutesCandidates.push(minList[i].value); }
  var detectedKm = kmList.length ? kmList[0].value : null;
  var detectedMinutes = minList.length ? minList[0].value : null;
  var detectedTimeSeconds = minList.length ? minList[0].seconds : null;
  var detectedTimeText = minList.length ? (minList[0].text || ocrFormatDuration_(minList[0].seconds)) : '';

  var crossWord = /(계단|천국의|자전거|실내|스텝|stairs?|stepmill|climb|cycling|bike|사이클)/i.test(text);
  var runWord = /(달리기|러닝|런닝|running|\brun\b)/i.test(text);
  var hasKm = kmList.length > 0, hasMin = minList.length > 0;
  var sportGuess;
  if (crossWord && !runWord) { sportGuess = 'cross'; }
  else if (runWord && !crossWord) { sportGuess = 'run'; }
  else if (hasKm && (!crossWord || !hasMin)) { sportGuess = 'run'; }
  else if (hasMin && (crossWord || !hasKm)) { sportGuess = 'cross'; }
  else if (isCrossSelected) { sportGuess = 'cross'; }
  else { sportGuess = 'run'; }

  var hasDate = !!detectedDate;
  var hasDistance = hasKm;
  var hasTime = hasMin;
  var effectiveSport;
  if (sport === 'run' || isCrossSelected) { effectiveSport = isCrossSelected ? 'cross' : 'run'; }
  else { effectiveSport = (sportGuess === 'cross') ? 'cross' : 'run'; }
  var missingFields = [];
  if (!hasDate) { missingFields.push('날짜'); }
  else if (dateMismatch) { missingFields.push('날짜 불일치'); }
  if (effectiveSport === 'cross') {
    if (!hasTime) { missingFields.push('시간'); }
    /* 기타운동 최소 30분 = 1800초 */
    else if (detectedTimeSeconds !== null && detectedTimeSeconds < 1800) { missingFields.push('시간 30분 이상'); }
  } else {
    if (!hasDistance) { missingFields.push('거리'); }
    if (!hasTime) { missingFields.push('시간'); }
  }
  var validationOk = missingFields.length === 0;

  var primary = (sportGuess === 'cross') ? minList : kmList;
  var confidence;
  if (!primary.length) {
    confidence = 'low';
  } else {
    var strong = primary[0].score >= 3;
    if (!strong) { confidence = dateMismatch ? 'low' : 'medium'; }
    else if (dateMismatch) { confidence = 'medium'; }
    else { confidence = (primary.length <= 2) ? 'high' : 'medium'; }
  }

  var snippet = text.replace(/\n/g, ' ').replace(/\s+/g, ' ');
  if (snippet.length > 300) { snippet = snippet.slice(0, 300); }
  return {
    sportGuess: sportGuess,
    effectiveSport: effectiveSport,
    kmCandidates: kmCandidates,
    detectedKm: detectedKm,
    minutesCandidates: minutesCandidates,
    detectedMinutes: detectedMinutes,
    detectedTimeSeconds: detectedTimeSeconds,
    detectedTimeText: detectedTimeText,
    detectedDate: detectedDate,
    detectedDateText: detectedDateText,
    dateMismatch: dateMismatch,
    hasDate: hasDate,
    hasDistance: hasDistance,
    hasTime: hasTime,
    missingFields: missingFields,
    validationOk: validationOk,
    confidence: confidence,
    ocrTextSnippet: snippet
  };
}

/* ── OCR 끝 ── */

/** 대기 중인 사진 판독 메타 읽기 (TTL 지난 키는 삭제하고 null) */
function readPhotoPending_(photoId) {
  var props = PropertiesService.getScriptProperties();
  var key = PHOTO_PENDING_PREFIX + photoId;
  var raw = props.getProperty(key);
  if (!raw) { return null; }
  var meta = null;
  try { meta = JSON.parse(raw); } catch (e) { meta = null; }
  if (!meta || !meta.photoId) {
    try { props.deleteProperty(key); } catch (eD) {}
    return null;
  }
  var ts = Number(meta.ts);
  if (!isFinite(ts) || (new Date().getTime() - ts) > PHOTO_PENDING_TTL_MS) {
    try { props.deleteProperty(key); } catch (eD2) {}
    return null;
  }
  return meta;
}

/** 확정·재사용 방지 — 대기 키 삭제 */
function consumePhotoPending_(photoId) {
  try { PropertiesService.getScriptProperties().deleteProperty(PHOTO_PENDING_PREFIX + photoId); } catch (e) {}
}

/** 사진 전용 모드에서 saveDay 로 들어온 요청에 유효한 photoId 가 있는지 검사 */
function photoPendingForSave_(req) {
  var deny = { ok: false, code: 'PHOTO_ONLY', error: '사진 인증 전용 모드입니다. 사진을 올려 자동 판독으로 기록해 주세요.' };
  var photoId = String(req && req.photoId !== undefined && req.photoId !== null ? req.photoId : '').trim();
  if (!photoId) { return deny; }
  var meta = readPhotoPending_(photoId);
  var w = toInt_(req.weekIdx), p = toInt_(req.personIdx), d = toInt_(req.dayIdx);
  if (!meta || meta.w !== w || meta.p !== p || meta.d !== d) { return deny; }
  /* v5.1 3요소 필수 — saveDay 우회 경로도 같은 규칙을 강제한다 */
  var gate = photoRequirementGate_(meta, req.sport, w, d);
  if (!gate.ok) { return gate; }
  return { ok: true, photoId: photoId };
}

/**
 * 3요소 필수 검증(v5.1) — 클라이언트와 별개로 서버에서 강제한다.
 *  · 달리기(run): 날짜(선택한 날짜와 일치) + 거리(km) + 시간
 *  · 기타운동(stairs·heaven·bike): 날짜(일치) + 시간(30분 이상), 거리는 필수 아님
 * @return {{ok:boolean, code:string=, error:string=}}
 */
function photoRequirementGate_(meta, sport, w, d) {
  var parsed = (meta && meta.parsed) ? meta.parsed : {};
  var expectedYmd = dateText_(w, d);
  var detectedDate = String((meta && meta.detectedDate) || parsed.detectedDate || '');
  var dateMismatch = !!((meta && meta.dateMismatch) || parsed.dateMismatch);
  if (detectedDate && detectedDate !== expectedYmd) { dateMismatch = true; }
  var kmList = (meta && meta.kmCandidates) ? meta.kmCandidates : (parsed.kmCandidates || []);
  var minList = (meta && meta.minutesCandidates) ? meta.minutesCandidates : (parsed.minutesCandidates || []);
  var hasDate = !!detectedDate;
  var hasDistance = kmList.length > 0;
  var hasTime = minList.length > 0;
  var timeSecs = null;
  if (meta && typeof meta.detectedTimeSeconds === 'number' && isFinite(meta.detectedTimeSeconds)) { timeSecs = meta.detectedTimeSeconds; }
  else if (parsed && typeof parsed.detectedTimeSeconds === 'number' && isFinite(parsed.detectedTimeSeconds)) { timeSecs = parsed.detectedTimeSeconds; }
  if (timeSecs === null && hasTime) { timeSecs = Number(minList[0]) * 60; }
  var isCross = !!SPORT_CROSS_KEYS[sport];
  if (!hasDate) {
    return { ok: false, code: 'DATE_REQUIRED', error: '사진에서 날짜를 확인하지 못했습니다. 날짜·거리·시간이 모두 보이는 사진으로 다시 올려 주세요.' };
  }
  if (dateMismatch) {
    return { ok: false, code: 'DATE_MISMATCH', error: '사진 속 날짜가 선택한 날짜와 다릅니다. 당일 사진으로 다시 올려 주세요.' };
  }
  if (isCross) {
    if (!hasTime) {
      return { ok: false, code: 'TIME_REQUIRED', error: '사진에서 운동 시간을 확인하지 못했습니다. 날짜와 시간(30분 이상)이 보이는 사진으로 다시 올려 주세요.' };
    }
    if (!(timeSecs >= 1800)) {
      return { ok: false, code: 'TIME_REQUIRED', error: '기타운동은 사진 속 운동 시간이 30분 이상이어야 합니다. 30분 이상 기록된 사진으로 다시 올려 주세요.' };
    }
  } else {
    if (!hasDistance) {
      return { ok: false, code: 'DISTANCE_REQUIRED', error: '사진에서 거리(km)를 확인하지 못했습니다. 날짜·거리·시간이 모두 보이는 사진으로 다시 올려 주세요.' };
    }
    if (!hasTime) {
      return { ok: false, code: 'TIME_REQUIRED', error: '사진에서 운동 시간을 확인하지 못했습니다. 날짜·거리·시간이 모두 보이는 사진으로 다시 올려 주세요.' };
    }
  }
  return { ok: true };
}

/** '웹앱_사진인증로그' 시트 확보 */
function ensurePhotoLogSheet_(ss) {
  var sh = ss.getSheetByName(SHEET_PHOTO_LOG);
  var created = false;
  if (!sh) {
    try {
      sh = ss.insertSheet(SHEET_PHOTO_LOG);
      created = true;
    } catch (eCreate) {
      sh = ss.getSheetByName(SHEET_PHOTO_LOG);
    }
  }
  if (!sh) { throw new Error("'" + SHEET_PHOTO_LOG + "' 시트를 만들 수 없습니다."); }
  if (created || sh.getLastRow() < 1) {
    sh.getRange(1, 1, 1, PHOTO_LOG_HEADER.length).setValues([PHOTO_LOG_HEADER]);
    try { sh.setFrozenRows(1); } catch (e) {}
  }
  return sh;
}

/** '웹앱_사진인증로그' 한 줄 append */
function appendPhotoLog_(ss, o) {
  var sh = ensurePhotoLogSheet_(ss);
  var stamp = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm:ss');
  var rowVals = [
    stamp,
    o.name || '',
    (o.w + 1),
    DOW[o.d],
    dateText_(o.w, o.d),
    SPORT_NAMES_KO[o.sport] || o.sport || '',
    o.savedText || '',
    o.photoId || '',
    o.photoUrl || '',
    o.status || '',
    String(o.snippet || '').slice(0, 300),
    String(o.memo || '').slice(0, 100)
  ];
  var next = Math.max(sh.getLastRow() + 1, 2);
  sh.getRange(next, 1, 1, PHOTO_LOG_HEADER.length).setValues([rowVals]);
  return next;
}

/** 확정값이 판독 후보 목록에 있었는지 (로그 메모용) */
function photoValueMatched_(parsed, isCross, value) {
  if (!parsed) { return false; }
  var list = isCross ? parsed.minutesCandidates : parsed.kmCandidates;
  if (!list || !list.length) { return false; }
  var i, v;
  for (i = 0; i < list.length; i++) {
    v = Number(list[i]);
    if (!isFinite(v)) { continue; }
    if (isCross ? (Math.abs(v - value) < 0.5) : (Math.abs(v - value) < 0.005)) { return true; }
  }
  return false;
}

/**
 * 사진 판독 — 사진을 Drive 폴더에 보관하고 Drive OCR 로 글자를 읽어 후보를 돌려준다.
 * { weekIdx, personIdx, dayIdx, sport, imageBase64, mimeType, fileName, pin|token }
 * 판독 결과 메타는 PropertiesService 에 TTL(2시간)로 보관 → confirmPhotoDay 가 photoId 로 검증한다.
 * v5.3: OCR 이 실패(!ocr.ok)하거나 일부 항목이 미감지여도 ok:true · photoId · photoUrl 과
 *       manualEntryAllowed(MANUAL_ENTRY_WITH_PHOTO) 를 돌려준다 — 판독 카드에서 숫자 직접 입력으로 저장.
 */
function parsePhoto(req) {
  var w = toInt_(req.weekIdx);
  var p = toInt_(req.personIdx);
  var d = toInt_(req.dayIdx);
  if (!inRange_(w, WEEK_COUNT) || !inRange_(d, DAYS)) {
    return { ok: false, error: '잘못된 위치입니다.' };
  }
  var sport = String(req.sport === undefined || req.sport === null || req.sport === '' ? 'run' : req.sport);
  if (!SPORT_NAMES_KO[sport]) { sport = 'run'; }
  var mime = String(req.mimeType === undefined || req.mimeType === null || req.mimeType === '' ? 'image/jpeg' : req.mimeType).toLowerCase();
  if (PHOTO_MIME_ALLOWED.indexOf(mime) < 0) {
    return { ok: false, code: 'PHOTO_MIME', error: 'JPG · PNG · WebP 사진만 올릴 수 있습니다.' };
  }
  var b64 = String(req.imageBase64 === undefined || req.imageBase64 === null ? '' : req.imageBase64);
  var commaIdx = b64.indexOf(',');
  if (b64.indexOf('data:') === 0 && commaIdx > 0) { b64 = b64.slice(commaIdx + 1); }
  b64 = b64.replace(/\s/g, '');
  if (!b64) {
    return { ok: false, code: 'PHOTO_EMPTY', error: '사진 데이터가 비어 있습니다.' };
  }
  if (b64.length > PHOTO_MAX_BYTES) {
    return { ok: false, code: 'PHOTO_TOO_LARGE', error: '사진이 너무 큽니다. 다시 찍거나 조금 더 작은 사진으로 올려 주세요.' };
  }
  var bytes;
  try { bytes = Utilities.base64Decode(b64); }
  catch (eDec) { return { ok: false, code: 'PHOTO_DECODE', error: '사진 데이터를 읽지 못했습니다.' }; }
  if (!bytes || !bytes.length) {
    return { ok: false, code: 'PHOTO_EMPTY', error: '사진 데이터가 비어 있습니다.' };
  }
  if (!driveServiceEnabled_()) {
    return { ok: false, code: 'DRIVE_NOT_ENABLED', error: 'Google Drive 고급 서비스(Drive API)가 켜져 있지 않습니다. Apps Script 편집기 → 서비스에서 Drive API를 추가해 주세요.' };
  }
  if (isDeadlinePassed_(w, d)) {
    return { ok: false, code: 'DEADLINE_PASSED', error: '마감된 날짜입니다.' };
  }
  if (isFutureDate_(w, d)) {
    return { ok: false, code: 'FUTURE_DATE', error: '미래 날짜에는 입력할 수 없습니다.' };
  }

  try {
    var ctx = loadContext_();
    if (!inRange_(p, ctx.people.length)) {
      return { ok: false, error: '잘못된 위치입니다.' };
    }
    var name = ctx.people[p];
    var pinCheck = checkPinOrToken_(ctx, name, req.pin, req.token);
    if (!pinCheck.ok) { return pinCheck; }

    var ts = Utilities.formatDate(new Date(), TZ, 'yyyyMMdd_HHmmss');
    var ext = mime === 'image/png' ? '.png' : (mime === 'image/webp' ? '.webp' : '.jpg');
    var fileName = 'W' + (w + 1) + '_' + personKey_(name) + '_' + dateText_(w, d) + '_' + ts + ext;
    var saved;
    try {
      saved = savePhotoToDrive_(bytes, mime, fileName);
    } catch (eSave) {
      return { ok: false, code: 'PHOTO_SAVE', error: '사진을 Google Drive에 저장하지 못했습니다: ' + describe_(eSave) };
    }
    var ocrBlob = Utilities.newBlob(bytes, mime, fileName);
    /* v5.3: OCR 실패(Drive OCR 한도 초과·권한 오류 등)는 예외를 감싸 반환한다 — 사진은 이미 Drive 에 저장됐고,
       MANUAL_ENTRY_WITH_PHOTO = true 이면 판독 카드에서 숫자 직접 입력으로 저장을 이어 간다. */
    var ocr;
    try {
      ocr = runDriveOcr_(ocrBlob, fileName);
    } catch (eOcr) {
      ocr = { ok: false, text: '', error: 'OCR 실패: ' + describe_(eOcr) };
    }
    if (!ocr || typeof ocr !== 'object') { ocr = { ok: false, text: '', error: 'OCR 실패: 판독 응답이 없습니다.' }; }
    var ocrText = ocr.ok ? String(ocr.text || '') : '';
    var parsed = parseRunningText_(ocrText, sport, dateText_(w, d));

    var photoId = 'ph_' + new Date().getTime().toString(36) + '_' + Math.floor(Math.random() * 1000000000).toString(36);
    var meta = {
      w: w, p: p, d: d, sport: sport, rawSport: sport, name: name, photoId: photoId,
      fileId: saved.id, photoUrl: saved.url, ts: new Date().getTime(),
      /* v5.3: OCR 성공 여부 — confirmPhotoDay 가 '확인완료' / '확인완료(수동입력)' 상태를 구분하는 데 쓴다 */
      ocrOk: !!ocr.ok, ocrError: ocr.ok ? '' : String(ocr.error || ''),
      /* v5.1 3요소 필수 검증용 — confirmPhotoDay 가 클라이언트와 별개로 다시 검사한다 */
      hasDate: !!parsed.hasDate, hasDistance: !!parsed.hasDistance, hasTime: !!parsed.hasTime,
      detectedDate: parsed.detectedDate || '', detectedDateText: parsed.detectedDateText || '',
      dateMismatch: !!parsed.dateMismatch,
      detectedTimeText: parsed.detectedTimeText || '', detectedTimeSeconds: parsed.detectedTimeSeconds,
      minutesCandidates: parsed.minutesCandidates || [], kmCandidates: parsed.kmCandidates || [],
      validationOk: !!parsed.validationOk, missingFields: parsed.missingFields || [],
      parsed: parsed
    };
    PropertiesService.getScriptProperties().setProperty(PHOTO_PENDING_PREFIX + photoId, JSON.stringify(meta));

    return {
      ok: true,
      photoId: photoId,
      photoUrl: saved.url,
      ocrOk: !!ocr.ok,
      ocrError: ocr.ok ? '' : String(ocr.error || ''),
      /* v5.3: OCR 실패·미감지여도 사진(photoId)이 있으면 직접 입력으로 저장 허용 */
      manualEntryAllowed: !!MANUAL_ENTRY_WITH_PHOTO,
      manualRequired: !!(MANUAL_ENTRY_WITH_PHOTO && (!ocr.ok || !parsed.validationOk)),
      parsed: parsed,
      serverTime: new Date().getTime()
    };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  }
}

/**
 * 사진 판독 결과 확정 저장 — photoId 메타 검증(사람·주차·요일 일치) 후 일별 시트·대시보드에 쓰고
 * '웹앱_사진인증로그'에 '확인완료'를 남긴 뒤 대기 키를 지운다(재전송 방지).
 * { weekIdx, personIdx, dayIdx, sport, photoId, value, pin|token }
 *  · 달리기: value = km (0 < km <= 200) → 그 km 저장 · 오운완 표시 없음(0km 초과라 오운완 1회)
 *  · 기타운동: value = 분 (30 <= min <= 1440) → 거리 0km + 오운완 표시 1
 *  · v5.3: MANUAL_ENTRY_WITH_PHOTO === true 이면 OCR 3요소/날짜 불일치 게이트(photoRequirementGate_)를
 *    우회해 사진 첨부 + 직접 입력값으로 저장 허용. 인증 로그 상태는 OCR 검증·후보 일치 건 '확인완료',
 *    OCR 실패·미감지·수동 입력 건 '확인완료(수동입력)'.
 */
function confirmPhotoDay(req) {
  var w = toInt_(req.weekIdx);
  var p = toInt_(req.personIdx);
  var d = toInt_(req.dayIdx);
  if (!inRange_(w, WEEK_COUNT) || !inRange_(d, DAYS)) {
    return { ok: false, error: '잘못된 위치입니다.' };
  }
  var sport = String(req.sport === undefined || req.sport === null || req.sport === '' ? 'run' : req.sport);
  if (!SPORT_NAMES_KO[sport]) {
    return { ok: false, code: 'SPORT_INVALID', error: '운동 종류를 알 수 없습니다.' };
  }
  var photoId = String(req.photoId === undefined || req.photoId === null ? '' : req.photoId).trim();
  if (!photoId) {
    return { ok: false, code: 'PHOTO_ID_REQUIRED', error: '사진 판독 정보가 없습니다. 사진을 다시 올려 주세요.' };
  }
  var meta = readPhotoPending_(photoId);
  if (!meta) {
    return { ok: false, code: 'PHOTO_EXPIRED', error: '사진 판독 정보가 만료됐거나 없습니다. 사진을 다시 올려 주세요.' };
  }
  if (meta.w !== w || meta.p !== p || meta.d !== d) {
    return { ok: false, code: 'PHOTO_MISMATCH', error: '이 사진은 지금 선택한 사람·주차·요일과 다릅니다. 사진을 다시 올려 주세요.' };
  }
  var isCross = !!SPORT_CROSS_KEYS[sport];
  var km = null, ow = false, minutes = null;
  if (isCross) {
    var mins = parseNumber_(req.value);
    if (mins === null || !(mins >= PHOTO_MIN_MINUTES) || mins > PHOTO_MAX_MINUTES) {
      return { ok: false, code: 'VALUE_INVALID', error: '기타운동은 ' + PHOTO_MIN_MINUTES + '분 이상 ' + PHOTO_MAX_MINUTES + '분 이하로 선택해야 합니다.' };
    }
    minutes = Math.round(mins);
    km = 0;
    ow = true;
  } else {
    var k = parseNumber_(req.value);
    if (k === null || !(k > 0) || k > MAX_KM) {
      return { ok: false, code: 'VALUE_INVALID', error: '달리기 거리는 0km 초과 ' + MAX_KM + 'km 이하로 선택해야 합니다.' };
    }
    km = round2_(k);
    ow = false;
  }

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (eLock) {
    return { ok: false, error: '저장이 몰렸습니다. 잠시 후 다시 시도하세요.' };
  }
  try {
    if (isDeadlinePassed_(w, d)) {
      return { ok: false, code: 'DEADLINE_PASSED', error: '마감된 날짜입니다.' };
    }
    if (isFutureDate_(w, d)) {
      return { ok: false, code: 'FUTURE_DATE', error: '미래 날짜에는 입력할 수 없습니다.' };
    }
    /* 잠금 안에서 대기 메타 재확인 — 동시·재전송 요청 차단 */
    meta = readPhotoPending_(photoId);
    if (!meta) {
      return { ok: false, code: 'PHOTO_EXPIRED', error: '사진 판독 정보가 만료됐거나 이미 처리됐습니다.' };
    }
    var ctx = loadContext_();
    if (!inRange_(p, ctx.people.length)) {
      return { ok: false, error: '잘못된 위치입니다.' };
    }
    var name = ctx.people[p];
    var pinCheck = checkPinOrToken_(ctx, name, req.pin, req.token);
    if (!pinCheck.ok) { return pinCheck; }
    /* v5.1 3요소 필수 서버 강제 — 클라이언트 비활성화를 우회해도 여기서 거부한다.
       v5.3: MANUAL_ENTRY_WITH_PHOTO === true 이면 OCR 3요소/날짜 불일치 게이트를 우회해
       사진 첨부 + 사용자가 직접 입력한 숫자로 저장을 허용한다(photoId·위치 일치·PIN·범위 검증은 위에서 이미 통과).
       MANUAL_ENTRY_WITH_PHOTO = false 로 되돌리면 v5.1 차단이 그대로 복구된다. */
    var reqGate = photoRequirementGate_(meta, sport, w, d);
    var manualBypass = false;
    if (!reqGate.ok) {
      if (!MANUAL_ENTRY_WITH_PHOTO) { return reqGate; }
      manualBypass = true;
    }
    var row = dailyRowOf_(ctx.dtable, w, name);
    if (!row) {
      return { ok: false, error: '시트에서 해당 참가자 행을 찾지 못했습니다.' };
    }

    /* 기존 일별 저장 로직 재사용 */
    var week = writeDayRecord_(ctx, row, w, p, d, km, ow);

    var parsed = meta.parsed || {};
    var matched = photoValueMatched_(parsed, isCross, isCross ? minutes : km);
    var savedText = isCross
      ? (minutes + '분 → 0km · 오운완 1회')
      : (String(km) + 'km');
    /* v5.3: OCR 3요소 검증·후보 일치 건만 '확인완료' — OCR 실패·미감지·수동 입력 건은 '확인완료(수동입력)' */
    var ocrVerified = !!reqGate.ok && (meta.ocrOk !== false) && matched;
    var logStatus = ocrVerified ? '확인완료' : '확인완료(수동입력)';
    /* 사진인증로그에는 헤더를 바꾸지 않고 메모 열에 날짜·시간을 함께 남긴다 */
    var detectedDateLog = String(meta.detectedDate || parsed.detectedDate || '');
    var detectedTimeLog = String(meta.detectedTimeText || parsed.detectedTimeText || '');
    var memoLog = (matched ? '판독 후보 일치' : '판독 후보 외 값')
      + ' · 날짜 ' + (detectedDateLog || '미감지') + ' · 시간 ' + (detectedTimeLog || '미감지')
      + (manualBypass ? (' · OCR 검증 우회(' + String(reqGate.code || 'MANUAL') + ')') : '');
    try {
      appendPhotoLog_(ctx.ss, {
        name: name, w: w, d: d, sport: sport, savedText: savedText,
        photoId: photoId, photoUrl: meta.photoUrl || '',
        status: logStatus, snippet: parsed.ocrTextSnippet || '',
        memo: memoLog
      });
    } catch (eLog) { /* 로그 실패가 저장을 막지는 않는다 */ }
    consumePhotoPending_(photoId);

    return {
      ok: true,
      weekIdx: w,
      personIdx: p,
      dayIdx: d,
      name: name,
      sport: sport,
      value: km,
      minutes: minutes,
      owunwan: ow,
      sum: week.sum,
      ow: week.ow,
      entered: week.count,
      photoId: photoId,
      photoUrl: meta.photoUrl || '',
      detectedDate: detectedDateLog,
      detectedTimeText: detectedTimeLog,
      /* v5.3: 수동 입력 우회 여부와 인증 로그 상태 */
      manualEntry: !ocrVerified,
      logStatus: logStatus,
      target: readTarget_(ctx.dash),
      penalty: readFine_(ctx.dash),
      serverTime: new Date().getTime()
    };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/**
 * 오인식 · 관리자 확인 요청 — 기록은 저장하지 않고 '웹앱_사진인증로그'에 '관리자확인대기'만 남긴다.
 * { weekIdx, personIdx, dayIdx, sport, photoId, memo, pin|token }
 */
function flagPhotoReview(req) {
  var w = toInt_(req.weekIdx);
  var p = toInt_(req.personIdx);
  var d = toInt_(req.dayIdx);
  if (!inRange_(w, WEEK_COUNT) || !inRange_(d, DAYS)) {
    return { ok: false, error: '잘못된 위치입니다.' };
  }
  var sport = String(req.sport === undefined || req.sport === null || req.sport === '' ? 'run' : req.sport);
  if (!SPORT_NAMES_KO[sport]) { sport = 'run'; }
  var photoId = String(req.photoId === undefined || req.photoId === null ? '' : req.photoId).trim();
  if (!photoId) {
    return { ok: false, code: 'PHOTO_ID_REQUIRED', error: '사진 판독 정보가 없습니다. 사진을 다시 올려 주세요.' };
  }
  var meta = readPhotoPending_(photoId);
  if (!meta) {
    return { ok: false, code: 'PHOTO_EXPIRED', error: '사진 판독 정보가 만료됐거나 없습니다. 사진을 다시 올려 주세요.' };
  }
  if (meta.w !== w || meta.p !== p || meta.d !== d) {
    return { ok: false, code: 'PHOTO_MISMATCH', error: '이 사진은 지금 선택한 사람·주차·요일과 다릅니다. 사진을 다시 올려 주세요.' };
  }
  var memo = String(req.memo === undefined || req.memo === null ? '' : req.memo).replace(/\s+/g, ' ').trim().slice(0, 100);

  var lock = LockService.getScriptLock();
  try {
    lock.waitLock(LOCK_WAIT_MS);
  } catch (eLock) {
    return { ok: false, error: '요청이 몰렸습니다. 잠시 후 다시 시도하세요.' };
  }
  try {
    var ctx = loadContext_();
    if (!inRange_(p, ctx.people.length)) {
      return { ok: false, error: '잘못된 위치입니다.' };
    }
    var name = ctx.people[p];
    var pinCheck = checkPinOrToken_(ctx, name, req.pin, req.token);
    if (!pinCheck.ok) { return pinCheck; }
    var parsed = meta.parsed || {};
    var flagDate = String(meta.detectedDate || parsed.detectedDate || '미감지');
    var flagTime = String(meta.detectedTimeText || parsed.detectedTimeText || '미감지');
    var memoOut = (memo ? memo + ' · ' : '') + '사진날짜 ' + flagDate + ' · 시간 ' + flagTime;
    appendPhotoLog_(ctx.ss, {
      name: name, w: w, d: d, sport: sport, savedText: '미저장(확인요청)',
      photoId: photoId, photoUrl: meta.photoUrl || '',
      status: '관리자확인대기', snippet: parsed.ocrTextSnippet || '', memo: memoOut
    });
    return {
      ok: true,
      flagged: true,
      photoId: photoId,
      photoUrl: meta.photoUrl || '',
      serverTime: new Date().getTime()
    };
  } catch (e) {
    return { ok: false, error: describe_(e) };
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

