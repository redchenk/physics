"use strict";
const $ = (id) => document.getElementById(id);
const text = (id, value) => {
  $(id).textContent = value;
};
const paths = {
  activity: "M2 12h5l3-8 4 16 3-9h5",
  chart: "M3 3v17h18M6 15l4-5 4 3 6-7",
  radio:
    "M4.2 4.8a10 10 0 0 0 0 14.4m15.6-14.4a10 10 0 0 1 0 14.4M7.3 7.8a6 6 0 0 0 0 8.4m9.4-8.4a6 6 0 0 1 0 8.4M12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3",
  temp: "M9 14.5V5a3 3 0 0 1 6 0v9.5a5 5 0 1 1-6 0M12 8v9m0 0v1",
  range: "M7 4v16m-3-3 3 3 3-3M17 20V4m-3 3 3-3 3 3",
  database: "M3 6c0-4 18-4 18 0s-18 4-18 0m0 0v6c0 4 18 4 18 0V6M3 12v6c0 4 18 4 18 0v-6",
  layers: "m12 3 10 5-10 5L2 8Zm-9 9 9 5 9-5m-18 4 9 5 9-5",
  spark:
    "m14 3 1.6 5.4L21 10l-5.4 1.6L14 17l-1.6-5.4L7 10l5.4-1.6ZM5 14l1.1 3.1L9 18l-2.9 1L5 22l-1-3-3-1 3-.9Z",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  plus: "M12 5v14M5 12h14",
  stop: "M6 6h12v12H6z",
  settings: "M4 6h6m4 0h6M4 12h11m4 0h1M4 18h2m4 0h10M10 3v6m5 0v6m-9 0v6",
  chip: "M6 6h12v12H6zM9 2v4m6-4v4m3 3h4m-4 6h4m-7 3v4m-6-4v4m-7-7h4m-4-6h4",
  server: "M3 4h18v7H3zM3 14h18v7H3zM6 7.5h1m-1 10h1",
};
function icon(el, name) {
  el.className = "ico";
  el.setAttribute("aria-hidden", "true");
  el.innerHTML = '<svg viewBox="0 0 24 24"><path d="' + paths[name] + '"/></svg>';
}
document.querySelectorAll("[data-icon]").forEach((el) => icon(el, el.dataset.icon));
const palette = ["#218268", "#d48037", "#6682cb", "#a1589e", "#797e2e", "#258692"];
const views = {
  monitor: ["实时观测", "查看局域网内各个温度探头的实时读数与变化趋势。"],
  groups: ["采集分组", "按实验阶段记录多台设备的数据，结束后可导出或参与比较。"],
  analysis: ["AI 分析", "使用 DeepSeek 比较不同采集组的温度变化。"],
};
const state = {
  devices: new Map(),
  runs: [],
  selected: new Set(),
  config: {},
  demo: false,
  ready: false,
  minutes: 5,
  busy: false,
};
const active = () => state.runs.find((r) => r.end === null);
const tNow = () => Date.now() / 1000;
const timeOf = (t, detail = false) =>
  new Date(t * 1000).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    ...(detail ? { second: "2-digit" } : {}),
    hour12: false,
  });
const dateOf = (t) =>
  new Date(t * 1000).toLocaleDateString("zh-CN", { month: "2-digit", day: "2-digit" });
const fixed = (x) => (Number.isFinite(x) ? x.toFixed(2) : "—");
const label = (id) =>
  state.demo && id.endsWith("dea1")
    ? "模拟探头 A"
    : state.demo && id.endsWith("deb2")
      ? "模拟探头 B"
      : "探头 " + id.slice(-6).toUpperCase();
