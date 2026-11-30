#!/usr/bin/env node
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "../yuketang-ComplexAutomation.user.js"), "utf8");
const entry = /\n  boot\(\);\n\}\)\(\);\s*$/;
assert.match(source, entry);

let now = 0;
let videoReply;
const requests = [];
const classroomId = "11";
const videoId = "22";
const route = { classroomId, leafId: videoId, type: "video" };
const makeStorage = () => {
  const data = new Map();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
};
const directoryStorage = makeStorage();
const scope = {
  Date: { now: () => now, parse: Date.parse },
  document: { cookie: "university_id=33" },
  location: new URL("https://example.test/ai-workspace/lms-graph/11/video/22"),
  sessionStorage: makeStorage(),
  localStorage: makeStorage(),
  window: { opener: { sessionStorage: directoryStorage } },
  unsafeWindow: {},
  Event,
  AbortSignal,
  URL,
  URLSearchParams,
  async fetch(url, options) {
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.method, undefined);
    assert.equal(options.body, undefined);
    assert.equal(options.headers["university-id"], "33");
    requests.push(url);
    if (url === "/edu_admin/check_user_session/") {
      return { ok: true, json: async () => ({ data: { user_id: "44" } }) };
    }
    if (url.startsWith("/mooc-api/")) {
      return { ok: true, json: async () => ({ data: {
        product_list: [{ classroom_id: Number(classroomId), course_id: "55" }],
      } }) };
    }
    assert.match(url, /^\/video-log\/get_video_watch_progress\//);
    return videoReply();
  },
};
vm.runInNewContext(source.replace(entry, `
  Object.assign(globalThis, {
    Config, FailGate, VideoProgress, AiWorkspaceRunner, AiWorkspace, Player,
    StopGate, Utils, V2Runner, ProNewRunner,
  });
})();`), scope);

const {
  Config, FailGate, VideoProgress, AiWorkspaceRunner, AiWorkspace, Player,
  StopGate, Utils, V2Runner, ProNewRunner,
} = scope;
const logs = [];
const log = (message) => logs.push(message);
const reply = (rate, seconds = 0) => ({ code: 0, data: {
  [videoId]: { rate, watch_length: seconds, completed: false },
} });
const setReplies = (replies) => {
  let index = 0;
  videoReply = () => ({
    ok: true,
    json: async () => replies[Math.min(index++, replies.length - 1)],
  });
};
Utils.sleep = async (ms) => { now += ms; };
Utils.poll = async (check) => Boolean(check());
Utils.getDDL = async () => 120000;
const panel = { log, resetStartButton() {} };

