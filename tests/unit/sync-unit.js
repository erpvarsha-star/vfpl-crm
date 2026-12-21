// Unit checks for js/sync.js row mapping (runs in Node: node tests/unit/sync-unit.js, or via smoke.js in the page).
const isNode = typeof window === 'undefined';
function load() {
  if (!isNode) return window.CrmSync;
  global.window = { CRM_CONFIG: {} };
  require('../../js/sync.js');
  return global.window.CrmSync;
}
async function run(t) {
  const S = load();
  const R = S._rows;
  const db = { v: 1, customers: [{ id: 'a-1', name: 'A' }, { id: 'b', name: 'B' }], log: [], deleted: ['x'], orders_meta: null,
    quotes: [{ id: 'q1', price: 10 }], rfq_archive: [] };
  const rows = R.dbToRows(db);
  const list = Object.keys(rows).map(k => rows[k]);
  t.check('sync: arrays of objects become rows', list.filter(r => r.coll === 'customers').length === 2 && rows['quotes\u0001q1'].data.price === 10);
  t.check('sync: deleted list and orders_meta go to _meta rows', rows['_meta\u0001deleted'].data.value[0] === 'x' && '_meta\u0001orders_meta' in rows);
  const back = R.rowsToDb(list);
  t.check('sync: round trip keeps customers, quotes and deleted', back.customers.length === 2 && back.quotes[0].id === 'q1' && back.deleted[0] === 'x');
  t.check('sync: deleted rows are dropped on load', R.rowsToDb([{ coll: 'customers', id: 'a', data: { id: 'a' }, deleted: true }]).customers.length === 0);
  t.check('sync: hash changes when a row changes', R.hash('{"a":1}') !== R.hash('{"a":2}') && R.hash('x') === R.hash('x'));
  t.check('sync: off without config', S.enabled === false);
}
module.exports = run;
if (isNode && require.main === module) {
  let f = 0; run({ check: (n, ok) => { console.log((ok ? 'PASS ' : 'FAIL ') + n); if (!ok) f++; } }).then(() => process.exit(f ? 1 : 0));
}
