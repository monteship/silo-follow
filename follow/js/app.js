'use strict';

function $(id) { return document.getElementById(id); }

function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
}

function toast(text, type) {
    var e = el('div', 'toast toast-' + (type || 'info'), text);
    $('toast-root').appendChild(e);
    requestAnimationFrame(function() { e.classList.add('toast-show'); });
    setTimeout(function() { e.remove(); }, 4000);
}

function api(path, body) {
    var opts = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
    return fetch('/plugins/follow/api/' + path, opts).then(function(r) {
        return r.json().then(function(d) {
            if (!r.ok) throw new Error(d.error || 'Error ' + r.status);
            return d;
        });
    });
}

function when(sec) {
    return new Date(sec * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

function stateText(s) {
    if (!s.hash) return 'Its torrent is added to Silo within 5 minutes';
    if (s.first) return 'Added to Silo, getting its file list'
        + (s.episodes.total && s.episodes.have >= s.episodes.total ? '; the season is complete, so it is not followed after that' : '');
    if (s.pending) return s.pending.state === 'idle'
        ? 'New version added; the old one goes away when nobody is watching it'
        : 'New version found, getting its file list';
    if (s.until) return 'Complete; followed until ' + when(s.until) + ' for late fixes';
    return s.updated ? 'Updated ' + when(s.updated) : 'No update yet, following since ' + when(s.added);
}

// "9 of 10 episodes", or a field for the total when the site does not say it
function episodes(s) {
    var e = s.episodes, box = el('p', 'hint eps');
    if (e.known) { box.textContent = (e.have ? e.have + ' of ' : '') + e.total + ' episodes'; return box; }
    if (!s.hash) return null;
    var input = el('input', 'input');
    input.type = 'number';
    input.min = 0;
    input.max = 9999;
    input.placeholder = '?';
    input.value = e.total || '';
    input.setAttribute('aria-label', 'Number of episodes in ' + (s.title || 'topic ' + s.topic));
    input.title = 'How many episodes there will be. Follow stops two weeks after the last one; empty = never';
    input.onchange = function() {
        act('total', { topic: s.topic, tracker: s.tracker, total: input.value }, input.value ? 'Saved' : 'Followed until you stop it');
    };
    box.append((e.have || 0) + ' of ', input, ' episodes');
    return box;
}

var sites = {}, waiting = '';     // the sites Follow knows, by id; names of the followed ones the helper reads

function showSites(d) {
    d.sites.forEach(function(s) { sites[s.id] = s; });
    var names = d.sites.map(function(s) { return s.name; });
    $('topic_tip').dataset.tip = "The series' page on " + names.join(', ').replace(/, ([^,]*)$/, ' or $1')
        + '. Silo gets its torrent, and every new version the uploader posts there.\n\n'
        + d.sites.filter(function(s) { return s.note; }).map(function(s) { return s.name + ': ' + s.note; }).join('\n');
}

function render(d) {
    showSites(d);
    var run = d.run, late = d.now - (run.tick || 0) > 1800;
    $('run').textContent = (run.ok ? 'Last check ' + when(run.ok) : 'Not checked yet')
        + (run.error ? ' · ' + run.error : '') + (late ? ' · the helper (silo-follow.timer) is not running' : '');
    var bad = !!run.error || late, read = d.sites.filter(function(t) {
        return t.read === 'page' && d.subs.some(function(s) { return s.tracker === t.id; });
    });
    read.forEach(function(t) {
        var error = run[t.id + '_error'], ok = run[t.id + '_ok'];
        $('run').textContent += ' · ' + t.name + ': ' + (error || (ok ? when(ok) : 'first check within 5 minutes'));
        bad = bad || !!error;
    });
    waiting = read.map(function(t) { return t.name; }).join(' and ');
    $('run').classList.toggle('bad', bad);

    var box = $('subs');
    box.textContent = '';
    if (!d.subs.length) box.appendChild(el('p', 'hint', 'None yet.'));
    d.subs.forEach(function(s) {
        var row = el('div', 'sub'), info = el('div');
        var a = el('a', '', s.title || 'Topic ' + s.topic);
        if (sites[s.tracker]) a.href = sites[s.tracker].page.replace('{id}', encodeURIComponent(s.topic));
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        info.appendChild(a);
        info.appendChild(el('p', 'hint', stateText(s)));
        var eps = episodes(s);
        if (eps) info.appendChild(eps);
        if (s.error) info.appendChild(el('p', 'hint bad', s.error));
        var stop = el('button', 'btn btn-secondary btn-sm', 'Stop');
        stop.onclick = function() { act('remove', { topic: s.topic, tracker: s.tracker }, 'No longer followed; the torrent stays'); };
        row.appendChild(info);
        row.appendChild(stop);
        box.appendChild(row);
    });

    var pick = $('hash'), chosen = pick.value;
    pick.textContent = '';
    var none = el('option', '', 'Get it from the link');
    none.value = '';
    pick.appendChild(none);
    d.torrents.filter(function(t) { return !t.followed; }).forEach(function(t) {
        var o = el('option', '', t.title);
        o.value = t.hash;
        pick.appendChild(o);
    });
    if (chosen) pick.value = chosen;
    $('hash_field').hidden = pick.options.length < 2;
}

var settingsLoaded = false, connectTimer = 0, logins = [];

// One block with user name and password per site that needs them
function showLogins(list) {
    if (logins.length) return;
    logins = list;
    list.forEach(function(l) {
        var block = $('login').content.cloneNode(true);
        block.querySelector('h3').textContent = l.name;
        block.querySelector('.state').id = l.id + '_state';
        block.querySelectorAll('.fields > div').forEach(function(field) {
            var input = field.querySelector('input');
            input.id = l.id + '_' + input.name;
            field.querySelector('label').htmlFor = input.id;
            if (input.name === 'user') field.querySelector('.info').dataset.tip = l.note;
        });
        block.querySelectorAll('.info').forEach(wireInfo);
        $('logins').appendChild(block);
    });
}
function fields(name) { return logins.map(function(l) { return l.id + '_' + name; }); }

function status(id, text, bad) {
    $(id).textContent = text || '';
    $(id).classList.toggle('bad', bad);
}

// fill: also put the saved values into the fields (not while the owner may be typing)
function showSettings(fill) {
    return api('settings').then(function(s) {
        showLogins(s.logins);
        $('settings').hidden = false;
        if (fill) {
            fields('user').concat('tg_chat').forEach(function(k) { $(k).value = s[k]; });
            $('tg_listen').checked = s.tg_listen;
            fields('pass').concat('tg_token').forEach(function(k) { $(k).value = ''; $(k).placeholder = s[k] ? 'Saved' : ''; });
        }
        logins.forEach(function(l) {
            var state = s[l.id + '_state'];
            status(l.id + '_state', { checking: 'Checking the login…', ok: '✓ Signed in', error: s[l.id + '_error'] }[state], state === 'error');
        });
        var connecting = s.tg_listen && !s.listen_error && !s.listen_bot, error = s.telegram_error || (s.tg_listen && s.listen_error);
        status('tg_state', error || (connecting ? 'Connecting…' : !s.tg_listen ? '' : '✓ @' + s.listen_bot
            + (s.listen_all ? '' : ' sees only /follow + link: see step 2 of the token')), !!error);
        clearTimeout(connectTimer);
        if (connecting) connectTimer = setTimeout(function() { showSettings(false).catch(function() {}); }, 3000);
    });
}

function refresh() {
    return api('list').then(function(d) {
        render(d);
        if (!d.owner) return;
        var first = !settingsLoaded;
        settingsLoaded = true;
        return showSettings(first);
    }).catch(function(e) { toast(e.message, 'error'); });
}

function act(path, body, done) {
    return api(path, body).then(function(d) {
        toast(typeof done === 'function' ? done(d) : done, 'success');
        return refresh().then(function() { return true; });
    }).catch(function(e) { toast(e.message, 'error'); return false; });
}

$('check').onclick = function() {
    act('check', {}, function(d) { return d.checked ? 'Checked' + (waiting ? '; ' + waiting + ' within 5 minutes' : '') : 'Checked less than a minute ago'; });
};
$('form').onsubmit = function(ev) {
    ev.preventDefault();
    var go = $('form').querySelector('[type=submit]');
    go.disabled = true;            // looking through a site's sections can take some seconds
    go.textContent = 'Looking…';
    act('add', { hash: $('hash').value, topic: $('topic').value, section: $('section').value }, 'Followed').then(function(ok) {
        go.disabled = false;
        go.textContent = 'Follow';
        if (ok) $('topic').value = '';
        askSection(!ok);
    });
};
// Asked for only after a topic was not found without it
function askSection(wanted) {
    var site = Object.values(sites).filter(function(s) { return s.section && new RegExp(s.hosts, 'i').test($('topic').value); })[0];
    $('section_field').hidden = !(wanted && site);
    if ($('section_field').hidden) { $('section').value = ''; return; }
    $('section_field').querySelector('label').textContent = site.name + ' section link';
    $('section').placeholder = site.section;
}
$('topic').oninput = function() { askSection(false); };
$('settings').onsubmit = function(ev) {
    ev.preventDefault();
    var body = {};
    fields('user').concat(fields('pass'), 'tg_token', 'tg_chat').forEach(function(k) { body[k] = $(k).value; });
    body.tg_listen = $('tg_listen').checked;
    api('settings', body).then(function() { toast('Saved', 'success'); return showSettings(true); })
        .catch(function(e) { toast(e.message, 'error'); });
};
$('tg_test').onclick = function() { act('settings/test', {}, 'Sent, look in Telegram'); };

// (i) next to a field: hover with a mouse, tap or press otherwise; Esc or a tap elsewhere closes it
var tipOwner = null, tipPinned = false;
function hideTip() {
    if (tipOwner) tipOwner.setAttribute('aria-expanded', 'false');
    tipOwner = null;
    tipPinned = false;
    $('tip').hidden = true;
}
function showTip(b) {
    hideTip();
    tipOwner = b;
    b.setAttribute('aria-expanded', 'true');
    var tip = $('tip'), r = b.getBoundingClientRect();
    tip.textContent = b.dataset.tip;
    tip.style.left = tip.style.top = '0';
    tip.hidden = false;
    var left = Math.max(12, Math.min(r.left - 8, document.documentElement.clientWidth - tip.offsetWidth - 12));
    var above = r.bottom + 4 + tip.offsetHeight > window.innerHeight && r.top - 4 - tip.offsetHeight > 0;
    tip.style.left = left + window.scrollX + 'px';
    tip.style.top = (above ? r.top - 4 - tip.offsetHeight : r.bottom + 4) + window.scrollY + 'px';
}
function wireInfo(b) {
    b.innerHTML = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="6.5"/><path d="M8 7.5v3.5M8 5v.01"/></svg>';
    b.setAttribute('aria-label', 'About: ' + b.parentNode.querySelector('label').textContent);
    b.setAttribute('aria-expanded', 'false');
    b.onclick = function(ev) {
        ev.stopPropagation();
        if (tipOwner === b && tipPinned) return hideTip();
        showTip(b);
        tipPinned = true;
    };
    b.onpointerenter = function(ev) { if (ev.pointerType === 'mouse' && !tipPinned) showTip(b); };
    b.onpointerleave = function(ev) { if (ev.pointerType === 'mouse' && !tipPinned) hideTip(); };
}
document.querySelectorAll('.info').forEach(wireInfo);
document.addEventListener('click', function(ev) { if (!$('tip').contains(ev.target)) hideTip(); });
document.addEventListener('keydown', function(ev) { if (ev.key === 'Escape') hideTip(); });
window.addEventListener('resize', hideTip);

refresh();
setInterval(function() { if (!$('subs').contains(document.activeElement)) refresh(); }, 60000);   // not while typing