(async () => {
  assert.equal(VideoProgress.parse({ code: 0, data: {} }, videoId).rate, 0);
  assert.equal(VideoProgress.parse(reply("1"), videoId).completed, true);
  assert.equal(VideoProgress.parse({ code: 0, data: { [videoId]: { completed: "1" } } }, videoId).completed, true);
  for (const invalid of [reply(true), reply(null), { code: 4, data: {} }, { data: {} }, { code: 0, data: null }]) {
    assert.throws(() => VideoProgress.parse(invalid, videoId), /进度/);
  }
  await assert.rejects(VideoProgress.open({ ...route, classroomId: "" }, log), /缺少/);
  assert.equal(VideoProgress.supports({ ...route, type: "audio" }), false);
  const v2Route = { ...route, classroomId: "", source: "v2/web/xcloud" };
  scope.document.referrer = "https://example.test/v2/web/studentLog/11";
  assert.equal(VideoProgress.getClassroomId(v2Route), "11");
  scope.document.referrer = "https://other.test/v2/web/studentLog/11";
  assert.equal(VideoProgress.getClassroomId(v2Route), "");

  const tracker = await VideoProgress.open(route, log);
  assert.match(tracker.path, /cid=55&user_id=44&classroom_id=11/);
  assert.match(tracker.path, /video_id=22&snapshot=1/);
  setReplies([reply(0.3, 30), reply(0.3, 31), reply(1, 100)]);
  assert.equal(await tracker.sample(), false);
  assert.equal(await tracker.waitUntilConfirmed(() => true, () => true, 60000), true);
  assert.equal(tracker.unchanged, 0);

  const stalled = await VideoProgress.open(route, log);
  setReplies([reply(0.4, 45)]);
  assert.equal(await stalled.waitUntilConfirmed(() => false, () => true, 90000), false);
  assert(logs.some((message) => message.includes("连续 10 次未增加")));

  const delayed = await VideoProgress.open(route, log);
  const attempts = [];
  videoReply = () => {
    attempts.push(now);
    return attempts.length === 1
      ? { ok: false, status: 429, headers: { get: () => "12" } }
      : { ok: true, json: async () => reply(1, 100) };
  };
  await assert.rejects(delayed.sample(), /HTTP 429/);
  assert.equal(await delayed.waitUntilConfirmed(() => true, () => true, 60000), true);
  assert.equal(attempts[1] - attempts[0], 12000);

  const unconfirmed = await VideoProgress.open(route, log);
  setReplies([reply(0.99, 99)]);
  assert.equal(await unconfirmed.waitUntilConfirmed(() => true, () => true, 60000), false);
  assert.equal(unconfirmed.best.rate, 0.99);
  const requestCount = requests.length;
  StopGate.stopped = true;
  assert.equal(await unconfirmed.waitUntilConfirmed(() => false, () => true, 60000), false);
  assert.equal(requests.length, requestCount);
  StopGate.stopped = false;

  const runner = new AiWorkspaceRunner(panel);
  const media = { tagName: "VIDEO", currentTime: 42, ended: false, paused: true };
  AiWorkspace.getActiveLeafTitle = () => "样例视频";
  AiWorkspace.getMedia = () => media;
  AiWorkspace.getRoute = () => route;
  Player.prepareMedia = () => {};
  Player.playFromStart = () => assert.fail("已有进度不应重置播放器");
  Player.applySpeed = () => {};
  Player.mute = () => {};
  Player.observePause = () => () => {};
  Player.startPlayback = async () => false;
  setReplies([reply(0.4, 40)]);
  assert.equal(await runner.handleMedia(route), false, "续播位置不等于已起播");

  Player.startPlayback = async () => {
    media.paused = false;
    media.currentTime++;
    return true;
  };
  setReplies([reply(0.4, 40), reply(1, 100)]);
  assert.equal(await runner.handleMedia(route), true);

  AiWorkspace.getMedia = () => assert.fail("服务器已完成的视频不应开启播放器");
  setReplies([reply(1, 100)]);
  assert.equal(await runner.handleMedia(route), true);

  let nextLeafClicks = 0;
  let visitedLeaves = 0;
  runner.handleMedia = async () => {
    visitedLeaves++;
    return false;
  };
  AiWorkspace.getAllScourse = () => [
    { firstChild: { classList: { contains: () => nextLeafClicks === 0 } } },
    { firstChild: {
      classList: { contains: () => nextLeafClicks === 1 },
      click: () => { nextLeafClicks++; },
    } },
  ];
  runner.getReturnUrl = () => "";
  await runner.run(false);
  assert.equal(nextLeafClicks, 1, "独立视频页未确认时应打开下一知识点");
  assert.equal(visitedLeaves, 2);

  const directory = new V2Runner(panel);
  const firstKey = FailGate.key(directory.classroomId, 0, "首个视频");
  scope.sessionStorage.setItem(Config.storageKeys.handoffKey, firstKey);
  let returned = 0;
  runner.getReturnUrl = () => "https://example.test/v2/web/studentLog/11";
  runner.returnToSource = async () => { returned++; };
  await runner.run(false);
  assert.equal(returned, 1, "交棒页未确认时应返回目录");
  assert.equal(FailGate.unconfirmed(firstKey), false, "目录应收到标记");
  scope.sessionStorage = directoryStorage;
  assert.equal(FailGate.unconfirmed(firstKey), true);
  FailGate.reset(firstKey);
  assert.equal(FailGate.bump(firstKey), -3, "重载或延迟计数不能覆盖该标记");

  const opened = [];
  const entry = (title) => ({
    querySelector(selector) {
      if (selector === ".tag") {
        return { querySelector: () => ({ getAttribute: () => "#icon-shipin" }) };
      }
      if (selector === "h2") return { innerText: title };
      if (selector === ".statistics-box .aside") return { innerText: "进行中" };
      return null;
    },
    click() { opened.push(title); },
  });
  const listItem = (item) => ({
    nodeType: 1,
    querySelector: () => ({ querySelector: () => item }),
  });
  scope.document.querySelector = (selector) => selector === ".logs-list"
    ? { childNodes: [listItem(entry("首个视频")), listItem(entry("下个视频"))] }
    : null;
  directory.autoSlide = async () => {};
  await directory.run();
  assert.deepEqual(opened, ["下个视频"], "目录重扫应打开下个视频");

  const parentKey = FailGate.key(directory.classroomId, 0, "同一批次");
  const firstSubKey = FailGate.key(directory.classroomId, "同一批次", 0, "首个子项");
  const activities = [entry("首个子项"), entry("下个子项")];
  const section = {
    querySelector(selector) {
      if (selector === "h2") return { innerText: "同一批次" };
      return { querySelector: () => ({ querySelector: () => ({ click() {} }) }) };
    },
  };
  const batch = {
    querySelector: (selector) => selector === ".content-box"
      ? { querySelector: () => section }
      : { querySelectorAll: () => activities },
  };
  FailGate.markUnconfirmed(firstSubKey);
  await directory.handleBatch(batch, parentKey);
  assert.deepEqual(opened, ["下个视频", "下个子项"]);
  FailGate.markUnconfirmed(FailGate.key(directory.classroomId, "同一批次", 1, "下个子项"));
  assert.equal(await directory.handleBatch(batch, parentKey), true);
  assert.equal(FailGate.unconfirmed(parentKey), true, "批次汇总应保留未确认状态");

  runner.handleMedia = async () => {
    StopGate.stopped = true;
    return false;
  };
  await runner.run(false);
  assert.equal(returned, 1, "手动终止后不能回目录续跑");
  StopGate.stopped = false;

  let nextLessonClicks = 0;
  let observerCleaned = false;
  scope.document.querySelector = (selector) => {
    if (selector === ".header-bar") {
      return { firstElementChild: {
        innerText: "样例视频",
        firstElementChild: { getAttribute: () => "shipin" },
      } };
    }
    if (selector.endsWith("section.title")) {
      return { lastElementChild: { innerText: nextLessonClicks ? "已完成" : "99%" } };
    }
    if (selector === "video") return media;
    if (selector === ".btn-next" && !nextLessonClicks) {
      return { dispatchEvent: (event) => {
        if (event.type === "click") nextLessonClicks++;
      } };
    }
    return null;
  };
  Player.observePause = () => () => { observerCleaned = true; };
  await new ProNewRunner(panel).run();
  assert.equal(nextLessonClicks, 1, "新版 Pro 未确认时应点下一节");
  assert.equal(observerCleaned, true);
  console.log("video-progress-selftest: OK");
})().catch((error) => { console.error(error); process.exitCode = 1; });