const element = (tag, cls = "", value = "") => {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  node.textContent = value;
  return node;
};
function toast(message) {
  const openDialog = document.querySelector("dialog[open]");
  if (openDialog) {
    let msg = openDialog.querySelector(".form-error");
    if (!msg) {
      msg = element("p", "form-error");
      msg.setAttribute("role", "alert");
      openDialog.querySelector(".dialog-foot").before(msg);
    }
    msg.textContent = message;
    return;
  }
  text("toast", message);
  $("toast").hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($("toast").hidden = true), 4200);
}
const fileStation = window.fileStation;
const post = fileStation.post;
function connected(ok) {
  state.ready = ok;
  text(
    "connection",
    ok ? "本地采集已就绪" : "正在打开本地存储",
  );
  $("connection").classList.toggle("ok", ok);
  $("record").disabled = !ok;
  $("connectIp").disabled = !ok;
  $("rediscover").disabled = !ok;
  $("settings").disabled = !ok;
  updateAction();
}
const stream = fileStation.bus;
function listen(type, fn) {
  stream.addEventListener(type, (e) => fn(JSON.parse(e.data)));
}
listen("snapshot", (s) => {
  state.demo = s.demo;
  state.config = s.config;
  state.runs = s.runs;
  state.devices = new Map(s.devices.map((d) => [d.id, d]));
  text("mode", s.demo ? "模拟工作区" : "本地工作区");
  $("mode").classList.toggle("demo", s.demo);
  connected(true);
  renderRuns();
  renderLive();
  renderConfig();
});
listen("sample", (s) => {
  const d = state.devices.get(s.id);
  if (!d) return;
  d.points.push(s.point);
  while (d.points.length && d.points[0][0] < tNow() - 901) d.points.shift();
  const r = s.run === null ? null : state.runs.find((r) => r.id === s.run);
  if (r) {
    if (s.point[1] === null) r.faults++;
    else r.valid++;
    renderRunCounts(r);
  }
  renderLive();
});
listen("device", (d) => {
  state.devices.set(d.id, { points: [], ...state.devices.get(d.id), ...d });
  renderLive();
});
listen("runs", (r) => {
  state.runs = r;
  renderRuns();
});
listen("config", (c) => {
  state.config = c;
  renderConfig();
});
function renderConfig() {
  text("modelButton", state.config.model || "模型设置");
  updateAction();
}
function updateAction() {
  $("analyze").disabled = state.busy || !state.ready || !state.selected.size;
  $("analyze").querySelector("span").textContent = state.busy
    ? "正在分析…"
    : state.config.configured
      ? "分析所选数据"
      : "配置 DeepSeek 后分析";
  text("selectCount", "已选 " + state.selected.size + " 组");
}
function route() {
  const key = Object.hasOwn(views, location.hash.slice(1)) ? location.hash.slice(1) : "monitor";
  document.querySelectorAll(".view").forEach((v) => (v.hidden = v.id !== key));
  document.querySelectorAll("[data-nav]").forEach((a) => {
    a.classList.toggle("active", a.dataset.nav === key);
    if (a.dataset.nav === key) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  text("title", views[key][0]);
  text("breadcrumb", views[key][0]);
  text("description", views[key][1]);
  $("record").hidden = key === "analysis";
  if (key === "monitor") requestAnimationFrame(renderLive);
}
window.addEventListener("hashchange", route);
text("hostAddress", "此浏览器 · 本地存储");
text(
  "today",
  new Date().toLocaleDateString("zh-CN", {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  }),
);
let discoveryCompleted = false;
let lastStatus = "";
function publishStatus(status) {
  if (status === lastStatus) return;
  lastStatus = status;
  if (window.parent !== window)
    window.parent.postMessage({ type: "gewulab:thermal", moduleId: "thermal", status }, location.origin);
}
function renderLive() {
  const now = tNow(),
    min = now - state.minutes * 60;
  const devices = Array.from(state.devices.values()).sort((a, b) => a.id.localeCompare(b.id));
  const data = devices.map((d, i) => ({
    d,
    color: palette[i % palette.length],
    points: d.points.filter((p) => p[0] >= min),
  }));
  const online = state.ready ? devices.filter((d) => d.online) : [];
  const latest = online
    .map((d) => d.points.at(-1))
    .filter((p) => p && now - p[0] <= 8 && p[1] !== null)
    .map((p) => p[1]);
  const mean = latest.length ? fixed(latest.reduce((sum, value) => sum + value, 0) / latest.length) : "—";
  if (state.ready) {
    const status = online.length ? online.length + " 台在线 · " + mean + " °C"
      : discoveryCompleted ? "等待探头接入" : "正在发现局域网探头";
    publishStatus((fileStation.demo ? "模拟 · " : "") + status);
  }
  if ($("monitor").hidden) return;
  let low = Infinity,
    high = -Infinity,
    count = 0;
  data.forEach((s) =>
    s.points.forEach((p) => {
      if (p[1] !== null) {
        low = Math.min(low, p[1]);
        high = Math.max(high, p[1]);
        count++;
      }
    }),
  );
  text("mean", mean);
  text("online", online.length);
  text("known", "已发现 " + devices.length + " 台设备");
  text("span", count ? fixed(high - low) : "—");
  text("count", count.toLocaleString("zh-CN"));
  text("windowLabel", "最近 " + state.minutes + " 分钟");
  text("deviceCount", devices.length);
  $("deviceList").replaceChildren();
  $("legend").replaceChildren();
  if (!devices.length) $("deviceList").append(element("p", "empty", discoveryCompleted
    ? "尚未发现探头。请检查供电和本地网络权限，或输入 OLED 上的 IP。"
    : "正在发现同一局域网的 ESP32 探头…"));
  data.forEach(({ d, color }) => {
    const p = d.points.at(-1),
      fresh = state.ready && d.online && p && now - p[0] <= 8;
    const fault = fresh && p[1] === null;
    const card = element("div", "device"),
      top = element("div", "device-top"),
      sub = element("div", "device-sub");
    const value = element("b", "", fresh ? fixed(p[1]) : "—");
    value.append(element("small", "", " °C"));
    top.append(element("strong", "", label(d.id)), value);
    sub.append(
      element("code", "", d.ip || d.id),
      element(
        "span",
        "tag" + (!d.online ? " off" : fault ? " fault" : ""),
        !state.ready
          ? "等待采集"
          : !d.online
            ? "离线"
            : fault
              ? "探头故障"
              : fresh
                ? "在线"
                : "等待读数",
      ),
    );
    card.append(top, sub);
    $("deviceList").append(card);
    const tag = element("span"),
      sw = element("b", "swatch");
    sw.style.background = color;
    tag.append(sw, label(d.id));
    $("legend").append(tag);
  });
  $("plotEmpty").hidden = !!count;
  const series = data.map((item) => ({ ...item, trend: smoothTemperatureTrend(item.points) }));
  chartArgs = [series, min, now, low, high];
  plot(...chartArgs);
}
let hover = null,
  chartArgs = null;

// DS18B20 readings advance in 1/16 °C steps. Smooth in time before drawing
// the line so that a run of repeated readings does not create a staircase.
// Use only neighbors in the same continuous run, including at either edge.
const trendSigmaSeconds = 6;
const maxSampleGapSeconds = 6;
function smoothTemperatureTrend(points) {
  return points.map(([time, value], i) => {
    if (value === null) return [time, null];
    let weightedChange = 0;
    let totalWeight = 1;
    for (const direction of [-1, 1]) {
      let previous = time;
      for (let j = i + direction; j >= 0 && j < points.length; j += direction) {
        const [otherTime, otherValue] = points[j];
        const step = (otherTime - previous) * direction;
        const distance = Math.abs(otherTime - time) / trendSigmaSeconds;
        if (otherValue === null || step <= 0 || step > maxSampleGapSeconds || distance > 3) break;
        const weight = Math.exp(-0.5 * distance * distance);
        weightedChange += (otherValue - value) * weight;
        totalWeight += weight;
        previous = otherTime;
      }
    }
    return [time, value + weightedChange / totalWeight];
  });
}

// A shared tangent rounds the trend between estimates without overshoot.
function temperatureTangent(slope, neighbor) {
  if (neighbor == null) return slope;
  if (Math.sign(slope) !== Math.sign(neighbor)) return 0;
  return Math.sign(slope) * Math.min(Math.abs(slope), Math.abs(neighbor));
}

function drawTemperatureCurve(ctx, points, x, y) {
  const slopes = points.map(([time, value], i) => {
    const next = points[i + 1];
    if (value === null || !next || next[1] === null) return null;
    const dt = next[0] - time;
    return dt > 0 && dt <= maxSampleGapSeconds ? (next[1] - value) / dt : null;
  });
  ctx.beginPath();
  for (let i = 0; i < points.length; i++) {
    const [time, value] = points[i];
    if (value === null) continue;
    const slope = slopes[i];
    if (slopes[i - 1] == null) {
      ctx.moveTo(x(time), y(value));
      // A round line cap makes an isolated valid reading visible.
      if (slope === null) ctx.lineTo(x(time), y(value));
    }
    if (slope === null) continue;
    const [end, endValue] = points[i + 1];
    const third = (end - time) / 3;
    ctx.bezierCurveTo(
      x(time + third), y(value + third * temperatureTangent(slope, slopes[i - 1])),
      x(end - third), y(endValue - third * temperatureTangent(slope, slopes[i + 1])),
      x(end), y(endValue),
    );
  }
  ctx.stroke();
}

function plot(series, start, end, low, high) {
  const canvas = $("plot"),
    w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  const ratio = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) {
    canvas.width = Math.round(w * ratio);
    canvas.height = Math.round(h * ratio);
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const l = 43,
    r = w - 15,
    top = 22,
    b = h - 27;
  const valid = Number.isFinite(low);
  const step = valid
    ? Math.max(0.25, Math.pow(2, Math.ceil(Math.log2(Math.max(0.001, (high - low) / 3)))))
    : 1;
  let ymin = valid ? Math.floor(low / step) * step : 0;
  if (valid && high - ymin < step * 2) ymin -= step;
  const ymax = Math.max(ymin + 4 * step, valid ? Math.ceil(high / step) * step : 4);
  const x = (t) => l + ((t - start) / (end - start)) * (r - l),
    y = (v) => b - ((v - ymin) / (ymax - ymin)) * (b - top);
  ctx.lineWidth = 1;
  ctx.font = "10px ui-monospace, monospace";
  ctx.fillStyle = "#60756a";
  ctx.textAlign = "left";
  ctx.fillText("°C", 7, 13);
  for (let j = 0; j <= 4; j++) {
    const v = ymin + ((ymax - ymin) * j) / 4,
      yy = y(v);
    ctx.setLineDash([3, 4]);
    ctx.strokeStyle = "#dbe4dc";
    ctx.beginPath();
    ctx.moveTo(l, yy);
    ctx.lineTo(r, yy);
    ctx.stroke();
    ctx.textAlign = "right";
    if (valid) ctx.fillText(Number(v.toFixed(2)).toString(), l - 8, yy + 3);
  }
  ctx.setLineDash([]);
  const div = w < 420 ? 3 : 5;
  for (let j = 0; j <= div; j++) {
    const t = start + ((end - start) * j) / div;
    ctx.textAlign = j === div ? "right" : j === 0 ? "left" : "center";
    ctx.fillText(timeOf(t, state.minutes === 1), x(t), h - 5);
  }
  series.forEach((s) => {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 2.2;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    drawTemperatureCurve(ctx, s.trend, x, y);
    const last = s.trend.at(-1);
    if (last && last[1] !== null) {
      ctx.beginPath();
      ctx.arc(x(last[0]), y(last[1]), 3, 0, 2 * Math.PI);
      ctx.fillStyle = s.color;
      ctx.fill();
    }
  });
  const tip = $("tip");
  tip.hidden = true;
  if (hover !== null && hover >= l && hover <= r && valid) {
    const time = start + ((hover - l) / (r - l)) * (end - start);
    const lines = series.flatMap((s) => {
      const pt = s.points.reduce(
        (a, p) => (!a || Math.abs(time - p[0]) < Math.abs(time - a[0]) ? p : a),
        null,
      );
      return pt && Math.abs(time - pt[0]) < 4 ? [label(s.d.id) + "  " + fixed(pt[1]) + " °C"] : [];
    });
    if (lines.length) {
      ctx.strokeStyle = "#93a79a";
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hover, top);
      ctx.lineTo(hover, b);
      ctx.stroke();
      ctx.setLineDash([]);
      tip.textContent = [timeOf(time, true), ...lines].join("\n");
      tip.hidden = false;
      tip.style.left = Math.min(Math.max(0, hover + 8), Math.max(0, w - tip.offsetWidth)) + "px";
    }
  }
}
$("plot").onpointermove = (e) => {
  hover = e.clientX - $("plot").getBoundingClientRect().left;
  if (chartArgs) plot(...chartArgs);
};
$("plot").onpointerleave = () => {
  hover = null;
  if (chartArgs) plot(...chartArgs);
};
new ResizeObserver(() => renderLive()).observe($("plot"));
document.querySelectorAll("[data-min]").forEach(
  (b) =>
    (b.onclick = () => {
      state.minutes = Number(b.dataset.min);
      document
        .querySelectorAll("[data-min]")
        .forEach((n) => n.classList.toggle("selected", n === b));
      renderLive();
    }),
);
function runCounts(r) {
  return r.valid + " 条有效" + (r.faults ? " · " + r.faults + " 条故障" : "");
}
function renderRunCounts(r) {
  document
    .querySelectorAll('[data-count-id="' + r.id + '"]')
    .forEach((el) => (el.textContent = runCounts(r)));
}
function runRow(r) {
  const row = element("div", "run"),
    name = element("div");
  name.append(
    element("strong", "", r.name),
    element("small", r.end ? "" : "record-label", r.end ? "已结束" : "采集中"),
  );
  const when = element(
    "small",
    "r-time",
    dateOf(r.start) + " " + timeOf(r.start) + " – " + (r.end ? timeOf(r.end) : "现在"),
  );
  const count = element("small", "r-count", runCounts(r));
  count.dataset.countId = r.id;
  row.append(name, when, count);
  if (r.end) {
    const a = element("a", "", "导出 CSV");
    a.href = "#groups";
    a.onclick = (event) => {
      event.preventDefault();
      fileStation.exportGroup(r.id).catch((err) => toast(err.message));
    };
    row.append(a);
  }
  return row;
}
function renderRuns() {
  const current = active();
  $("record").classList.toggle("recording", !!current);
  $("record").querySelector("span").textContent = current ? "结束当前组" : "新建采集组";
  icon($("record").querySelector("i"), current ? "stop" : "plus");
  text("groupCount", state.runs.length + " 组");
  for (const [id, items] of [
    ["recentList", state.runs.slice(0, 3)],
    ["allGroups", state.runs],
  ]) {
    $(id).replaceChildren(...items.map(runRow));
    if (!items.length)
      $(id).append(element("div", "empty", "还没有采集组。点击「新建采集组」记录一次实验。"));
  }
  const eligible = state.runs.filter((r) => r.end && r.valid >= 2);
  state.selected = new Set([...state.selected].filter((id) => eligible.some((r) => r.id === id)));
  $("choices").replaceChildren();
  eligible.forEach((r) => {
    const line = element("label", "choice"),
      input = element("input"),
      desc = element("div");
    input.type = "checkbox";
    input.checked = state.selected.has(r.id);
    input.onchange = () => {
      if (input.checked && state.selected.size >= 8) {
        input.checked = false;
        toast("每次最多分析 8 组。");
        return;
      }
      if (input.checked) state.selected.add(r.id);
      else state.selected.delete(r.id);
      updateAction();
    };
    desc.append(
      element("strong", "", r.name),
      element("small", "", dateOf(r.start) + " " + timeOf(r.start) + " · " + runCounts(r)),
    );
    line.append(input, desc);
    $("choices").append(line);
  });
  if (!eligible.length) $("choices").append(element("div", "empty", "还没有符合条件的采集组。"));
  updateAction();
}
function showDialog(id) {
  const d = $(id);
  d.querySelector(".form-error")?.remove();
  d.showModal();
}
function openConfig() {
  $("model").value = state.config.model || "deepseek-flash";
  $("key").value = "";
  $("key").placeholder = state.config.configured ? "留空以保留当前密钥" : "输入 DeepSeek API Key";
  text("keyState", state.config.configured ? "已配置密钥。" : "尚未配置密钥。");
  showDialog("configDialog");
}
$("settings").onclick = $("modelButton").onclick = openConfig;
$("record").onclick = async () => {
  const run = active();
  if (!run) {
    $("groupName").value = "";
    showDialog("groupDialog");
    $("groupName").focus();
    return;
  }
  try {
    await post("runs/stop", { id: run.id });
    toast("已结束采集组「" + run.name + "」");
  } catch (e) {
    toast(e.message);
  }
};
document
  .querySelectorAll("dialog .close")
  .forEach((b) => (b.onclick = () => b.closest("dialog").close()));
$("configDialog").addEventListener("close", () => {
  $("key").value = "";
});
$("groupForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    await post("runs/start", { name: $("groupName").value });
    $("groupDialog").close();
    toast("已开始分组采集");
  } catch (err) {
    toast(err.message);
  }
};
$("configForm").onsubmit = async (e) => {
  e.preventDefault();
  try {
    state.config = await post("settings", {
      model: $("model").value.trim(),
      key: $("key").value.trim(),
    });
    $("configDialog").close();
    renderConfig();
    toast("已保存模型设置");
  } catch (err) {
    toast(err.message);
  }
};
function renderAnalysis(markdown) {
  if (!window.markdownit) {
    text("report", markdown);
    return markdown;
  }
  const md = new window.markdownit({ html: false, breaks: true });
  md.validateLink = (href) => /^(https?:\/\/|mailto:)/i.test(href);
  md.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
    tokens[index].attrSet("target", "_blank");
    tokens[index].attrSet("rel", "noopener noreferrer");
    return renderer.renderToken(tokens, index, options);
  };
  // Show image descriptions without fetching resources named by the model.
  md.renderer.rules.image = (tokens, index, options, env, renderer) =>
    md.utils.escapeHtml(renderer.renderInlineAsText(tokens[index].children, options, env));
  md.renderer.rules.table_open = () => '<div class="report-table"><table>';
  md.renderer.rules.table_close = () => "</table></div>";

  const env = {};
  let tokens = md.parse(markdown, env);
  // Models sometimes wrap the entire report in a single Markdown code fence.
  if (tokens.length === 1 && tokens[0].type === "fence" && /^(md|markdown)$/i.test(tokens[0].info.trim())) {
    markdown = tokens[0].content.trim();
    tokens = md.parse(markdown, env);
  }
  const content = element("div", "report-markdown");
  content.innerHTML = md.renderer.render(tokens, md.options, env);
  $("report").replaceChildren(content);
  return markdown;
}
let reportMarkdown = "";
$("downloadReport").onclick = () => {
  const url = URL.createObjectURL(new Blob([reportMarkdown], { type: "text/markdown;charset=utf-8" }));
  const link = element("a");
  link.href = url;
  link.download = "温度实验分析.md";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
};
$("analyze").onclick = async () => {
  if (!state.config.configured) {
    openConfig();
    return;
  }
  const ids = [...state.selected];
  const names = ids.map((id) => state.runs.find((r) => r.id === id).name).join("、");
  state.busy = true;
  $("downloadReport").hidden = true;
  reportMarkdown = "";
  updateAction();
  text("report", "");
  text("reportMeta", "正在分析「" + names + "」…");
  try {
    const r = await post("analyze", { groups: ids });
    text("reportMeta", r.model + " · " + names);
    reportMarkdown = renderAnalysis(r.text);
    $("downloadReport").hidden = false;
  } catch (e) {
    text("reportMeta", "分析未完成");
    text("report", e.message);
  } finally {
    state.busy = false;
    updateAction();
  }
};
route();
connected(false);
renderRuns();
setInterval(renderLive, 2000);
const other = new URL(location.href);
other.hash = "monitor";
if (fileStation.demo) other.searchParams.delete("demo");
else other.searchParams.set("demo", "1");
$("switchMode").href = other.href;
text("switchMode", fileStation.demo ? "切回实物" : "试用模拟探头");
$("connectIp").hidden = fileStation.demo;
$("rediscover").hidden = fileStation.demo;
$("deviceHelp").hidden = fileStation.demo;
$("rediscover").onclick = async () => {
  $("rediscover").disabled = true;
  try {
    await fileStation.discover();
  } finally {
    $("rediscover").disabled = !state.ready;
  }
};
listen("discovered", () => {
  discoveryCompleted = true;
  renderLive();
});
$("connectIp").onclick = () => showDialog("ipDialog");
$("ipForm").onsubmit = async (event) => {
  event.preventDefault();
  const button = event.submitter;
  if (button) button.disabled = true;
  try {
    await fileStation.connect($("ipAddress").value);
    $("ipDialog").close();
    toast("已连接探头");
  } catch (err) {
    toast(err.message);
  } finally {
    if (button) button.disabled = false;
  }
};
listen("unavailable", (message) => {
  connected(false);
  publishStatus("采集已暂停 · 查看热学实验室");
  text("connection", "采集已暂停");
  text("localNotice", message);
  $("localNotice").hidden = false;
});
if (!fileStation.demo) {
  views.monitor[1] = "保持此页打开以记录温度。首次连接时，请允许浏览器访问本地网络。";
  route();
}
fileStation.start();
