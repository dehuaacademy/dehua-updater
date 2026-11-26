/**
 * 德化更新器（共用版）｜負責更新德化所有 Apps Script 網頁與後台
 *
 * 流程：Claude 把新版程式推到 GitHub → 呼叫這個更新器（帶密鑰，指定 target 與 commit SHA）
 *   → 讀取 dehuaacademy/dehua-updater 的 targets.json，找到要更新的程式
 *   → 從清單指定的 GitHub repo、該 commit 抓程式碼 → 覆蓋到目標專案
 *   → 建立新版本 → 切換部署（網址不變）
 *   → 用 ?action=ping 確認新版上線；新版完全打不開，就自動退回上一版
 *
 * 新增一個網頁：只要在 targets.json 加一筆，不用改這個檔案，也不用重新授權。
 * 前提：目標專案要在 dehuaacademy 底下（或分享編輯權給 dehuaacademy），
 *       程式裡要有 VERSION，並且回應 ?action=ping（回傳 {"version": "..."}）。
 *
 * 安全：清單只從固定 repo 讀；程式碼只從清單指定的 repo + 完整 commit SHA 抓；呼叫時必須帶密鑰。
 *       密鑰只寫在 Apps Script 裡，不放 GitHub。
 *
 * 手動備援（不靠更新器）：打開目標專案 → 部署 → 管理部署作業 → 編輯 → 版本選上一版 → 部署。
 */

var U = {
  REGISTRY_REPO: 'dehuaacademy/dehua-updater',
  REGISTRY_PATH: 'targets.json',
  SECRET: '__SECRET__',
  HEALTH_WAIT_SEC: 120
};

function doPost(e) {
  var out;
  try {
    var b = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!same_(String(b.secret || ''), U.SECRET)) throw new Error('密鑰錯誤');
    if (b.op === 'list') {
      out = { targets: list_(registry_(b.registryRef)) };
    } else {
      var t = target_(registry_(b.registryRef), b.target);
      if (b.op === 'info') out = info_(t);
      else if (b.op === 'source') out = { files: api_(t, 'get', '/content').files };
      else if (b.op === 'deploy') out = deploy_(t, b);
      else if (b.op === 'rollback') out = rollback_(t, b);
      else throw new Error('未知的操作');
    }
    out.ok = true;
  } catch (err) {
    out = { ok: false, error: String(err.message || err) };
  }
  return json_(out);
}

function doGet() {
  return json_({ ok: true, name: '德化更新器（共用版）' });
}

// 設定時手動執行一次：觸發授權，並逐一確認清單上的程式都讀得到
function testAccess() {
  var reg = registry_('main');
  Object.keys(reg).forEach(function (k) {
    try { Logger.log(k + ' ✓ ' + JSON.stringify(info_(target_(reg, k)))); }
    catch (err) { Logger.log(k + ' ✗ ' + err.message); }
  });
}

/* ---------- 清單 ---------- */

function registry_(ref) {
  ref = String(ref || 'main');
  if (ref !== 'main' && !/^[0-9a-f]{40}$/.test(ref)) throw new Error('registryRef 必須是 main 或完整的 commit SHA');
  var url = 'https://raw.githubusercontent.com/' + U.REGISTRY_REPO + '/' + ref + '/' + U.REGISTRY_PATH + '?t=' + Date.now();
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('讀不到清單 targets.json（' + res.getResponseCode() + '）');
  var reg = JSON.parse(res.getContentText('UTF-8'));
  delete reg._comment;
  return reg;
}

function list_(reg) {
  return Object.keys(reg).map(function (k) { return { target: k, label: reg[k].label || '' }; });
}

function target_(reg, key) {
  var t = reg[key];
  if (!t) throw new Error('清單裡沒有這個 target：' + key);
  if (!/^[A-Za-z0-9_-]{20,}$/.test(t.scriptId || '')) throw new Error(key + '：scriptId 格式不對');
  if (!/^AKfyc[A-Za-z0-9_-]+$/.test(t.deploymentId || '')) throw new Error(key + '：deploymentId 格式不對');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(t.repo || '')) throw new Error(key + '：repo 格式不對');
  if (!t.files || !t.files.length) throw new Error(key + '：沒有列出要更新的檔案');
  t.files.forEach(function (f) {
    if (!f.path || f.path.indexOf('..') >= 0) throw new Error(key + '：檔案路徑不對');
    if (['SERVER_JS', 'HTML'].indexOf(f.type) < 0) throw new Error(key + '：檔案類型只能是 SERVER_JS 或 HTML');
  });
  t.key = key;
  t.api = 'https://script.googleapis.com/v1/projects/' + t.scriptId;
  t.execUrl = 'https://script.google.com/macros/s/' + t.deploymentId + '/exec';
  return t;
}

/* ---------- 操作 ---------- */

function info_(t) {
  var dep = api_(t, 'get', '/deployments/' + t.deploymentId);
  var vers = (api_(t, 'get', '/versions?pageSize=50').versions || []);
  var files = api_(t, 'get', '/content').files.map(function (f) { return f.name + '.' + f.type; });
  return {
    target: t.key,
    label: t.label || '',
    deployedVersion: dep.deploymentConfig.versionNumber || 'HEAD',
    versions: vers.slice(-10).map(function (v) { return { n: v.versionNumber, note: v.description || '', at: v.createTime }; }),
    files: files,
    live: ping_(t)
  };
}

