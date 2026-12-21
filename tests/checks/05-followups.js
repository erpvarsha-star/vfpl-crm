// Follow-ups tab checks: first tab and default, counters, filters, worklist words and colours, Done / Set date / Owner
// through the owning modules' Store calls, rules panel, refresh, Accounts 360 records section, Dashboard line, 375px.
// Made-up rows only (no real prices, emails or phones).
module.exports = async (t) => {
  const { check, istToday } = t;
  const { page } = await t.fresh();
  const before = t.errors.length;
  await t.open(page);
  const txt = sel => page.locator(sel).innerText();
  const settle = () => page.evaluate(() => App.flush());
  const item = key => page.locator(`#panel-followups .fu-item[data-key="${key}"]`);

  check('Follow-ups: contract exists', await t.has(page, 'window.CrmFollowups && CrmFollowups.items && CrmFollowups.counts && CrmFollowups.open'));
  check('Follow-ups: first tab, labelled Follow-ups, opened on a first visit',
    (await page.locator('nav.tabs [role=tab]').first().innerText()) === 'Follow-ups' && (await page.getAttribute('#tab-followups', 'aria-selected')) === 'true' && await page.locator('#panel-followups').isVisible());
  check('Follow-ups: six counters, each a button', (await page.locator('#fuCounters button.fu-counter').count()) === 6);

  // seed made-up data on real customer ids
  const [A, B, C] = await page.evaluate(() => Store.customers().slice(0, 3).map(c => ({ id: c.id, name: c.name })));
  await page.evaluate(async ([a, b, c, d3, d5, d20, d400]) => {
    await Store.saveCustomer(a, { followUp: d3, contact: 'Test Buyer', phone: '+91 90000 00009' });
    await Store.saveCustomer(b, { followUp: '' });
    await Store.saveCustomer(c, { followUp: '' });
    await Store.addLog(b, { at: d20, type: 'Call', note: 'test call' });
    await Store.col('leads').replaceAll([
      { id: 'tl1', company: 'Test Lead Co', status: 'Open', last_contact: d20, next_follow_up: '', company_key: 'testleadco' },
      { id: 'tl2', company: 'Closed Test Co', status: 'Closed', last_contact: d20, next_follow_up: '', company_key: 'closedtestco' }]);
    await Store.col('rfqs').replaceAll([
      { id: 'tr1', customer_id: a, customer_name: 'x', rfq_no: 'TRFQ-1', part_name: 'Test yoke', stage: 'Received', stage_at: d5, received: d5, next_action: '', quote_due: '', lost: false },
      { id: 'tr2', customer_id: a, customer_name: 'x', rfq_no: 'TRFQ-2', stage: 'PPAP', stage_at: d5, lost: false }]);
    await Store.col('quotes').replaceAll([
      { id: 'tq1', customer_id: c, customer_name: 'x', quote_no: 'TQ-1', quote_date: d20, part_name: 'Test flange', outcome: '' },
      { id: 'tq2', customer_id: c, customer_name: 'x', quote_no: 'TQ-2', quote_date: d400, outcome: '' }]);
    await Store.col('contacts').replaceAll([{ id: 'tk1', customer_id: c, company: 'x', name: 'Test Contact', role: 'Buyer', email: 'buyer@test.example', phone: '+91 90000 00001', source: 'test', last_seen: d20 }]);
    await Store.col('mail').replaceAll([{ id: 'tm1', customer_id: c, company: 'x', date: d20, type: 'Quote', subject: 'Test offer', link: 'https://mail.google.com/mail/u/0/#all/tm1' }]);
    await Store.doc('customer_terms').set({ v: 1, asOf: d5, source: 'test', byId: { [c]: { termsDays: 60, arContact: 'Test Accounts', arEmail: 'ar@test.example', arPhone: '+91 90000 00002', erpGroup: '' } } });
    await Store.doc('followup').set({ v: 1, people: ['Test Owner', 'Second Owner'], owners: { [a]: 'Test Owner' }, cadence: {}, updatedAt: '' });
    App.flush();
  }, [A.id, B.id, C.id, istToday(-3), istToday(-5), istToday(-20), istToday(-400)]);
  await settle();

  // worklist rules
  const keys = await page.locator('#panel-followups .fu-item').evaluateAll(l => l.map(e => e.dataset.key));
  check('Follow-ups: open lead, live RFQ and open quote are listed; closed lead, PPAP RFQ and old quote are not',
    keys.includes('lead:tl1') && keys.includes('rfq:tr1') && keys.includes('quote:tq1') && !keys.includes('lead:tl2') && !keys.includes('rfq:tr2') && !keys.includes('quote:tq2'), keys.slice(0, 12).join(','));
  const ov = await item('cust:' + A.id).locator('.fu-due').innerText();
  check('Follow-ups: a hand-set overdue date is red and says "Overdue by 3 days"', /Overdue by 3 days/.test(ov) && (await item('cust:' + A.id).locator('.fu-due.fu-over').count()) === 1, ov);
  const red = await item('cust:' + A.id).locator('.fu-due').evaluate(e => getComputedStyle(e).color);
  check('Follow-ups: overdue colour is the red token', red === 'rgb(180, 35, 24)', red);
  const sb = await item('cust:' + B.id).locator('.fu-due').innerText();
  check('Follow-ups: a suggested date says so (last call 20 days ago + 30 days = in 10 days)', /Suggested: in 10 days/.test(sb) && (await item('cust:' + B.id).locator('.fu-due.fu-sugg').count()) === 1, sb);
  check('Follow-ups: RFQ received 5 days ago is overdue by 2 days (suggested)', /Overdue by 2 days \(suggested\)/.test(await item('rfq:tr1').locator('.fu-due').innerText()));
  check('Follow-ups: overdue items come first', keys.indexOf('cust:' + A.id) < keys.indexOf('cust:' + B.id) && keys.indexOf('rfq:tr1') < keys.indexOf('cust:' + B.id));
  check('Follow-ups: customer shows its main contact with a tel: link', (await item('cust:' + A.id).locator('a.fu-tel').getAttribute('href')) === 'tel:+919000000009');
  check('Follow-ups: owner is shown and inherited by the RFQ', /Owner: Test Owner/.test(await item('cust:' + A.id).innerText()) && /Owner: Test Owner/.test(await item('rfq:tr1').innerText()));

  // counters filter the list
  const n0 = await page.locator('#fuCounters [data-bucket="overdue"]').getAttribute('data-n');
  await page.click('#fuCounters [data-bucket="overdue"]');
  const shownOverdue = await page.locator('#fuList .fu-item').count();
  check('Follow-ups: the Overdue counter filters the list to exactly that many', String(shownOverdue) === n0 && (await page.getAttribute('#fuCounters [data-bucket="overdue"]', 'aria-pressed')) === 'true', n0 + ' vs ' + shownOverdue);
  await page.click('#fuCounters [data-bucket="quotes"]');
  check('Follow-ups: the Quotes counter shows the open quotes', (await page.locator('#panel-followups .fu-item').evaluateAll(l => l.map(e => e.dataset.type))).every(x => x === 'Quote'));
  await page.click('#fuCounters [data-bucket="quotes"]');

  // filters
  await page.selectOption('#fuType', 'Lead');
  check('Follow-ups: type filter', (await page.locator('#panel-followups .fu-item').evaluateAll(l => l.map(e => e.dataset.key))).join(',') === 'lead:tl1');
  await page.selectOption('#fuType', '');
  await page.selectOption('#fuOwner', 'Test Owner');
  const owned = await page.locator('#panel-followups .fu-item').evaluateAll(l => l.map(e => e.dataset.key));
  check('Follow-ups: owner filter', owned.length === 2 && owned.includes('cust:' + A.id) && owned.includes('rfq:tr1'), owned.join(','));
  await page.selectOption('#fuOwner', '');
  await page.fill('#fuSearch', 'TRFQ-1');
  check('Follow-ups: search', (await page.locator('#panel-followups .fu-item').count()) === 1);
  await page.click('#fuReset');

  // Set date on a lead writes next_follow_up through the Leads collection
  await item('lead:tl1').locator('.fu-setdate').click();
  await item('lead:tl1').locator('input[type=date]').fill(istToday(2));
  await item('lead:tl1').locator('button[type=submit]').click();
  await settle();
  check('Follow-ups: Set date on a lead saves next_follow_up', await page.evaluate(d => Store.col('leads').get('tl1').next_follow_up === d, istToday(2)));
  check('Follow-ups: the lead now shows the set date (not suggested)', /In 2 days/.test(await item('lead:tl1').locator('.fu-due').innerText()) && (await item('lead:tl1').locator('.fu-sugg').count()) === 0);

  // Done on a customer logs a contact and sets the next date (Store.markDone)
  await item('cust:' + A.id).locator('.fu-done').click();
  await item('cust:' + A.id).locator('input[name=note]').fill('Test follow-up call');
  await item('cust:' + A.id).locator('input[name=next]').fill(istToday(7));
  await item('cust:' + A.id).locator('button[type=submit]').click();
  await settle();
  check('Follow-ups: Done logs a call and sets the next follow-up', await page.evaluate(([id, d]) => Store.get(id).followUp === d && Store.listLog(id).some(l => l.note === 'Test follow-up call' && l.at === Store.todayISO()), [A.id, istToday(7)]));
  check('Follow-ups: a date before today is refused', await (async () => {
    await item('cust:' + A.id).locator('.fu-setdate').click();
    await item('cust:' + A.id).locator('input[type=date]').fill(istToday(-1));
    await item('cust:' + A.id).locator('button[type=submit]').click();
    const msg = await item('cust:' + A.id).locator('.fu-err').innerText();
    await item('cust:' + A.id).getByRole('button', { name: 'Cancel' }).click();
    return /today or a later date/.test(msg);
  })());

  // Done on an RFQ updates the RFQ and logs on the customer
  await item('rfq:tr1').locator('.fu-done').click();
  await item('rfq:tr1').locator('input[name=next]').fill(istToday(3));
  await item('rfq:tr1').locator('button[type=submit]').click();
  await settle();
  check('Follow-ups: Done on an RFQ sets next_action and last_touch', await page.evaluate(d => { const r = Store.col('rfqs').get('tr1'); return r.next_action === d && r.last_touch === Store.todayISO(); }, istToday(3)));

  // Owner select writes followup.owners
  await item('quote:tq1').locator('select.fu-owner').selectOption('Second Owner');
  await settle();
  check('Follow-ups: Owner writes followup.owners with the quote key', await page.evaluate(() => Store.doc('followup').get().owners['quote:tq1'] === 'Second Owner'));

  // rules panel
  await page.click('#fuRules summary');
  await page.fill('#fuRules input[data-k="Active"]', '10');
  await page.fill('#fuPeople', 'Test Owner\nSecond Owner\nThird Owner');
  await page.click('#fuRulesSave');
  await settle();
  check('Follow-ups: rules save cadence and people', await page.evaluate(() => { const d = Store.doc('followup').get(); return d.cadence.Active === 10 && d.people.length === 3 && d.owners['quote:tq1'] === 'Second Owner'; }));
  await page.fill('#fuRules input[data-k="lead"]', '0');
  await page.click('#fuRulesSave');
  check('Follow-ups: a cadence of 0 days is refused', /from 1 to 365/.test(await txt('#fuRules .fu-err')));

  // refresh keeps everything
  await t.reload(page);
  check('Follow-ups: the tab is still open after a refresh', (await page.getAttribute('#tab-followups', 'aria-selected')) === 'true');
  const kept = await page.evaluate(([a, d7]) => Store.get(a).followUp === d7 && Store.doc('followup').get().cadence.Active === 10 && Store.col('leads').get('tl1').next_follow_up !== '', [A.id, istToday(7)]);
  check('Follow-ups: owner, dates and rules survive a refresh', kept && /Owner: Second Owner/.test(await item('quote:tq1').innerText()));

  // the name opens Accounts 360, which shows records, terms and owner
  await item('quote:tq1').locator('.fu-name').click();
  await page.waitForSelector('#panel-c360:not([hidden]) #c3Records');
  const rec = await txt('#c3Records');
  check('Accounts 360: shows payment terms and the accounts contact', /Payment terms: 60 days/.test(rec) && /Test Accounts/.test(rec) && (await page.locator('#c3Terms a[href="mailto:ar@test.example"]').count()) === 1);
  check('Accounts 360: shows counts and the latest quotes, contacts and mail', (await page.getAttribute('#c3RecCounts [data-sub="quotes"]', 'data-n')) === '2' &&
    /TQ-1/.test(rec) && /Test Contact/.test(rec) && (await page.locator('#c3Records a[href="tel:+919000000001"]').count()) === 1 &&
    (await page.locator('#c3Records a[href^="https://mail.google.com/"]').count()) === 1);
  await page.click('#c3RecCounts [data-sub="quotes"]');
  check('Accounts 360: a count opens Records', (await page.getAttribute('#tab-records', 'aria-selected')) === 'true');

  // Dashboard line
  await t.tab(page, 'dash');
  check('Dashboard: a Follow-ups today line sits above the cards', await page.locator('#dashFollowups').count() === 1 && /Follow-ups today/.test(await txt('#dashFollowups')));
  await page.click('#dashFollowups [data-fu="overdue"]');
  check('Dashboard: its overdue button opens Follow-ups filtered to overdue', (await page.getAttribute('#tab-followups', 'aria-selected')) === 'true' && (await page.getAttribute('#fuCounters [data-bucket="overdue"]', 'aria-pressed')) === 'true');

  check('Follow-ups: no console errors', t.errors.length === before, JSON.stringify(t.errors.slice(before)));

  // a browser left on the Dashboard moves to Follow-ups once, then keeps the user's choice
  const old = await t.fresh({ init: () => { if (!localStorage.getItem('varsha-crm-view-v1')) localStorage.setItem('varsha-crm-view-v1', JSON.stringify({ tab: 'dash', hide: false, panels: {} })); } });
  await t.open(old.page);
  const first = await old.page.getAttribute('#tab-followups', 'aria-selected');
  await t.tab(old.page, 'dash');
  await t.reload(old.page);
  check('Follow-ups: an existing browser opens Follow-ups once, then keeps the Dashboard if chosen', first === 'true' && (await old.page.getAttribute('#tab-dash', 'aria-selected')) === 'true');

  // 375px
  const ph = await t.fresh({ viewport: { width: 375, height: 760 } });
  await t.open(ph.page);
  await ph.page.evaluate(async (a) => { await Store.saveCustomer(a, { followUp: Store.addDays(Store.todayISO(), -2), contact: 'A very long contact person name for wrapping', phone: '+91 90000 00003' }); App.flush(); }, A.id);
  await ph.page.click(`#panel-followups .fu-item[data-key="cust:${A.id}"] .fu-done`);
  await ph.page.click('#fuRules summary');
  check('Follow-ups: no sideways scroll at 375px', await ph.page.evaluate(() => document.documentElement.scrollWidth <= 375));
};
