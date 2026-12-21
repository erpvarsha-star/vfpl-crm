/* CrmSync: stage B. Mirrors this browser's CRM database (localStorage) to the private Supabase tables crm_rows and crm_docs,
   so every allowed person sees the same data. No library: plain fetch to Supabase Auth (GoTrue) and REST (PostgREST).
   - Runs BEFORE App.boot (boot.js waits for CrmSync.ready()). Pulls the server copy into localStorage, then the app starts as usual.
   - After boot it watches Store.onChange and pushes changed rows (row-level diff by a hash per row), debounced.
   - Team changes from other people are detected every 60 s; a banner offers Refresh (never overwrites what is on screen).
   - With no config (window.CRM_CONFIG.url empty) it does nothing except offer "Load data file" for a consolidated dataset.
   Safety: text via textContent only; only the publishable key is used; RLS + allowed_users decide who sees rows. */
(function () {
  "use strict";
  var CFG = window.CRM_CONFIG || {};
  // Off for tests and local servers (browser-only mode there), on for the published site.
  var LOCAL_HOST = typeof location !== "undefined" && /^(localhost|127\.0\.0\.1|)$/.test(location.hostname || "");
  var ON = !!(CFG.url && CFG.key) && !window.CRM_TEST && !LOCAL_HOST;
  var DB_KEY = "varsha-crm-localdb-v1";
  var AUTH_KEY = "varsha-crm-auth-v1", HASH_KEY = "varsha-crm-sync-hash-v1", PULL_KEY = "varsha-crm-sync-pull-v1";
  var DATASET_KEY = "varsha-crm-dataset-v1";
  // Keys that are per-browser (view state, auth, sync bookkeeping, backups) are never synced.
  var LOCAL_ONLY = /^varsha-crm-(view-v1|auth-v1|sync-.*|probe|local-v2.*|legacy-done-v1|backup-.*|c360-sel.*|attention-.*|dataset-v1|.*-corrupt)$/;
  var PAGE = 1000, BATCH = 400;
  var session = null, me = "", role = "", pushTimer = null, pushing = false, pending = 0, lastErr = "", dbEmpty = false;

  /* ---------- small helpers ---------- */
  function ls(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function lsDel(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } }
  function jparse(s, d) { try { var v = JSON.parse(s); return v == null ? d : v; } catch (e) { return d; } }
  function hash(str) {                       // FNV-1a 32 bit, hex; enough to spot a changed row
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0; }
    return ("0000000" + h.toString(16)).slice(-8) + str.length.toString(36);
  }
  function el(tag, attrs, text) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) { if (k === "class") e.className = attrs[k]; else e.setAttribute(k, attrs[k]); });
    if (text != null) e.textContent = text;
    return e;
  }
  function rowId(r) { return r && (typeof r.id === "string" || typeof r.id === "number") && String(r.id) ? String(r.id) : hash(JSON.stringify(r)); }

  /* ---------- local db <-> rows ---------- */
  // A db looks like { v:1, customers:[...], log:[...], deleted:[ids], orders_meta:{}|null, <collection>:[...] }.
  // Arrays of objects become rows (coll, id). Everything else goes in one "_meta" row per key.
  function dbToRows(db) {
    var out = {};
    Object.keys(db || {}).forEach(function (k) {
      if (k === "v") return;
      var v = db[k];
      if (Array.isArray(v) && k !== "deleted" && v.every(function (r) { return r && typeof r === "object" && !Array.isArray(r); })) {
        v.forEach(function (r) { out[k + "\u0001" + rowId(r)] = { coll: k, id: rowId(r), data: r }; });
      } else {
        out["_meta\u0001" + k] = { coll: "_meta", id: k, data: { value: v } };
      }
    });
    return out;
  }
  function rowsToDb(rows) {
    var db = { v: 1, customers: [], log: [], deleted: [], orders_meta: null };
    rows.forEach(function (r) {
      if (r.deleted) return;
      if (r.coll === "_meta") { db[r.id] = r.data ? r.data.value : null; return; }
      (db[r.coll] || (db[r.coll] = [])).push(r.data);
    });
    return db;
  }
  function docKeys() {
    var out = [];
    try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf("varsha-crm-") === 0 && k !== DB_KEY && !LOCAL_ONLY.test(k)) out.push(k); } } catch (e) { /* ignore */ }
    return out;
  }

  /* ---------- HTTP ---------- */
  function api(path, opts) {
    opts = opts || {};
    var h = { apikey: CFG.key, "content-type": "application/json" };
    if (session && session.access_token && !opts.anon) h.authorization = "Bearer " + session.access_token;
    Object.keys(opts.headers || {}).forEach(function (k) { h[k] = opts.headers[k]; });
    return fetch(CFG.url.replace(/\/$/, "") + path, { method: opts.method || "GET", headers: h, body: opts.body == null ? undefined : JSON.stringify(opts.body) })
      .then(function (res) {
        return res.text().then(function (t) {
          var data = t ? jparse(t, t) : null;
          if (!res.ok) {
            var msg = (data && (data.msg || data.message || data.error_description || data.error)) || ("HTTP " + res.status);
            var err = new Error(msg); err.status = res.status; err.kind = res.status === 401 ? "auth" : res.status === 403 ? "denied" : "server"; throw err;
          }
          return { data: data, headers: res.headers };
        });
      }, function () { var err = new Error("No connection to the database"); err.kind = "network"; throw err; });
  }
  function saveSession(s) {
    session = s ? { access_token: s.access_token, refresh_token: s.refresh_token, expires_at: s.expires_at || (Math.floor(Date.now() / 1000) + (s.expires_in || 3600)), email: (s.user && s.user.email) || s.email || "" } : null;
    if (session) lsSet(AUTH_KEY, JSON.stringify(session)); else lsDel(AUTH_KEY);
    me = session ? String(session.email || "").toLowerCase() : "";
  }
  function refresh() {
    if (!session || !session.refresh_token) return Promise.reject(Object.assign(new Error("Signed out"), { kind: "auth" }));
    return api("/auth/v1/token?grant_type=refresh_token", { method: "POST", anon: true, body: { refresh_token: session.refresh_token } })
      .then(function (r) { saveSession(r.data); return session; });
  }
  function fresh() {                          // a session with at least 2 minutes left
    if (session && session.expires_at - 120 > Date.now() / 1000) return Promise.resolve(session);
    return refresh();
  }
  function authed(path, opts) {
    return fresh().then(function () { return api(path, opts); }).catch(function (e) {
      if (e.kind === "auth") return refresh().then(function () { return api(path, opts); });
      throw e;
    });
  }

  /* ---------- sign-in screen ---------- */
  function gate(message) {
    return new Promise(function (resolve) {
      var old = document.getElementById("crmGate"); if (old) old.remove();
      var box = el("div", { id: "crmGate", class: "crm-gate", role: "dialog", "aria-modal": "true", "aria-labelledby": "crmGateTitle" });
      var card = el("form", { class: "crm-gate-card", novalidate: "" });
      var logo = el("img", { src: "assets/varsha-logo.jpg", alt: "Varsha Forgings", width: "72", height: "72" });
      var title = el("h2", { id: "crmGateTitle" }, "Varsha CRM: sign in");
      var msg = el("p", { class: "crm-gate-msg", role: "status" }, message || "Use your work e-mail. Only people on the team list can see the data.");
      var em = el("input", { type: "email", autocomplete: "username", required: "", "aria-label": "E-mail", placeholder: "E-mail" });
      var pw = el("input", { type: "password", autocomplete: "current-password", required: "", minlength: "8", "aria-label": "Password", placeholder: "Password" });
      var go = el("button", { type: "submit", class: "btn-add" }, "Sign in");
      var first = el("button", { type: "button", class: "crm-gate-link" }, "First time here? Create your password");
      var reset = el("button", { type: "button", class: "crm-gate-link" }, "Forgot password");
      var mode = "in";
      function say(t, bad) { msg.textContent = t; msg.className = "crm-gate-msg" + (bad ? " bad" : ""); }
      first.addEventListener("click", function () {
        mode = mode === "in" ? "up" : "in";
        go.textContent = mode === "up" ? "Create password" : "Sign in";
        first.textContent = mode === "up" ? "Already have a password? Sign in" : "First time here? Create your password";
        pw.setAttribute("autocomplete", mode === "up" ? "new-password" : "current-password");
        say(mode === "up" ? "Choose a password of at least 12 characters. Supabase sends a confirmation e-mail: open the link once, then sign in here." : "Use your work e-mail.");
      });
      reset.addEventListener("click", function () {
        var e = em.value.trim().toLowerCase();
        if (!e) return say("Type your e-mail first.", true);
        api("/auth/v1/recover", { method: "POST", anon: true, body: { email: e } })
          .then(function () { say("If that e-mail is on the team list, a reset link is on its way."); })
          .catch(function (x) { say(x.message, true); });
      });
      card.addEventListener("submit", function (ev) {
        ev.preventDefault();
        var e = em.value.trim().toLowerCase(), p = pw.value;
        if (!e || !p) return say("Type your e-mail and password.", true);
        if (mode === "up" && p.length < 12) return say("Use at least 12 characters.", true);
        go.disabled = true;
        var call = mode === "up"
          ? api("/auth/v1/signup", { method: "POST", anon: true, body: { email: e, password: p } })
          : api("/auth/v1/token?grant_type=password", { method: "POST", anon: true, body: { email: e, password: p } });
        call.then(function (r) {
          go.disabled = false;
          if (r.data && r.data.access_token) { saveSession(r.data); box.remove(); resolve(session); return; }
          say("Check your e-mail and open the confirmation link once, then come back and sign in.");
          if (mode === "up") first.click();
        }).catch(function (x) {
          go.disabled = false;
          say(/confirm/i.test(x.message) ? "Your e-mail is not confirmed yet. Open the link in the confirmation e-mail, then sign in." : "Could not sign in: " + x.message, true);
        });
      });
      card.appendChild(logo); card.appendChild(title); card.appendChild(msg); card.appendChild(em); card.appendChild(pw);
      card.appendChild(go); card.appendChild(first); card.appendChild(reset);
      box.appendChild(card); document.body.appendChild(box);
      em.focus();
    });
  }

  /* ---------- pull ---------- */
  function fetchAll(table, filter) {
    var all = [];
    function page(from) {
      return authed("/rest/v1/" + table + "?select=*" + (filter || "") + "&order=updated_at.asc", { headers: { Range: from + "-" + (from + PAGE - 1), "Range-Unit": "items" } })
        .then(function (r) {
          var rows = Array.isArray(r.data) ? r.data : [];
          all = all.concat(rows);
          return rows.length === PAGE ? page(from + PAGE) : all;
        });
    }
    return page(0);
  }
  function maxStamp(rows, prev) { return rows.reduce(function (m, r) { return r.updated_at > m ? r.updated_at : m; }, prev || ""); }

  // First pull in this browser: the server copy replaces the local one (unless the server is empty: then local is uploaded).
  // Later pulls: rows changed since the last pull are applied on top of the local copy.
  function pull() {
    var since = ls(PULL_KEY) || "";
    var hashes = jparse(ls(HASH_KEY), null);
    var filt = since && hashes ? "&updated_at=gt." + encodeURIComponent(since) : "";
    return Promise.all([fetchAll("crm_rows", filt), fetchAll("crm_docs", filt)]).then(function (res) {
      var rows = res[0], docs = res[1];
      if (!filt) {
        if (!rows.length && !docs.length) return { first: true, empty: true };
        var db = rowsToDb(rows);
        hashes = { rows: {}, docs: {} };
        rows.forEach(function (r) { if (!r.deleted) hashes.rows[r.coll + "\u0001" + r.id] = hash(JSON.stringify(r.coll === "_meta" ? r.data : r.data)); });
        if (!lsSet(DB_KEY, JSON.stringify(db))) throw Object.assign(new Error("This browser has no room for the CRM data"), { kind: "storage" });
        docs.forEach(function (d) { lsSet(d.name, d.data); hashes.docs[d.name] = hash(d.data); });
      } else if (rows.length || docs.length) {
        var local = jparse(ls(DB_KEY), { v: 1 });
        var map = dbToRows(local);
        rows.forEach(function (r) {
          var k = r.coll + "\u0001" + r.id;
          if (r.deleted) { delete map[k]; delete hashes.rows[k]; return; }
          map[k] = { coll: r.coll, id: r.id, data: r.data };
          hashes.rows[k] = hash(JSON.stringify(r.data));
        });
        var list = Object.keys(map).map(function (k) { return map[k]; });
        lsSet(DB_KEY, JSON.stringify(rowsToDb(list)));
        docs.forEach(function (d) { lsSet(d.name, d.data); hashes.docs[d.name] = hash(d.data); });
      }
      lsSet(HASH_KEY, JSON.stringify(hashes));
      lsSet(PULL_KEY, maxStamp(docs, maxStamp(rows, since)));
      return { first: !filt, rows: rows.length };
    });
  }

  /* ---------- push ---------- */
  function diff() {
    var hashes = jparse(ls(HASH_KEY), { rows: {}, docs: {} });
    var map = dbToRows(jparse(ls(DB_KEY), { v: 1 }));
    var up = [], docsUp = [], newRowHash = {}, newDocHash = {};
    Object.keys(map).forEach(function (k) {
      var r = map[k], h = hash(JSON.stringify(r.data));
      if (hashes.rows[k] !== h) up.push({ coll: r.coll, id: r.id, data: r.data, deleted: false });
      newRowHash[k] = h;
    });
    Object.keys(hashes.rows).forEach(function (k) {
      if (!map[k]) { var p = k.split("\u0001"); up.push({ coll: p[0], id: p[1], data: {}, deleted: true }); }
    });
    docKeys().forEach(function (k) {
      var v = ls(k); if (v == null) return;
      var h = hash(v);
      if (hashes.docs[k] !== h) docsUp.push({ name: k, data: v });
      newDocHash[k] = h;
    });
    return { up: up, docs: docsUp, rows: newRowHash, docHash: newDocHash };
  }
  function push() {
    if (!ON || !session || pushing) return Promise.resolve();
    pushing = true;
    var d = diff();
    pending = d.up.length + d.docs.length;
    if (!pending) { pushing = false; showState(); return Promise.resolve(); }
    var chunks = [];
    for (var i = 0; i < d.up.length; i += BATCH) chunks.push(d.up.slice(i, i + BATCH));
    var p = Promise.resolve();
    chunks.forEach(function (c) {
      p = p.then(function () {
        return authed("/rest/v1/crm_rows?on_conflict=coll,id", { method: "POST", body: c, headers: { Prefer: "resolution=merge-duplicates,return=minimal" } });
      });
    });
    if (d.docs.length) p = p.then(function () {
      return authed("/rest/v1/crm_docs?on_conflict=name", { method: "POST", body: d.docs, headers: { Prefer: "resolution=merge-duplicates,return=minimal" } });
    });
    return p.then(function () {
      lsSet(HASH_KEY, JSON.stringify({ rows: d.rows, docs: d.docHash }));
      pending = 0; lastErr = "";
    }).catch(function (e) {
      lastErr = e.kind === "network" ? "No connection" : e.message;
    }).then(function () { pushing = false; showState(); });
  }
  function schedulePush() { clearTimeout(pushTimer); pushTimer = setTimeout(push, 1500); }

  /* ---------- status bar, team, refresh ---------- */
  var bar = null, stateEl = null;
  function ensureBar() {
    if (bar) return bar;
    var head = document.querySelector("header .head-row");
    bar = el("div", { class: "crm-sync", id: "crmSync" });
    stateEl = el("span", { class: "crm-sync-state", role: "status" });
    bar.appendChild(stateEl);
    if (head) head.appendChild(bar); else document.body.insertBefore(bar, document.body.firstChild);
    return bar;
  }
  function addBtn(text, fn) { var b = el("button", { type: "button", class: "crm-sync-btn" }, text); b.addEventListener("click", fn); ensureBar().appendChild(b); return b; }
  function showState() {
    if (!stateEl) return;
    if (lastErr) { stateEl.textContent = "Not saved to the database yet (" + pending + "): " + lastErr; stateEl.className = "crm-sync-state bad"; }
    else if (pending) { stateEl.textContent = "Saving " + pending + " changes…"; stateEl.className = "crm-sync-state"; }
    else { stateEl.textContent = "Saved · " + me; stateEl.className = "crm-sync-state ok"; }
  }
  function teamDialog() {
    var d = el("dialog", { class: "crm-team", "aria-labelledby": "crmTeamTitle" });
    var h = el("h2", { id: "crmTeamTitle" }, "Team access");
    var list = el("ul");
    var em = el("input", { type: "email", placeholder: "colleague@varshaforgings.com", "aria-label": "E-mail to add" });
    var add = el("button", { type: "button", class: "btn-add" }, "Add");
    var msg = el("p", { role: "status" });
    var close = el("button", { type: "button" }, "Close");
    function load() {
      authed("/rest/v1/allowed_users?select=email,role,note&order=role.asc,email.asc").then(function (r) {
        list.textContent = "";
        (r.data || []).forEach(function (u) {
          var li = el("li", null, u.email + " · " + u.role);
          if (u.role === "member") {
            var rm = el("button", { type: "button", class: "crm-sync-btn" }, "Remove");
            rm.addEventListener("click", function () { authed("/rest/v1/rpc/team_remove", { method: "POST", body: { p_email: u.email } }).then(load).catch(function (e) { msg.textContent = e.message; }); });
            li.appendChild(rm);
          }
          list.appendChild(li);
        });
      }).catch(function (e) { msg.textContent = e.message; });
    }
    add.addEventListener("click", function () {
      var e = em.value.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) { msg.textContent = "Type a full e-mail address."; return; }
      authed("/rest/v1/rpc/team_add", { method: "POST", body: { p_email: e, p_note: "" } })
        .then(function () { em.value = ""; msg.textContent = "Added. They open this page, choose \"Create your password\" and confirm their e-mail."; load(); })
        .catch(function (x) { msg.textContent = x.message; });
    });
    close.addEventListener("click", function () { d.close(); d.remove(); });
    [h, list, em, add, msg, close].forEach(function (x) { d.appendChild(x); });
    document.body.appendChild(d); d.showModal(); load();
  }
  function watchTeam() {
    function check() {
      if (!session || document.hidden) return;
      var since = ls(PULL_KEY) || "1970-01-01T00:00:00Z";
      authed("/rest/v1/crm_rows?select=id&updated_at=gt." + encodeURIComponent(since) + "&updated_by=neq." + encodeURIComponent(me) + "&limit=1")
        .then(function (r) {
          if (r.data && r.data.length && !document.getElementById("crmFresh")) {
            var b = addBtn("Team updates: Refresh", function () { push().then(function () { location.reload(); }); });
            b.id = "crmFresh"; b.className = "crm-sync-btn warn";
          }
        }).catch(function () { /* quiet; the state line shows push errors */ });
    }
    setInterval(check, 60000);
    document.addEventListener("visibilitychange", check);
  }

  /* ---------- browser-only mode: load a consolidated data file ---------- */
  function loadDatasetFile() {
    var inp = el("input", { type: "file", accept: ".json,application/json" });
    inp.addEventListener("change", function () {
      var f = inp.files && inp.files[0]; if (!f) return;
      f.text().then(function (t) {
        var ds = jparse(t, null);
        if (!ds || ds.format !== "varsha-crm-dataset-v1" || !ds.db) throw new Error("This is not a Varsha CRM data file.");
        if (!lsSet(DB_KEY, JSON.stringify(ds.db))) throw new Error("This browser has no room for the data.");
        Object.keys(ds.docs || {}).forEach(function (k) { if (/^varsha-crm-[a-z0-9-]+$/.test(k) && !LOCAL_ONLY.test(k)) lsSet(k, typeof ds.docs[k] === "string" ? ds.docs[k] : JSON.stringify(ds.docs[k])); });
        lsSet(DATASET_KEY, JSON.stringify({ loadedAt: new Date().toISOString(), built: ds.built || "" }));
        if (!ON) { location.reload(); return; }
        if (stateEl) stateEl.textContent = "Uploading the data file to the database…";
        return uploadLocal().then(function () { location.reload(); });
      }).catch(function (e) { if (window.App && App.notice) App.notice(e.message, "error"); else alert(e.message); });
    });
    inp.click();
  }

  /* ---------- upload: first run against an empty database ---------- */
  function uploadLocal() {
    lsSet(HASH_KEY, JSON.stringify({ rows: {}, docs: {} }));
    return push().then(function () {
      if (lastErr) throw new Error(lastErr);
      return pull();
    });
  }

  /* ---------- entry ---------- */
  function ready() {
    if (!ON) {
      // Browser-only mode: the app works as before; afterBoot offers the consolidated data file.
      return Promise.resolve({ mode: "local" });
    }
    session = jparse(ls(AUTH_KEY), null);
    me = session ? String(session.email || "").toLowerCase() : "";
    var start = session ? fresh().catch(function () { return gate("Your sign-in has expired. Please sign in again."); }) : gate();
    return start.then(function check() {
      return authed("/rest/v1/rpc/am_i_allowed", { method: "POST", body: {} }).then(function (r) {
        role = typeof r.data === "string" ? r.data : "";
        if (!role) { saveSession(null); return gate("This e-mail is not on the team list yet. Ask the owner to add it.").then(check); }
        // local edits made while offline go up first, then everyone else's changes come down
        var p = jparse(ls(HASH_KEY), null) ? push() : Promise.resolve();
        return p.then(pull).then(function (res) {
          // An empty database is filled by an owner with "Load data file" (never by whatever this browser happens to hold).
          if (res && res.empty) dbEmpty = true;
          return res;
        });
      });
    }).then(function () { return { mode: "remote", user: me, role: role }; })
      .catch(function (e) {
        // Plan B: start from the local copy; the banner says why.
        lastErr = (e && e.message) || "Database not reachable";
        return { mode: "offline", error: lastErr };
      });
  }
  function afterBoot(info) {
    ensureBar();
    if (!ON) {
      if (!ls(DATASET_KEY)) addBtn("Load data file", loadDatasetFile);
      else stateEl.textContent = "This browser only";
      return;
    }
    if (window.Store && Store.onChange) Store.onChange(function (reason) { if (reason !== "notice") schedulePush(); });
    window.addEventListener("online", push);
    setInterval(push, 30000);
    if (role === "owner") addBtn("Team", teamDialog);
    if (role === "owner" && dbEmpty) {
      var lb = addBtn("Load data file", loadDatasetFile); lb.className = "crm-sync-btn warn";
      if (window.App && App.notice) App.notice("The shared database is empty. Press \"Load data file\" at the top and choose varsha-crm-dataset-21DEC2026.json to fill it for everyone.", "warn");
    }
    addBtn("Sign out", function () {
      push().then(function () {
        if (pending && !confirm(pending + " changes are not saved to the database yet. Sign out anyway?")) return;
        api("/auth/v1/logout", { method: "POST" }).catch(function () {}).then(function () {
          saveSession(null); lsDel(HASH_KEY); lsDel(PULL_KEY); lsDel(DB_KEY);
          docKeys().forEach(lsDel);
          location.reload();
        });
      });
    });
    watchTeam();
    showState();
    if (info && info.mode === "offline") { stateEl.textContent = "Working offline: " + lastErr + ". Changes save when the database is back."; stateEl.className = "crm-sync-state bad"; }
  }

  window.CrmSync = { ready: ready, afterBoot: afterBoot, push: push, enabled: ON, loadDatasetFile: loadDatasetFile, _rows: { dbToRows: dbToRows, rowsToDb: rowsToDb, hash: hash } };
})();
