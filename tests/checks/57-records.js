// Records tab checks: quotes, enquiry history, contacts, mail, parts. Made-up rows only (no real prices, emails or phones).
module.exports = async (t) => {
  const { check, istToday } = t;
  const { page } = await t.fresh();
  const before = t.errors.length;
  await t.open(page);
  // two real customers from the seed (ids are made by the store), so the customer links resolve
  const [C1, C2] = await page.evaluate(() => Store.customers().slice(1, 3).map(c => ({ id: c.id, name: c.name })));
  const txt = sel => page.locator(sel).innerText();
  const rowCount = () => page.locator('#recRows tr').count();

  check('Records: contract exists', await t.has(page, 'window.CrmRecords && CrmRecords.stats && CrmRecords.forCustomer && CrmRecords.open && CrmRecords.visible && CrmRecords.summary'));
  check('Records: tab is labelled Records', (await page.locator('#tab-records').innerText()) === 'Records');
  await t.tab(page, 'records');
  check('Records: five sub-views, Quotes first', (await page.locator('#panel-records .rec-seg .chip').count()) === 5 && (await page.getAttribute('#recSub-quotes', 'aria-pressed')) === 'true');
  check('Records: empty quotes state', /No quotes yet/.test(await txt('#recEmptyText')));

  // seed made-up data (customer ids come from customers.json so the links resolve)
  await page.evaluate(([a, b]) => {
    const q = [];
    for (let i = 0; i < 450; i++) q.push({ id: 'tq' + i, customer_id: i % 3 ? a : null, lead_id: null, customer_name: i % 3 ? 'x' : 'Test Prospect Co', quote_no: 'TQ-' + i, quote_date: '2026-0' + (1 + i % 9) + '-0' + (1 + i % 9),
      part_no: 'TP-' + i, part_name: 'Test part ' + i, material: 'EN8', weight_kg: 1.5, price: 100 + i, currency: i % 5 ? 'INR' : 'USD', annual_qty: 1000, validity: '30 days', confidence: '',
      file_title: 'Test file ' + i, file_link: i === 1 ? 'javascript:alert(1)' : 'https://docs.google.com/spreadsheets/d/test' + i + '/edit', outcome: '' });
    Store.col('quotes').replaceAll(q);
    Store.col('rfq_archive').replaceAll([
      { id: 'te1', customer_id: b, lead_id: null, customer_name: 'x', rfq_no: 'TR-1', received: '2025-03-01', part_no: 'TP-1', part_name: 'Test', qty: 100, status_raw: 'PO', outcome: 'won', source: 'test', ref: '', notes: '' },
      { id: 'te2', customer_id: null, lead_id: null, customer_name: 'Test Prospect Co', rfq_no: 'TR-2', received: '2026-03-01', part_no: '', part_name: 'Test 2', qty: '', status_raw: 'regret', outcome: 'lost', source: 'test', ref: '', notes: '' },
      { id: 'te3', customer_id: null, lead_id: null, customer_name: 'Test Prospect Co', rfq_no: 'TR-3', received: '2026-04-01', part_no: '', part_name: 'Test 3', qty: '', status_raw: '', outcome: 'quoted', source: 'test', ref: '', notes: '' }]);
    Store.col('contacts').replaceAll([
      { id: 'tk1', customer_id: a, lead_id: null, company: 'x', name: 'Test Buyer', role: 'Purchase', email: 'buyer@test.example', phone: '+91 90000 00001', source: 'test', last_seen: '2026-05-01' },
      { id: 'tk2', customer_id: null, lead_id: null, company: 'Test Prospect Co', name: 'Test Two', role: '', email: 'not-an-email', phone: 'ask reception', source: 'test', last_seen: '' }]);
    Store.col('mail').replaceAll([
      { id: 'tth1', customer_id: a, lead_id: null, company: 'x', date: '2026-05-01', type: 'RFQ', direction: 'in', subject: 'Test enquiry', part: 'TP-1', link: 'https://mail.google.com/mail/u/0/#all/tth1' },
      { id: 'tth2', customer_id: null, lead_id: null, company: 'Test Prospect Co', date: '2026-05-02', type: 'Quote', direction: 'out', subject: 'Test offer', part: '', link: 'https://evil.example/mail.google.com' }]);
    Store.col('parts').replaceAll([{ id: 'tpp1', customer_id: a, part_no: 'TP-1', part_name: 'Test part', material: 'EN8', weight_kg: 2, approved_price: 99.5, currency: 'INR', uom: 'pc', status: 'Active', source: 'test' }]);
    App.flush();
  }, [C1.id, C2.id]);

  // quotes: first 200, show more
  check('Records: a long list shows the first 200 rows', await rowCount() === 200, String(await rowCount()));
  check('Records: Show more says how many are left', await page.locator('#recMore').isVisible() && /250 left/.test(await txt('#recMore')), await txt('#recMore'));
  await page.click('#recMore');
  check('Records: Show more adds 200 rows', await rowCount() === 400);
  check('Records: newest quote first', (await page.locator('#recRows tr').first().innerText()).includes('9 Sep 2026'), await page.locator('#recRows tr').first().innerText());
  check('Records: INR price shows ₹', /₹1/.test(await txt('#recRows')));

  // links: https only, new tab, noopener
  const links = await page.evaluate(() => Array.from(document.querySelectorAll('#panel-records a')).map(a => ({ href: a.getAttribute('href'), rel: a.rel, target: a.target, cls: a.className })));
  check('Records: a javascript: file link is never a link', !links.some(l => /^javascript/i.test(l.href)));
  check('Records: file links are https, open in a new tab with noopener', links.filter(l => /rec-open/.test(l.cls)).every(l => l.href.startsWith('https://') && /noopener/.test(l.rel) && l.target === '_blank'));

  // search + filters
  await page.fill('#recQ', 'TP-15 ');
  check('Records: search by part no', (await rowCount()) >= 1 && /Search/.test(await txt('#recFilterText')) && (await page.evaluate(() => CrmRecords.visible().every(r => /TP-15/.test(r.part_no)))));
  await page.click('#recClear');
  check('Records: Clear filters empties the search', (await page.inputValue('#recQ')) === '' && await page.locator('#recFilterBar').isHidden());
  await page.selectOption('#recF-currency', 'USD');
  check('Records: currency filter', await rowCount() === 90 && /Currency: USD/.test(await txt('#recFilterText')), String(await rowCount()));
  await page.selectOption('#recF-currency', '');
  await page.selectOption('#recF-customer', 'id:' + C1.id);
  check('Records: customer filter', await page.evaluate(id => CrmRecords.visible().every(r => r.customer_id === id) && CrmRecords.visible().length === 300, C1.id));
  await page.selectOption('#recF-customer', '');

  // add a quote through the dialog
  await page.click('#recAdd');
  check('Records: Add quote opens the dialog with the customer field focused', await page.locator('#recQuoteDlg').isVisible() && await page.evaluate(() => document.activeElement.id === 'recQ-customer'));
  await page.fill('#recQ-customer', C2.name);
  await page.fill('#recQ-quote_no', 'TQ-NEW');
  await page.fill('#recQ-part_no', 'TP-NEW');
  await page.fill('#recQ-price', '1,250.50');
  await page.fill('#recQ-file_link', 'javascript:alert(1)');
  await page.click('#recQSave');
  check('Records: a non-https file link is refused', await page.locator('#recQuoteDlg').isVisible() && /https/.test(await txt('#recQErr')));
  await page.fill('#recQ-file_link', 'https://docs.google.com/spreadsheets/d/testnew/edit');
  await page.click('#recQSave');
  await page.waitForSelector('#recQuoteDlg', { state: 'hidden' });
  const nq = await page.evaluate(() => Store.col('quotes').all().find(r => r.quote_no === 'TQ-NEW'));
  check('Records: the new quote is saved and matched to the customer', nq && nq.customer_id === C2.id && nq.price === 1250.5 && nq.currency === 'INR' && nq.quote_date === istToday(), JSON.stringify(nq));

  // outcome
  const oid = 'tq3';
  await page.fill('#recQ', 'TQ-3 ');
  await page.selectOption('#recRows tr[data-id="' + oid + '"] select.rec-out-sel', 'won');
  await page.waitForFunction(id => Store.col('quotes').get(id).outcome === 'won', oid);
  check('Records: outcome can be set from the row', await page.locator('#recRows tr[data-id="' + oid + '"] .rec-out.ok').count() === 1 && /Won/.test(await txt('#recRows tr[data-id="' + oid + '"]')));

  // refresh keeps sub-view, search, the new quote and the outcome
  await t.reload(page);
  await t.tab(page, 'records');
  check('Records: refresh keeps the sub-view and the search', (await page.getAttribute('#recSub-quotes', 'aria-pressed')) === 'true' && (await page.inputValue('#recQ')) === 'TQ-3 ');
  check('Records: refresh keeps the new quote and the outcome', await page.evaluate(() => !!Store.col('quotes').all().find(r => r.quote_no === 'TQ-NEW') && Store.col('quotes').get('tq3').outcome === 'won'));

  // edit
  await page.click('#recRows tr[data-id="tq3"] .rec-edit');
  check('Records: Edit opens the quote', await page.locator('#recQuoteDlg').isVisible() && (await page.inputValue('#recQ-quote_no')) === 'TQ-3' && (await page.inputValue('#recQ-outcome')) === 'won');
  await page.fill('#recQ-validity', '45 days');
  await page.click('#recQSave');
  await page.waitForSelector('#recQuoteDlg', { state: 'hidden' });
  check('Records: Edit saves', await page.evaluate(() => Store.col('quotes').get('tq3').validity === '45 days'));

  // hide amounts
  await page.evaluate(() => { App.setHideAmounts(true); App.flush(); });
  check('Records: Hide amounts masks every price', await page.evaluate(() => Array.from(document.querySelectorAll('#recRows .rec-amt')).every(s => !/\d/.test(s.textContent) && s.getAttribute('aria-label') === 'amount hidden')));
  await page.evaluate(() => { App.setHideAmounts(false); App.flush(); });

  // customer link opens the account (tq4 belongs to C1; tq3 has no customer and shows "not in CRM")
  check('Records: a name not in the CRM is plain text, not a link', await page.locator('#recRows tr[data-id="tq3"] .rec-cust').count() === 0 && /not in CRM/.test(await txt('#recRows tr[data-id="tq3"]')));
  await page.fill('#recQ', 'TQ-4 ');
  await page.click('#recRows tr[data-id="tq4"] .rec-cust');
  await page.waitForSelector('#panel-c360:not([hidden])');
  check('Records: a customer name opens that account', (await page.locator('#panel-c360 .c3-head h2').innerText()).includes(C1.name));
  await t.tab(page, 'records');

  // enquiry history
  await page.click('#recSub-enquiries');
  check('Records: enquiry history lists rows, newest first', await rowCount() === 3 && /TR-3/.test(await page.locator('#recRows tr').first().innerText()));
  check('Records: enquiry counts by year', (await page.locator('#recYears .rec-year').count()) === 2 && /2026 2/.test(await page.locator('#recYears .rec-year').first().innerText()));
  check('Records: lost is red and says Lost, won is green and says Won', (await page.locator('#recRows .rec-out.risk').innerText()) === 'Lost' && (await page.locator('#recRows .rec-out.ok').innerText()) === 'Won');
  await page.click('#recYears .rec-year[data-year="2025"]');
  check('Records: a year chip filters', await rowCount() === 1 && (await page.getAttribute('#recYears .rec-year[data-year="2025"]', 'aria-pressed')) === 'true');
  check('Records: enquiry history is read-only', await page.locator('#recAdd').isHidden() && await page.locator('#recRows .rec-edit').count() === 0);

  // contacts
  await page.click('#recSub-contacts');
  const cl = await page.evaluate(() => Array.from(document.querySelectorAll('#recRows a')).map(a => a.getAttribute('href')));
  check('Records: contacts have mailto and tel links only for valid values', cl.includes('mailto:buyer@test.example') && cl.includes('tel:+919000000001') && cl.length === 2, JSON.stringify(cl));
  check('Records: contacts say they stay in this browser', await page.locator('#recPriv').isVisible());
  await page.click('#recAdd');
  await page.fill('#recC-company', C1.name);
  await page.fill('#recC-name', 'Test Three');
  await page.fill('#recC-email', 'bad address');
  await page.click('#recCSave');
  check('Records: a bad contact email is refused', /not a valid/.test(await txt('#recCErr')));
  await page.fill('#recC-email', 'three@test.example');
  await page.click('#recCSave');
  await page.waitForSelector('#recContactDlg', { state: 'hidden' });
  await t.reload(page);
  await t.tab(page, 'records');
  check('Records: a new contact survives a refresh', (await page.getAttribute('#recSub-contacts', 'aria-pressed')) === 'true' &&
    await page.evaluate(id => Store.col('contacts').all().some(c => c.name === 'Test Three' && c.customer_id === id && c.source === 'manual'), C1.id));

  // mail
  await page.click('#recSub-mail');
  const ml = await page.evaluate(() => Array.from(document.querySelectorAll('#recRows a')).map(a => a.getAttribute('href')));
  check('Records: mail opens only Gmail links', ml.length === 1 && ml[0].startsWith('https://mail.google.com/'), JSON.stringify(ml));

  // parts
  await page.click('#recSub-parts');
  check('Records: parts show the approved price per unit', /₹99\.5/.test(await txt('#recRows')) && /per pc/.test(await txt('#recRows')));

  // contract and backup
  const st = await page.evaluate(() => CrmRecords.stats());
  check('Records: stats() counts', st.quotes === 451 && st.quotesWon === 1 && st.quoteWinPct === 100 && st.enquiries === 3 && st.contacts === 3 && st.mail === 2 && st.parts === 1, JSON.stringify(st).slice(0, 200));
  const fc = await page.evaluate(id => { const f = CrmRecords.forCustomer(id); return Object.keys(f).map(k => k + ':' + f[k].length).join(','); }, C1.id);
  check('Records: forCustomer() returns all five lists', fc === 'quotes:300,enquiries:0,contacts:2,mail:1,parts:1', fc);
  const bk = await page.evaluate(() => { const e = Store.exportBackup().extra; return { q: Array.isArray(e.quotes), p: Array.isArray(e.parts), c: 'contacts' in e, m: 'mail' in e, a: 'rfq_archive' in e }; });
  check('Records: quotes and parts are in the backup; contacts, mail and enquiry history are not', bk.q && bk.p && !bk.c && !bk.m && !bk.a, JSON.stringify(bk));
  await page.evaluate(id => CrmRecords.open('quotes', { customerId: id }), C2.id);
  check('Records: open(sub, {customerId}) filters to that customer', await rowCount() === 1 && (await txt('#recFilterText')).includes(C2.name));

  check('Records: no console errors', t.errors.length === before, JSON.stringify(t.errors.slice(before)));

  // 375px: cards, no sideways scroll on any sub-view or with a dialog open
  const phone = await t.fresh({ viewport: { width: 375, height: 760 } });
  const pp = phone.page;
  await t.open(pp);
  await pp.evaluate(() => {
    Store.col('quotes').replaceAll([{ id: 'm1', customer_id: null, customer_name: 'A very long test customer name that goes on and on Pvt Ltd', quote_no: 'TQ/2026/LONG-NUMBER-0001', quote_date: '2026-05-01', part_no: 'TP-LONG-PART-NUMBER-0001', part_name: 'A long test part name for wrapping', price: 123456.78, currency: 'INR', file_link: 'https://docs.google.com/spreadsheets/d/x/edit', file_title: 'f', outcome: '' }]);
    Store.col('contacts').replaceAll([{ id: 'm2', company: 'Test', name: 'Test', email: 'a.very.long.test.address@an-example-domain.example', phone: '+91 90000 00009' }]);
    Store.col('mail').replaceAll([{ id: 'm3', company: 'Test', date: '2026-05-01', type: 'RFQ', subject: 'A very long subject line that keeps going for a while to test wrapping', link: 'https://mail.google.com/mail/u/0/#all/m3' }]);
  });
  await t.tab(pp, 'records');
  let fits = true;
  for (const s of ['quotes', 'enquiries', 'contacts', 'mail', 'parts']) {
    await pp.click('#recSub-' + s);
    if (await pp.evaluate(() => document.documentElement.scrollWidth) > 375) fits = false;
  }
  check('Records: no sideways scroll at 375px on any sub-view', fits);
  await pp.click('#recSub-quotes');
  check('Records: rows are cards at 375px (no table header)', await pp.locator('#recHead').isHidden() || (await pp.evaluate(() => getComputedStyle(document.querySelector('#recTable thead')).display)) === 'none');
  await pp.click('#recAdd');
  check('Records: the quote dialog fits at 375px', await pp.evaluate(() => document.documentElement.scrollWidth <= 375 && document.getElementById('recQuoteDlg').getBoundingClientRect().right <= 375));
};
