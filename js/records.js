/* Records tab (panel id "records"): the consolidated history from the Drive sheets and the mailbox, in five sub-views:
   Quotes (Store.col("quotes"), add/edit, outcome), Enquiry history (Store.col("rfq_archive"), read-only, counts by year),
   Contacts (Store.col("contacts"), add/edit, mailto/tel), Mail (Store.col("mail"), read-only, Gmail links) and
   Parts (Store.col("parts"), the part master with approved prices).
   Contract (design 4.5 style): window.CrmRecords = { SUBS, stats(), forCustomer(id), open(sub, filter), visible(), summary() }.
   Panel show(filter): { sub?, q?, customerId?, year?, outcome? } replaces that sub-view's filters.
   Privacy: contacts and mail stay out of the backup (they hold emails, phones and subjects); quotes and parts are in it.
   Prices follow the "Hide amounts" switch. Links: a quote file opens only if it is https; mail opens only on mail.google.com.
   Pure functions are in the first half and also module.exports for Node unit tests. Text is set with textContent only. */
(function () {
  "use strict";

  var inBrowser = typeof window !== "undefined" && typeof document !== "undefined";
  var S = inBrowser ? window.Store : require("./store.js");

  var SUBS = ["quotes", "enquiries", "contacts", "mail", "parts"];
  var SUB_LABEL = { quotes: "Quotes", enquiries: "Enquiry history", contacts: "Contacts", mail: "Mail", parts: "Parts" };
  var COL = { quotes: "quotes", enquiries: "rfq_archive", contacts: "contacts", mail: "mail", parts: "parts" };
  var DATE_FIELD = { quotes: "quote_date", enquiries: "received", contacts: "last_seen", mail: "date", parts: "" };
  var ENQ_OUTCOMES = ["won", "lost", "quoted", "unknown"];
  var CURRENCIES = ["INR", "USD", "EUR", "GBP", "JPY", "CNY"];
  var SYMBOL = { INR: "₹", USD: "$", EUR: "€", GBP: "£", JPY: "¥", CNY: "¥" };
  var PAGE = 200;
  var ISO_START = /^(\d{4})-(\d{2})-(\d{2})/;
  var PHONE_OK = /^[0-9+()\-\s.\/]*$/;
  var EMAIL_OK = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;

  /* ---------- small helpers ---------- */
  function str(v) { return v == null ? "" : String(v).trim(); }
  function lower(v) { return str(v).toLowerCase(); }
  function cap(v, n) { var s = str(v); return s.length > n ? s.slice(0, n) : s; }
  function realISO(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return false;
    var t = Date.parse(s + "T00:00:00Z");
    return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
  }
  /* "2026-03-04", "2026-03-04T10:00:00Z" or "2026-03-04 10:00" -> "2026-03-04"; anything else -> "" */
  function isoDay(v) {
    var m = ISO_START.exec(str(v));
    if (!m) return "";
    var d = m[1] + "-" + m[2] + "-" + m[3];
    return realISO(d) ? d : "";
  }
  function yearOf(v) { return isoDay(v).slice(0, 4); }
  /* number or null: accepts numbers and strings like "1,25,000.50" or "₹ 450" */
  function num(v) {
    if (v == null || v === "") return null;
    if (typeof v === "number") return isFinite(v) ? v : null;
    var s = String(v).replace(/[,\s₹$€£¥]/g, "").replace(/^(rs\.?|inr)/i, "");
    if (!s || !/^-?\d+(\.\d+)?$/.test(s)) return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }
  function normCurrency(c) {
    var s = str(c).toUpperCase().replace(/\.$/, "");
    if (s === "₹" || s === "RS" || s === "INR" || s === "RUPEES") return "INR";
    if (s === "$" || s === "US$" || s === "USD") return "USD";
    if (s === "€" || s === "EURO" || s === "EUR") return "EUR";
    return s;
  }
  function normOutcome(o) { var s = lower(o); return ENQ_OUTCOMES.indexOf(s) === -1 ? "unknown" : s; }
  function quoteOutcome(o) { var s = lower(o); return s === "won" || s === "lost" ? s : ""; }

  /* ---------- links ---------- */
  /* An https address or "" (never javascript:, data:, http: or a relative path). */
  function safeHttps(url) {
    var s = str(url);
    if (!s || /\s/.test(s) || !/^https:\/\//i.test(s)) return "";
    try {
      var u = new URL(s);
      if (u.protocol !== "https:" || !u.hostname || u.username || u.password) return "";
      return u.href;
    } catch (e) { return ""; }
  }
  function gmailLink(url) {
    var h = safeHttps(url);
    if (!h) return "";
    try { return new URL(h).hostname === "mail.google.com" ? h : ""; } catch (e) { return ""; }
  }
  function emailOk(e) { return EMAIL_OK.test(str(e)); }
  function telHref(p) {
    var s = str(p);
    if (!s || !PHONE_OK.test(s)) return "";
    var d = s.replace(/[^\d+]/g, "");
    if (d.replace(/\D/g, "").length < 6) return "";
    if (d.indexOf("+") > 0) return "";
    return "tel:" + d;
  }

  /* ---------- amounts ---------- */
  function fmtPrice(price, currency, hidden) {
    var n = num(price);
    if (n == null) return "—";
    var c = normCurrency(currency), sym = SYMBOL[c] || (c ? c + " " : "");
    if (hidden) return (sym || "") + (sym && sym.length === 1 ? " " : "") + "•••";
    var body = Math.abs(n).toLocaleString(c === "INR" || !c ? "en-IN" : "en-US", { maximumFractionDigits: 2 });
    return (n < 0 ? "−" : "") + sym + body;
  }

  /* ---------- customers ---------- */
  function indexById(list) { var m = {}; (list || []).forEach(function (c) { m[c.id] = c; }); return m; }
  function rowName(r) { return str(r.customer_name || r.company); }
  function labelOf(r, byId) {
    if (r.customer_id && byId && byId[r.customer_id]) return byId[r.customer_id].name;
    return rowName(r);
  }
  /* The key a customer filter uses: "id:<customer id>" when matched, else "name:<lower name>". */
  function customerKey(r, byId) {
    if (r.customer_id && (!byId || byId[r.customer_id])) return "id:" + r.customer_id;
    var n = lower(rowName(r));
    return n ? "name:" + n : "";
  }

  /* ---------- search, filters, sort ---------- */
  function hayOf(sub, r, byId) {
    var lab = labelOf(r, byId);
    switch (sub) {
      case "quotes": return [lab, rowName(r), r.quote_no, r.part_no, r.part_name, r.material, r.file_title];
      case "enquiries": return [lab, rowName(r), r.rfq_no, r.part_no, r.part_name, r.ref, r.status_raw];
      case "contacts": return [lab, r.company, r.name, r.role, r.email, r.phone];
      case "mail": return [lab, r.company, r.subject, r.part, r.type];
      case "parts": return [lab, r.part_no, r.part_name, r.material, r.status];
    }
    return [];
  }
  function matchQ(sub, r, words, byId) {
    if (!words.length) return true;
    var hay = hayOf(sub, r, byId).map(lower).join(" | ");
    for (var i = 0; i < words.length; i++) if (hay.indexOf(words[i]) === -1) return false;
    return true;
  }
  function cmp(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  /* newest first, rows with no date last */
  function byDateDesc(field, tie) {
    return function (a, b) {
      var da = isoDay(a[field]), db = isoDay(b[field]);
      if (!da !== !db) return da ? -1 : 1;
      return cmp(db, da) || tie(a, b);
    };
  }
  function sorter(sub, byId) {
    var lab = function (r) { return lower(labelOf(r, byId)); };
    switch (sub) {
      case "quotes": return byDateDesc("quote_date", function (a, b) { return cmp(lower(b.quote_no), lower(a.quote_no)) || cmp(lab(a), lab(b)); });
      case "enquiries": return byDateDesc("received", function (a, b) { return cmp(lower(b.rfq_no), lower(a.rfq_no)); });
      case "mail": return byDateDesc("date", function (a, b) { return cmp(lower(a.subject), lower(b.subject)); });
      case "contacts": return function (a, b) { return cmp(lab(a), lab(b)) || cmp(lower(a.name), lower(b.name)) || cmp(lower(a.email), lower(b.email)); };
      case "parts": return function (a, b) { return cmp(lab(a), lab(b)) || cmp(lower(a.part_no), lower(b.part_no)); };
    }
    return function () { return 0; };
  }
  /* f: { q, year ("" | "YYYY" | "none"), customer (customerKey), currency, outcome, type, status, source } */
  function filterRows(sub, rows, f, byId) {
    f = f || {};
    var words = lower(f.q).split(/\s+/).filter(Boolean), df = DATE_FIELD[sub];
    var out = (rows || []).filter(function (r) {
      if (!r || typeof r !== "object") return false;
      if (f.year && df) {
        var y = yearOf(r[df]);
        if (f.year === "none" ? y !== "" : y !== f.year) return false;
      }
      if (f.customer && customerKey(r, byId) !== f.customer) return false;
      if (sub === "quotes") {
        if (f.currency && normCurrency(r.currency) !== (f.currency === "none" ? "" : f.currency)) return false;
        if (f.outcome) { var o = quoteOutcome(r.outcome); if ((f.outcome === "open" ? "" : f.outcome) !== o) return false; }
      }
      if (sub === "enquiries" && f.outcome && normOutcome(r.outcome) !== f.outcome) return false;
      if (sub === "mail" && f.type && lower(r.type) !== f.type) return false;
      if (sub === "parts" && f.status && lower(r.status) !== f.status) return false;
      if (sub === "contacts" && f.source && lower(r.source) !== f.source) return false;
      return matchQ(sub, r, words, byId);
    });
    return out.sort(sorter(sub, byId));
  }
  /* distinct options for a filter select: [{ value, label, n }] sorted by label (years newest first) */
  function optionsFor(sub, key, rows, byId) {
    var m = {};
    (rows || []).forEach(function (r) {
      var v = "", lab = "";
      if (key === "year") { v = yearOf(r[DATE_FIELD[sub]]) || "none"; lab = v === "none" ? "No date" : v; }
      else if (key === "customer") { v = customerKey(r, byId); lab = labelOf(r, byId); if (!v) return; }
      else if (key === "currency") { v = normCurrency(r.currency) || "none"; lab = v === "none" ? "Not given" : v; }
      else { v = lower(r[key]); lab = str(r[key]); if (!v) return; }
      if (!m[v]) m[v] = { value: v, label: lab, n: 0 };
      m[v].n++;
    });
    var list = Object.keys(m).map(function (k) { return m[k]; });
    if (key === "year") return list.sort(function (a, b) { return a.value === "none" ? 1 : b.value === "none" ? -1 : cmp(b.value, a.value); });
    return list.sort(function (a, b) { return cmp(a.label.toLowerCase(), b.label.toLowerCase()); });
  }
  /* Enquiry counts by year, newest first; rows with no date come last as year "". */
  function yearSummary(rows, field) {
    var m = {};
    (rows || []).forEach(function (r) {
      var y = yearOf(r[field || "received"]);
      if (!m[y]) m[y] = { year: y, n: 0, won: 0, lost: 0, quoted: 0, unknown: 0 };
      m[y].n++; m[y][normOutcome(r.outcome)]++;
    });
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) {
      if (!a.year !== !b.year) return a.year ? -1 : 1;
      return cmp(b.year, a.year);
    });
  }

  /* ---------- module contract ---------- */
  function quoteStats(rows) {
    var s = { total: 0, open: 0, won: 0, lost: 0, winRatePct: null };
    (rows || []).forEach(function (r) { s.total++; var o = quoteOutcome(r.outcome); if (o) s[o]++; else s.open++; });
    if (s.won + s.lost) s.winRatePct = Math.round(s.won * 100 / (s.won + s.lost));
    return s;
  }
  /* cols: { quotes, rfq_archive, contacts, mail, parts } arrays. Percentages are 0-100. */
  function statsFrom(cols) {
    cols = cols || {};
    var q = quoteStats(cols.quotes), e = cols.rfq_archive || [];
    return {
      quotes: q.total, quotesOpen: q.open, quotesWon: q.won, quotesLost: q.lost, quoteWinPct: q.winRatePct,
      enquiries: e.length, enquiriesWon: e.filter(function (r) { return normOutcome(r.outcome) === "won"; }).length,
      contacts: (cols.contacts || []).length, mail: (cols.mail || []).length, parts: (cols.parts || []).length,
      enquiriesByYear: yearSummary(e, "received")
    };
  }
  function forCustomerFrom(cols, id) {
    cols = cols || {};
    var pick = function (list, sub) {
      return (list || []).filter(function (r) { return r && id && r.customer_id === id; }).sort(sorter(sub, null));
    };
    return { quotes: pick(cols.quotes, "quotes"), enquiries: pick(cols.rfq_archive, "enquiries"), contacts: pick(cols.contacts, "contacts"),
             mail: pick(cols.mail, "mail"), parts: pick(cols.parts, "parts") };
  }

  /* ---------- form validation (pure) ---------- */
  function parseNum(v, label, field, whole) {
    var s = str(v);
    if (!s) return { value: null };
    var n = num(s);
    if (n == null || n < 0) return { error: label + " must be a number of 0 or more.", field: field };
    if (whole && Math.round(n) !== n) return { error: label + " must be a whole number.", field: field };
    return { value: n };
  }
  /* vals: strings from the quote dialog. ctx: { today, match(name) -> customer id|null|"" , editing (row|null) } */
  function validateQuote(vals, ctx) {
    ctx = ctx || {};
    var out = {}, ed = ctx.editing || null;
    var cn = cap(vals.customer, 120);
    if (!cn) return { error: "Enter the customer.", field: "customer" };
    var m = ctx.match ? ctx.match(cn) : null;
    out.customer_name = cn;
    out.customer_id = m || null;
    out.lead_id = ed && ed.lead_id && !m ? ed.lead_id : null;
    out.quote_no = cap(vals.quote_no, 60);
    out.part_no = cap(vals.part_no, 60);
    out.part_name = cap(vals.part_name, 160);
    if (!out.quote_no && !out.part_no && !out.part_name) return { error: "Enter the quote number, the part number or the part name.", field: "quote_no" };
    var d = str(vals.quote_date);
    if (d && !realISO(d)) return { error: "Quote date is not a valid date.", field: "quote_date" };
    if (d && ctx.today && d > ctx.today) return { error: "Quote date can't be in the future.", field: "quote_date" };
    out.quote_date = d;
    out.material = cap(vals.material, 80);
    var w = parseNum(vals.weight_kg, "Weight", "weight_kg"); if (w.error) return w; out.weight_kg = w.value;
    var p = parseNum(vals.price, "Price", "price"); if (p.error) return p; out.price = p.value;
    out.currency = normCurrency(vals.currency) || (p.value != null ? "INR" : "");
    if (out.currency && !/^[A-Z]{3}$/.test(out.currency)) return { error: "Currency must be a 3-letter code such as INR or USD.", field: "currency" };
    var q = parseNum(vals.annual_qty, "Annual quantity", "annual_qty", true); if (q.error) return q; out.annual_qty = q.value;
    out.validity = cap(vals.validity, 60);
    out.confidence = cap(vals.confidence, 30);
    out.file_title = cap(vals.file_title, 160);
    var link = str(vals.file_link);
    if (link && !safeHttps(link)) return { error: "The file link must start with https://", field: "file_link" };
    out.file_link = link ? safeHttps(link) : "";
    var o = lower(vals.outcome);
    if (o && o !== "won" && o !== "lost") return { error: "Outcome must be open, won or lost.", field: "outcome" };
    out.outcome = o;
    return { fields: out };
  }
  /* vals: strings from the contact dialog. ctx: { today, match, editing } */
  function validateContact(vals, ctx) {
    ctx = ctx || {};
    var out = {}, ed = ctx.editing || null;
    out.company = cap(vals.company, 120);
    var m = out.company && ctx.match ? ctx.match(out.company) : null;
    out.customer_id = m || null;
    out.lead_id = ed && ed.lead_id && !m ? ed.lead_id : null;
    out.name = cap(vals.name, 80);
    out.role = cap(vals.role, 80);
    out.email = cap(vals.email, 120);
    out.phone = cap(vals.phone, 30);
    if (!out.name && !out.email) return { error: "Enter a name or an email.", field: "name" };
    if (out.email && !emailOk(out.email)) return { error: "Email is not a valid address.", field: "email" };
    if (out.phone && !PHONE_OK.test(out.phone)) return { error: "Phone can only have digits and + ( ) - . /", field: "phone" };
    var d = str(vals.last_seen);
    if (d && !realISO(d)) return { error: "Last seen is not a valid date.", field: "last_seen" };
    if (d && ctx.today && d > ctx.today) return { error: "Last seen can't be in the future.", field: "last_seen" };
    out.last_seen = d;
    out.source = cap(vals.source, 40) || (ed ? str(ed.source) : "manual") || "manual";
    return { fields: out };
  }

  var pure = {
    SUBS: SUBS, COL: COL, DATE_FIELD: DATE_FIELD, PAGE: PAGE, CURRENCIES: CURRENCIES,
    isoDay: isoDay, yearOf: yearOf, num: num, normCurrency: normCurrency, normOutcome: normOutcome, quoteOutcome: quoteOutcome,
    safeHttps: safeHttps, gmailLink: gmailLink, emailOk: emailOk, telHref: telHref, fmtPrice: fmtPrice,
    labelOf: labelOf, customerKey: customerKey, filterRows: filterRows, optionsFor: optionsFor, yearSummary: yearSummary,
    quoteStats: quoteStats, statsFrom: statsFrom, forCustomerFrom: forCustomerFrom,
    validateQuote: validateQuote, validateContact: validateContact
  };
  if (typeof module !== "undefined" && module.exports) module.exports = pure;
  if (!inBrowser) return;

  /* ========================================================================================================
     Browser part
     ======================================================================================================== */
  // quotes and parts are in the private backup; contacts and mail hold emails, phones and subjects, so they are not
  S.registerCollection("quotes", { backup: true });
  S.registerCollection("parts", { backup: true });
  S.registerCollection("contacts", { backup: false });
  S.registerCollection("mail", { backup: false });
  S.registerCollection("rfq_archive", { backup: false });

  var el = Ui.el;
  var $ = function (id) { return document.getElementById(id); };
  var FILTERS = {
    quotes: [["year", "Year"], ["customer", "Customer"], ["currency", "Currency"], ["outcome", "Outcome"]],
    enquiries: [["year", "Year"], ["outcome", "Outcome"], ["customer", "Customer"]],
    contacts: [["customer", "Company"], ["source", "Source"]],
    mail: [["type", "Type"], ["year", "Year"], ["customer", "Company"]],
    parts: [["customer", "Customer"], ["status", "Status"]]
  };
  var PLACEHOLDER = {
    quotes: "Search customer, part no or name, quote no", enquiries: "Search customer, part, RFQ no, reference",
    contacts: "Search name, company, role, email, phone", mail: "Search company, subject, part", parts: "Search part no, part name, customer"
  };
  var EMPTY_TEXT = {
    quotes: "No quotes yet. Use + Add quote, or load the quotes sheet.", enquiries: "No enquiry history loaded yet.",
    contacts: "No contacts yet. Use + Add contact.", mail: "No mail loaded yet.", parts: "No parts in the part master yet."
  };
  function blankFilters() {
    var f = {};
    SUBS.forEach(function (s) { f[s] = { q: "" }; FILTERS[s].forEach(function (x) { f[s][x[0]] = ""; }); });
    return f;
  }
  var state = { sub: "quotes", f: blankFilters() };
  var limit = PAGE, root = null, lastList = [], lastSub = "";
  var QD = null, CD = null;   // the quote and contact dialogs

  function rowsOf(sub) { return S.col(COL[sub]).all(); }
  function custIndex() { return indexById(S.customers()); }
  function hidden() { return !!(window.App && App.hideAmounts && App.hideAmounts()); }
  function fmtDate(v) { var d = isoDay(v); return d ? App.fmt.date(d) : ""; }

  function loadState() {
    var v = App.view("records");
    if (SUBS.indexOf(v.sub) !== -1) state.sub = v.sub;
    if (v.f && typeof v.f === "object") {
      SUBS.forEach(function (s) {
        var src = v.f[s];
        if (!src || typeof src !== "object") return;
        Object.keys(state.f[s]).forEach(function (k) { if (typeof src[k] === "string") state.f[s][k] = src[k].slice(0, 200); });
      });
    }
  }
  function saveState() { App.setView("records", { sub: state.sub, f: state.f }); }
  /* show(filter) picks a sub-view and REPLACES its filters with the ones given. */
  function applyFilter(f) {
    f = f || {};
    var sub = SUBS.indexOf(f.sub) !== -1 ? f.sub : state.sub;
    state.sub = sub;
    var nf = { q: typeof f.q === "string" ? f.q : "" };
    FILTERS[sub].forEach(function (x) { nf[x[0]] = ""; });
    if (typeof f.customerId === "string" && f.customerId) nf.customer = "id:" + f.customerId;
    ["year", "outcome", "currency", "type", "status", "source"].forEach(function (k) { if (nf.hasOwnProperty(k) && typeof f[k] === "string") nf[k] = f[k]; });
    state.f[sub] = nf;
    limit = PAGE;
  }

  /* ---------- cells ---------- */
  function dash() { return el("span", { class: "muted", text: "—" }); }
  function custCell(r, byId) {
    if (r.customer_id && byId[r.customer_id]) {
      var nm = byId[r.customer_id].name;
      return el("button", { type: "button", class: "rec-link rec-cust", dataset: { cid: r.customer_id }, text: nm, "aria-label": "Open account " + nm });
    }
    var n = rowName(r);
    if (r.lead_id && n) return el("button", { type: "button", class: "rec-link rec-lead", dataset: { q: n }, text: "Lead: " + n, "aria-label": "Open lead " + n });
    if (n) return el("span", { class: "rec-nic", title: "Not matched to a customer in the CRM" }, [n, el("span", { class: "rec-nic-t", text: " (not in CRM)" })]);
    return dash();
  }
  function priceEl(r, priceKey, curKey) {
    var n = num(r[priceKey]);
    if (n == null) return dash();
    var h = hidden(), s = el("span", { class: "rec-amt", text: fmtPrice(n, r[curKey], h) });
    if (h) s.setAttribute("aria-label", "amount hidden");
    return s;
  }
  function outcomeWord(o, kind) {
    var cls = o === "won" ? "rec-out ok" : o === "lost" ? "rec-out risk" : "rec-out";
    var t = o === "won" ? "Won" : o === "lost" ? "Lost" : o === "quoted" ? "Quoted" : kind === "quote" ? "Open" : "Unknown";
    return el("span", { class: cls, text: t });
  }
  function extLink(href, text, label) {
    return el("a", { class: "btn-sm rec-open", href: href, target: "_blank", rel: "noopener noreferrer", text: text, "aria-label": label });
  }
  function partText(r) { return [str(r.part_no), str(r.part_name)].filter(Boolean).join(" · "); }
  function kg(v) { var n = num(v); return n == null ? "" : n.toLocaleString("en-IN", { maximumFractionDigits: 3 }) + " kg"; }

  /* columns: [label, cell fn(r, byId) -> node|string, class] */
  var COLUMNS = {
    quotes: [
      ["Date", function (r) { return fmtDate(r.quote_date) || dash(); }, "dt"],
      ["Quote no", function (r) { return str(r.quote_no) || dash(); }, "name"],
      ["Customer", custCell],
      ["Part", function (r) {
        var p = partText(r), extra = [str(r.material), kg(r.weight_kg)].filter(Boolean).join(" · ");
        if (!p && !extra) return dash();
        return el("span", null, [p, extra ? el("span", { class: "rec-sub", text: extra }) : null]);
      }],
      ["Price", function (r) { return priceEl(r, "price", "currency"); }, "num"],
      ["Annual qty", function (r) { var n = num(r.annual_qty); return n == null ? dash() : App.fmt.int(n); }, "num"],
      ["Outcome", function (r) {
        var lab = "Outcome for quote " + (str(r.quote_no) || partText(r) || "");
        var sel = el("select", { class: "rec-out-sel", "aria-label": lab }, [["", "Open"], ["won", "Won"], ["lost", "Lost"]].map(function (o) {
          return el("option", { value: o[0], text: o[1], selected: quoteOutcome(r.outcome) === o[0] });
        }));
        return el("span", { class: "rec-outcell" }, [outcomeWord(quoteOutcome(r.outcome), "quote"), sel]);
      }],
      ["File", function (r) {
        var h = safeHttps(r.file_link);
        if (!h) return str(r.file_title) ? el("span", { class: "muted", text: str(r.file_title) }) : dash();
        return extLink(h, "Open file", "Open file " + (str(r.file_title) || str(r.quote_no) || "") + " (opens in a new tab)");
      }],
      ["", function (r) { return el("button", { type: "button", class: "btn-sm rec-edit", text: "Edit", "aria-label": "Edit quote " + (str(r.quote_no) || partText(r)) }); }, "act"]
    ],
    enquiries: [
      ["Received", function (r) { return fmtDate(r.received) || dash(); }, "dt"],
      ["RFQ no", function (r) { return str(r.rfq_no) || dash(); }, "name"],
      ["Customer", custCell],
      ["Part", function (r) { return partText(r) || dash(); }],
      ["Qty", function (r) { var n = num(r.qty); return n == null ? (str(r.qty) || dash()) : App.fmt.int(n); }, "num"],
      ["Outcome", function (r) { return outcomeWord(normOutcome(r.outcome), "enq"); }],
      ["Status", function (r) { return str(r.status_raw) || dash(); }],
      ["Source", function (r) { return [str(r.source), str(r.ref)].filter(Boolean).join(" · ") || dash(); }]
    ],
    contacts: [
      ["Name", function (r) { return el("span", null, [str(r.name) || "(no name)", str(r.role) ? el("span", { class: "rec-sub", text: str(r.role) }) : null]); }, "name"],
      ["Company", custCell],
      ["Email", function (r) {
        var e = str(r.email);
        if (!e) return dash();
        if (!emailOk(e)) return el("span", { text: e });
        return el("a", { class: "rec-mail", href: "mailto:" + encodeURI(e), text: e, "aria-label": "Email " + (str(r.name) || e) });
      }],
      ["Phone", function (r) {
        var p = str(r.phone);
        if (!p) return dash();
        var h = telHref(p);
        return h ? el("a", { class: "rec-tel", href: h, text: p, "aria-label": "Call " + (str(r.name) || p) }) : el("span", { text: p });
      }],
      ["Last seen", function (r) { return fmtDate(r.last_seen) || dash(); }, "dt"],
      ["Source", function (r) { return str(r.source) || dash(); }],
      ["", function (r) { return el("button", { type: "button", class: "btn-sm rec-edit", text: "Edit", "aria-label": "Edit contact " + (str(r.name) || str(r.email)) }); }, "act"]
    ],
    mail: [
      ["Date", function (r) { return fmtDate(r.date) || dash(); }, "dt"],
      ["Company", custCell],
      ["Type", function (r) { return [str(r.type), str(r.direction)].filter(Boolean).join(" · ") || dash(); }],
      ["Subject", function (r) { return str(r.subject) || dash(); }, "name"],
      ["Part", function (r) { return str(r.part) || dash(); }],
      ["", function (r) {
        var h = gmailLink(r.link);
        return h ? extLink(h, "Open in Gmail", "Open in Gmail: " + (str(r.subject) || "mail") + " (opens in a new tab)") : dash();
      }, "act"]
    ],
    parts: [
      ["Part no", function (r) { return str(r.part_no) || dash(); }, "name"],
      ["Part name", function (r) { return str(r.part_name) || dash(); }],
      ["Customer", custCell],
      ["Material", function (r) { return [str(r.material), kg(r.weight_kg)].filter(Boolean).join(" · ") || dash(); }],
      ["Approved price", function (r) {
        var p = priceEl(r, "approved_price", "currency");
        return str(r.uom) && num(r.approved_price) != null ? el("span", null, [p, el("span", { class: "rec-sub", text: "per " + str(r.uom) })]) : p;
      }, "num"],
      ["Status", function (r) { return str(r.status) || dash(); }],
      ["Source", function (r) { return str(r.source) || dash(); }]
    ]
  };

  function buildRow(sub, r, byId) {
    var tr = el("tr", { dataset: { id: String(r.id) } });
    COLUMNS[sub].forEach(function (c) {
      var td = el("td", { class: c[2] || null, dataset: { label: c[0] } });
      var v = c[1](r, byId);
      if (v == null || v === "") td.appendChild(dash());
      else if (typeof v === "string") td.textContent = v;
      else td.appendChild(v);
      tr.appendChild(td);
    });
    return tr;
  }

  /* ---------- render ---------- */
  function currentList() { return filterRows(state.sub, rowsOf(state.sub), state.f[state.sub], custIndex()); }
  function filterWords(sub, byId) {
    var f = state.f[sub], w = [];
    FILTERS[sub].forEach(function (x) {
      var v = f[x[0]];
      if (!v) return;
      var opt = optionsFor(sub, x[0], rowsOf(sub), byId).filter(function (o) { return o.value === v; })[0];
      var lab = opt ? opt.label : v.replace(/^(id|name):/, "");
      if (x[0] === "outcome") lab = { open: "Open", won: "Won", lost: "Lost", quoted: "Quoted", unknown: "Unknown" }[v] || v;
      if (x[0] === "customer" && v.indexOf("id:") === 0 && !opt) { var c = byId[v.slice(3)]; if (c) lab = c.name; }
      w.push(x[1] + ": " + lab);
    });
    if (str(f.q)) w.push('Search: "' + str(f.q) + '"');
    return w;
  }
  function buildFilters(sub, all, byId) {
    var bar = $("recFilters"), f = state.f[sub];
    bar.textContent = "";
    FILTERS[sub].forEach(function (x) {
      var key = x[0], opts;
      if (key === "outcome") {
        opts = sub === "quotes" ? [{ value: "open", label: "Open" }, { value: "won", label: "Won" }, { value: "lost", label: "Lost" }]
          : ENQ_OUTCOMES.map(function (o) { return { value: o, label: o.charAt(0).toUpperCase() + o.slice(1) }; });
      } else opts = optionsFor(sub, key, all, byId);
      var sel = el("select", { id: "recF-" + key, dataset: { key: key } }, [el("option", { value: "", text: "All" })].concat(opts.map(function (o) {
        return el("option", { value: o.value, text: o.label + (o.n != null ? " (" + o.n + ")" : "") });
      })));
      // keep a saved choice that no row has any more, so the filter stays visible and can be cleared
      if (f[key] && !opts.some(function (o) { return o.value === f[key]; })) {
        var lab = f[key].indexOf("id:") === 0 && byId[f[key].slice(3)] ? byId[f[key].slice(3)].name : f[key].replace(/^(id|name):/, "");
        sel.appendChild(el("option", { value: f[key], text: lab + " (0)" }));
      }
      sel.value = f[key] || "";
      bar.appendChild(el("label", { class: "rec-f" }, [x[1], sel]));
    });
  }
  function buildYears(sub, all) {
    var box = $("recYears");
    box.textContent = "";
    box.hidden = sub !== "enquiries" || !all.length;
    if (box.hidden) return;
    var f = state.f.enquiries;
    box.appendChild(el("span", { class: "bar-label", text: "By year" }));
    yearSummary(all, "received").forEach(function (y) {
      var v = y.year || "none";
      var parts = ["won", "lost", "quoted", "unknown"].filter(function (k) { return y[k]; }).map(function (k) { return y[k] + " " + k; });
      box.appendChild(el("button", {
        type: "button", class: "chip rec-year", dataset: { year: v }, "aria-pressed": String(f.year === v),
        title: parts.join(", "), "aria-label": (y.year || "No date") + ": " + y.n + " enquiries (" + parts.join(", ") + ")"
      }, [(y.year || "No date") + " ", el("b", { text: String(y.n) }), el("span", { class: "rec-yr-sub", text: " " + parts.join(" · ") })]));
    });
  }
  function render() {
    if (!root) return;
    var sub = state.sub, byId = custIndex(), all = rowsOf(sub), f = state.f[sub];
    var act = document.activeElement, keepId = act && root.contains(act) ? act.id : "";
    if (sub !== lastSub) { limit = PAGE; lastSub = sub; }

    SUBS.forEach(function (s) {
      var b = $("recSub-" + s);
      b.setAttribute("aria-pressed", String(s === sub));
      b.querySelector("b").textContent = App.fmt.int(rowsOf(s).length);
    });
    var q = $("recQ");
    q.placeholder = PLACEHOLDER[sub];
    q.setAttribute("aria-label", "Search " + SUB_LABEL[sub].toLowerCase());
    if (q.value !== f.q) q.value = f.q;
    $("recAdd").hidden = sub !== "quotes" && sub !== "contacts";
    $("recAdd").textContent = sub === "contacts" ? "+ Add contact" : "+ Add quote";
    buildFilters(sub, all, byId);
    buildYears(sub, all);

    var list = filterRows(sub, all, f, byId);
    lastList = list;
    var words = filterWords(sub, byId);
    $("recFilterBar").hidden = !words.length;
    $("recFilterText").textContent = words.join(" · ");

    var head = $("recHead"), body = $("recRows");
    head.textContent = ""; body.textContent = "";
    var tr = el("tr");
    COLUMNS[sub].forEach(function (c) { tr.appendChild(el("th", { scope: "col", text: c[0] || "" }, c[0] ? null : el("span", { class: "sr-only", text: "Actions" }))); });
    head.appendChild(tr);
    $("recTable").setAttribute("aria-label", SUB_LABEL[sub]);
    var shown = list.slice(0, limit);
    var frag = document.createDocumentFragment();
    shown.forEach(function (r) { frag.appendChild(buildRow(sub, r, byId)); });
    body.appendChild(frag);
    $("recTableWrap").hidden = !shown.length;

    var more = $("recMore"), left = list.length - shown.length;
    more.hidden = left <= 0;
    more.textContent = "Show more (" + App.fmt.int(Math.min(PAGE, left)) + " of " + App.fmt.int(left) + " left)";

    $("recEmpty").hidden = list.length > 0;
    $("recEmptyText").textContent = !all.length ? EMPTY_TEXT[sub] : words.length ? "Nothing matches these filters: " + words.join(" · ") + "." : "Nothing matches.";
    $("recEmptyClear").hidden = !all.length || !words.length;
    $("recFoot").textContent = summary();
    $("recPriv").hidden = sub !== "contacts" && sub !== "mail";

    saveState();
    if (keepId && document.activeElement !== $(keepId)) { var k = $(keepId); if (k && k.focus) k.focus(); }
  }
  function summary() {
    var n = lastList.length, all = rowsOf(state.sub).length, shown = Math.min(limit, n);
    return SUB_LABEL[state.sub] + ": showing " + App.fmt.int(shown) + (shown < n ? " of " + App.fmt.int(n) + " matching" : "") + " (" + App.fmt.int(all) + " in all).";
  }
  function clearFilters() {
    applyFilter({ sub: state.sub });
    render();
    var q = $("recQ"); if (q) q.focus();
  }

  /* ---------- opening a customer or a lead ---------- */
  function openCustomer(id) {
    if (window.Crm360 && Crm360.open && Crm360.open(id)) return;
    var c = S.get(id);
    App.show("list", { q: c ? c.name : "" });
  }

  /* ---------- dialogs ---------- */
  function field(label, input) { return el("label", null, [label, input]); }
  function customerOptions(dl) {
    dl.textContent = "";
    S.customers().slice().sort(function (a, b) { return a.name.toLowerCase().localeCompare(b.name.toLowerCase()); })
      .forEach(function (c) { dl.appendChild(el("option", { value: c.name })); });
  }
  function showErr(D, msg, key) {
    D.err.textContent = msg; D.err.hidden = false;
    var f = D[key]; if (f && f.focus) f.focus();
  }
  function match(name) { return S.matchCustomer(name); }

  function buildQuoteDialog() {
    var D = { editing: null };
    var inp = function (k, attrs) { D[k] = el("input", Object.assign({ id: "recQ-" + k, name: k, autocomplete: "off" }, attrs || {})); return D[k]; };
    D.err = el("p", { class: "form-err", id: "recQErr", role: "alert", hidden: true });
    D.dl = el("datalist", { id: "recQCustomers" });
    inp("customer", { list: "recQCustomers", maxlength: "120", placeholder: "Start typing a customer name" });
    inp("quote_no", { maxlength: "60" }); inp("quote_date", { type: "date" });
    inp("part_no", { maxlength: "60" }); inp("part_name", { maxlength: "160" });
    inp("material", { maxlength: "80" }); inp("weight_kg", { inputmode: "decimal", maxlength: "12" });
    inp("price", { inputmode: "decimal", maxlength: "20", placeholder: "per piece" });
    D.currency = el("select", { id: "recQ-currency", name: "currency" }, CURRENCIES.map(function (c) { return el("option", { value: c, text: c + (SYMBOL[c] ? " (" + SYMBOL[c] + ")" : "") }); }));
    inp("annual_qty", { inputmode: "numeric", maxlength: "12" });
    inp("validity", { maxlength: "60", placeholder: "e.g. 30 days" }); inp("confidence", { maxlength: "30", placeholder: "e.g. High" });
    inp("file_title", { maxlength: "160" }); inp("file_link", { type: "url", maxlength: "500", placeholder: "https://docs.google.com/..." });
    D.outcome = el("select", { id: "recQ-outcome", name: "outcome" }, [["", "Open"], ["won", "Won"], ["lost", "Lost"]].map(function (o) { return el("option", { value: o[0], text: o[1] }); }));
    D.title = el("div", { class: "dlg-head", id: "recQTitle", text: "Add quote" });
    D.save = el("button", { class: "btn primary", type: "submit", id: "recQSave", text: "Save quote" });
    D.cancel = el("button", { class: "btn", type: "button", id: "recQCancel", text: "Cancel" });
    D.form = el("form", { id: "recQuoteForm", method: "dialog", novalidate: true }, [
      field("Customer *", D.customer), D.dl,
      el("div", { class: "two" }, [field("Quote no", D.quote_no), field("Quote date", D.quote_date)]),
      el("div", { class: "two" }, [field("Part no", D.part_no), field("Part name", D.part_name)]),
      el("div", { class: "two" }, [field("Material", D.material), field("Weight (kg)", D.weight_kg)]),
      el("div", { class: "two" }, [field("Price", D.price), field("Currency", D.currency)]),
      el("div", { class: "two" }, [field("Annual quantity", D.annual_qty), field("Validity", D.validity)]),
      el("div", { class: "two" }, [field("Confidence", D.confidence), field("Outcome", D.outcome)]),
      field("File title", D.file_title), field("File link (https only)", D.file_link),
      D.err,
      el("p", { class: "note", text: "Saved in this browser and in the private backup. Prices are private and are not in customers.json." }),
      el("div", { class: "actions" }, [D.cancel, D.save])
    ]);
    D.dlg = el("dialog", { id: "recQuoteDlg", "aria-labelledby": "recQTitle" }, [D.title, D.form]);
    document.body.appendChild(D.dlg);
    D.cancel.addEventListener("click", function () { D.dlg.close(); });
    D.form.addEventListener("submit", function (e) { e.preventDefault(); saveQuote(); });
    return D;
  }
  var QKEYS = ["customer", "quote_no", "quote_date", "part_no", "part_name", "material", "weight_kg", "price", "currency", "annual_qty", "validity", "confidence", "file_title", "file_link", "outcome"];
  function openQuote(r, opener) {
    if (!QD) QD = buildQuoteDialog();
    var D = QD, today = S.todayISO();
    D.editing = r || null;
    customerOptions(D.dl);
    D.form.reset(); D.err.hidden = true;
    D.quote_date.max = today;
    D.title.textContent = r ? "Edit quote" : "Add quote";
    D.save.textContent = r ? "Save changes" : "Save quote";
    if (r) {
      var byId = custIndex();
      D.customer.value = labelOf(r, byId);
      QKEYS.slice(1).forEach(function (k) { D[k].value = r[k] == null ? "" : String(r[k]); });
      D.quote_date.value = isoDay(r.quote_date);
      D.outcome.value = quoteOutcome(r.outcome);
      var c = normCurrency(r.currency);
      if (c && CURRENCIES.indexOf(c) === -1) D.currency.appendChild(el("option", { value: c, text: c }));
      D.currency.value = c || "INR";
    } else {
      D.quote_date.value = today; D.currency.value = "INR"; D.outcome.value = "";
      var cf = state.f.quotes.customer;
      if (cf && cf.indexOf("id:") === 0) { var cc = S.get(cf.slice(3)); if (cc) D.customer.value = cc.name; }
    }
    App.openDialog(D.dlg, opener || document.activeElement);
    D.customer.focus();
  }
  function saveQuote() {
    var D = QD, vals = {};
    QKEYS.forEach(function (k) { vals[k] = D[k].value; });
    var res = validateQuote(vals, { today: S.todayISO(), match: match, editing: D.editing });
    if (res.error) { showErr(D, res.error, res.field); return; }
    var col = S.col("quotes"), fl = res.fields, label = fl.quote_no || fl.part_no || fl.part_name;
    var p = D.editing ? col.patch(D.editing.id, fl) : col.insert(fl);
    p.then(function (out) {
      if (!out || !out.ok) { showErr(D, (out && out.error) || "Could not save the quote.", "customer"); return; }
      var id = out.row && out.row.id;
      D.dlg.close();
      if (!D.editing) { state.sub = "quotes"; if (App.tab() !== "records") App.show("records"); }
      App.flush(); render();
      App.announce("Quote " + label + (D.editing ? " saved." : " added."));
      if (id) requestAnimationFrame(function () { focusRow(id, "rec-edit"); });
    });
  }

  function buildContactDialog() {
    var D = { editing: null };
    var inp = function (k, attrs) { D[k] = el("input", Object.assign({ id: "recC-" + k, name: k, autocomplete: "off" }, attrs || {})); return D[k]; };
    D.err = el("p", { class: "form-err", id: "recCErr", role: "alert", hidden: true });
    D.dl = el("datalist", { id: "recCCustomers" });
    inp("company", { list: "recCCustomers", maxlength: "120", placeholder: "Start typing a customer name" });
    inp("name", { maxlength: "80" }); inp("role", { maxlength: "80" });
    inp("email", { type: "email", maxlength: "120" }); inp("phone", { type: "tel", maxlength: "30" });
    inp("last_seen", { type: "date" }); inp("source", { maxlength: "40", placeholder: "manual" });
    D.title = el("div", { class: "dlg-head", id: "recCTitle", text: "Add contact" });
    D.save = el("button", { class: "btn primary", type: "submit", id: "recCSave", text: "Save contact" });
    D.cancel = el("button", { class: "btn", type: "button", id: "recCCancel", text: "Cancel" });
    D.form = el("form", { id: "recContactForm", method: "dialog", novalidate: true }, [
      field("Company", D.company), D.dl,
      el("div", { class: "two" }, [field("Name", D.name), field("Role", D.role)]),
      el("div", { class: "two" }, [field("Email", D.email), field("Phone", D.phone)]),
      el("div", { class: "two" }, [field("Last seen", D.last_seen), field("Source", D.source)]),
      D.err,
      el("p", { class: "note", text: "Saved in this browser only. Contacts are not in customers.json or the backup." }),
      el("div", { class: "actions" }, [D.cancel, D.save])
    ]);
    D.dlg = el("dialog", { id: "recContactDlg", "aria-labelledby": "recCTitle" }, [D.title, D.form]);
    document.body.appendChild(D.dlg);
    D.cancel.addEventListener("click", function () { D.dlg.close(); });
    D.form.addEventListener("submit", function (e) { e.preventDefault(); saveContact(); });
    return D;
  }
  var CKEYS = ["company", "name", "role", "email", "phone", "last_seen", "source"];
  function openContact(r, opener) {
    if (!CD) CD = buildContactDialog();
    var D = CD, today = S.todayISO();
    D.editing = r || null;
    customerOptions(D.dl);
    D.form.reset(); D.err.hidden = true;
    D.last_seen.max = today;
    D.title.textContent = r ? "Edit contact" : "Add contact";
    D.save.textContent = r ? "Save changes" : "Save contact";
    if (r) {
      CKEYS.forEach(function (k) { D[k].value = r[k] == null ? "" : String(r[k]); });
      D.company.value = labelOf(r, custIndex());
      D.last_seen.value = isoDay(r.last_seen);
    } else {
      var cf = state.f.contacts.customer;
      if (cf && cf.indexOf("id:") === 0) { var cc = S.get(cf.slice(3)); if (cc) D.company.value = cc.name; }
    }
    App.openDialog(D.dlg, opener || document.activeElement);
    D.company.focus();
  }
  function saveContact() {
    var D = CD, vals = {};
    CKEYS.forEach(function (k) { vals[k] = D[k].value; });
    var res = validateContact(vals, { today: S.todayISO(), match: match, editing: D.editing });
    if (res.error) { showErr(D, res.error, res.field); return; }
    var col = S.col("contacts"), fl = res.fields, label = fl.name || fl.email;
    var p = D.editing ? col.patch(D.editing.id, fl) : col.insert(fl);
    p.then(function (out) {
      if (!out || !out.ok) { showErr(D, (out && out.error) || "Could not save the contact.", "name"); return; }
      var id = out.row && out.row.id;
      D.dlg.close();
      if (!D.editing) { state.sub = "contacts"; if (App.tab() !== "records") App.show("records"); }
      App.flush(); render();
      App.announce("Contact " + label + (D.editing ? " saved." : " added."));
      if (id) requestAnimationFrame(function () { focusRow(id, "rec-edit"); });
    });
  }
  function focusRow(id, cls) {
    if (!root || !window.CSS || !CSS.escape) return;
    var b = root.querySelector('tr[data-id="' + CSS.escape(String(id)) + '"] .' + cls);
    if (b) b.focus();
  }

  /* ---------- panel ---------- */
  function mount(panel) {
    root = panel;
    loadState();
    var seg = el("div", { class: "rec-seg", role: "group", "aria-label": "Records" }, SUBS.map(function (s) {
      return el("button", { type: "button", class: "chip", id: "recSub-" + s, dataset: { sub: s }, "aria-pressed": "false" }, [SUB_LABEL[s] + " ", el("b", { text: "0" })]);
    }));
    panel.appendChild(el("div", { class: "bar rec-tools" }, [seg]));
    panel.appendChild(el("div", { class: "bar rec-tools2" }, [
      el("input", { class: "rec-q", id: "recQ", type: "search", autocomplete: "off", maxlength: "120" }),
      el("button", { type: "button", class: "btn primary", id: "recAdd", text: "+ Add quote" })
    ]));
    panel.appendChild(el("div", { class: "bar rec-filters", id: "recFilters", role: "group", "aria-label": "Filters" }));
    panel.appendChild(el("div", { class: "bar rec-years", id: "recYears", role: "group", "aria-label": "Enquiries by year", hidden: true }));
    panel.appendChild(el("div", { class: "bar rec-filtered", id: "recFilterBar", role: "status", hidden: true }, [
      el("span", { class: "rec-filtered-text" }, [el("b", { text: "Filtered: " }), el("span", { id: "recFilterText" })]),
      el("button", { type: "button", class: "btn-sm", id: "recClear", text: "Clear filters" })
    ]));
    panel.appendChild(el("p", { class: "rule", id: "recPriv", hidden: true, text: "Contacts and mail are kept in this browser only. They are not in customers.json or the backup." }));
    panel.appendChild(el("div", { class: "card", id: "recTableWrap" }, [
      el("table", { id: "recTable" }, [el("thead", { id: "recHead" }), el("tbody", { id: "recRows" })])
    ]));
    panel.appendChild(el("div", { class: "rec-morebox" }, [el("button", { type: "button", class: "btn", id: "recMore", hidden: true, text: "Show more" })]));
    panel.appendChild(el("div", { class: "empty", id: "recEmpty", hidden: true }, [
      el("p", { id: "recEmptyText" }), el("button", { type: "button", class: "btn", id: "recEmptyClear", text: "Clear filters", hidden: true })
    ]));
    panel.appendChild(el("p", { class: "foot", id: "recFoot" }));

    $("recQ").addEventListener("input", function (e) { state.f[state.sub].q = e.target.value; limit = PAGE; render(); });
    $("recAdd").addEventListener("click", function (e) { if (state.sub === "contacts") openContact(null, e.currentTarget); else openQuote(null, e.currentTarget); });
    $("recClear").addEventListener("click", clearFilters);
    $("recEmptyClear").addEventListener("click", clearFilters);
    $("recMore").addEventListener("click", function () {
      var before = limit;
      limit += PAGE; render();
      var rows = root.querySelectorAll("#recRows tr");
      var first = rows[before];
      if (first) { var b = first.querySelector("button, a, select"); first.tabIndex = -1; (b || first).focus(); }
      App.announce("Showing " + Math.min(limit, lastList.length) + " of " + lastList.length + ".");
    });
    panel.addEventListener("change", function (e) {
      var t = e.target;
      if (t.dataset && t.dataset.key && t.closest("#recFilters")) {
        state.f[state.sub][t.dataset.key] = t.value; limit = PAGE; render(); return;
      }
      if (t.classList && t.classList.contains("rec-out-sel")) {
        var host = t.closest("tr[data-id]"), id = host && host.dataset.id, r = id && S.col("quotes").get(id);
        if (!r) return;
        var v = quoteOutcome(t.value);
        S.col("quotes").patch(r.id, { outcome: v }).then(function () {
          App.flush(); render();
          var again = root.querySelector('tr[data-id="' + CSS.escape(id) + '"] .rec-out-sel');
          if (again) again.focus();
          App.announce("Quote " + (str(r.quote_no) || partText(r)) + " marked " + (v || "open") + ".");
        });
      }
    });
    panel.addEventListener("click", function (e) {
      var b = e.target.closest ? e.target.closest("button") : null;
      if (!b || !root.contains(b)) return;
      if (b.dataset.sub) { state.sub = b.dataset.sub; limit = PAGE; render(); return; }
      if (b.dataset.year) { var f = state.f.enquiries; f.year = f.year === b.dataset.year ? "" : b.dataset.year; limit = PAGE; render(); return; }
      if (b.classList.contains("rec-cust")) { openCustomer(b.dataset.cid); return; }
      if (b.classList.contains("rec-lead")) { App.show("leads", { q: b.dataset.q }); return; }
      if (b.classList.contains("rec-edit")) {
        var host = b.closest("tr[data-id]"), id = host && host.dataset.id;
        if (state.sub === "quotes") { var r = S.col("quotes").get(id); if (r) openQuote(r, b); }
        else if (state.sub === "contacts") { var c = S.col("contacts").get(id); if (c) openContact(c, b); }
      }
    });
  }

  App.registerPanel("records", { label: "Records", mount: mount, render: render, show: function (f) { applyFilter(f); }, summary: summary });

  function allCols() {
    var o = {};
    SUBS.forEach(function (s) { o[COL[s]] = rowsOf(s); });
    return o;
  }
  window.CrmRecords = {
    SUBS: SUBS.slice(),
    stats: function () { return statsFrom(allCols()); },
    forCustomer: function (id) { return forCustomerFrom(allCols(), id); },
    open: function (sub, filter) { App.show("records", Object.assign({}, filter || {}, { sub: sub })); },
    openQuote: function (id) { var r = id ? S.col("quotes").get(id) : null; openQuote(r || null); },
    openContact: function (id) { var r = id ? S.col("contacts").get(id) : null; openContact(r || null); },
    visible: function () { return currentList(); },
    summary: function () { lastList = currentList(); return summary(); }
  };
})();
