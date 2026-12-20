/* ngx-l402 hosted gateway: create a paid endpoint, then manage it through a
   secret link. The manage token lives in the URL fragment (#manage=<id>.<token>),
   which browsers never send to any server, and in this browser's localStorage
   so the owner can come back. No dependencies besides qrcode.min.js. */
(function () {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const show = (el, on) => { el.hidden = !on; };
  const qs = new URLSearchParams(location.search);
  const meta = (n) => { const m = document.querySelector('meta[name="' + n + '"]'); return m ? m.content : ""; };
  // ?api= and ?gw= are for development. Manage tokens are sent to API, so a link
  // must not be able to point it elsewhere: only this page's own origin is
  // accepted, or any local port when the page itself is local.
  const isLocal = (h) => h === "localhost" || h === "127.0.0.1" || h === "[::1]";
  function override(name) {
    let u;
    try { u = new URL(qs.get(name)); } catch (_) { return null; }
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return u.origin === location.origin || (isLocal(location.hostname) && isLocal(u.hostname)) ? u.origin : null;
  }
  const API = (override("api") || meta("hosted-api")).replace(/\/+$/, "");
  const GATEWAY = (override("gw") || meta("hosted-gateway")).replace(/\/+$/, "");
  const nf = new Intl.NumberFormat();
  const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
  const store = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (_) { return null; } },
    set(k, v) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} },
  };

  /* ------------------------------------------------------------ theme */
  (function () {
    const btn = $("theme-toggle"), root = document.documentElement;
    const apply = (t) => {
      root.setAttribute("data-theme", t);
      try { localStorage.setItem("theme", t); } catch (_) {}
      btn.textContent = t === "dark" ? "☀️" : "🌙";
    };
    apply(root.getAttribute("data-theme") === "dark" ? "dark" : "light");
    btn.addEventListener("click", () => apply(root.getAttribute("data-theme") === "dark" ? "light" : "dark"));
  })();

  /* ------------------------------------------------------------ copy */
  async function copyText(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
      if (btn) { const t = btn.textContent; btn.textContent = "Copied ✓"; setTimeout(() => (btn.textContent = t), 1400); }
      return true;
    } catch (_) { return false; }
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest("[data-copy]");
    if (b) copyText($(b.getAttribute("data-copy")).textContent, b);
  });

  /* ------------------------------------------------------------ backend */
  async function call(method, path, body, token) {
    const headers = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    let res;
    try {
      res = await fetch(API + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch (_) {
      throw new Error("Couldn't reach the ngx-l402 service. Check your connection and try again.");
    }
    if (res.status === 204) return null;
    const ct = res.headers.get("content-type") || "";
    const data = ct.includes("application/json") ? await res.json().catch(() => ({})) : await res.text();
    if (!res.ok) throw Object.assign(new Error((data && data.error) || "Request failed (" + res.status + ")."), { status: res.status });
    return data;
  }
  let limits = { min_price_sats: 1, max_price_sats: 100000 };
  call("GET", "/api/config").then((c) => { if (c) limits = c; }).catch(() => {});

  /* ------------------------------------------------------------ sats → local money */
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
  const CUR = /Calcutta|Kolkata/.test(tz) || /-IN$/i.test(navigator.language || "") ? "inr" : "usd";
  let btcPrice = null;
  const fiatListeners = [];
  fetch("https://api.coingecko.com/api/v3/simple/price?ids=bitcoin&vs_currencies=" + CUR)
    .then((r) => r.json())
    .then((j) => { btcPrice = j && j.bitcoin && j.bitcoin[CUR]; fiatListeners.forEach((f) => f()); })
    .catch(() => {});
  function fiat(s) {
    if (!btcPrice || !(s > 0)) return "";
    const v = (s / 1e8) * btcPrice;
    const opts = { style: "currency", currency: CUR.toUpperCase() };
    if (v < 1) opts.maximumSignificantDigits = 2; else opts.maximumFractionDigits = v < 100 ? 2 : 0;
    return "≈ " + new Intl.NumberFormat(undefined, opts).format(v);
  }
  const sats = (n) => nf.format(n) + (n === 1 ? " sat" : " sats");
  // The whole number in a price field, or 0. `parseInt` would read 1e3 as 1.
  const satsIn = (input) => { const n = Number(input.value); return Number.isInteger(n) ? n : 0; };

  /* ------------------------------------------------------------ small helpers */
  function hint(el, state, text) {
    el.dataset.state = state || "";
    el.textContent = (state === "ok" ? "✓ " : "") + text;
  }
  function mark(input, state) {
    input.classList.toggle("is-ok", state === "ok");
    input.classList.toggle("is-bad", state === "bad");
  }
  function debounce(fn, ms) {
    let t;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function svgIcon(id) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("width", "16"); s.setAttribute("height", "16"); s.setAttribute("aria-hidden", "true");
    const u = document.createElementNS("http://www.w3.org/2000/svg", "use");
    u.setAttribute("href", "#" + id);
    s.append(u);
    return s;
  }

  /* ------------------------------------------------------------ tool price lists */
  // tools: [{name, description, priceable}]; prices: {name: sats | null (free)}
  function toolRows(box, tools, prices, defaultPrice) {
    box.innerHTML = "";
    if (!tools.length) {
      box.append(el("div", "tool", "Your server lists no tools yet. Every tool it adds will cost the price below."));
      return;
    }
    tools.forEach((t) => {
      const row = el("div", "tool");
      const info = el("div", "tool__info");
      info.append(el("div", "tool__name", t.name), el("div", "tool__desc", t.description || ""));
      row.append(info);
      if (t.priceable === false) {
        const f = el("div", "tool__fixed", "Costs the default price");
        f.title = "This name has characters we can't price on its own.";
        row.append(f);
      } else {
        const p = prices[t.name];
        const box2 = el("div", "tool__price");
        const inp = document.createElement("input");
        inp.type = "number"; inp.min = "1"; inp.step = "1"; inp.inputMode = "numeric";
        inp.dataset.tool = t.name;
        inp.placeholder = defaultPrice > 0 ? String(defaultPrice) : "";
        inp.setAttribute("aria-label", "Price for " + t.name + " in sats");
        if (typeof p === "number") inp.value = p;
        const free = el("button", "chip", "Free");
        free.type = "button";
        free.dataset.free = t.name;
        free.setAttribute("aria-pressed", p === null ? "true" : "false");
        const sync = () => {
          const on = free.getAttribute("aria-pressed") === "true";
          inp.disabled = on;
          row.classList.toggle("is-free", on);
        };
        free.addEventListener("click", () => {
          free.setAttribute("aria-pressed", free.getAttribute("aria-pressed") === "true" ? "false" : "true");
          sync();
          box.dispatchEvent(new Event("input", { bubbles: true }));
        });
        sync();
        box2.append(inp, el("span", "unit", "sats"), free);
        row.append(box2);
      }
      box.append(row);
    });
  }
  function readTools(box) {
    const out = [];
    box.querySelectorAll("input[data-tool]").forEach((inp) => {
      const free = box.querySelector('[data-free="' + CSS.escape(inp.dataset.tool) + '"]');
      if (free && free.getAttribute("aria-pressed") === "true") out.push({ name: inp.dataset.tool, price_sats: null });
      else if (inp.value.trim()) out.push({ name: inp.dataset.tool, price_sats: satsIn(inp) });
    });
    return out;
  }
  function setPlaceholders(box, price) {
    box.querySelectorAll("input[data-tool]").forEach((i) => (i.placeholder = price > 0 ? String(price) : ""));
  }
  const toolsKey = (list) => JSON.stringify([...list].sort((a, b) => (a.name < b.name ? -1 : 1)));
  function priceIssue(p, who, info) {
    const pre = who ? who + ": " : "";
    if (!(p >= limits.min_price_sats && p <= limits.max_price_sats))
      return pre + "choose between " + nf.format(limits.min_price_sats) + " and " + nf.format(limits.max_price_sats) + " sats.";
    if (info && info.min_sats && p < info.min_sats) return pre + "your wallet only accepts " + sats(info.min_sats) + " or more.";
    if (info && info.max_sats && p > info.max_sats) return pre + "your wallet accepts at most " + sats(info.max_sats) + " per payment.";
    return null;
  }

  /* ============================================================ CREATE */
  const fUrl = $("f-url"), fPrice = $("f-price"), fPriceMcp = $("f-price-mcp"), fLn = $("f-ln"), fName = $("f-name"), fTerms = $("f-terms");
  const hUrl = $("h-url"), hPrice = $("h-price"), hLn = $("h-ln");
  const HINT_URL = hUrl.textContent, HINT_LN = hLn.textContent;
  const check = { url: { state: "", seq: 0, value: "" }, ln: { state: "", seq: 0, value: "", info: null } };
  let mcpInfo = null;
  let pricedUrl = ""; // the server whose tools are in the price list
  let step = 1;

  const defaultPrice = () => satsIn(mcpInfo ? fPriceMcp : fPrice);

  function urlSyntax(v) {
    let u;
    try { u = new URL(v); } catch (_) { return "Enter a full URL, like https://example.com/mcp"; }
    if (u.protocol !== "https:" && u.protocol !== "http:") return "The URL must start with https:// or http://";
    if (!u.hostname.includes(".") && !u.hostname.startsWith("[")) return "That hostname doesn't look public.";
    if (u.search || u.hash) return "Use the URL without ?query or #fragment.";
    if (u.username || u.password) return "Don't put a username or password in the URL.";
    return null;
  }
  const LN_RE = /^[a-z0-9._+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

  function renderChecks(r) {
    const ul = $("checks");
    ul.innerHTML = "";
    const add = (title, detail) => {
      const li = el("li");
      const ic = el("span", "ic"); ic.append(svgIcon("i-check"));
      const t = el("span"); t.append(el("b", null, title), " " + detail);
      li.append(ic, t);
      ul.append(li);
    };
    if (!r) { show(ul, false); return; }
    add("Reachable", "from our gateway");
    if (r.kind === "mcp") {
      const m = r.mcp;
      add("MCP server", (m.server_name || "unnamed") + (m.server_version ? " " + m.server_version : "") + " · protocol " + m.protocol_version);
      add(m.tools.length + (m.tools.length === 1 ? " tool" : " tools"), "read from tools/list, ready to price");
    } else {
      add("HTTP API", "no MCP handshake, so each request has one price");
    }
    show(ul, true);
  }

  function setKind(info, url) {
    mcpInfo = info;
    show($("p-mcp"), !!info);
    show($("p-http"), !info);
    $("p-title").textContent = info ? "Price each tool" : "Set your price";
    $("p-sub").textContent = info
      ? "Leave a tool empty to charge the default below, or mark it free."
      : "What a client pays for each request.";
    $("st2-sub").textContent = info ? "Per tool" : "Per request";
    if (info) {
      if (!fPriceMcp.value) fPriceMcp.value = fPrice.value || 10;
      // Checking the same server again keeps the prices already entered.
      const prices = {};
      if (url === pricedUrl) readTools($("mcp-tools")).forEach((t) => (prices[t.name] = t.price_sats));
      pricedUrl = url;
      toolRows($("mcp-tools"), info.tools, prices, defaultPrice());
      if (!fName.value.trim() && info.server_name) fName.value = info.server_name;
    }
    preview();
  }

  const runUrlCheck = debounce(async () => {
    const v = fUrl.value.trim();
    if (!v || urlSyntax(v)) return;
    const seq = ++check.url.seq;
    check.url.state = "busy";
    hint(hUrl, "busy", "Checking your server…");
    mark(fUrl, "");
    renderChecks(null);
    try {
      const r = await call("POST", "/api/check/upstream", { upstream_url: v });
      if (seq !== check.url.seq) return;
      check.url = { state: "ok", seq, value: v, normalized: r.upstream_url };
      setKind(r.kind === "mcp" && r.mcp ? r.mcp : null, r.upstream_url);
      hint(hUrl, "", "");
      renderChecks(r);
      mark(fUrl, "ok");
    } catch (ex) {
      if (seq !== check.url.seq) return;
      check.url = { state: "bad", seq, value: v };
      hint(hUrl, "bad", ex.message);
      mark(fUrl, "bad");
    }
    show($("create-error"), false); // Continue may have been pressed too early
    nav();
  }, 600);

  fUrl.addEventListener("input", () => {
    check.url = { state: "", seq: check.url.seq + 1, value: "" };
    setKind(null);
    renderChecks(null);
    mark(fUrl, "");
    hint(hUrl, "", HINT_URL);
    nav();
    runUrlCheck();
  });
  fUrl.addEventListener("blur", () => {
    const v = fUrl.value.trim();
    const bad = v && urlSyntax(v);
    if (bad) { hint(hUrl, "bad", bad); mark(fUrl, "bad"); }
  });
  $("f-url-check").addEventListener("click", () => {
    const v = fUrl.value.trim();
    const bad = !v ? "Enter your server's URL." : urlSyntax(v);
    if (bad) { hint(hUrl, "bad", bad); mark(fUrl, "bad"); return; }
    runUrlCheck();
  });
  fName.addEventListener("input", preview);

  function priceProblem() {
    const info = check.ln.info;
    const d = priceIssue(defaultPrice(), mcpInfo ? "Default price" : "", info);
    if (d) return d;
    if (mcpInfo) {
      for (const t of readTools($("mcp-tools"))) {
        if (t.price_sats === null) continue;
        const bad = priceIssue(t.price_sats, t.name, info);
        if (bad) return bad;
      }
    }
    return null;
  }
  function onPrice() {
    const p = satsIn(fPrice);
    document.querySelectorAll("#p-http .chip").forEach((c) => c.classList.toggle("is-on", +c.dataset.price === p));
    $("price-fiat").textContent = p > 0 ? fiat(p) : "";
    setPlaceholders($("mcp-tools"), defaultPrice());
    const bad = step >= 2 && priceProblem();
    hint(hPrice, bad ? "bad" : "", bad || "");
    preview();
    nav();
  }
  fPrice.addEventListener("input", onPrice);
  fPriceMcp.addEventListener("input", onPrice);
  $("mcp-tools").addEventListener("input", onPrice);
  document.querySelectorAll("#p-http .chip").forEach((c) =>
    c.addEventListener("click", () => { fPrice.value = c.dataset.price; onPrice(); }));

  const runLnCheck = debounce(async () => {
    const v = fLn.value.trim();
    if (!LN_RE.test(v)) return;
    const seq = ++check.ln.seq;
    hint(hLn, "busy", "Checking with " + v.split("@")[1] + "…");
    mark(fLn, "");
    try {
      const info = await call("POST", "/api/check/lightning-address", { lightning_address: v });
      if (seq !== check.ln.seq) return;
      check.ln = { state: "ok", seq, value: v, info };
      const range = info.min_sats || info.max_sats
        ? " It accepts " + nf.format(info.min_sats || 1) + " to " + nf.format(info.max_sats || 0) + " sats per payment." : "";
      hint(hLn, "ok", info.address + " can receive payments." + range);
      mark(fLn, "ok");
      $("wallet-help").open = false;
    } catch (ex) {
      if (seq !== check.ln.seq) return;
      check.ln = { state: "bad", seq, value: v, info: null };
      hint(hLn, "bad", ex.message);
      mark(fLn, "bad");
    }
    show($("create-error"), false);
    onPrice();
  }, 600);
  fLn.addEventListener("input", () => {
    check.ln = { state: "", seq: check.ln.seq + 1, value: "", info: null };
    mark(fLn, "");
    hint(hLn, "", HINT_LN);
    preview();
    nav();
    runLnCheck();
  });

  /* live preview */
  function preview() {
    const p = Math.max(0, defaultPrice());
    const pf = fiat(p);
    const span = (cls, t) => '<span class="' + cls + '">' + t + "</span>";
    const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    let tool = null, toolPrice = p;
    if (mcpInfo) {
      const priced = readTools($("mcp-tools")).filter((t) => t.price_sats !== null);
      const firstPaid = mcpInfo.tools.find((t) => !readTools($("mcp-tools")).some((x) => x.name === t.name && x.price_sats === null));
      tool = (priced[0] && priced[0].name) || (firstPaid && firstPaid.name) || "your_tool";
      const own = priced.find((t) => t.name === tool);
      toolPrice = own ? own.price_sats : p;
    }
    const url = GATEWAY + "/your-id/" + (mcpInfo ? "mcp" : "");
    const lines = mcpInfo
      ? [
        span("c", "# an agent calls a paid tool"),
        "POST " + esc(url),
        span("k", "tools/call") + " " + span("s", esc(tool)),
        "",
        span("w", "← payment required: " + sats(toolPrice) + (fiat(toolPrice) ? " (" + fiat(toolPrice) + ")" : "")),
        span("k", "WWW-Authenticate:") + ' L402 macaroon="…", invoice="' + span("s", "lnbc" + toolPrice * 10 + "n1…") + '"',
        span("c", "# paid to " + esc(fLn.value.trim() || "your Lightning address")),
        "",
        span("c", "# the agent pays and retries with the proof"),
        span("o", "← 200 OK, answered by " + esc(fName.value.trim() || (mcpInfo.server_name || "your server"))),
      ]
      : [
        "$ curl " + esc(url) + "data",
        span("w", "HTTP/1.1 402 Payment Required"),
        span("k", "WWW-Authenticate:") + ' L402 macaroon="…", invoice="' + span("s", "lnbc" + p * 10 + "n1…") + '"',
        span("c", "# " + sats(p) + (pf ? " (" + pf + ")" : "") + ", paid to " + esc(fLn.value.trim() || "your Lightning address")),
        "",
        span("c", "# the client pays, then retries with the proof"),
        '$ curl -H "Authorization: L402 &lt;macaroon&gt;:&lt;preimage&gt;" …',
        span("o", "HTTP/1.1 200 OK"),
      ];
    $("pv").innerHTML = lines.join("\n");
    const base = mcpInfo ? toolPrice : p;
    [["e1", 100], ["e2", 1000], ["e3", 10000]].forEach(([id, n]) => {
      $(id).textContent = base * n < 1e7 ? nf.format(base * n) : compact.format(base * n);
      $(id + "f").textContent = fiat(base * n);
    });
  }
  fiatListeners.push(onPrice);

  /* wizard navigation */
  function stepProblem(n) {
    if (n === 1) {
      const v = fUrl.value.trim();
      if (!v) return "Enter your server's URL.";
      const bad = urlSyntax(v);
      if (bad) return bad;
      if (check.url.state === "busy") return "Still checking your server…";
      if (check.url.state === "bad" && check.url.value === v) return hUrl.textContent;
      if (check.url.state !== "ok" || check.url.value !== v) return "Press Check so we can test your server first.";
    }
    if (n === 2) return priceProblem();
    if (n === 3) {
      const v = fLn.value.trim();
      if (!LN_RE.test(v)) return "Enter the Lightning address that should receive payments.";
      if (check.ln.state === "bad" && check.ln.value === v) return hLn.textContent;
      if (check.ln.state !== "ok" || check.ln.value !== v) return "Checking your Lightning address…";
      return priceProblem();
    }
    return null;
  }
  function reachable(n) {
    for (let i = 1; i < n; i++) if (stepProblem(i)) return false;
    return true;
  }
  function nav() {
    document.querySelectorAll("#create-form [data-step]").forEach((s) => show(s, +s.dataset.step === step));
    document.querySelectorAll(".stepper [data-go]").forEach((b) => {
      const n = +b.dataset.go;
      b.toggleAttribute("aria-current", n === step);
      if (n === step) b.setAttribute("aria-current", "step");
      b.classList.toggle("is-done", n < step);
      b.querySelector(".dot").textContent = n < step ? "✓" : String(n);
      b.disabled = n !== step && !reachable(n);
    });
    $("back-btn").style.visibility = step === 1 ? "hidden" : "visible";
    show($("next-btn"), step < 4);
    $("next-btn").textContent = step === 3 ? "Review" : "Continue";
    if (step === 4) review();
  }
  function go(n) {
    $("create-error").hidden = true;
    step = n;
    nav();
    onPrice();
    const first = document.querySelector('#create-form [data-step="' + n + '"] input:not([type=checkbox]), #create-form [data-step="' + n + '"] button.chip');
    if (first && window.innerWidth > 900) first.focus({ preventScroll: true });
  }
  $("next-btn").addEventListener("click", () => {
    const bad = stepProblem(step);
    if (bad) { $("create-error").textContent = bad; show($("create-error"), true); return; }
    go(step + 1);
  });
  $("back-btn").addEventListener("click", () => go(Math.max(1, step - 1)));
  document.querySelectorAll(".stepper [data-go]").forEach((b) => b.addEventListener("click", () => go(+b.dataset.go)));

  function review() {
    $("r-up").textContent = check.url.normalized || fUrl.value.trim();
    $("r-kind").textContent = mcpInfo ? "MCP server · " + mcpInfo.tools.length + " tools" : "HTTP API";
    if (mcpInfo) {
      const t = readTools($("mcp-tools"));
      const free = t.filter((x) => x.price_sats === null).length, own = t.length - free;
      $("r-price").textContent = sats(defaultPrice()) + " per tool call by default" +
        (own ? " · " + own + " with their own price" : "") + (free ? " · " + free + " free" : "");
    } else {
      $("r-price").textContent = sats(defaultPrice()) + " per request";
    }
    $("r-ln").textContent = fLn.value.trim();
  }

  function setProgress(id, state) { $(id).dataset.state = state; }
  $("create-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    // Enter in a field submits the form: before the last step it means Continue.
    if (step < 4) return $("next-btn").click();
    const err = $("create-error");
    show(err, false);
    const problem = stepProblem(1) || stepProblem(2) || stepProblem(3) || (!fTerms.checked && "Please accept the beta terms.");
    if (problem) { err.textContent = problem; show(err, true); return; }
    const btn = $("create-btn");
    btn.disabled = true;
    show($("create-steps"), true);
    ["s-url", "s-ln", "s-gw"].forEach((s) => setProgress(s, "busy"));
    try {
      const res = await call("POST", "/api/apis", {
        upstream_url: fUrl.value.trim(),
        price_sats: defaultPrice(),
        lightning_address: fLn.value.trim(),
        name: fName.value.trim(),
        accept_terms: true,
        kind: mcpInfo ? "mcp" : "http",
        tools: mcpInfo ? readTools($("mcp-tools")) : [],
      });
      ["s-url", "s-ln", "s-gw"].forEach((s) => setProgress(s, "ok"));
      await new Promise((r) => setTimeout(r, 400));
      openManage(res.id, res.manage_token, res, true);
    } catch (ex) {
      show($("create-steps"), false);
      err.textContent = ex.message;
      show(err, true);
    } finally {
      btn.disabled = false;
    }
  });

  /* ============================================================ MANAGE */
  let current = null; // { id, token, api }
  let liveTools = null;
  // A request can finish after another endpoint was opened.
  const isOpen = (id) => !!current && current.id === id;
  const isLive = () => !!current && current.api.status === "active" && current.api.verified;

  /* endpoints remembered on this browser */
  const SAVED = "ngxl402:endpoints";
  function saved() { return store.get(SAVED) || []; }
  function remember(id, token, api) {
    const list = saved().filter((x) => x.id !== id);
    list.unshift({ id, token, name: api.name, kind: api.kind });
    store.set(SAVED, list.slice(0, 30));
  }
  function forget(id) { store.set(SAVED, saved().filter((x) => x.id !== id)); }
  function renderApps() {
    const list = saved();
    show($("apps-create"), list.length > 0);
    document.querySelectorAll("[data-apps]").forEach((box) => {
      box.innerHTML = "";
      list.forEach((x) => {
        const a = el("a");
        a.href = location.pathname + location.search + "#manage=" + x.id + "." + x.token;
        if (isOpen(x.id)) a.setAttribute("aria-current", "page");
        a.append(el("span", null, x.name || x.id), el("span", "tag", x.kind === "mcp" ? "MCP" : "API"));
        box.append(a);
      });
    });
  }

  function manageLink(id, token) {
    return location.origin + location.pathname + location.search + "#manage=" + id + "." + token;
  }
  function flash(msg) {
    const e = $("m-ok");
    e.textContent = msg;
    show(e, true);
    clearTimeout(flash.t);
    flash.t = setTimeout(() => show(e, false), 3500);
  }
  function mError(msg) { $("m-error").textContent = msg || ""; show($("m-error"), !!msg); }
  function mFailed({ id, api }, ex) { mError((isOpen(id) ? "" : (api.name || id) + ": ") + ex.message); }

  /* tabs */
  function tab(name) {
    document.querySelectorAll(".tabs [data-tab]").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === name ? "true" : "false"));
    document.querySelectorAll("[data-panel]").forEach((p) => show(p, p.dataset.panel === name));
  }
  document.querySelectorAll(".tabs [data-tab]").forEach((b) => b.addEventListener("click", () => tab(b.dataset.tab)));

  function render(api) {
    const isMcp = api.kind === "mcp";
    $("m-kind").textContent = isMcp ? "MCP server" : "HTTP API";
    $("m-title").textContent = api.name || "Your paid endpoint";
    $("m-gw").textContent = api.gateway_url;
    const st = $("m-status");
    const pending = !api.verified && api.status === "active";
    st.className = "status status--" + (pending ? "pending" : api.status);
    st.textContent = pending ? "Not live yet" : { active: "Live", paused: "Paused", disabled: "Disabled" }[api.status] || api.status;
    show($("m-pending"), !api.verified && api.status !== "disabled");
    $("p-title2").textContent = api.verified ? "Only paid calls reach your server" : "Last step: let only paid calls in";
    $("p-sub2").textContent = api.verified
      ? "The gateway adds a secret header to every request it forwards, and your server refuses requests without it. Keep that check in place: without it, anyone who finds your server's own URL can skip the paywall."
      : "The gateway adds a secret header to every request it forwards. Make your server refuse requests without it, then check. That shows the server is yours, and stops anyone who finds its own URL from skipping the paywall.";
    $("door-check").textContent = api.verified ? "Check my server" : "Check and go live";
    $("pause-btn").textContent = api.status === "paused" ? "Resume" : "Pause";
    $("pause-btn").disabled = api.status === "disabled";
    show($("m-disabled"), api.status === "disabled");
    $("m-disabled").textContent = "The ngx-l402 team disabled this endpoint" + (api.status_reason ? ": " + api.status_reason : "") +
      ". Open an issue if you think that's a mistake.";

    // overview
    $("m-up").textContent = api.upstream_url;
    $("m-ln").textContent = api.lightning_address;
    $("m-price").textContent = isMcp
      ? sats(api.price_sats) + " per tool call by default" +
        (api.tools.length ? " · " + api.tools.map((t) => t.name + " " + (t.price_sats === null ? "free" : sats(t.price_sats))).join(", ") : "")
      : sats(api.price_sats) + " per request";
    $("m-manifest").href = new URL(api.gateway_url).origin + "/.well-known/l402-services";
    $("c-sub").textContent = isMcp
      ? "Add it to any MCP client that can pay L402 invoices."
      : "Any HTTP client works; an L402 client pays and retries for you.";
    $("c-snippet").textContent = isMcp
      ? JSON.stringify({ mcpServers: { [(api.name || "paid").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "paid"]: { url: api.gateway_url } } }, null, 2)
      : "curl -i " + api.gateway_url;
    show($("t-mcp"), isMcp);
    show($("t-http"), !isMcp);
    $("t-sub").textContent = isMcp
      ? "Call a tool through your paid URL like an agent would, pay the invoice, and watch the call reach your server."
      : "Call your paid URL like a client would, pay the invoice, and watch the request reach your server.";
    $("t-prefix").textContent = new URL(api.gateway_url).pathname;
    $("t-prefix").title = api.gateway_url;
    $("t-go").disabled = $("t-call").disabled = !isLive();

    // prices
    show($("pp-mcp"), isMcp);
    show($("pp-http"), !isMcp);
    $("pp-sub").textContent = isMcp ? "Leave a tool empty to charge the default, or mark it free." : "What a client pays for each request.";

    // protect
    $("secret").textContent = api.origin_secret;
    renderSnippet();

    // settings
    $("l-edit-url").textContent = isMcp ? "MCP server URL" : "API URL";
    const locked = api.status === "disabled";
    document.querySelectorAll("#edit-form input, #save-btn, #price-form input, #price-form button").forEach((x) => (x.disabled = locked));
    renderApps();
  }

  // The forms aren't part of render(), which would drop unsaved changes.
  function fillPrices(api) {
    $("e-price").value = $("e-price-mcp").value = api.price_sats;
    if (api.kind === "mcp") renderToolEditors(api, api.tools);
  }
  function fillSettings(api) {
    const f = $("edit-form");
    f.name.value = api.name;
    f.lightning_address.value = api.lightning_address;
    f.upstream_url.value = api.upstream_url;
  }
  function renderToolEditors(api, shown) {
    const known = liveTools || [];
    const names = new Set(known.map((t) => t.name));
    const tools = known.concat(api.tools.filter((t) => !names.has(t.name))
      .map((t) => ({ name: t.name, description: liveTools ? "Not on your server right now" : "", priceable: true })));
    const byName = (list) => Object.fromEntries(list.map((t) => [t.name, t.price_sats]));
    const prices = byName(api.tools);
    toolRows($("edit-tools"), tools, byName(shown), satsIn($("e-price-mcp")));
    const sel = $("t-tool"), was = sel.value;
    sel.innerHTML = "";
    tools.forEach((t) => {
      const p = prices[t.name];
      const o = el("option", null, t.name + " · " + (p === null ? "free" : sats(typeof p === "number" ? p : api.price_sats)));
      o.value = t.name;
      sel.append(o);
    });
    if (was) sel.value = was;
  }
  async function loadLiveTools() {
    if (!current || current.api.kind !== "mcp") return;
    const { id, token } = current;
    $("pp-read").textContent = "Reading tools from your server…";
    let tools = null, note;
    try {
      tools = (await call("POST", "/api/apis/" + id + "/tools", {}, token)).tools;
      note = tools.length + " tools read from your server just now.";
    } catch (ex) {
      note = "Couldn't read tools: " + ex.message;
    }
    if (!isOpen(id)) return;
    liveTools = tools;
    $("pp-read").textContent = note;
    renderToolEditors(current.api, readTools($("edit-tools")));
  }

  function openManage(id, token, api, fresh) {
    current = { id, token, api };
    remember(id, token, api);
    $("m-link").textContent = manageLink(id, token);
    show($("save-link"), !!fresh);
    history.replaceState(null, "", location.pathname + location.search + "#manage=" + id + "." + token);
    liveTools = null;
    resetTester();
    armDelete(false);
    mError("");
    $("door").dataset.state = "";
    $("door-result").textContent = api.verified
      ? "Check whether your server still refuses requests that skip the gateway."
      : "Added the check and deployed? We'll call your server without the secret, with a wrong one, and with yours.";
    render(api);
    fillPrices(api);
    fillSettings(api);
    tab(api.verified ? "overview" : "protect");
    loadLiveTools();
    show($("view-create"), false);
    show($("view-deleted"), false);
    show($("view-manage"), true);
    window.scrollTo(0, 0);
  }
  $("m-link-copy").addEventListener("click", (e) => copyText($("m-link").textContent, e.currentTarget));

  /* snippets */
  const SNIPPETS = {
    express: (s) =>
      "// .env: L402_GATEWAY_SECRET=" + s + "\n" +
      "const gatewaySecret = process.env.L402_GATEWAY_SECRET;\n" +
      "if (!gatewaySecret) throw new Error(\"L402_GATEWAY_SECRET is not set\");\n\n" +
      "app.use((req, res, next) => {\n" +
      "  if (req.get(\"x-l402-gateway-secret\") !== gatewaySecret) {\n" +
      "    return res.status(403).json({ error: \"Use the paid URL\" });\n" +
      "  }\n" +
      "  next();\n" +
      "});",
    fastapi: (s) =>
      "# env: L402_GATEWAY_SECRET=" + s + "\n" +
      "import os\nfrom fastapi import Request\nfrom fastapi.responses import JSONResponse\n\n" +
      "GATEWAY_SECRET = os.environ.get(\"L402_GATEWAY_SECRET\")\n" +
      "if not GATEWAY_SECRET:\n" +
      "    raise RuntimeError(\"L402_GATEWAY_SECRET is not set\")\n\n" +
      "@app.middleware(\"http\")\n" +
      "async def require_paywall(request: Request, call_next):\n" +
      "    if request.headers.get(\"x-l402-gateway-secret\") != GATEWAY_SECRET:\n" +
      "        return JSONResponse({\"error\": \"Use the paid URL\"}, status_code=403)\n" +
      "    return await call_next(request)",
    go: (s) =>
      "// env: L402_GATEWAY_SECRET=" + s + "\n" +
      "func requirePaywall(next http.Handler) http.Handler {\n" +
      "\tsecret := os.Getenv(\"L402_GATEWAY_SECRET\")\n" +
      "\tif secret == \"\" {\n" +
      "\t\tlog.Fatal(\"L402_GATEWAY_SECRET is not set\")\n" +
      "\t}\n" +
      "\treturn http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {\n" +
      "\t\tif r.Header.Get(\"X-L402-Gateway-Secret\") != secret {\n" +
      "\t\t\thttp.Error(w, \"Use the paid URL\", http.StatusForbidden)\n" +
      "\t\t\treturn\n" +
      "\t\t}\n" +
      "\t\tnext.ServeHTTP(w, r)\n" +
      "\t})\n" +
      "}",
    nginx: (s) =>
      "# in the server or location that serves your API\n" +
      "if ($http_x_l402_gateway_secret != \"" + s + "\") {\n" +
      "    return 403;\n" +
      "}",
  };
  let snip = "express";
  function renderSnippet() {
    if (!current) return;
    $("snippet").textContent = SNIPPETS[snip](current.api.origin_secret);
    document.querySelectorAll("[data-snip]").forEach((t) => t.setAttribute("aria-selected", t.dataset.snip === snip ? "true" : "false"));
  }
  document.querySelectorAll("[data-snip]").forEach((t) => t.addEventListener("click", () => { snip = t.dataset.snip; renderSnippet(); }));

  $("door-check").addEventListener("click", async (e) => {
    if (!current) return;
    const b = e.currentTarget, out = $("door-result"), box = $("door"), { id, token, api } = current;
    b.disabled = true;
    box.dataset.state = "";
    out.textContent = "Calling your server with and without the secret…";
    try {
      const r = await call("POST", "/api/apis/" + id + "/verify", {}, token);
      if (!isOpen(id)) return;
      box.dataset.state = r.result === "enforced" ? "closed" : "open";
      out.textContent = {
        enforced: "Closed ✓  Your server refuses requests without the secret and accepts ours.",
        open: "Still open: your server answered a request that had no secret.",
        any_value: "Almost: your server accepts any value in the header. Compare it with your secret.",
        refuses_gateway: "Your server refused the right secret too. Check that it has the same value, with no extra spaces.",
        unreachable: "We couldn't connect to your server, so this proves nothing yet. Is it up and reachable from the internet?",
        unclear: "Couldn't tell: your server has to answer 401 or 403 without the secret, and normally with it.",
      }[r.result] || "";
      current.api = r.api;
      render(r.api);
      if (!api.verified && r.api.verified) {
        flash(isLive() ? "Your paid URL is live." : "Your server passed the check. Resume the endpoint to take its paid URL live.");
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
    } catch (ex) {
      if (isOpen(id)) out.textContent = ex.message;
    } finally {
      b.disabled = false;
    }
  });

  /* ---------------- test calls ---------------- */
  // The call waiting for payment: { macaroon, invoice, id, url or mcp }.
  let pay = null;
  function resetTester() {
    pay = null;
    show($("t-invoice"), false);
    show($("t-result"), false);
    tmsg("");
  }
  function invoiceSats(inv) {
    const m = (inv || "").match(/^ln(?:bcrt|bc|tbs|tb)(\d+)([munp])?1/i);
    if (!m) return null;
    const msatPerUnit = { m: 1e8, u: 1e5, n: 1e2, p: 0.1 };
    return (parseInt(m[1], 10) * (m[2] ? msatPerUnit[m[2].toLowerCase()] : 1e11)) / 1000;
  }
  function parseChallenge(h) {
    if (!h) return null;
    const mac = /macaroon="([^"]+)"/.exec(h), inv = /invoice="([^"]+)"/.exec(h);
    return mac && inv ? { macaroon: mac[1], invoice: inv[1] } : null;
  }
  function tmsg(text, isError) {
    const e = $("t-msg");
    e.textContent = text || "";
    e.style.color = isError ? "var(--bad)" : "";
    show(e, !!text);
  }
  function showInvoice(ch, what, retry) {
    pay = { ...ch, ...retry };
    const s = invoiceSats(ch.invoice);
    $("t-amt").innerHTML = "";
    $("t-amt").append(s != null ? sats(s) : "Invoice");
    if (s && fiat(s)) $("t-amt").append(el("small", null, fiat(s)));
    $("t-to").textContent = "to " + current.api.lightning_address + " · for " + what;
    $("t-wallet").href = "lightning:" + ch.invoice;
    $("t-preimage").value = "";
    drawQr(ch.invoice);
    tmsg("");
    show($("t-invoice"), true);
  }
  function drawQr(invoice) {
    const e = $("t-qr");
    e.innerHTML = "";
    if (typeof qrcode !== "function") return;
    try {
      const q = qrcode(0, "L");
      q.addData(("lightning:" + invoice).toUpperCase(), "Alphanumeric");
      q.make();
      e.innerHTML = q.createSvgTag({ cellSize: 4, margin: 0, scalable: true });
    } catch (_) { /* too long for a QR: the buttons still work */ }
  }
  async function bodyPreview(resp) {
    let t = await resp.text().catch(() => "");
    if ((resp.headers.get("content-type") || "").includes("json")) {
      try { t = JSON.stringify(JSON.parse(t), null, 2); } catch (_) {}
    }
    return t.length > 2000 ? t.slice(0, 2000) + "\n…" : t || "(empty body)";
  }
  function result(ok, head, body) {
    const h = $("t-result-head");
    h.className = "alert " + (ok ? "alert--ok" : "alert--error");
    h.textContent = head;
    $("t-body").textContent = body;
    show($("t-result"), true);
  }

  // HTTP API
  function testUrl() { return current.api.gateway_url + $("t-path").value.trim().replace(/^\/+/, ""); }
  $("t-go").addEventListener("click", async () => {
    if (!current) return;
    const { id } = current, url = testUrl(), btn = $("t-go");
    resetTester();
    tmsg("→ GET " + url);
    btn.disabled = true;
    try {
      const resp = await fetch(url);
      if (!isOpen(id)) return;
      if (resp.status === 402) {
        const ch = parseChallenge(resp.headers.get("WWW-Authenticate"));
        if (!ch) return tmsg("Got 402, but the browser couldn't read the invoice.", true);
        showInvoice(ch, url.replace(/^https?:\/\//, ""), { id, url });
      } else if (resp.status === 503) {
        tmsg("This endpoint is paused. Resume it first.", true);
      } else {
        tmsg("Unexpected HTTP " + resp.status + " from the gateway.", true);
      }
    } catch (_) {
      if (isOpen(id)) tmsg("Couldn't reach the gateway from this browser.", true);
    } finally {
      btn.disabled = !isLive();
    }
  });

  // MCP: speaks 2025-06-18 like most clients today, so the gateway prices the
  // call from its body and answers an unpaid one with 200 + a JSON-RPC error.
  // A server without `initialize` only speaks 2026-07-28, so it gets that.
  const MCP_VERSION = "2025-06-18", MCP_MODERN = "2026-07-28";
  const MCP_CLIENT = { name: "ngx-l402 tester", version: "1" };
  let rpcId = 10;
  function rpcFrom(text) {
    try { return JSON.parse(text); } catch (_) {}
    let found = null;
    text.split(/\r?\n\r?\n/).forEach((ev) => {
      const data = ev.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
      try { const m = JSON.parse(data); if (m && "id" in m && !found) found = m; } catch (_) {}
    });
    return found;
  }
  // m: { url, tool, args, sid, modern }
  async function mcpPost(m, body, auth) {
    const h = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    if (m.modern) Object.assign(h, { "MCP-Protocol-Version": MCP_MODERN, "Mcp-Method": body.method, "Mcp-Name": m.tool });
    else if (body.method !== "initialize") h["MCP-Protocol-Version"] = MCP_VERSION;
    if (m.sid) h["Mcp-Session-Id"] = m.sid;
    if (auth) h.Authorization = auth;
    const resp = await fetch(m.url, { method: "POST", headers: h, body: JSON.stringify(body) });
    const text = await resp.text().catch(() => "");
    return { resp, text, msg: rpcFrom(text) };
  }
  function mcpCall(m, auth) {
    const params = { name: m.tool, arguments: m.args };
    if (m.modern) params._meta = {
      "io.modelcontextprotocol/protocolVersion": MCP_MODERN,
      "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": MCP_CLIENT,
    };
    return mcpPost(m, { jsonrpc: "2.0", id: ++rpcId, method: "tools/call", params }, auth);
  }
  function mcpResult(r, paid) {
    const err = r.msg && r.msg.error;
    const body = r.msg ? JSON.stringify(r.msg, null, 2).slice(0, 4000) : (r.text || "(empty body)").slice(0, 2000);
    if (r.resp.ok && !err) result(true, (paid ? "Paid ✓  " : "This tool is free.  ") + "Your server answered. This is what the agent gets:", body);
    else if (r.resp.status === 401) result(false, "401: the payment proof didn't match. Each payment unlocks one call, so call again for a new invoice.", body);
    else result(false, err ? "Your server returned an error: " + (err.message || err.code) : "HTTP " + r.resp.status + " from the gateway.", body);
  }
  $("t-call").addEventListener("click", async () => {
    if (!current) return;
    const { id, api } = current, btn = $("t-call");
    resetTester();
    let args;
    try { args = JSON.parse($("t-args").value || "{}"); } catch (_) { return tmsg('Arguments must be JSON, like {"city": "Lisbon"}.', true); }
    const m = { url: api.gateway_url, tool: $("t-tool").value, args };
    if (!m.tool) return tmsg("Your server lists no tools to call.", true);
    btn.disabled = true;
    try {
      tmsg("→ initialize");
      const init = await mcpPost(m, { jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: MCP_VERSION, capabilities: {}, clientInfo: MCP_CLIENT } });
      if (!isOpen(id)) return;
      const initErr = init.msg && init.msg.error; // can come with HTTP 200
      const refused = !!initErr || !init.resp.ok;
      m.modern = refused && api.headers_enforced;
      if (!m.modern) {
        if (refused) return tmsg("initialize failed: " + ((initErr && initErr.message) || "HTTP " + init.resp.status), true);
        m.sid = init.resp.headers.get("Mcp-Session-Id");
        await mcpPost(m, { jsonrpc: "2.0", method: "notifications/initialized" });
        if (!isOpen(id)) return;
      }
      tmsg("→ tools/call " + m.tool);
      const r = await mcpCall(m);
      if (!isOpen(id)) return;
      const err = r.msg && r.msg.error;
      if ((err && err.code === 402) || r.resp.status === 402) {
        const ch = parseChallenge(r.resp.headers.get("WWW-Authenticate")) ||
          (err && err.data && err.data.invoice ? { macaroon: err.data.macaroon, invoice: err.data.invoice } : null);
        if (!ch) return tmsg("The gateway asked for payment, but the browser couldn't read the invoice.", true);
        showInvoice(ch, m.tool, { id, mcp: m });
      } else {
        tmsg("");
        mcpResult(r, false);
      }
    } catch (_) {
      if (isOpen(id)) tmsg("Couldn't reach the gateway from this browser.", true);
    } finally {
      btn.disabled = !isLive();
    }
  });

  $("t-copy").addEventListener("click", (e) => pay && copyText(pay.invoice, e.currentTarget));
  $("t-webln").addEventListener("click", async () => {
    const p = pay; // another test call can replace it while the wallet is open
    if (!p) return;
    if (!window.webln) return tmsg("No browser wallet found. Install a WebLN wallet like Alby, or pay with any wallet and paste the preimage.", true);
    try {
      await window.webln.enable();
      const r = await window.webln.sendPayment(p.invoice);
      if (!r || !r.preimage) throw new Error("the wallet didn't return a preimage");
      await unlock(p, r.preimage);
    } catch (ex) {
      if (isOpen(p.id)) tmsg("Wallet: " + (ex.message || ex), true);
    }
  });
  $("t-unlock").addEventListener("click", () => {
    const p = $("t-preimage").value.trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(p)) return tmsg("A preimage is 64 hex characters. Your wallet shows it in the payment details.", true);
    unlock(pay, p);
  });
  async function unlock(p, preimage) {
    if (!isOpen(p.id)) return;
    const auth = "L402 " + p.macaroon + ":" + preimage;
    const answered = (ok) => { tmsg(""); if (ok && pay === p) show($("t-invoice"), false); };
    tmsg("→ " + (p.mcp ? "tools/call " + p.mcp.tool : "GET " + p.url) + " with payment proof");
    try {
      if (p.mcp) {
        const r = await mcpCall(p.mcp, auth);
        if (!isOpen(p.id)) return;
        answered(r.resp.ok && !(r.msg && r.msg.error));
        return mcpResult(r, true);
      }
      const resp = await fetch(p.url, { headers: { Authorization: auth } });
      const body = await bodyPreview(resp);
      if (!isOpen(p.id)) return;
      answered(resp.ok);
      result(resp.ok,
        resp.ok ? "Paid ✓  Your API answered " + resp.status + ". This is what your clients get:"
          : resp.status === 401 ? "401: the payment proof didn't match. Each payment unlocks one request, so request a new invoice."
            : "HTTP " + resp.status + " after paying. If it's 502 or 504, the gateway couldn't reach your API.",
        body);
    } catch (_) {
      if (isOpen(p.id)) tmsg("Couldn't reach the gateway from this browser.", true);
    }
  }

  /* ---------------- edits ---------------- */
  // Returns the changed endpoint if it's still the open one.
  async function mutate(btn, patch, okMsg) {
    const was = current, { id, token } = was;
    mError("");
    btn.disabled = true;
    try {
      const api = await call("PATCH", "/api/apis/" + id, patch, token);
      // Not if it was deleted while this was saving.
      if (saved().some((x) => x.id === id)) remember(id, token, api);
      if (!isOpen(id)) return void renderApps();
      current.api = api;
      render(api);
      flash(okMsg(api));
      return api;
    } catch (ex) {
      mFailed(was, ex);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } finally {
      btn.disabled = !current || current.api.status === "disabled";
    }
  }
  $("price-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!current) return;
    const a = current.api, patch = {};
    const price = satsIn(a.kind === "mcp" ? $("e-price-mcp") : $("e-price"));
    if (price !== a.price_sats) patch.price_sats = price;
    if (a.kind === "mcp") {
      const tools = readTools($("edit-tools"));
      if (toolsKey(tools) !== toolsKey(a.tools)) patch.tools = tools;
    }
    if (!Object.keys(patch).length) return flash("Nothing to save.");
    const api = await mutate($("price-save"), patch, () => "Prices saved.");
    if (api) fillPrices(api);
  });
  $("e-price-mcp").addEventListener("input", () => setPlaceholders($("edit-tools"), satsIn($("e-price-mcp"))));
  $("edit-reload").addEventListener("click", async (e) => {
    if (!current) return;
    if (await mutate(e.currentTarget, { rediscover: true }, () => "Read your server again.")) loadLiveTools();
  });
  $("edit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!current) return;
    const f = e.target, a = current.api, patch = {};
    if (f.name.value.trim() !== a.name) patch.name = f.name.value.trim();
    if (f.lightning_address.value.trim() !== a.lightning_address) patch.lightning_address = f.lightning_address.value.trim();
    if (f.upstream_url.value.trim() !== a.upstream_url) patch.upstream_url = f.upstream_url.value.trim();
    if (!Object.keys(patch).length) return flash("Nothing to save.");
    const api = await mutate($("save-btn"), patch,
      (x) => (x.verified ? "Saved. Changes are live." : "Saved. Your new server has to pass the check before the paid URL is live."));
    if (!api) return;
    fillSettings(api);
    if (patch.upstream_url && !api.verified) tab("protect");
  });
  $("pause-btn").addEventListener("click", async (e) => {
    if (!current) return;
    const pause = current.api.status !== "paused";
    await mutate(e.currentTarget, { paused: pause },
      (x) => (pause ? "Paused. The paid URL now answers 503." : x.verified ? "Resumed. The paid URL is live again." : "Resumed. It goes live once your server passes the check."));
  });
  let deleteArmed = false, disarm;
  function armDelete(on) {
    clearTimeout(disarm);
    deleteArmed = on;
    $("delete-btn").textContent = on ? "Click again to delete" : "Delete";
    if (on) disarm = setTimeout(() => armDelete(false), 4000);
  }
  $("delete-btn").addEventListener("click", async (e) => {
    if (!current) return;
    if (!deleteArmed) return armDelete(true);
    const b = e.currentTarget, was = current;
    mError("");
    b.disabled = true;
    try {
      await call("DELETE", "/api/apis/" + was.id, undefined, was.token);
      forget(was.id);
      if (!isOpen(was.id)) return renderApps();
      current = null;
      history.replaceState(null, "", location.pathname + location.search);
      show($("view-manage"), false);
      show($("view-deleted"), true);
      window.scrollTo(0, 0);
    } catch (ex) {
      mFailed(was, ex);
    } finally {
      b.disabled = false;
    }
  });
  $("export-btn").addEventListener("click", async () => {
    if (!current) return;
    const was = current;
    mError("");
    try {
      const text = await call("GET", "/api/apis/" + was.id + "/nginx.conf", undefined, was.token);
      const url = URL.createObjectURL(new Blob([text], { type: "text/plain" }));
      const a = el("a");
      a.href = url;
      a.download = "nginx.conf";
      document.body.append(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (ex) {
      mFailed(was, ex);
    }
  });

  /* ============================================================ BOOT */
  function parseHash() {
    const m = /(?:^|[#&])manage=([a-z0-9]+)\.([A-Za-z0-9_-]+)/.exec(location.hash);
    return m ? { id: m[1], token: m[2] } : null;
  }
  function showCreate() {
    current = null;
    renderApps();
    show($("view-manage"), false);
    show($("view-deleted"), false);
    show($("view-create"), true);
    nav();
    onPrice();
  }
  let bootSeq = 0;
  async function boot() {
    const seq = ++bootSeq;
    const h = parseHash();
    if (!h) { show($("create-error"), false); return showCreate(); }
    if (isOpen(h.id)) return;
    const open = async (token) => {
      const api = await call("GET", "/api/apis/" + h.id, undefined, token);
      if (seq === bootSeq) openManage(h.id, token, api, false);
    };
    try {
      const own = saved().find((x) => x.id === h.id);
      try {
        await open(h.token);
      } catch (ex) {
        // Anyone can make a link with this id and a wrong token. It must not
        // cost the owner the right one, so fall back to what's saved here.
        if (ex.status !== 401 || !own || own.token === h.token) throw ex;
        await open(own.token);
      }
    } catch (ex) {
      if (seq !== bootSeq) return;
      if (ex.status === 404) forget(h.id);
      showCreate();
      $("create-error").textContent = "That manage link didn't work: " + ex.message;
      show($("create-error"), true);
    }
  }
  window.addEventListener("hashchange", boot);
  boot();
})();
