// Follow-ups unit checks: next-date rule (hand-set vs suggested), cadence keys, which items are active, due words, buckets,
// sorting, owner filter and the rules form. Made-up data only.
// Runs inside tests/smoke.js, or on its own: node tests/unit/followups-unit.js
const F = require('../../js/followups.js');

const run = async (t) => {
  const { check } = t;
  const T = '2026-12-21';
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // ---- doc defaults ----
  const d0 = F.normDoc(null);
  check('followups: empty doc gets the contract default cadence', eq(d0.cadence, F.CADENCE) && d0.cadence['Follow up'] === 14 && d0.cadence.rfq_received === 3 && eq(d0.people, []) && eq(d0.owners, {}));
  const d1 = F.normDoc({ people: ['Yash', ' yash ', 'Sanjay', ''], owners: { a: 'Yash', b: '' }, cadence: { Active: 21, lead: 'x', quote_open: 0 } });
  check('followups: doc keeps valid cadence, defaults bad values, de-duplicates people, drops empty owners',
    d1.cadence.Active === 21 && d1.cadence.lead === 30 && d1.cadence.quote_open === 14 && eq(d1.people, ['Yash', 'Sanjay']) && eq(d1.owners, { a: 'Yash' }));

  // ---- next date rule ----
  check('followups: a hand-set date wins over the suggestion', eq(F.nextDue('2026-12-30', ['2026-12-01'], 7), { due: '2026-12-30', suggested: false, base: '' }));
  check('followups: suggested = latest base + cadence days', eq(F.nextDue('', ['2026-12-01', '2026-12-10', 'bad'], 7), { due: '2026-12-17', suggested: true, base: '2026-12-10' }));
  check('followups: no hand-set date and no base gives no date', F.nextDue('', ['', null], 7).due === '');
  check('followups: a timestamp base is read as its day', F.nextDue('', ['2026-12-10T22:00:00Z'], 1).due === '2026-12-11');

  // ---- items ----
  const customers = [
    { id: 'c1', name: 'Alpha Forge', status: 'Active', followUp: '2026-12-16', contact: 'A. Kumar', phone: '+91 98200 00001' },
    { id: 'c2', name: 'Beta Works', status: 'At risk', followUp: '', contact: '', phone: '' },
    { id: 'c3', name: 'Gamma Axles', status: 'Follow up', followUp: '', contact: '', phone: '' }
  ];
  const src = {
    customers,
    lastContact: { c2: '2026-12-18' },
    contacts: { c2: { name: 'B. Rao', phone: '022 4000 0000' } },
    leads: [
      { id: 'l1', company: 'Delta Motors', status: 'Open', last_contact: '2026-12-01', next_follow_up: '' },
      { id: 'l2', company: 'Eta Old', status: 'Open', last_contact: '2025-01-01', next_follow_up: '' },
      { id: 'l3', company: 'Closed Co', status: 'Closed', last_contact: '2026-12-01' },
      { id: 'l4', company: 'Never Touched', status: 'Open', last_contact: '', next_follow_up: '2026-12-21' }
    ],
    leadTouch: { l1: '2026-12-15' },
    rfqs: [
      { id: 'r1', customer_id: 'c1', rfq_no: 'RFQ-1', part_name: 'Yoke', stage: 'Received', stage_at: '2026-12-19', next_action: '', quote_due: '' },
      { id: 'r2', customer_id: 'c1', rfq_no: 'RFQ-2', stage: 'Quoted', stage_at: '2026-12-01', last_touch: '2026-12-10', next_action: '' },
      { id: 'r3', customer_id: 'c1', rfq_no: 'RFQ-3', stage: 'PPAP', stage_at: '2026-12-01' },
      { id: 'r4', customer_id: 'c1', rfq_no: 'RFQ-4', stage: 'Quoted', stage_at: '2026-12-01', lost: true },
      { id: 'r5', customer_name: 'Unmatched Ltd', rfq_no: 'RFQ-5', stage: 'Received', stage_at: '2026-12-01', quote_due: '2026-12-24' }
    ],
    quotes: [
      { id: 'q1', customer_id: 'c3', quote_no: 'VF/Q/1', quote_date: '2026-12-01', outcome: '' },
      { id: 'q2', customer_id: 'c3', quote_no: 'VF/Q/2', quote_date: '2026-12-01', outcome: 'won' },
      { id: 'q3', customer_id: 'c3', quote_no: 'VF/Q/3', quote_date: '2025-06-01', outcome: '' },
      { id: 'q4', customer_name: 'Zeta', quote_no: 'VF/Q/4', quote_date: '', outcome: '' },
      { id: 'q5', customer_name: 'Zeta', quote_no: 'VF/Q/5', quote_date: '2026-12-15', outcome: 'LOST' }
    ],
    money: { c1: 50000, c2: 0 }, moneyAsOf: '2026-12-10'
  };
  const doc = { people: ['Yash', 'Sanjay'], owners: { c1: 'Sanjay', 'lead:l1': 'Yash' } };
  const items = F.buildItems(src, T, doc);
  const by = k => items.find(i => i.key === k);
  const keys = items.map(i => i.key).sort().join(',');
  check('followups: only active things are listed (all customers, open leads, live RFQs before PPAP, open quotes of the last 365 days, overdue payments)',
    keys === ['cust:c1', 'cust:c2', 'cust:c3', 'lead:l1', 'lead:l2', 'lead:l4', 'pay:c1', 'quote:q1', 'rfq:r1', 'rfq:r2', 'rfq:r5'].sort().join(','), keys);
  check('followups: customer with a hand-set date uses it', by('cust:c1').due === '2026-12-16' && !by('cust:c1').suggested);
  check('followups: customer suggestion uses the status cadence (At risk = 7)', by('cust:c2').due === '2026-12-25' && by('cust:c2').suggested && by('cust:c2').cadenceKey === 'At risk');
  check('followups: customer with no contact and no date has no date', by('cust:c3').due === '');
  check('followups: main contact falls back to a Records contact with a phone', by('cust:c2').contact === 'B. Rao' && by('cust:c2').phone === '022 4000 0000' && by('cust:c1').phone === '+91 98200 00001');
  check('followups: lead suggestion uses the latest of last contact and logged touches + 30', by('lead:l1').due === '2027-01-14' && by('lead:l1').cadenceKey === 'lead');
  check('followups: a lead with no contact for 6 months uses the dormant cadence', by('lead:l2').cadenceKey === 'lead_dormant' && by('lead:l2').due === '2025-04-01');
  check('followups: lead hand-set next follow-up wins', by('lead:l4').due === T && !by('lead:l4').suggested);
  check('followups: received RFQ uses rfq_received (3 days from the stage date)', by('rfq:r1').due === '2026-12-22' && by('rfq:r1').cadenceKey === 'rfq_received');
  check('followups: quoted RFQ uses the later of stage date and last touch + rfq_quoted', by('rfq:r2').due === '2026-12-17' && by('rfq:r2').cadenceKey === 'rfq_quoted');
  check('followups: a received RFQ with a quote due date uses it as the set date', by('rfq:r5').due === '2026-12-24' && !by('rfq:r5').suggested && by('rfq:r5').name === 'Unmatched Ltd');
  check('followups: open quote suggestion = quote date + 14', by('quote:q1').due === '2026-12-15' && by('quote:q1').name === 'Gamma Axles');
  check('followups: payment item carries the overdue amount and the customer follow-up date', by('pay:c1').overdue === 50000 && by('pay:c1').due === '2026-12-16' && !by('pay:c1').suggested);
  const pay2 = F.buildItems({ customers: [{ id: 'c9', name: 'P', status: 'Active', followUp: '' }], money: { c9: 10 }, moneyAsOf: '2026-12-10', lastContact: { c9: '2026-12-01' } }, T, {}).find(i => i.type === 'Payment');
  check('followups: payment suggestion = later of last contact and aging date + 7', pay2.due === '2026-12-17' && pay2.suggested);
  const grp = F.buildItems({ customers: [{ id: 'g1', name: 'G1', status: 'Active' }, { id: 'g2', name: 'G2', status: 'Active' }, { id: 'g3', name: 'G3', status: 'Active' }],
    money: { g1: 100, g2: 100, g3: 5 }, moneyGroup: { g1: 'Group One', g2: 'Group One' } }, T, {});
  check('followups: a shared aging group amount is counted once in the payments total', F.counts(grp, T, {}).payments === 3 && F.counts(grp, T, {}).paymentsAmount === 105);

  // ---- owners ----
  check('followups: owner is the item owner, else inherited from the customer', F.ownerOf(by('cust:c1'), F.normDoc(doc)) === 'Sanjay' && F.ownerOf(by('rfq:r1'), F.normDoc(doc)) === 'Sanjay' &&
    F.ownerOf(by('pay:c1'), F.normDoc(doc)) === 'Sanjay' && F.ownerOf(by('lead:l1'), F.normDoc(doc)) === 'Yash' && F.ownerOf(by('cust:c2'), F.normDoc(doc)) === '');
  const d2 = F.withOwner(doc, 'rfq:r1', 'Yash');
  check('followups: an item owner overrides the inherited one; clearing removes the key', F.ownerOf(by('rfq:r1'), d2) === 'Yash' && !('rfq:r1' in F.withOwner(d2, 'rfq:r1', '').owners) && d2.owners.c1 === 'Sanjay');

  // ---- due words ----
  const w = (due, sug) => F.dueInfo({ due, suggested: sug }, T);
  check('followups: overdue says "Overdue by N days"', w('2026-12-16', false).text === 'Overdue by 5 days' && w('2026-12-16', false).kind === 'overdue' && w('2026-12-20', false).text === 'Overdue by 1 day');
  check('followups: due today, tomorrow and in N days', w(T, false).text === 'Due today' && w(T, false).kind === 'today' && w('2026-12-22', false).text === 'Tomorrow' && w('2026-12-24', false).text === 'In 3 days' && w('2026-12-24', false).kind === 'week' && w('2027-01-10', false).kind === 'later');
  check('followups: suggested dates say so', w('2026-12-25', true).text === 'Suggested: in 4 days' && w('2026-12-16', true).text === 'Overdue by 5 days (suggested)' && w(T, true).text === 'Due today (suggested)');
  check('followups: no date', F.dueInfo({ due: '' }, T).kind === 'none' && F.dueInfo({ due: '' }, T).text === 'No date');

  // ---- sort, filters, counts ----
  const sorted = F.sortItems(items).map(i => i.key);
  check('followups: sorted overdue first, then by date, no date last', sorted[0] === 'lead:l2' && sorted.indexOf('cust:c3') === sorted.length - 1 &&
    sorted.indexOf('pay:c1') < sorted.indexOf('cust:c1') && sorted.indexOf('cust:c1') < sorted.indexOf('rfq:r2') && sorted.indexOf('lead:l4') < sorted.indexOf('rfq:r1'), sorted.join(','));
  const nd = F.normDoc(doc);
  const fk = f => F.filterItems(items, f, T, nd).map(i => i.key).join(',');
  check('followups: overdue bucket', fk({ bucket: 'overdue' }) === 'lead:l2,quote:q1,pay:c1,cust:c1,rfq:r2', fk({ bucket: 'overdue' }));
  check('followups: today and week buckets', fk({ bucket: 'today' }) === 'lead:l4' && fk({ bucket: 'week' }) === 'rfq:r1,rfq:r5,cust:c2', fk({ bucket: 'week' }));
  check('followups: quotes and payments buckets', fk({ bucket: 'quotes' }) === 'quote:q1' && fk({ bucket: 'payments' }) === 'pay:c1');
  check('followups: owner filter, including Unassigned', fk({ owner: 'Yash' }) === 'lead:l1' && fk({ owner: 'Sanjay' }) === 'pay:c1,cust:c1,rfq:r2,rfq:r1' &&
    fk({ owner: '__none', type: 'Lead' }) === 'lead:l2,lead:l4' && fk({ bucket: 'noowner', type: 'Quote' }) === 'quote:q1', fk({ owner: 'Sanjay' }));
  check('followups: type filter and search', fk({ type: 'RFQ' }) === 'rfq:r2,rfq:r1,rfq:r5' && fk({ q: 'rfq-2' }) === 'rfq:r2' && fk({ q: 'delta yash' }) === 'lead:l1' && fk({ q: 'b. rao' }) === 'cust:c2');
  const c = F.counts(items, T, nd);
  check('followups: counts match the buckets', c.total === 11 && c.overdue === 5 && c.today === 1 && c.week === 3 && c.none === 1 && c.quotes === 1 && c.payments === 1 && c.paymentsAmount === 50000 && c.noowner === 6, JSON.stringify(c));

  // ---- rules form ----
  const cad = Object.fromEntries(F.CADENCE_KEYS.map(k => [k, String(F.CADENCE[k])]));
  const ok = F.validateRules({ cadence: Object.assign({}, cad, { Active: '45' }), people: 'Yash\nSanjay, yash;  Priya ' }, doc);
  check('followups: rules form saves cadence and a clean people list and keeps owners', ok.doc && ok.doc.cadence.Active === 45 && eq(ok.doc.people, ['Yash', 'Sanjay', 'Priya']) && ok.doc.owners.c1 === 'Sanjay');
  check('followups: rules form refuses 0, 366, decimals and blanks',
    F.validateRules({ cadence: Object.assign({}, cad, { lead: '0' }), people: '' }).field === 'lead' && F.validateRules({ cadence: Object.assign({}, cad, { lead: '366' }) }).field === 'lead' &&
    F.validateRules({ cadence: Object.assign({}, cad, { quote_open: '2.5' }) }).field === 'quote_open' && F.validateRules({ cadence: Object.assign({}, cad, { Active: '' }) }).field === 'Active');
  check('followups: rules form refuses a name over 40 characters', F.validateRules({ cadence: cad, people: 'x'.repeat(41) }).field === 'people');

  // ---- phone links ----
  check('followups: tel links only for real phone numbers', F.telHref('+91 98200 00001') === 'tel:+919820000001' && F.telHref('022-4000 0000') === 'tel:02240000000' && F.telHref('call me') === '' && F.telHref('12') === '' && F.telHref('98+20000001') === '');
};

module.exports = run;
if (require.main === module) {
  let pass = 0, fail = 0;
  run({ check: (name, ok, extra = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  ' + extra)); if (ok) pass++; else fail++; } })
    .then(() => { console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0); })
    .catch(e => { console.error(e); process.exit(1); });
}
