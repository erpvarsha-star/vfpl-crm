/* Follow-ups tab (panel id "followups"): one worklist of everything that needs a follow-up, with counters, filters and
   the follow-up rules (cadence days and the people list). Data contract: /mnt/project-files/crm/CONTRACT_followups.md
   (doc "followup": { v, people, owners, cadence, updatedAt }).
   Next follow-up = the hand-set date (customer follow_up, lead next_follow_up, RFQ next_action, quote next_follow_up) when present;
   otherwise "suggested" = the latest of the item's base dates + cadence days. A suggested date is never written to the row.
   Writes go through the same Store calls the owning modules use (markDone, setFollowUp, addLeadLog, col(...).patch).
   Contract: window.CrmFollowups = { items(), counts(), open(filter) }.
   Part 1 (pure, also module.exports for Node unit tests). Part 2 (browser UI). Text is set with textContent only. */
(function () {
  "use strict";

  var hasWin = typeof window !== "undefined" && typeof document !== "undefined";
  var S = hasWin ? window.Store : require("./store.js");

  /* ====================================================================== */
  /* Part 1: constants and pure logic                                        */
  /* ====================================================================== */
  var DOC = "followup";
  var TYPES = ["Customer", "Lead", "RFQ", "Quote", "Payment"];
  var CADENCE = { "Active": 30, "Follow up": 14, "At risk": 7, "lead": 30, "lead_dormant": 90, "rfq_received": 3, "rfq_quoted": 7, "quote_open": 14, "payment_overdue": 7 };
  var CADENCE_KEYS = Object.keys(CADENCE);
  var CADENCE_LABEL = {
    "Active": "Customer, status Active", "Follow up": "Customer, status Follow up", "At risk": "Customer, status At risk",
    "lead": "Open lead", "lead_dormant": "Dormant lead (no contact for 6 months)", "rfq_received": "RFQ received, not yet quoted",
    "rfq_quoted": "RFQ quoted or later (before PPAP)", "quote_open": "Quote awaiting reply", "payment_overdue": "Payment overdue"
  };
  var BUCKETS = ["overdue", "today", "week", "quotes", "payments", "noowner"];
  var RFQ_STAGES = ["Received", "Quoted", "Negotiated", "Finalised", "PO", "Sample", "PPAP"];
  var DORMANT_DAYS = 183, QUOTE_WINDOW = 365;
  var ISO = /^\d{4}-\d{2}-\d{2}$/;

  function str(v) { return v == null ? "" : String(v).trim(); }
  function lower(v) { return str(v).toLowerCase(); }
  function realISO(s) {
    if (!ISO.test(s || "")) return false;
    var t = Date.parse(s + "T00:00:00Z");
    return !isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
  }
  /* "2026-03-04", "2026-03-04T10:00:00Z" -> "2026-03-04"; anything else -> "" */
  function day(v) { var s = str(v).slice(0, 10); return realISO(s) ? s : ""; }
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function dmy(iso) { var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || ""); return m ? (+m[3]) + " " + MON[+m[2] - 1] + " " + m[1] : ""; }
  function maxDay(list) { var m = ""; (list || []).forEach(function (d) { d = day(d); if (d && d > m) m = d; }); return m; }
  function isPlain(o) { return o !== null && typeof o === "object" && !Array.isArray(o); }

  /* The followup doc with defaults filled in (never null). */
  function normDoc(d) {
    d = isPlain(d) ? d : {};
    var cad = {};
    CADENCE_KEYS.forEach(function (k) {
      var n = isPlain(d.cadence) ? Number(d.cadence[k]) : NaN;
      cad[k] = isFinite(n) && n >= 1 && n <= 365 && Math.round(n) === n ? n : CADENCE[k];
    });
    var seen = {}, people = [];
    (Array.isArray(d.people) ? d.people : []).forEach(function (p) {
      var s = str(p).slice(0, 40), k = s.toLowerCase();
      if (s && !seen[k]) { seen[k] = 1; people.push(s); }
    });
    var owners = {};
    if (isPlain(d.owners)) Object.keys(d.owners).forEach(function (k) { var v = str(d.owners[k]); if (v) owners[k] = v; });
    return { v: 1, people: people, owners: owners, cadence: cad, updatedAt: str(d.updatedAt) };
  }

  /* hand-set date wins; else suggested = latest base + days; else no date */
  function nextDue(handSet, bases, days) {
    var h = day(handSet);
    if (h) return { due: h, suggested: false, base: "" };
    var b = maxDay(bases);
    if (b && days > 0) return { due: S.addDays(b, days), suggested: true, base: b };
    return { due: "", suggested: false, base: b };
  }

  function rfqActive(r) {
    if (!r || r.lost) return false;
    var i = RFQ_STAGES.indexOf(r.stage);
    return i !== -1 && i < RFQ_STAGES.indexOf("PPAP");
  }
  function quoteOpen(q, today) {
    var o = lower(q && q.outcome);
    if (o === "won" || o === "lost") return false;
    var d = day(q.quote_date);
    return !!d && d <= today && S.daysBetween(d, today) <= QUOTE_WINDOW;
  }

  /* src: { customers:[{id,name,status,followUp,contact,phone}], lastContact:{cid:iso}, leads:[row], leadTouch:{leadId:iso},
            rfqs:[row], quotes:[row], money:{cid:overdueAmount}, moneyGroup:{cid:aging group name}, moneyAsOf:iso, contacts:{cid:{name,phone}} } */
  function buildItems(src, today, doc) {
    src = src || {};
    doc = normDoc(doc);
    var cad = doc.cadence, out = [];
    var byId = {};
    (src.customers || []).forEach(function (c) { byId[c.id] = c; });
    var lastC = src.lastContact || {}, contacts = src.contacts || {}, money = src.money || {};
    function custBase(c) {
      var fb = contacts[c.id] || {};
      return { contact: str(c.contact) || str(fb.name), phone: str(c.phone) || str(fb.phone) };
    }

    (src.customers || []).forEach(function (c) {
      var cd = cad[c.status] || cad.Active, lc = day(lastC[c.id]);
      var n = nextDue(c.followUp, [lc], cd), cb = custBase(c);
      var od = Number(money[c.id]);
      out.push({ key: "cust:" + c.id, type: "Customer", id: c.id, customerId: c.id, ownerKey: c.id, inheritKey: "",
        name: c.name, detail: "Status: " + (c.status || "Active"), due: n.due, suggested: n.suggested, base: n.base,
        cadenceKey: CADENCE[c.status] ? c.status : "Active", cadence: cd, lastContact: lc,
        contact: cb.contact, phone: cb.phone, overdue: isFinite(od) && od > 0 ? od : 0 });
    });

    (src.leads || []).forEach(function (l) {
      if (!l || (l.status || "Open") !== "Open") return;
      var lc = maxDay([l.last_contact, (src.leadTouch || {})[l.id]]);
      var dormant = l.bucket === "dormant" || !lc || S.daysBetween(lc, today) >= DORMANT_DAYS;
      var ck = dormant ? "lead_dormant" : "lead";
      var n = nextDue(l.next_follow_up, [lc], cad[ck]);
      out.push({ key: "lead:" + l.id, type: "Lead", id: l.id, customerId: "", ownerKey: "lead:" + l.id, inheritKey: "",
        name: str(l.company) || "Lead", detail: [dormant ? "Dormant lead" : "Open lead", str(l.region_program)].filter(Boolean).join(" · "),
        due: n.due, suggested: n.suggested, base: n.base, cadenceKey: ck, cadence: cad[ck], lastContact: lc,
        contact: str(l.contact_name), phone: str(l.phone), overdue: 0, q: str(l.company) });
    });

    (src.rfqs || []).forEach(function (r) {
      if (!rfqActive(r)) return;
      var ck = r.stage === "Received" ? "rfq_received" : "rfq_quoted";
      var hand = day(r.next_action) || (r.stage === "Received" ? day(r.quote_due) : "");
      var n = nextDue(hand, [r.stage_at, r.last_touch, r.received], cad[ck]);
      var c = r.customer_id && byId[r.customer_id] ? byId[r.customer_id] : null;
      var label = str(r.rfq_no) || str(r.part_name) || str(r.part_no) || "RFQ";
      var cb = c ? custBase(c) : { contact: "", phone: "" };
      out.push({ key: "rfq:" + r.id, type: "RFQ", id: r.id, customerId: c ? c.id : "", ownerKey: "rfq:" + r.id, inheritKey: c ? c.id : "",
        name: c ? c.name : (str(r.customer_name) || "RFQ"), detail: "RFQ " + label + (r.part_name && label !== str(r.part_name) ? " · " + str(r.part_name) : "") + " · " + r.stage,
        due: n.due, suggested: n.suggested, base: n.base, cadenceKey: ck, cadence: cad[ck], lastContact: day(r.last_touch) || (c ? day(lastC[c.id]) : ""),
        contact: cb.contact, phone: cb.phone, overdue: 0, q: label, label: label });
    });

    (src.quotes || []).forEach(function (q) {
      if (!q || !quoteOpen(q, today)) return;
      var c = q.customer_id && byId[q.customer_id] ? byId[q.customer_id] : null;
      var n = nextDue(q.next_follow_up, [q.quote_date, q.last_touch], cad.quote_open);
      var label = str(q.quote_no) || str(q.part_no) || str(q.part_name) || "Quote";
      var cb = c ? custBase(c) : { contact: "", phone: "" };
      out.push({ key: "quote:" + q.id, type: "Quote", id: q.id, customerId: c ? c.id : "", ownerKey: "quote:" + q.id, inheritKey: c ? c.id : "",
        name: c ? c.name : (str(q.customer_name) || "Quote"),
        detail: "Quote " + label + (q.part_name && label !== str(q.part_name) ? " · " + str(q.part_name) : "") + " · sent " + dmy(day(q.quote_date)),
        due: n.due, suggested: n.suggested, base: n.base, cadenceKey: "quote_open", cadence: cad.quote_open,
        lastContact: day(q.last_touch) || (c ? day(lastC[c.id]) : ""), contact: cb.contact, phone: cb.phone, overdue: 0, q: label, label: label });
    });

    (src.customers || []).forEach(function (c) {
      var od = Number(money[c.id]);
      if (!isFinite(od) || od <= 0) return;
      var lc = day(lastC[c.id]);
      var n = nextDue(c.followUp, [lc, src.moneyAsOf], cad.payment_overdue), cb = custBase(c);
      out.push({ key: "pay:" + c.id, type: "Payment", id: c.id, customerId: c.id, ownerKey: c.id, inheritKey: "",
        name: c.name, detail: "Payment overdue", due: n.due, suggested: n.suggested, base: n.base,
        cadenceKey: "payment_overdue", cadence: cad.payment_overdue, lastContact: lc, contact: cb.contact, phone: cb.phone, overdue: od,
        group: str((src.moneyGroup || {})[c.id]) });
    });
    return out;
  }

  function ownerOf(item, doc) {
    var o = (doc && doc.owners) || {};
    return o[item.ownerKey] || (item.inheritKey ? o[item.inheritKey] || "" : "") || "";
  }

  /* { kind: overdue|today|week|later|none, days, text } with the words rule 4 asks for */
  function dueInfo(item, today) {
    if (!item.due) return { kind: "none", days: null, text: "No date" };
    var d = S.daysBetween(today, item.due), sug = item.suggested, t;
    var kind = d < 0 ? "overdue" : d === 0 ? "today" : d <= 7 ? "week" : "later";
    if (d < 0) t = "Overdue by " + (-d) + (d === -1 ? " day" : " days") + (sug ? " (suggested)" : "");
    else if (d === 0) t = "Due today" + (sug ? " (suggested)" : "");
    else if (sug) t = "Suggested: " + (d === 1 ? "tomorrow" : "in " + d + " days");
    else t = d === 1 ? "Tomorrow" : "In " + d + " days";
    return { kind: kind, days: d, text: t };
  }

  var TYPE_ORDER = { Payment: 0, Quote: 1, RFQ: 2, Lead: 3, Customer: 4 };
  function sortItems(items) {
    return items.slice().sort(function (a, b) {
      if (!a.due !== !b.due) return a.due ? -1 : 1;
      if (a.due !== b.due) return a.due < b.due ? -1 : 1;
      if (a.suggested !== b.suggested) return a.suggested ? 1 : -1;
      return (TYPE_ORDER[a.type] - TYPE_ORDER[b.type]) || lower(a.name).localeCompare(lower(b.name)) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    });
  }

  function inBucket(item, bucket, today, doc) {
    switch (bucket) {
      case "overdue": case "today": case "week": return dueInfo(item, today).kind === bucket;
      case "quotes": return item.type === "Quote";
      case "payments": return item.type === "Payment";
      case "noowner": return !ownerOf(item, doc);
    }
    return true;
  }
  /* f: { bucket, owner ("" | name | "__none"), type, q } */
  function filterItems(items, f, today, doc) {
    f = f || {};
    var words = lower(f.q).split(/\s+/).filter(Boolean);
    return sortItems((items || []).filter(function (it) {
      if (f.bucket && !inBucket(it, f.bucket, today, doc)) return false;
      if (f.type && it.type !== f.type) return false;
      var ow = ownerOf(it, doc);
      if (f.owner === "__none" ? !!ow : f.owner && ow !== f.owner) return false;
      if (words.length) {
        var hay = [it.name, it.detail, it.contact, ow, it.type].map(lower).join(" | ");
        for (var i = 0; i < words.length; i++) if (hay.indexOf(words[i]) === -1) return false;
      }
      return true;
    }));
  }

  function counts(items, today, doc) {
    var c = { total: 0, overdue: 0, today: 0, week: 0, later: 0, none: 0, quotes: 0, payments: 0, paymentsAmount: 0, noowner: 0 };
    var groups = {};     // a group row of the aging is given to every member: count its amount once
    (items || []).forEach(function (it) {
      c.total++;
      c[dueInfo(it, today).kind]++;
      if (it.type === "Quote") c.quotes++;
      if (it.type === "Payment") {
        c.payments++;
        if (!it.group || !groups[it.group]) c.paymentsAmount += it.overdue || 0;
        if (it.group) groups[it.group] = 1;
      }
      if (!ownerOf(it, doc)) c.noowner++;
    });
    c.paymentsAmount = Math.round(c.paymentsAmount * 100) / 100;
    return c;
  }

  /* Rules form: vals { cadence: {key: string}, people: "a\nb, c" } -> { error, field } | { doc } (a new normalised doc) */
  function validateRules(vals, cur) {
    vals = vals || {};
    var base = normDoc(cur), cad = {};
    for (var i = 0; i < CADENCE_KEYS.length; i++) {
      var k = CADENCE_KEYS[i], s = str(vals.cadence && vals.cadence[k]);
      var n = Number(s);
      if (!s || !/^\d+$/.test(s) || n < 1 || n > 365) return { error: CADENCE_LABEL[k] + ": enter a whole number of days from 1 to 365.", field: k };
      cad[k] = n;
    }
    var seen = {}, people = [];
    var list = str(vals.people).split(/[\n,;]+/).map(str).filter(Boolean);
    for (var j = 0; j < list.length; j++) {
      if (list[j].length > 40) return { error: "A name can have 40 characters at most.", field: "people" };
      var key = list[j].toLowerCase();
      if (!seen[key]) { seen[key] = 1; people.push(list[j]); }
    }
    if (people.length > 50) return { error: "The people list can have 50 names at most.", field: "people" };
    return { doc: { v: 1, people: people, owners: base.owners, cadence: cad, updatedAt: "" } };
  }

  /* New doc with one owner set ("" removes it). */
  function withOwner(cur, key, name) {
    var d = normDoc(cur), o = Object.assign({}, d.owners);
    name = str(name);
    if (name) o[key] = name; else delete o[key];
    return { v: 1, people: d.people, owners: o, cadence: d.cadence, updatedAt: "" };
  }

  function telHref(p) {
    var s = str(p);
    if (!s || !/^[0-9+()\-\s.\/]*$/.test(s)) return "";
    var d = s.replace(/[^\d+]/g, "");
    if (d.replace(/\D/g, "").length < 6 || d.indexOf("+") > 0) return "";
    return "tel:" + d;
  }

  var pure = {
    DOC: DOC, TYPES: TYPES, CADENCE: CADENCE, CADENCE_KEYS: CADENCE_KEYS, CADENCE_LABEL: CADENCE_LABEL, BUCKETS: BUCKETS,
    normDoc: normDoc, nextDue: nextDue, rfqActive: rfqActive, quoteOpen: quoteOpen, buildItems: buildItems, ownerOf: ownerOf,
    dueInfo: dueInfo, sortItems: sortItems, filterItems: filterItems, counts: counts, validateRules: validateRules,
    withOwner: withOwner, telHref: telHref
  };
  if (typeof module !== "undefined" && module.exports) module.exports = pure;
  if (!hasWin || !window.App || !window.Ui) return;

  /* ====================================================================== */
  /* Part 2: browser UI                                                      */
  /* ====================================================================== */
  var App = window.App, Ui = window.Ui, el = Ui.el;
  var CONTACT_TYPES = ["Call", "Email", "Visit", "Telegram"];
  var PAGE = 100;
  var VIEW_KEY = "varsha-crm-view-v1";
  S.registerDoc(DOC, { backup: true });

  /* Open Follow-ups first: on a first visit (no saved tab), and once for a browser that was left on the Dashboard.
     The "done once" mark lives in this panel's own view slice (the view key stays in this browser; it is never synced). */
  (function defaultTab() {
    try {
      var raw = S.storage.get(VIEW_KEY), v = null;
      try { v = raw ? JSON.parse(raw) : null; } catch (e) { v = null; }
      if (!isPlain(v)) v = {};
      if (!isPlain(v.panels)) v.panels = {};
      var fp = isPlain(v.panels.followups) ? v.panels.followups : {};
      if (fp.defaulted) return;
      if (!v.tab || v.tab === "dash") v.tab = "followups";
      fp.defaulted = true;
      v.panels.followups = fp;
      S.storage.set(VIEW_KEY, JSON.stringify(v));
    } catch (e) { /* storage blocked: the shell default applies */ }
  })();

  var root = null, limit = PAGE, openForm = null;     // openForm: { key, kind: "done" | "date" }
  var state = { bucket: "", owner: "", type: "", q: "", rules: false };

  function loadState() {
    var v = App.view("followups");
    state.bucket = BUCKETS.indexOf(v.bucket) !== -1 ? v.bucket : "";
    state.owner = typeof v.owner === "string" ? v.owner : "";
    state.type = TYPES.indexOf(v.type) !== -1 ? v.type : "";
    state.q = typeof v.q === "string" ? v.q : "";
    state.rules = v.rules === true;
  }
  function saveState() { App.setView("followups", { defaulted: true, bucket: state.bucket, owner: state.owner, type: state.type, q: state.q, rules: state.rules }); }
  function applyFilter(f) {
    f = f || {};
    state.bucket = BUCKETS.indexOf(f.bucket) !== -1 ? f.bucket : "";
    state.owner = typeof f.owner === "string" ? f.owner : "";
    state.type = TYPES.indexOf(f.type) !== -1 ? f.type : "";
    state.q = typeof f.q === "string" ? f.q : "";
    limit = PAGE; openForm = null;
    saveState();
  }

  function safe(fn, dflt) { try { var v = fn(); return v === undefined || v === null ? dflt : v; } catch (e) { return dflt; } }
  function getDoc() { return normDoc(safe(function () { return S.doc(DOC).get(); }, null)); }
  function saveDoc(d) { d.updatedAt = new Date().toISOString(); return S.doc(DOC).set(d); }

  /* ---------- gather sources ---------- */
  function gather() {
    var customers = S.customers(), lastContact = {}, leadTouch = {};
    S.allLog().forEach(function (l) {
      if (CONTACT_TYPES.indexOf(l.type) === -1) return;
      if (l.customerId && (!lastContact[l.customerId] || l.at > lastContact[l.customerId])) lastContact[l.customerId] = l.at;
      if (l.leadId && (!leadTouch[l.leadId] || l.at > leadTouch[l.leadId])) leadTouch[l.leadId] = l.at;
    });
    // mail and contacts from the Records collections also count as contact with the customer
    var contacts = {};
    safe(function () { return S.col("mail").all(); }, []).forEach(function (m) {
      var d = day(m.date);
      if (m.customer_id && d && (!lastContact[m.customer_id] || d > lastContact[m.customer_id])) lastContact[m.customer_id] = d;
    });
    safe(function () { return S.col("contacts").all(); }, []).forEach(function (c) {
      if (!c.customer_id) return;
      var cur = contacts[c.customer_id];
      if (!cur || (!cur.phone && str(c.phone))) contacts[c.customer_id] = { name: str(c.name), phone: str(c.phone) };
    });
    var money = {}, moneyGroup = {}, asOf = "";
    if (window.CrmMoney && safe(function () { return CrmMoney.has(); }, false)) {
      customers.forEach(function (c) {
        var m = safe(function () { return CrmMoney.forCustomer(c.id); }, null);
        if (m && m.overdue > 0) { money[c.id] = m.overdue; if (m.shared && m.shared.groupName) moneyGroup[c.id] = m.shared.groupName; }
      });
      asOf = safe(function () { var mt = CrmMoney.meta(); return mt.aging ? mt.aging.asOf : ""; }, "");
    }
    return {
      customers: customers, lastContact: lastContact, contacts: contacts,
      leads: safe(function () { return S.col("leads").all(); }, []), leadTouch: leadTouch,
      rfqs: safe(function () { return S.col("rfqs").all(); }, []), quotes: safe(function () { return S.col("quotes").all(); }, []),
      money: money, moneyGroup: moneyGroup, moneyAsOf: day(asOf)
    };
  }
  function allItems() { return buildItems(gather(), S.todayISO(), getDoc()); }

  /* ---------- writes (through the owning modules' Store calls) ---------- */
  function checkNext(d, today) {
    if (!d) return "";
    if (!realISO(d)) return "That is not a valid date.";
    if (d < today) return "Pick today or a later date.";
    return "";
  }
  function writeDate(it, d) {
    var today = S.todayISO(), bad = checkNext(d, today);
    if (bad) return Promise.resolve({ ok: false, error: bad });
    if (it.type === "Customer" || it.type === "Payment") return S.setFollowUp(it.customerId, d);
    if (it.type === "Lead") return S.col("leads").patch(it.id, { next_follow_up: d });
    if (it.type === "RFQ") return S.col("rfqs").patch(it.id, { next_action: d });
    if (it.type === "Quote") return S.col("quotes").patch(it.id, { next_follow_up: d });
    return Promise.resolve({ ok: false, error: "Unknown item." });
  }
  function writeDone(it, f) {
    var today = S.todayISO(), bad = checkNext(f.next, today), note = str(f.note).slice(0, 400);
    if (bad) return Promise.resolve({ ok: false, error: bad });
    var type = CONTACT_TYPES.indexOf(f.type) !== -1 ? f.type : "Call";
    if (it.type === "Customer" || it.type === "Payment") {
      return S.markDone(it.customerId, { type: type, note: note || (it.type === "Payment" ? "Payment follow-up" : ""), next: f.next || "" });
    }
    if (it.type === "Lead") {
      return S.addLeadLog(it.id, { at: today, type: type, note: note || "Follow-up done" }).then(function (r) {
        if (!r.ok) return r;
        return S.col("leads").patch(it.id, { last_contact: today, next_follow_up: f.next || "" });
      });
    }
    var colName = it.type === "RFQ" ? "rfqs" : "quotes";
    var patch = it.type === "RFQ" ? { last_touch: today, next_action: f.next || "" } : { last_touch: today, next_follow_up: f.next || "" };
    return S.col(colName).patch(it.id, patch).then(function (r) {
      if (!r.ok || !it.customerId) return r;
      var text = (it.type === "RFQ" ? "RFQ " : "Quote ") + (it.label || "") + (note ? ": " + note : " followed up");
      return S.addLog(it.customerId, { at: today, type: type, note: text.slice(0, 500) }).then(function () { return r; });
    });
  }
  function writeOwner(it, name) { return saveDoc(withOwner(S.doc(DOC).get(), it.ownerKey, name)); }

  /* ---------- open the item's own tab ---------- */
  function openItem(it) {
    if ((it.type === "Customer" || it.type === "Payment" || (it.type === "Quote" && it.customerId)) && window.Crm360 && Crm360.open(it.customerId)) return;
    if (it.type === "Lead") { App.show("leads", { q: it.q || it.name }); return; }
    if (it.type === "RFQ") { App.show("rfqs", { q: it.q || "" }); return; }
    if (it.type === "Quote" && window.CrmRecords) { CrmRecords.open("quotes", { q: it.q || it.name }); return; }
    App.show("list", { q: it.name });
  }

  /* ---------- view ---------- */
  var fmtDate = function (iso) { return App.fmt.date(iso); };
  function counter(key, label, n, words, tone, amountNode) {
    var on = state.bucket === key;
    var kids = [el("span", { class: "fu-c-label", text: label }), el("span", { class: "fu-c-num", text: App.fmt.int(n) })];
    if (amountNode) kids.push(amountNode);
    if (words) kids.push(el("span", { class: "fu-c-words", text: words }));
    return el("button", { type: "button", class: "fu-counter" + (tone ? " " + tone : ""), "aria-pressed": String(on), dataset: { bucket: key, n: String(n) },
      onclick: function () { state.bucket = on ? "" : key; limit = PAGE; openForm = null; saveState(); render(); } }, kids);
  }

  function viewCounters(box, c) {
    box.appendChild(el("div", { class: "fu-counters", id: "fuCounters" }, [
      counter("overdue", "Overdue", c.overdue, c.overdue ? "Needs action now" : "Nothing overdue", c.overdue ? "fu-red" : ""),
      counter("today", "Due today", c.today, "Due today", c.today ? "fu-orange" : ""),
      counter("week", "This week", c.week, "Next 7 days"),
      counter("quotes", "Quotes awaiting reply", c.quotes, "Sent in the last 12 months"),
      counter("payments", "Payments overdue", c.payments, c.payments ? "" : "None, or no aging imported", c.payments ? "fu-red" : "",
        c.payments ? Ui.amountEl(c.paymentsAmount, "fu-c-amt", true) : null),
      counter("noowner", "No owner", c.noowner, "Pick an owner")
    ]));
  }

  function viewFilters(box, doc, items) {
    var owners = {};
    doc.people.forEach(function (p) { owners[p] = 1; });
    items.forEach(function (it) { var o = ownerOf(it, doc); if (o) owners[o] = 1; });
    var oSel = el("select", { id: "fuOwner", "aria-label": "Owner" }, [el("option", { value: "", text: "All owners" }), el("option", { value: "__none", text: "Unassigned" })]
      .concat(Object.keys(owners).sort().map(function (p) { return el("option", { value: p, text: p }); })));
    oSel.value = state.owner; if (oSel.value !== state.owner) { oSel.value = ""; }
    oSel.addEventListener("change", function () { state.owner = oSel.value; limit = PAGE; saveState(); render(); });
    var tSel = el("select", { id: "fuType", "aria-label": "Type" }, [el("option", { value: "", text: "All types" })].concat(TYPES.map(function (t) { return el("option", { value: t, text: t }); })));
    tSel.value = state.type;
    tSel.addEventListener("change", function () { state.type = tSel.value; limit = PAGE; saveState(); render(); });
    var q = el("input", { type: "search", id: "fuSearch", placeholder: "Search name, contact, RFQ or quote", "aria-label": "Search follow-ups", value: state.q });
    q.addEventListener("input", function () { state.q = q.value; limit = PAGE; saveState(); renderList(); });
    var reset = el("button", { type: "button", class: "btn-sm", id: "fuReset", text: "Clear filters", hidden: !(state.bucket || state.owner || state.type || state.q),
      onclick: function () { applyFilter({}); render(); } });
    box.appendChild(el("div", { class: "fu-filters" }, [
      el("label", { class: "fu-f" }, [el("span", { text: "Owner" }), oSel]),
      el("label", { class: "fu-f" }, [el("span", { text: "Type" }), tSel]),
      el("label", { class: "fu-f fu-q" }, [el("span", { text: "Search" }), q]), reset
    ]));
  }

  function dueNode(it, today) {
    var info = dueInfo(it, today);
    var cls = "fu-due" + (info.kind === "overdue" ? " fu-over" : info.kind === "today" ? " fu-today" : "") + (it.suggested ? " fu-sugg" : "");
    var kids = [];
    if (it.due) kids.push(el("span", { class: "fu-date", text: fmtDate(it.due) + " · " }));
    kids.push(el("span", { class: "fu-words", text: info.text }));
    var n = el("div", { class: cls, dataset: { kind: info.kind } }, kids);
    if (it.suggested) n.title = "Suggested from " + fmtDate(it.base) + " + " + it.cadence + " days. Not saved until you set a date.";
    return n;
  }

  function doneForm(it, today) {
    var err = el("p", { class: "fu-err", role: "alert", hidden: true });
    var type = el("select", { name: "type", "aria-label": "How you made contact" }, CONTACT_TYPES.map(function (t) { return el("option", { value: t, text: t }); }));
    var note = el("input", { type: "text", name: "note", maxlength: "400", placeholder: "What happened (optional)", "aria-label": "Note" });
    var next = el("input", { type: "date", name: "next", min: today, value: S.addDays(today, it.cadence || 7), "aria-label": "Next follow-up date" });
    var f = el("form", { class: "fu-form", novalidate: true, dataset: { form: "done" } }, [
      el("label", { class: "fu-f" }, [el("span", { text: "Contact" }), type]),
      el("label", { class: "fu-f fu-grow" }, [el("span", { text: "Note" }), note]),
      el("label", { class: "fu-f" }, [el("span", { text: "Next follow-up" }), next]),
      el("div", { class: "fu-form-btns" }, [
        el("button", { type: "submit", class: "btn-sm fu-primary", text: "Save" }),
        el("button", { type: "button", class: "btn-sm", text: "Cancel", onclick: function () { openForm = null; render(); } })
      ]), err
    ]);
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      run(writeDone(it, { type: type.value, note: note.value, next: next.value }), err, "Logged a follow-up with " + it.name + ".");
    });
    focusOnce(type);
    return f;
  }
  function dateForm(it, today) {
    var err = el("p", { class: "fu-err", role: "alert", hidden: true });
    var d = el("input", { type: "date", name: "date", min: today, value: it.suggested ? "" : it.due, "aria-label": "Follow-up date for " + it.name });
    var kids = [el("label", { class: "fu-f" }, [el("span", { text: "Follow-up date" }), d]),
      el("div", { class: "fu-form-btns" }, [
        el("button", { type: "submit", class: "btn-sm fu-primary", text: "Save date" }),
        !it.suggested && it.due ? el("button", { type: "button", class: "btn-sm", dataset: { act: "clear" }, text: "Clear date",
          onclick: function () { run(writeDate(it, ""), err, "Cleared the follow-up date for " + it.name + "."); } }) : null,
        el("button", { type: "button", class: "btn-sm", text: "Cancel", onclick: function () { openForm = null; render(); } })
      ]), err];
    var f = el("form", { class: "fu-form", novalidate: true, dataset: { form: "date" } }, kids);
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      if (!d.value) { err.textContent = "Pick a date first."; err.hidden = false; return; }
      run(writeDate(it, d.value), err, "Follow-up for " + it.name + " set to " + fmtDate(d.value) + ".");
    });
    focusOnce(d);
    return f;
  }
  /* focus the first field only when the form has just been opened, not on every re-render */
  function focusOnce(n) {
    if (!openForm || !openForm.fresh) return;
    openForm.fresh = false;
    setTimeout(function () { if (n.isConnected) n.focus(); }, 0);
  }
  function run(p, err, msg) {
    Promise.resolve(p).then(function (r) {
      if (r && r.ok === false) { err.textContent = r.error || "Could not save."; err.hidden = false; return; }
      openForm = null;
      App.flush();
      render();
      App.announce(msg);
    });
  }

  function itemNode(it, today, doc) {
    var ow = ownerOf(it, doc);
    var li = el("li", { class: "fu-item", dataset: { key: it.key, type: it.type } });
    li.appendChild(el("div", { class: "fu-top" }, [
      el("button", { type: "button", class: "fu-name", text: it.name, onclick: function () { openItem(it); } }),
      el("span", { class: "fu-chip fu-chip-" + it.type.toLowerCase(), text: it.type })
    ]));
    if (it.detail) li.appendChild(el("div", { class: "fu-detail", text: it.detail }));
    li.appendChild(dueNode(it, today));
    var meta = el("div", { class: "fu-meta" });
    meta.appendChild(el("span", { text: "Owner: " + (ow || "Unassigned") }));
    meta.appendChild(el("span", { text: "Last contact: " + (it.lastContact ? fmtDate(it.lastContact) + " (" + App.fmt.rel(S.daysBetween(it.lastContact, today)) + " ago)" : "none on record") }));
    li.appendChild(meta);
    if (it.contact || it.phone || it.overdue) {
      var ct = el("div", { class: "fu-contact" });
      if (it.contact) ct.appendChild(el("span", { text: it.contact }));
      var tel = telHref(it.phone);
      if (tel) ct.appendChild(el("a", { href: tel, class: "fu-tel", text: it.phone, "aria-label": "Call " + (it.contact || it.name) + " on " + it.phone }));
      else if (it.phone) ct.appendChild(el("span", { text: it.phone }));
      if (it.overdue && it.type !== "Payment") ct.appendChild(el("span", { class: "fu-over" }, ["Payment overdue ", Ui.amountEl(it.overdue, "", true)]));
      if (it.type === "Payment") ct.appendChild(el("span", { class: "fu-over" }, ["Overdue amount ", Ui.amountEl(it.overdue, "", true)]));
      li.appendChild(ct);
    }
    var acts = el("div", { class: "fu-acts" });
    acts.appendChild(el("button", { type: "button", class: "btn-sm fu-done", text: "✓ Done", "aria-label": "Done: log a follow-up with " + it.name,
      "aria-expanded": String(!!(openForm && openForm.key === it.key && openForm.kind === "done")),
      onclick: function () { openForm = openForm && openForm.key === it.key && openForm.kind === "done" ? null : { key: it.key, kind: "done", fresh: true }; render(); } }));
    acts.appendChild(el("button", { type: "button", class: "btn-sm fu-setdate", text: "Set date", "aria-label": "Set the follow-up date for " + it.name,
      "aria-expanded": String(!!(openForm && openForm.key === it.key && openForm.kind === "date")),
      onclick: function () { openForm = openForm && openForm.key === it.key && openForm.kind === "date" ? null : { key: it.key, kind: "date", fresh: true }; render(); } }));
    var names = doc.people.slice();
    if (ow && names.indexOf(ow) === -1) names.push(ow);
    var sel = el("select", { class: "fu-owner", "aria-label": "Owner for " + it.name }, [el("option", { value: "", text: "Unassigned" })]
      .concat(names.map(function (p) { return el("option", { value: p, text: p }); })));
    sel.value = ow;
    sel.addEventListener("change", function () {
      writeOwner(it, sel.value).then(function () { App.flush(); render(); App.announce("Owner for " + it.name + ": " + (sel.value || "Unassigned") + "."); });
    });
    acts.appendChild(el("label", { class: "fu-ownerwrap" }, [el("span", { text: "Owner" }), sel]));
    li.appendChild(acts);
    if (openForm && openForm.key === it.key) li.appendChild(openForm.kind === "done" ? doneForm(it, today) : dateForm(it, today));
    return li;
  }

  function viewRules(box, doc) {
    var det = el("details", { class: "fu-rules", id: "fuRules" });
    det.open = state.rules;
    det.addEventListener("toggle", function () { state.rules = det.open; saveState(); });
    det.appendChild(el("summary", { text: "Follow-up rules" }));
    det.appendChild(el("p", { class: "fu-note", text: "When no date is set by hand, the next follow-up is suggested as the last contact (or the RFQ stage date, quote date, or aging date) plus these days. A suggested date is never saved to the record until you press Set date." }));
    var f = el("form", { id: "fuRulesForm", novalidate: true }), grid = el("div", { class: "fu-rgrid" });
    CADENCE_KEYS.forEach(function (k) {
      grid.appendChild(el("label", { class: "fu-f" }, [el("span", { text: CADENCE_LABEL[k] + " (days)" }),
        el("input", { type: "number", min: "1", max: "365", step: "1", name: "cad", dataset: { k: k }, value: String(doc.cadence[k]), inputmode: "numeric" })]));
    });
    f.appendChild(grid);
    var ppl = el("textarea", { id: "fuPeople", rows: "3", "aria-describedby": "fuPeopleHelp", value: doc.people.join("\n") });
    f.appendChild(el("label", { class: "fu-f" }, [el("span", { text: "People who own follow-ups (one per line)" }), ppl]));
    f.appendChild(el("p", { class: "fu-note", id: "fuPeopleHelp", text: "Names only. Removing a name keeps the items it owns until you pick another owner." }));
    var err = el("p", { class: "fu-err", role: "alert", hidden: true });
    f.appendChild(el("div", { class: "fu-form-btns" }, [
      el("button", { type: "submit", class: "btn-sm fu-primary", id: "fuRulesSave", text: "Save rules" }),
      el("button", { type: "button", class: "btn-sm", id: "fuRulesDefault", text: "Default days", onclick: function () {
        Array.prototype.forEach.call(f.querySelectorAll('input[name="cad"]'), function (i) { i.value = String(CADENCE[i.dataset.k]); });
      } })
    ]));
    f.appendChild(err);
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var cad = {};
      Array.prototype.forEach.call(f.querySelectorAll('input[name="cad"]'), function (i) { cad[i.dataset.k] = i.value; });
      var res = validateRules({ cadence: cad, people: ppl.value }, S.doc(DOC).get());
      if (res.error) { err.textContent = res.error; err.hidden = false; return; }
      saveDoc(res.doc).then(function (r) {
        if (r && r.ok === false) { err.textContent = r.error || "Could not save."; err.hidden = false; return; }
        App.flush(); render(); App.announce("Follow-up rules saved.");
      });
    });
    det.appendChild(f);
    box.appendChild(det);
  }

  var listBox = null, cache = null;
  function renderList() {
    if (!listBox || !cache) return;
    var today = cache.today, doc = cache.doc;
    var shown = filterItems(cache.items, state, today, doc);
    listBox.textContent = "";
    var ff = el("p", { class: "fu-count", id: "fuShown", text: shown.length + (shown.length === 1 ? " item" : " items") + (state.bucket || state.owner || state.type || state.q ? " match the filters" : " to follow up") });
    listBox.appendChild(ff);
    if (!shown.length) { listBox.appendChild(el("p", { class: "fu-empty", text: cache.items.length ? "Nothing matches these filters." : "Nothing to follow up yet. Customers, open leads, RFQs, open quotes and overdue payments show here." })); return; }
    var dated = shown.filter(function (it) { return it.due; }), undated = shown.filter(function (it) { return !it.due; });
    var n = 0;
    var ul = el("ul", { class: "fu-list", id: "fuList" });
    dated.forEach(function (it) { if (n++ < limit) ul.appendChild(itemNode(it, today, doc)); });
    listBox.appendChild(ul);
    if (undated.length && n < limit) {
      listBox.appendChild(el("h3", { class: "fu-h", id: "fuNoDate", text: "No date (" + undated.length + ")" }));
      listBox.appendChild(el("p", { class: "fu-note", text: "No hand-set date and no last contact to suggest one from. Log a contact or set a date." }));
      var ul2 = el("ul", { class: "fu-list", id: "fuListNoDate" });
      undated.forEach(function (it) { if (n++ < limit) ul2.appendChild(itemNode(it, today, doc)); });
      listBox.appendChild(ul2);
    }
    if (shown.length > limit) {
      listBox.appendChild(el("button", { type: "button", class: "btn-sm", id: "fuMore", text: "Show " + Math.min(PAGE, shown.length - limit) + " more (" + (shown.length - limit) + " left)",
        onclick: function () { limit += PAGE; renderList(); } }));
    }
  }

  function render() {
    if (!root) return;
    var ae = document.activeElement, keepSearch = ae && ae.id === "fuSearch", pos = keepSearch ? ae.selectionStart : 0;
    var today = S.todayISO(), doc = getDoc(), items = allItems();
    cache = { today: today, doc: doc, items: items };
    var c = counts(items, today, doc);
    root.textContent = "";
    var box = el("div", { class: "fu-wrap" });
    box.appendChild(el("div", { class: "fu-head" }, [
      el("h2", { text: "Follow-ups" }),
      el("p", { class: "fu-asof", text: "As of " + fmtDate(today) + " (India time)" })
    ]));
    viewCounters(box, c);
    viewFilters(box, doc, items);
    listBox = el("div", { class: "fu-listbox" });
    box.appendChild(listBox);
    viewRules(box, doc);
    root.appendChild(box);
    renderList();
    if (keepSearch) { var s = document.getElementById("fuSearch"); if (s) { s.focus(); try { s.setSelectionRange(pos, pos); } catch (e) { /* type=search */ } } }
  }

  function mount(el0) { root = el0; loadState(); }

  App.registerPanel("followups", {
    label: "Follow-ups", mount: mount, render: render,
    show: function (f) { applyFilter(f); },
    summary: function () { return "Follow-ups"; }
  });

  window.CrmFollowups = {
    items: allItems,
    counts: function () { var today = S.todayISO(), doc = getDoc(); return counts(allItems(), today, doc); },
    open: function (f) { App.show("followups", f || {}); },
    doc: getDoc
  };
})();
