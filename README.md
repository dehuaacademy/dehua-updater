# dehua-updater｜德化更新器（共用版）

一個更新器，負責部署德化所有 Google Apps Script 網頁與後台。網頁本身放在 Apps Script，這個 repo 只放程式碼和清單。

## 怎麼運作
1. 修改程式 → 推到 GitHub（拿到 commit SHA）
2. 呼叫更新器（POST JSON，必須帶密鑰）：
   ```json
   { "secret": "…", "op": "deploy", "target": "cny2027", "ref": "<完整 commit SHA>", "note": "改了什麼" }
   ```
3. 更新器讀 `targets.json` → 從清單指定的 repo、該 commit 抓檔案 → 覆蓋 Apps Script 專案 → 建立新版本 → 切換部署（**網址不變**）
4. 用 `?action=ping` 確認新版上線；新版完全打不開就**自動退回上一版**

其他操作：`list`（列出清單）、`info`（目前部署版本、最近 10 版、是否上線）、`source`（讀目前程式碼）、`rollback`（`"version": n` 退回指定版本）。

密鑰和更新器網址**不放在這個 repo**（repo 是公開的），只記在 Apps Script 和德化的內部文件裡。

## 新增一個網頁
1. 在 dehuaacademy 底下建好 Apps Script 專案，第一次由擁有者在編輯器按「授權」並部署成網頁應用程式
2. 程式裡要有 `VERSION`（例如 `const VERSION = '1.0.0';`），並回應 `?action=ping` → `{"version": "1.0.0"}`
3. 在 `targets.json` 加一筆（scriptId、deploymentId、repo、要更新的檔案）
4. 之後改版都走更新器

## 清單（targets.json）欄位
| 欄位 | 說明 |
|---|---|
| `label` | 名稱 |
| `scriptId` | Apps Script 專案 ID（編輯器網址 `/d/…/edit` 中間那段） |
| `deploymentId` | 網頁應用程式部署 ID（`/macros/s/…/exec` 中間那段） |
| `repo` | 程式碼所在的 GitHub repo |
| `versionFrom` | 哪個檔案裡寫了 `VERSION` |
| `files` | 要更新的檔案：`path`（repo 內路徑）、`type`（`SERVER_JS` 或 `HTML`）、`name`（Apps Script 裡的檔名；不寫＝取代唯一的同類型檔案） |

## 目前管理的程式
| target | 說明 | 程式碼位置 |
|---|---|---|
| `attendance` | 德化廟務後台（打卡） | `dehuaacademy/dehua-temple-management` → `backend/Code.gs` |
| `cny2027` | 2027 新春台灣法會之旅 報名頁 | 本 repo → `register/cny2027/` |

## 手動備援（不靠更新器）
打開目標 Apps Script 專案 → 部署 → 管理部署作業 → 編輯（鉛筆）→ 版本選上一版 → 部署。

## 更新器本身
程式碼在 `updater/`（密鑰欄位是佔位字）。更新器本身不經過自己部署；要改它，請在 Apps Script 編輯器手動貼上並部署新版本。新增網頁**不需要**改更新器。
