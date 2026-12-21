/* Boot: runs last. Opens the page once every module has registered itself. Owned by A1. */
var crmSync = window.CrmSync ? window.CrmSync.ready() : Promise.resolve(null);
crmSync.then(function (info) {
  return App.boot().then(function (r) { if (window.CrmSync) window.CrmSync.afterBoot(info); return r; });
}).catch(function (e) {
  console.warn("Boot failed", e);
  document.body.dataset.ready = "1";
  App.notice("The page could not start: " + (e && e.message ? e.message : e), "error");
});
