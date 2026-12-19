/*!
 * gh-counter.js — 用 GitHub Issue 当计数器的极简访问统计
 * 读取：GET /repos/{owner}/{repo}/issues/{n} 的 comments 数（无需登录）
 * 计数：POST /repos/{owner}/{repo}/issues/{n}/comments 追加一条 “+1”
 * 说明：写操作需要 token，token 在前端可见，务必使用只含 Issues 读写权限的
 *       fine-grained token，并只授权本仓库。
 */
(function () {
  'use strict';

  var CFG = {
    owner: 'luoshui0213',
    repo: 'luoshui0213.github.io',

    /* 计数用的 issue 标题。第一次用请手动建一个空 issue，标题与这里完全一致。 */
    issueTitle: '访问计数',

    /* 已知 issue 编号就填这里，填 0 则按标题自动查找 */
    issue: 0,

    /* fine-grained token（Issues: Read and write，仅本仓库）。
       留空 = 只显示访问量，不做 +1 上报。
       可直接填原文，也可填 base64 后的值。 */
    token: ''
  };

  var API = 'https://api.github.com';
  var LS_ISSUE = 'ghc_issue_' + CFG.owner + '_' + CFG.repo;
  var SS_SEEN = 'ghc_seen_' + location.pathname;
  var nfmt = function (n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); };

  function b64d(s) {
    try { return decodeURIComponent(escape(atob(s))); }
    catch (e) { try { return atob(s); } catch (e2) { return s; } }
  }

  var TOKEN = CFG.token || '';
  if (TOKEN) {
    var dec = b64d(TOKEN);
    if (/^(github_pat_|ghp_|gho_|github_token)/.test(dec)) TOKEN = dec;
  }

  function api(path, opt) {
    opt = opt || {};
    var headers = { 'Accept': 'application/vnd.github+json' };
    if (TOKEN) headers['Authorization'] = 'Bearer ' + TOKEN;
    if (opt.body) headers['Content-Type'] = 'application/json';
    return fetch(API + path, {
      method: opt.method || 'GET',
      headers: headers,
      body: opt.body ? JSON.stringify(opt.body) : undefined,
      cache: 'no-store',
      credentials: 'omit'
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    });
  }

  function render(n) {
    var els = document.querySelectorAll('[data-gh-counter]');
    for (var i = 0; i < els.length; i++) els[i].textContent = nfmt(n);
  }

  function cachedIssue() {
    if (CFG.issue) return Promise.resolve(CFG.issue);
    try {
      var c = JSON.parse(localStorage.getItem(LS_ISSUE) || 'null');
      if (c && c.n && Date.now() - c.t < 864e5) return Promise.resolve(c.n);
    } catch (e) {}
    return api('/repos/' + CFG.owner + '/' + CFG.repo + '/issues?state=all&per_page=100&sort=created&direction=desc')
      .then(function (list) {
        for (var i = 0; i < list.length; i++) {
          if (list[i].title === CFG.issueTitle) {
            try { localStorage.setItem(LS_ISSUE, JSON.stringify({ n: list[i].number, t: Date.now() })); } catch (e) {}
            return list[i].number;
          }
        }
        throw new Error('issue not found');
      });
  }

  function ping(num) {
    if (!TOKEN) return Promise.resolve(false);
    try { if (sessionStorage.getItem(SS_SEEN)) return Promise.resolve(false); } catch (e) {}
    if (/bot|crawler|spider|headless/i.test(navigator.userAgent)) return Promise.resolve(false);
    return api('/repos/' + CFG.owner + '/' + CFG.repo + '/issues/' + num + '/comments', {
      method: 'POST',
      body: { body: '+1 ' + location.pathname }
    }).then(function () {
      try { sessionStorage.setItem(SS_SEEN, '1'); } catch (e) {}
      return true;
    });
  }

  function boot() {
    if (location.protocol === 'file:') return;
    cachedIssue().then(function (num) {
      return api('/repos/' + CFG.owner + '/' + CFG.repo + '/issues/' + num)
        .then(function (iss) {
          var n = iss.comments || 0;
          render(n);
          return ping(num).then(function (added) { if (added) render(n + 1); });
        });
    }).catch(function () {
      /* 拿不到就保持占位符，不影响页面其它功能 */
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
