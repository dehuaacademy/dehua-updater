/**
 * 2027 CNY Taiwan Dharma Trip — Registration Web App
 * Deploy under dehuaacademy@gmail.com:
 *   Deploy > New deployment > Web app
 *   Execute as: Me   |   Who has access: Anyone
 */

const VERSION = '1.2.0';  // 每次更新遞增；更新器用 ?action=ping 確認新版已上線

const CONFIG = {
  SHEET_ID: '1lIvi7OXpcA1q8ye-3cYknKC28EDlVw5VSDn-XSS5YtE',   // 2027 CNY Registration
  SHEET_NAME: 'Registrations',
  PASSPORT_FOLDER_ID: '1xdrEU81lAu27R-9m3DWpcf929ugvSV4c',    // 2027 CNY Passports (Restricted)
  NOTIFY_EMAIL: 'bryantlclin@gmail.com',
  AGE_REFERENCE_DATE: '2027-02-07',  // age is calculated on arrival day
  CHILD_AGE_LIMIT: 16                // below 16 = 童 / 女
};

const HEADERS = [
  'Timestamp 時間', 'Status 狀態', 'Group 群組', 'Registered By 代填人',
  'Category 乾坤童女', 'Surname 姓', 'Given Names 名', 'Middle Name 中間名',
  'Sex 性別', 'Date of Birth 生日', 'Age on 2/7 年紀', 'Nationality 國籍',
  'Passport No. 護照號碼', 'Passport Photo 護照影本', 'Contact 聯絡方式',
  'Duty 此次任務', 'Invited By 受誰邀請', 'Blessed 已求道',
  'Blessing Name 求道姓名', 'Birth Name Same 出生姓名相同',
  'Introducer 引師', 'Guarantor 保師',
  'Arrival 抵台時間', 'Arrival Flight 抵台航班', 'Arrival Terminal 抵台航廈',
  'Departure 離台時間', 'Departure Flight 離台航班', 'Departure Terminal 離台航廈',
  'Consent 個資同意'
];
const COL = { STATUS: 2, PASSPORT: 13 }; // 1-based column numbers

