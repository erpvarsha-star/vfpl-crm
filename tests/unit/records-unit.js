// Records unit checks: filters, search, sort, year buckets, links, prices, stats, forCustomer and form validation. Made-up data only.
// Runs inside tests/smoke.js, or on its own: node tests/unit/records-unit.js
const R = require('../../js/records.js');

const run = async (t) => {
  const { check } = t;
  const TODAY = '2026-10-19';
  const customers = [{ id: 'c1', name: 'Alpha Forge' }, { id: 'c2', name: 'Beta Works' }];
  const byId = { c1: customers[0], c2: customers[1] };

  // ---- quotes ----
  const quotes = [
    { id: 'q1', customer_id: 'c1', customer_name: 'ALPHA FORGE LTD', quote_no: 'VF/Q/101', quote_date: '2025-04-02', part_no: 'P-100', part_name: 'Yoke', price: 450.5, currency: 'INR', outcome: '' },
    { id: 'q2', customer_id: 'c1', customer_name: 'Alpha Forge', quote_no: 'VF/Q/150', quote_date: '2026-02-10', part_no: 'P-200', part_name: 'Flange', price: 12.25, currency: 'USD', outcome: 'won' },
    { id: 'q3', customer_id: null, customer_name: 'Gamma Axles', quote_no: 'VF/Q/151', quote_date: '2026-02-10', part_no: 'G-1', part_name: 'Hub', price: '1,25,000', currency: 'Rs.', outcome: 'lost' },
    { id: 'q4', customer_id: 'c2', customer_name: 'Beta Works', quote_no: '', quote_date: '', part_no: 'B-9', part_name: 'Shaft', price: null, currency: '', outcome: 'WON' },
    { id: 'q5', customer_id: 'gone', customer_name: 'Delta Old', quote_no: 'VF/Q/090', quote_date: '2024-12-31T10:00:00Z', part_no: 'D-1', part_name: 'Pin', price: 10, currency: 'EUR', outcome: '' }
  ];
  const ids = l => l.map(r => r.id).join(',');

  check('records: quotes sort by date, newest first, undated last', ids(R.filterRows('quotes', quotes, {}, byId)) === 'q3,q2,q1,q5,q4', ids(R.filterRows('quotes', quotes, {}, byId)));
  check('records: search matches customer, part no, part name and quote no (all words)',
    ids(R.filterRows('quotes', quotes, { q: 'alpha' }, byId)) === 'q2,q1' &&
    ids(R.filterRows('quotes', quotes, { q: 'p-200' }, byId)) === 'q2' &&
    ids(R.filterRows('quotes', quotes, { q: 'hub' }, byId)) === 'q3' &&
    ids(R.filterRows('quotes', quotes, { q: 'vf/q/15 gamma' }, byId)) === 'q3' &&
    ids(R.filterRows('quotes', quotes, { q: 'nothing-like-this' }, byId)) === '');
  check('records: year filter, including rows with no date',
    ids(R.filterRows('quotes', quotes, { year: '2026' }, byId)) === 'q3,q2' && ids(R.filterRows('quotes', quotes, { year: '2024' }, byId)) === 'q5' &&
    ids(R.filterRows('quotes', quotes, { year: 'none' }, byId)) === 'q4');
  check('records: customer filter by matched id or by name',
    ids(R.filterRows('quotes', quotes, { customer: 'id:c1' }, byId)) === 'q2,q1' && ids(R.filterRows('quotes', quotes, { customer: 'name:gamma axles' }, byId)) === 'q3' &&
    ids(R.filterRows('quotes', quotes, { customer: 'name:delta old' }, byId)) === 'q5');
  check('records: currency filter normalises Rs. to INR', ids(R.filterRows('quotes', quotes, { currency: 'INR' }, byId)) === 'q3,q1' &&
    ids(R.filterRows('quotes', quotes, { currency: 'none' }, byId)) === 'q4');
  check('records: outcome filter (open, won, lost; case-insensitive)',
    ids(R.filterRows('quotes', quotes, { outcome: 'open' }, byId)) === 'q1,q5' && ids(R.filterRows('quotes', quotes, { outcome: 'won' }, byId)) === 'q2,q4' &&
    ids(R.filterRows('quotes', quotes, { outcome: 'lost' }, byId)) === 'q3');
  check('records: filters combine', ids(R.filterRows('quotes', quotes, { year: '2026', currency: 'USD', q: 'flange' }, byId)) === 'q2');
  const yo = R.optionsFor('quotes', 'year', quotes, byId).map(o => o.value + ':' + o.n).join(',');
  check('records: year options newest first with counts, no date last', yo === '2026:2,2025:1,2024:1,none:1', yo);
  const co = R.optionsFor('quotes', 'customer', quotes, byId).map(o => o.label + '=' + o.value).join('|');
  check('records: customer options use the CRM name when matched', co === 'Alpha Forge=id:c1|Beta Works=id:c2|Delta Old=name:delta old|Gamma Axles=name:gamma axles', co);
  check('records: label falls back to the sheet name', R.labelOf(quotes[2], byId) === 'Gamma Axles' && R.labelOf(quotes[0], byId) === 'Alpha Forge');

  // ---- prices ----
  check('records: INR price with ₹ and Indian grouping', R.fmtPrice(125000, 'INR', false) === '₹1,25,000' && R.fmtPrice('1,25,000.5', 'Rs.', false) === '₹1,25,000.5');
  check('records: other currencies keep their sign', R.fmtPrice(12.25, 'USD', false) === '$12.25' && R.fmtPrice(10, 'EUR', false) === '€10' && R.fmtPrice(5, 'CHF', false) === 'CHF 5');
  check('records: hidden amounts never show digits', R.fmtPrice(450.5, 'INR', true) === '₹ •••' && !/\d/.test(R.fmtPrice(12, 'USD', true)) && R.fmtPrice(null, 'INR', true) === '—');
  check('records: num reads sheet numbers', R.num('1,25,000') === 125000 && R.num('₹ 450') === 450 && R.num('abc') === null && R.num('') === null && R.num(0) === 0);

  // ---- links ----
  check('records: only https file links pass', R.safeHttps('https://docs.google.com/spreadsheets/d/abc/edit') !== '' &&
    R.safeHttps('http://example.com/x') === '' && R.safeHttps('javascript:alert(1)') === '' && R.safeHttps('data:text/html,hi') === '' &&
    R.safeHttps('//evil.example/x') === '' && R.safeHttps('https://user:pw@evil.example/') === '' && R.safeHttps('https://a b.com') === '');
  check('records: Gmail links only on mail.google.com', R.gmailLink('https://mail.google.com/mail/u/0/#all/18c2f') !== '' &&
    R.gmailLink('https://mail.google.com.evil.example/x') === '' && R.gmailLink('https://evil.example/mail.google.com') === '' && R.gmailLink('http://mail.google.com/') === '');
  check('records: tel links only for real phone numbers', R.telHref('+91 98220 12345') === 'tel:+919822012345' && R.telHref('020-2712 3456') === 'tel:02027123456' &&
    R.telHref('call me') === '' && R.telHref('12') === '' && R.telHref('98+12345678') === '');
  check('records: email check', R.emailOk('buyer@alpha.example') && !R.emailOk('not an email') && !R.emailOk('a@b') && !R.emailOk('x@y.com<script>'));

  // ---- enquiry history ----
  const enq = [
    { id: 'e1', customer_id: 'c1', customer_name: 'Alpha Forge', rfq_no: 'R-1', received: '2025-05-01', part_name: 'Yoke', outcome: 'won' },
    { id: 'e2', customer_id: 'c2', customer_name: 'Beta Works', rfq_no: 'R-2', received: '2025-06-01', part_name: 'Shaft', outcome: 'quoted' },
    { id: 'e3', customer_id: null, customer_name: 'Gamma Axles', rfq_no: 'R-3', received: '2026-01-15', part_name: 'Hub', outcome: 'lost' },
    { id: 'e4', customer_id: null, customer_name: 'Gamma Axles', rfq_no: 'R-4', received: '', part_name: 'Hub 2', outcome: 'maybe' }
  ];
  const ys = R.yearSummary(enq, 'received');
  check('records: enquiry counts by year, newest first, odd outcomes count as unknown',
    ys.length === 3 && ys[0].year === '2026' && ys[0].lost === 1 && ys[1].year === '2025' && ys[1].n === 2 && ys[1].won === 1 && ys[1].quoted === 1 && ys[2].year === '' && ys[2].unknown === 1, JSON.stringify(ys));
  check('records: enquiry outcome filter', ids(R.filterRows('enquiries', enq, { outcome: 'unknown' }, byId)) === 'e4' && ids(R.filterRows('enquiries', enq, { outcome: 'won', year: '2025' }, byId)) === 'e1');

  // ---- contacts, mail, parts ----
  const contacts = [
    { id: 'k1', customer_id: 'c2', company: 'Beta Works', name: 'Zed Buyer', role: 'Purchase', email: 'zed@beta.example', phone: '' },
    { id: 'k2', customer_id: 'c1', company: 'Alpha Forge', name: 'Amy Quality', role: 'QA', email: '', phone: '+91 90000 00000' },
    { id: 'k3', customer_id: 'c1', company: 'Alpha Forge', name: 'Al Head', role: 'Head', email: 'al@alpha.example', phone: '' }
  ];
  check('records: contacts sort by company then name', ids(R.filterRows('contacts', contacts, {}, byId)) === 'k3,k2,k1');
  check('records: contacts search role and email', ids(R.filterRows('contacts', contacts, { q: 'purchase' }, byId)) === 'k1' && ids(R.filterRows('contacts', contacts, { q: 'alpha.example' }, byId)) === 'k3');
  const mail = [
    { id: 't1', customer_id: 'c1', company: 'Alpha Forge', date: '2026-03-01', type: 'RFQ', direction: 'in', subject: 'Enquiry for yoke', part: 'P-100' },
    { id: 't2', customer_id: null, company: 'Gamma Axles', date: '2026-04-01', type: 'Quote', direction: 'out', subject: 'Our offer', part: 'G-1' }
  ];
  check('records: mail filter by type and year', ids(R.filterRows('mail', mail, { type: 'rfq' }, byId)) === 't1' && ids(R.filterRows('mail', mail, { year: '2026' }, byId)) === 't2,t1');
  const parts = [
    { id: 'p1', customer_id: 'c2', part_no: 'B-9', part_name: 'Shaft', approved_price: 300, currency: 'INR', status: 'Active' },
    { id: 'p2', customer_id: 'c1', part_no: 'P-200', part_name: 'Flange', approved_price: 100, currency: 'INR', status: 'Obsolete' },
    { id: 'p3', customer_id: 'c1', part_no: 'P-100', part_name: 'Yoke', approved_price: 90, currency: 'INR', status: 'Active' }
  ];
  check('records: parts sort by customer then part no; status filter', ids(R.filterRows('parts', parts, {}, byId)) === 'p3,p2,p1' && ids(R.filterRows('parts', parts, { status: 'active' }, byId)) === 'p3,p1');

  // ---- 2,000 rows stay quick ----
  const big = [];
  for (let i = 0; i < 2500; i++) big.push({ id: 'b' + i, customer_id: i % 2 ? 'c1' : null, customer_name: 'Cust ' + (i % 40), quote_no: 'Q' + i, quote_date: '2026-0' + (1 + i % 9) + '-1' + (i % 9), part_no: 'PN' + i, price: i });
  const t0 = Date.now();
  const bl = R.filterRows('quotes', big, { q: 'pn1' }, byId);
  check('records: 2,500 rows filter and sort in under half a second', Date.now() - t0 < 500 && bl.length > 100, String(Date.now() - t0) + 'ms');

  // ---- contract ----
  const st = R.statsFrom({ quotes, rfq_archive: enq, contacts, mail, parts });
  check('records: stats counts (win % is 0-100)', st.quotes === 5 && st.quotesOpen === 2 && st.quotesWon === 2 && st.quotesLost === 1 && st.quoteWinPct === 67 &&
    st.enquiries === 4 && st.enquiriesWon === 1 && st.contacts === 3 && st.mail === 2 && st.parts === 3, JSON.stringify(st));
  check('records: stats with nothing loaded', R.statsFrom({}).quotes === 0 && R.statsFrom({}).quoteWinPct === null);
  const fc = R.forCustomerFrom({ quotes, rfq_archive: enq, contacts, mail, parts }, 'c1');
  check('records: forCustomer returns every list for that customer only', ids(fc.quotes) === 'q2,q1' && ids(fc.enquiries) === 'e1' && ids(fc.contacts) === 'k3,k2' &&
    ids(fc.mail) === 't1' && ids(fc.parts) === 'p3,p2', JSON.stringify(Object.keys(fc)));
  check('records: forCustomer of an empty id is empty', R.forCustomerFrom({ quotes }, '').quotes.length === 0);

  // ---- form validation ----
  const match = n => (n === 'Alpha Forge' ? 'c1' : null);
  const base = { customer: 'Alpha Forge', quote_no: 'VF/Q/200', quote_date: TODAY, part_no: 'P-1', part_name: 'Yoke', material: 'EN8', weight_kg: '2.5', price: '1,250.50', currency: 'INR', annual_qty: '12000', validity: '30 days', confidence: 'High', file_title: 'Quote 200', file_link: 'https://docs.google.com/spreadsheets/d/x/edit', outcome: '' };
  const ok = R.validateQuote(base, { today: TODAY, match });
  check('records: a good quote passes and is matched to the customer', ok.fields && ok.fields.customer_id === 'c1' && ok.fields.price === 1250.5 && ok.fields.annual_qty === 12000 && ok.fields.weight_kg === 2.5 && ok.fields.currency === 'INR', JSON.stringify(ok));
  const unm = R.validateQuote(Object.assign({}, base, { customer: 'New Prospect' }), { today: TODAY, match });
  check('records: a quote for a name not in the CRM is kept with no customer id', unm.fields && unm.fields.customer_id === null && unm.fields.customer_name === 'New Prospect');
  const bad = (o, fieldName) => { const r = R.validateQuote(Object.assign({}, base, o), { today: TODAY, match }); return r.error && r.field === fieldName; };
  check('records: quote validation errors name the field',
    bad({ customer: '' }, 'customer') && bad({ quote_no: '', part_no: '', part_name: '' }, 'quote_no') && bad({ quote_date: '2026-02-30' }, 'quote_date') &&
    bad({ quote_date: '2099-01-01' }, 'quote_date') && bad({ price: 'abc' }, 'price') && bad({ price: '-5' }, 'price') && bad({ annual_qty: '1.5' }, 'annual_qty') &&
    bad({ file_link: 'javascript:alert(1)' }, 'file_link') && bad({ file_link: 'http://x.example' }, 'file_link') && bad({ outcome: 'maybe' }, 'outcome'));
  const ed = R.validateQuote(Object.assign({}, base, { customer: 'Some Lead Co' }), { today: TODAY, match, editing: { lead_id: 'L1' } });
  check('records: editing keeps the lead link when the name is not a customer', ed.fields && ed.fields.lead_id === 'L1');

  const cOk = R.validateContact({ company: 'Alpha Forge', name: 'Ann', role: 'Buyer', email: 'ann@alpha.example', phone: '+91 98220 12345', last_seen: TODAY, source: '' }, { today: TODAY, match });
  check('records: a good contact passes with source manual', cOk.fields && cOk.fields.customer_id === 'c1' && cOk.fields.source === 'manual');
  const cBad = (o, fieldName) => { const r = R.validateContact(Object.assign({ company: 'X', name: 'Ann', email: '', phone: '', last_seen: '', source: '' }, o), { today: TODAY, match }); return r.error && r.field === fieldName; };
  check('records: contact validation errors', cBad({ name: '', email: '' }, 'name') && cBad({ email: 'nope' }, 'email') && cBad({ phone: 'call me' }, 'phone') && cBad({ last_seen: '2099-01-01' }, 'last_seen'));
};

module.exports = run;
if (require.main === module) {
  let pass = 0, fail = 0;
  run({ check: (name, ok, extra = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : '  ' + extra)); if (ok) pass++; else fail++; } })
    .then(() => { console.log('\n' + pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0); })
    .catch(e => { console.error(e); process.exit(1); });
}