function deploy_(t, b) {
  var ref = String(b.ref || '');
  if (!/^[0-9a-f]{40}$/.test(ref)) throw new Error('ref 必須是完整的 commit SHA');
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    // 1. 從清單指定的 GitHub 位置抓程式碼，並確認內容完整
    var fetched = t.files.map(function (f) {
      var url = 'https://raw.githubusercontent.com/' + t.repo + '/' + ref + '/' + f.path;
      var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) throw new Error('GitHub 抓不到 ' + f.path + '（' + res.getResponseCode() + '）');
      var bytes = res.getContent();
      var sha = gitSha_(bytes);
      if (b.sha && b.sha[f.path] && b.sha[f.path] !== sha) throw new Error(f.path + ' 內容不符（' + sha + '）');
      return { path: f.path, name: f.name || '', type: f.type, source: res.getContentText('UTF-8'), sha: sha };
    });
    var main = fetched.filter(function (f) { return f.path === (t.versionFrom || f.path) && f.type === 'SERVER_JS'; })[0];
    var m = main && main.source.match(/(?:var|const|let)\s+VERSION\s*=\s*'([^']+)'/);
    if (!m) throw new Error('程式碼裡找不到 VERSION');
    var newVer = m[1];

    // 2. 覆蓋程式碼：清單列的檔案才換，其他檔案和 appsscript.json 保持原樣
    var files = api_(t, 'get', '/content').files;
    fetched.forEach(function (f) {
      var hit;
      if (f.name) {
        hit = files.filter(function (x) { return x.name === f.name && x.type === f.type; });
      } else {
        hit = files.filter(function (x) { return x.type === f.type; });
        if (hit.length !== 1) throw new Error(f.path + '：沒有指定檔名，但專案裡有 ' + hit.length + ' 個 ' + f.type + ' 檔');
      }
      if (hit.length) hit[0].source = f.source;
      else files.push({ name: f.name, type: f.type, source: f.source });
    });
    api_(t, 'put', '/content', { files: files.map(function (f) { return { name: f.name, type: f.type, source: f.source }; }) });

    // 3. 建立新版本，切換部署（網址不變）
    var prev = api_(t, 'get', '/deployments/' + t.deploymentId).deploymentConfig.versionNumber;
    var note = ('v' + newVer + ' ' + (b.note || '') + ' @' + ref.slice(0, 7)).slice(0, 100);
    var v = api_(t, 'post', '/versions', { description: note }).versionNumber;
    setDeployment_(t, v, note);
    var shas = {};
    fetched.forEach(function (f) { shas[f.path] = f.sha; });

    // 4. 確認新版有回應；完全打不開（不是 JSON）就退回上一版
    var t0 = Date.now(), last = null, bad = 0;
    while ((Date.now() - t0) / 1000 < U.HEALTH_WAIT_SEC) {
      Utilities.sleep(8000);
      last = ping_(t);
      if (last.version === newVer) return { result: 'live', target: t.key, version: v, appVersion: newVer, previous: prev, blobSha: shas };
      bad = last.broken ? bad + 1 : 0;
      if (bad >= 2) {
        if (prev) setDeployment_(t, prev, '自動退回（v' + newVer + ' 無法執行）');
        return { result: 'rolled_back', target: t.key, version: v, previous: prev, detail: last.detail };
      }
    }
    return { result: 'pending', target: t.key, version: v, previous: prev, last: last, hint: '部署已切換，但還沒確認到新版回應；稍後用 info 再確認' };
  } finally {
    lock.releaseLock();
  }
}

function rollback_(t, b) {
  var n = Number(b.version);
  if (!(n > 0)) throw new Error('請指定要退回的版本號');
  setDeployment_(t, n, '手動退回到第 ' + n + ' 版');
  return { result: 'switched', target: t.key, version: n };
}

/* ---------- 工具 ---------- */

function setDeployment_(t, versionNumber, note) {
  return api_(t, 'put', '/deployments/' + t.deploymentId, {
    deploymentConfig: { scriptId: t.scriptId, versionNumber: versionNumber, manifestFileName: 'appsscript', description: note }
  });
}

// 健康檢查：回 JSON 代表程式能跑；version 是新版代表已上線
function ping_(t) {
  try {
    var r = UrlFetchApp.fetch(t.execUrl + '?action=ping&t=' + Date.now(), { muteHttpExceptions: true, followRedirects: true });
    var txt = r.getContentText();
    try {
      var j = JSON.parse(txt);
      return { version: j.version || null, code: r.getResponseCode() };
    } catch (e) {
      return { broken: true, code: r.getResponseCode(), detail: txt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 200) };
    }
  } catch (err) {
    return { broken: true, detail: String(err.message || err) };
  }
}

function api_(t, method, path, payload) {
  var opt = { method: method, muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() } };
  if (payload) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(payload); }
  var r = UrlFetchApp.fetch(t.api + path, opt), code = r.getResponseCode(), txt = r.getContentText();
  if (code >= 300) {
    var msg = txt;
    try { msg = JSON.parse(txt).error.message; } catch (e) {}
    throw new Error('Apps Script API ' + code + '：' + msg);
  }
  return txt ? JSON.parse(txt) : {};
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// 與 git 相同的檔案雜湊（blob SHA-1），用來確認抓到的程式碼就是推上去的那一份
function gitSha_(bytes) {
  var head = Utilities.newBlob('blob ' + bytes.length).getBytes().concat([0]);
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_1, head.concat(bytes))
    .map(function (x) { return ('0' + ((x + 256) % 256).toString(16)).slice(-2); }).join('');
}

function same_(a, b) {
  if (a.length !== b.length) return false;
  var d = 0;
  for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