function doGet(e) {
  if (e && e.parameter && e.parameter.action === 'ping') {
    return ContentService.createTextOutput(JSON.stringify({ version: VERSION }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('2027 CNY Taiwan Dharma Trip｜報名 Registration')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** Called from the page with google.script.run */
function submitRegistration(p) {
  validate_(p);

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const passport = normPassport_(p.passportNo);
    const surname = clean_(p.surname).toUpperCase();
    const given = clean_(p.givenNames).toUpperCase();
    const middle = clean_(p.middleName).toUpperCase();
    const age = ageOn_(p.dob, CONFIG.AGE_REFERENCE_DATE);
    const category = categoryOf_(p.sex, age);
    const isTaiwan = p.nationality === 'Taiwan｜臺灣';
    const blessed = p.blessed === 'Yes';

    // 1) Save passport photo with a readable file name
    const photoUrl = savePhoto_(p.photo, surname, given, passport);

    // 2) Blessing (birth) name — only for those receiving the Blessing
    let blessingName = '';
    let birthSame = '';
    if (!blessed) {
      birthSame = p.birthSame === 'Yes' ? 'Yes' : 'No';
      blessingName = (p.birthSame === 'Yes')
        ? joinName_(surname, [given, middle])
        : joinName_(clean_(p.birthFatherSurname).toUpperCase(),
                    [clean_(p.birthGiven).toUpperCase(), clean_(p.birthMotherSurname).toUpperCase()]);
    }

    // 3) Write the row
    const sheet = getSheet_();
    const row = [
      new Date(), 'Latest', p.groupId || '', p.registeredBy || '',
      category, surname, given, middle,
      p.sex, p.dob, age, p.nationality,
      passport, '=HYPERLINK("' + photoUrl + '","View 查看")', "'" + clean_(p.contact),
      p.duty, clean_(p.invitedBy), blessed ? 'Yes' : 'No',
      blessingName, birthSame,
      '', '',  // 引師 / 保師 — filled in later by staff
      isTaiwan ? '' : fmtDateTime_(p.arrivalTime), isTaiwan ? '' : clean_(p.arrivalFlight).toUpperCase(), isTaiwan ? '' : (p.arrivalTerminal || ''),
      isTaiwan ? '' : fmtDateTime_(p.departureTime), isTaiwan ? '' : clean_(p.departureFlight).toUpperCase(), isTaiwan ? '' : (p.departureTerminal || ''),
      p.consent ? 'Agreed' : ''
    ];
    markOlderAsSuperseded_(sheet, passport);
    sheet.appendRow(row);

    // 4) Notify
    notify_(row, category);

    return { ok: true, category: category, name: surname + ', ' + given };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- helpers ---------- */

function validate_(p) {
  const required = ['surname', 'givenNames', 'sex', 'dob', 'nationality', 'passportNo',
                    'contact', 'duty', 'invitedBy', 'blessed'];
  required.forEach(function (k) {
    if (!p || !String(p[k] || '').trim()) throw new Error('Missing field: ' + k);
  });
  if (!p.photo || !p.photo.data) throw new Error('Missing passport photo');
  if (!p.consent) throw new Error('Consent is required');
  if (p.blessed === 'No' && p.birthSame !== 'Yes') {
    if (!clean_(p.birthGiven) || !clean_(p.birthFatherSurname)) throw new Error('Missing birth name');
  }
}

function getSheet_() {
  const ss = SpreadsheetApp.openById(CONFIG.SHEET_ID);
  let sheet = ss.getSheetByName(CONFIG.SHEET_NAME);
  if (!sheet) {
    sheet = ss.getSheets()[0];
    sheet.setName(CONFIG.SHEET_NAME);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.getRange(1, 1, 1, HEADERS.length)
      .setBackground('#1C264D').setFontColor('#FFFFFF').setFontWeight('bold').setWrap(true);
    sheet.setFrozenRows(1);
    sheet.getRange(1, COL.PASSPORT, sheet.getMaxRows(), 1).setNumberFormat('@');
  }
  return sheet;
}

function markOlderAsSuperseded_(sheet, passport) {
  const last = sheet.getLastRow();
  if (last < 2) return;
  const values = sheet.getRange(2, COL.PASSPORT, last - 1, 1).getValues();
  values.forEach(function (v, i) {
    if (normPassport_(v[0]) === passport) {
      const r = i + 2;
      sheet.getRange(r, COL.STATUS).setValue('Superseded 已被取代');
      sheet.getRange(r, 1, 1, HEADERS.length).setFontColor('#9AA0A6');
    }
  });
}

function savePhoto_(photo, surname, given, passport) {
  const folder = DriveApp.getFolderById(CONFIG.PASSPORT_FOLDER_ID);
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/webp': 'webp' }[photo.mimeType] || 'jpg';
  const givenPart = given.split(/\s+/).filter(String)
    .map(function (w) { return w.charAt(0) + w.slice(1).toLowerCase(); }).join('-');
  const base = [surname.replace(/\s+/g, '-'), givenPart, passport].join('_').replace(/[\\\/:*?"<>|]/g, '');
  let name = base + '.' + ext;
  let n = 2;
  while (folder.getFilesByName(name).hasNext()) { name = base + '_' + n + '.' + ext; n++; }
  const blob = Utilities.newBlob(Utilities.base64Decode(photo.data), photo.mimeType || 'image/jpeg', name);
  return folder.createFile(blob).getUrl();
}

function notify_(row, category) {
  if (!CONFIG.NOTIFY_EMAIL) return;
  const h = function (label) { return row[HEADERS.indexOf(label)]; };
  const name = h('Surname 姓') + ', ' + h('Given Names 名');
  const lines = [
    '姓名 Name: ' + name,
    '類別 Category: ' + category,
    '國籍 Nationality: ' + h('Nationality 國籍'),
    '任務 Duty: ' + h('Duty 此次任務'),
    '受誰邀請 Invited by: ' + h('Invited By 受誰邀請'),
    '已求道 Blessed: ' + h('Blessed 已求道'),
    '抵台 Arrival: ' + (h('Arrival 抵台時間') || '-') + ' ' + (h('Arrival Flight 抵台航班') || ''),
    '代填人 Registered by: ' + (h('Registered By 代填人') || '-'),
    '',
    '名單 Sheet: https://docs.google.com/spreadsheets/d/' + CONFIG.SHEET_ID + '/edit'
  ];
  MailApp.sendEmail(CONFIG.NOTIFY_EMAIL, '[2027 CNY] 新報名 New registration：' + name + '（' + category + '）', lines.join('\n'));
}

function ageOn_(dob, refDate) {
  const b = new Date(dob + 'T00:00:00');
  const r = new Date(refDate + 'T00:00:00');
  let age = r.getFullYear() - b.getFullYear();
  const m = r.getMonth() - b.getMonth();
  if (m < 0 || (m === 0 && r.getDate() < b.getDate())) age--;
  return age;
}

function categoryOf_(sex, age) {
  const child = age < CONFIG.CHILD_AGE_LIMIT;
  if (sex === 'Male') return child ? '童' : '乾';
  return child ? '女' : '坤';
}

function joinName_(surname, rest) {
  const r = rest.filter(String).join(' ');
  return r ? surname + ', ' + r : surname;
}

function fmtDateTime_(v) { return v ? String(v).replace('T', ' ') : ''; }
function clean_(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }
function normPassport_(s) { return String(s || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase(); }

/** Run once from the editor to authorize and create the header row. */
function setup() {
  getSheet_();
  DriveApp.getFolderById(CONFIG.PASSPORT_FOLDER_ID).getName();
  Logger.log('Setup OK');
}
