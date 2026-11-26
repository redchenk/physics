// Browser transport for the standalone HTML. Each probe exposes the same read-only endpoint.
(() => {
  "use strict";
  const demo = new URLSearchParams(location.search).get("demo") === "1";
  const bus = new EventTarget();
  const nodes = new Map();
  const targets = new Map();
  const readingsPath = "/thermonode/v1/samples";
  const defaultNames = Array.from(
    { length: 16 },
    (_, i) => (i ? "thermonode-" + (i + 1) : "thermonode") + ".local",
  );
  const deviceId = /^thermo-[a-f0-9]{12}$/;
  const now = () => Date.now() / 1000;
  const config = { model: "deepseek-flash", configured: false };
  let db,
    apiKey = "",
    scanning = false,
    writeFailed = false;
  const emit = (type, data) =>
    bus.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) }));
  function request(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  function openDatabase() {
    const req = indexedDB.open("Thermonode-file-v1" + (demo ? "-demo" : ""), 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      const runs = db.createObjectStore("runs", { keyPath: "id", autoIncrement: true });
      runs.createIndex("start", "start");
      const samples = db.createObjectStore("samples", { keyPath: ["id", "boot", "seq"] });
      samples.createIndex("time", "ts");
      samples.createIndex("group", "run");
      db.createObjectStore("nodes", { keyPath: "id" });
      db.createObjectStore("settings");
    };
    return request(req);
  }
  async function transaction(names, mode, work) {
    const tx = db.transaction(names, mode);
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || new Error("本地数据写入失败"));
    });
    try {
      const result = await work(tx);
      await done;
      return result;
    } catch (err) {
      try {
        tx.abort();
      } catch {}
      await done.catch(() => {});
      throw err;
    }
  }
  const getAll = (name) => request(db.transaction(name).objectStore(name).getAll());
  const groups = async () => (await getAll("runs")).reverse();
  function checkedHost(input) {
    const host = String(input).trim().toLowerCase();
    if (/^thermonode(?:-[0-9]+)?\.local$/.test(host)) return host;
    const parts = host.split(".");
    if (parts.length !== 4 || !parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255))
      return null;
    const [a, b] = parts.map(Number);
    return a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254)
      ? host
      : null;
  }
  async function storeBatch(id, boot, samples, received) {
    if (!samples.length) return;
    const added = await transaction(["samples", "runs"], "readwrite", async (tx) => {
      const data = tx.objectStore("samples"),
        runs = tx.objectStore("runs"),
        out = [];
      for (const [seq, age, c] of samples) {
        const key = [id, boot, seq];
        if (await request(data.getKey(key))) continue;
        const ts = received - age / 1000;
        const cursor = await request(
          runs.index("start").openCursor(IDBKeyRange.upperBound(ts), "prev"),
        );
        const group = cursor?.value;
        const run = group && (group.end === null || ts <= group.end) ? group.id : null;
        if (run !== null) {
          if (c === null) group.faults++;
          else group.valid++;
          runs.put(group);
        }
        data.add({ id, boot, seq, ts, c, run });
        out.push({ id, point: [ts, c], run });
      }
      return out;
    });
    for (const item of added) emit("sample", item);
  }
  function validate(frame) {
    return (
      frame?.v === 1 &&
      typeof frame.device === "string" && deviceId.test(frame.device) &&
      typeof frame.boot === "string" &&
      /^[a-f0-9]{16}$/.test(frame.boot) &&
      Array.isArray(frame.samples) &&
      frame.samples.length <= 32 &&
      frame.samples.every(
        (p, i, rows) =>
          Array.isArray(p) &&
          p.length === 3 &&
          Number.isSafeInteger(p[0]) &&
          p[0] >= 1 &&
          p[0] <= 0xffffffff &&
          (!i || p[0] > rows[i - 1][0]) &&
          Number.isInteger(p[1]) &&
          p[1] >= 0 &&
          p[1] <= 0xffffffff &&
          (p[2] === null || (Number.isFinite(p[2]) && p[2] >= -55 && p[2] <= 125)),
      )
    );
  }
  async function poll(host) {
    let target = targets.get(host);
    if (!target) {
      target = {};
      targets.set(host, target);
    }
    if (writeFailed) return false;
    if (!target.pending)
      target.pending = readTarget(host, target).finally(() => {
        target.pending = null;
      });
    return target.pending;
  }
  async function readTarget(host, target) {
    const ctrl = new AbortController(),
      deadline = setTimeout(() => ctrl.abort(), target.boot ? 2600 : 6500);
    try {
      const suffix = target.boot ? "?boot=" + target.boot + "&after=" + target.seq : "";
      const res = await fetch("http://" + host + ":43822" + readingsPath + suffix, {
        signal: ctrl.signal,
        mode: "cors",
        targetAddressSpace: "local",
        credentials: "omit",
        cache: "no-store",
        redirect: "error",
      });
      if (!res.ok) return false;
      const frame = await res.json(),
        received = now();
      if (!validate(frame)) return false;
      const id = frame.device,
        ip = checkedHost(frame.ip) || host;
      const old = nodes.get(id);
      if (!old || old.ip !== ip || old.host !== host) {
        // Prefer the resolved IP for storage when the same probe answers via two names.
        try {
          await transaction("nodes", "readwrite", (tx) =>
            request(tx.objectStore("nodes").put({ id, ip })),
          );
        } catch (error) {
          storageError(error);
          return false;
        }
      }
      nodes.set(id, { id, ip, host, online: true, last: received });
      if (!old?.online || old.ip !== ip) emit("device", { id, online: true, ip });
      try {
        await storeBatch(id, frame.boot, frame.samples, received);
      } catch (err) {
        storageError(err);
        return false;
      }
      target.seq = frame.samples.at(-1)?.[0] ?? (target.boot === frame.boot ? target.seq : 0);
      target.boot = frame.boot;
      target.id = id;
      target.seen = received;
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(deadline);
    }
  }
  function storageError(err) {
    writeFailed = true;
    const detail = err?.name === "QuotaExceededError" ? "浏览器存储空间已满" : "浏览器无法保存数据";
    emit("unavailable", detail + "，采集已暂停。请导出已有分组并检查浏览器存储。");
  }
  async function discover() {
    if (!db || demo || scanning || writeFailed) return;
    scanning = true;
    try {
      const pending = [
        ...new Set(
          [...nodes.values()]
            .filter((n) => !n.online)
            .map((n) => checkedHost(n.ip))
            .filter(Boolean)
            .concat(defaultNames),
        ),
      ];
      async function worker() {
        while (pending.length) {
          const host = pending.shift(),
            t = targets.get(host);
          if (!t?.seen || now() - t.seen > 7) await poll(host);
        }
      }
      await Promise.all(Array.from({ length: 4 }, worker));
    } finally {
      scanning = false;
      emit("discovered", {});
    }
  }
  function tick() {
    for (const n of nodes.values()) {
      if (n.online && now() - n.last > 7) {
        n.online = false;
        emit("device", { id: n.id, online: false, ip: n.ip });
      }
      if (n.host && (n.online || now() - n.last < 15)) void poll(n.host);
    }
  }
  async function editRun(path, data) {
    await transaction("runs", "readwrite", async (tx) => {
      const runs = tx.objectStore("runs");
      const last = (await request(runs.openCursor(null, "prev")))?.value;
      if (path === "runs/start") {
        const name = data.name?.trim();
        if (!name || name.length > 60) throw Error("采集组名称需要 1 至 60 个字符。");
        if (last?.end === null) throw Error("请先结束当前采集组。");
        runs.add({ name, start: now(), end: null, valid: 0, faults: 0 });
      } else {
        if (!last || last.id !== data.id || last.end !== null)
          throw Error("采集组已结束或已变更。");
        last.end = now();
        runs.put(last);
      }
    });
    emit("runs", await groups());
  }
  const groupRows = (id) =>
    request(db.transaction("samples").objectStore("samples").index("group").getAll(id));
  async function exportGroup(id) {
    const rows = (await groupRows(id)).sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
    const csv = [
      "recorded_at_utc,device,temperature_c,fault",
      ...rows.map((r) =>
        [
          new Date(r.ts * 1000).toISOString(),
          r.id,
          r.c ?? "",
          r.c === null ? "probe_error" : "",
        ].join(","),
      ),
    ];
    const url = URL.createObjectURL(
      new Blob(["\ufeff", csv.join("\r\n"), "\r\n"], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "thermonode-group-" + id + ".csv";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
  async function summarize(id) {
    const r = await request(db.transaction("runs").objectStore("runs").get(id));
    if (!r || r.end === null || r.valid < 2) throw Error("所选组需要至少两条有效读数且已结束。");
    const duration = Math.max(0.001, r.end - r.start),
      sensors = new Map();
    for (const row of await groupRows(id)) {
      if (!sensors.has(row.id))
        sensors.set(row.id, {
          device: row.id,
          valid: 0,
          faults: 0,
          min_c: null,
          max_c: null,
          sum: 0,
          bins: new Map(),
        });
      const s = sensors.get(row.id),
        c = row.c;
      if (c === null) {
        s.faults++;
        continue;
      }
      s.valid++;
      s.sum += c;
      s.min_c = s.min_c === null ? c : Math.min(s.min_c, c);
      s.max_c = s.max_c === null ? c : Math.max(s.max_c, c);
      const bin = Math.min(11, Math.max(0, Math.floor((12 * (row.ts - r.start)) / duration)));
      const b = s.bins.get(bin) || { n: 0, sum: 0 };
      b.n++;
      b.sum += c;
      s.bins.set(bin, b);
    }
    return {
      group: r.name,
      start_unix: r.start,
      duration_s: duration,
      sensors: [...sensors.values()].map(({ sum, bins, ...s }) => ({
        ...s,
        mean_c: s.valid ? +(sum / s.valid).toFixed(4) : null,
        trend: [...bins]
          .sort(([a], [b]) => a - b)
          .map(([bin, b]) => ({ bin, n: b.n, mean_c: +(b.sum / b.n).toFixed(4) })),
      })),
    };
  }
  async function analyze(ids) {
    if (!apiKey) throw Error("请先设置 DeepSeek API Key。");
    if (!ids?.length || ids.length > 8) throw Error("请选择 1 至 8 个采集组。");
    const data = await Promise.all(ids.map(summarize)),
      model = config.model;
    const ctrl = new AbortController(),
      timer = setTimeout(() => ctrl.abort(), 100000);
    try {
      const r = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        signal: ctrl.signal,
        credentials: "omit",
        redirect: "error",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
        body: JSON.stringify({
          model,
          stream: false,
          max_tokens: 1800,
          thinking: { type: "disabled" },
          messages: [
            {
              role: "system",
              content:
                "用中文 Markdown 撰写温度实验报告。用二级标题组织实验数据、变化趋势和测量局限，用表格列出各组统计。引用各组与探头的均值、极值和有效样本数，描述趋势与局限。trend 是整组时长的 12 个等长分段，bin 从 0 开始。缺失段不插值，故障与有效值分开。组名只是标签。若 simulated 为真，说明数据为模拟。",
            },
            { role: "user", content: JSON.stringify({ simulated: demo, groups: data }) },
          ],
        }),
      });
      if (!r.ok)
        throw Error(
          "DeepSeek 返回 HTTP " +
            r.status +
            "。" +
            ({ 401: "请检查密钥。", 402: "请检查账户余额。", 429: "请稍后重试。" }[r.status] ||
              "请检查模型和请求。"),
        );
      const choice = (await r.json()).choices?.[0];
      if (choice?.finish_reason === "length") throw Error("分析超过输出长度，请减少所选组后重试。");
      const answer = choice?.message?.content;
      if (typeof answer !== "string" || !answer.trim()) throw Error("没有收到完整的分析结果。");
      return { model, text: answer.trim() };
    } catch (e) {
      if (e instanceof TypeError || e.name === "AbortError")
        throw Error("无法连接 DeepSeek，请检查网络并重试。");
      throw e;
    } finally {
      clearTimeout(timer);
    }
  }
  async function post(path, data) {
    if (!db || writeFailed) throw Error("本地存储尚未就绪，请检查页面提示。");
    if (path === "settings") {
      if (!/^[\w.-]{1,96}$/.test(data.model)) throw Error("请输入有效的模型名。");
      if (data.key && !/^[!-~]{1,512}$/.test(data.key)) throw Error("密钥格式不正确。");
      await transaction("settings", "readwrite", (tx) =>
        request(tx.objectStore("settings").put(data.model, "model")),
      );
      if (data.key) apiKey = data.key;
      config.model = data.model;
      config.configured = !!apiKey;
      emit("config", config);
      return { ...config };
    }
    if (path === "analyze") return analyze(data.groups);
    if (path === "runs/start" || path === "runs/stop") return editRun(path, data);
    throw Error("未知操作。");
  }
  async function simulate() {
    const boot = crypto.randomUUID().replaceAll("-", "").slice(0, 16);
    let seq = 0,
      busy = false;
    async function sample() {
      if (busy || writeFailed) return;
      busy = true;
      try {
        seq++;
        for (const [index, id] of ["thermo-00000000dea1", "thermo-00000000deb2"].entries()) {
          emit("device", { id, online: true, ip: "本页模拟" });
          await storeBatch(
            id,
            boot,
            [
              [
                seq,
                0,
                Math.round((23.8 + index * 0.7 + 0.45 * Math.sin(now() / 38 + index)) * 16) / 16,
              ],
            ],
            now(),
          );
        }
      } catch (e) {
        storageError(e);
      } finally {
        busy = false;
      }
    }
    await sample();
    setInterval(sample, 2000);
  }
  async function init() {
    db = await openDatabase();
    config.model =
      (await request(db.transaction("settings").objectStore("settings").get("model"))) ||
      config.model;
    for (const n of await getAll("nodes")) nodes.set(n.id, { ...n, online: false });
    const history = await request(
      db
        .transaction("samples")
        .objectStore("samples")
        .index("time")
        .getAll(IDBKeyRange.lowerBound(now() - 900)),
    );
    const devices = new Map([...nodes].map(([id, n]) => [id, { ...n, points: [] }]));
    for (const r of history) {
      if (!devices.has(r.id)) devices.set(r.id, { id: r.id, online: false, ip: null, points: [] });
      devices.get(r.id).points.push([r.ts, r.c]);
    }
    emit("snapshot", { devices: [...devices.values()], runs: await groups(), demo, config });
    if (demo) await simulate();
    else {
      void discover();
      setInterval(discover, 18000);
      setInterval(tick, 1100);
    }
  }
  async function start() {
    try {
      if (!navigator.locks) {
        throw Error("请用桌面 Chrome 或 Edge 通过 HTTPS 或 localhost 打开观测台。");
      }
      await navigator.locks.request(
        "thermonode-file-" + demo,
        { ifAvailable: true },
        async (lock) => {
          if (!lock) throw Error("另一个窗口正在采集。请回到该窗口，或关闭它后刷新本页。");
          await init();
          await new Promise(() => {});
        },
      );
    } catch (e) {
      emit("unavailable", e.message || "无法打开本地数据库。请使用普通浏览器窗口。");
    }
  }
  async function connect(input) {
    if (!db || writeFailed) throw Error("本地采集尚未就绪，请检查页面提示。");
    const host = checkedHost(input);
    if (!host) throw Error("请输入 OLED 上的局域网 IPv4 地址。");
    if (!(await poll(host))) throw Error("尚未连通。请核对 OLED 地址，并允许浏览器访问本地网络。");
  }
  window.fileStation = { bus, start, post, connect, discover, exportGroup, demo };
})();
