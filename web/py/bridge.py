"""Thin glue between the web UI and the unmodified upstream f*ck_data_brokers package.

Every function takes/returns JSON strings so the JavaScript side stays simple. All the real work
(profile checks, broker list, which law applies, letter wording, request tracking) is upstream code.
"""

import json
import os
import urllib.parse

os.environ.setdefault('FDB_HOME', '/home/pyodide/fdb')
os.makedirs(os.environ['FDB_HOME'], mode=0o700, exist_ok=True)

# Pyodide's in-browser filesystem has a single user (uid 0) but does not expose os.geteuid, which upstream
# uses to check that its data folder belongs to you. Report that single user so the check works as intended.
if not hasattr(os, 'geteuid'):
    os.geteuid = lambda: 0

from fuck_data_brokers import VERSION, errors, laws, pages, person, records, registry, replies, roster, storage, tracker  # noqa: E402


def _offline_fetch(url, known=None):
    # A browser page cannot open raw sockets, and the registries do not allow cross-site reads. Failing fast
    # makes upstream fall back to the broker lists shipped with it, exactly as it does when offline.
    raise OSError('No direct network access from the browser; using the bundled broker list.')


registry.fetch = _offline_fetch


def _ok(value=None):
    return json.dumps({'ok': True, 'value': value}, ensure_ascii=False)


def _fail(problem):
    return json.dumps({'ok': False, 'error': str(problem)}, ensure_ascii=False)


def _run(work, save=False):
    try:
        state = storage.load()
        value = work(state)
        if save:
            storage.save(state)
        return _ok(value)
    except errors.Oops as problem:
        return _fail(problem)
    except Exception as problem:  # surfaced to the UI instead of a silent failure
        return _fail(type(problem).__name__ + ': ' + str(problem))


def info():
    return _ok({'version': VERSION, 'places': [
        {'key': key, 'label': label, 'policy': laws.applicable(law) == 'policy' and key != 'other'}
        for key, (label, law) in laws.PLACES.items()
    ]})


def _summary(state):
    profile = state.get('profile')
    unsent = records.unsent(state) if profile else []
    return {
        'profile': profile,
        'law': laws.LAW_NAME.get(person.law_of(state)) if profile else None,
        'brokers_known': len(state['brokers']),
        'brokers_with_email': sum(1 for b in state['brokers'].values() if b.get('email')),
        'unsent': len(unsent),
        'status': tracker.status(state) if profile else None,
    }


def summary():
    return _run(_summary)


def save_profile(data):
    d = json.loads(data)

    def work(state):
        person.set_profile(state, d.get('name', ''), d.get('email', ''), d.get('city', ''), d.get('region', ''),
                           d.get('country', ''), d.get('place', ''), d.get('email2', ''), d.get('reply_only') is True)
        rewritten = tracker.redraft(state)
        return {'profile': state['profile'], 'lookup_emails': person.lookup_emails(state['profile']),
                'redrafted': len(rewritten or []), 'tip': person.DROP_TIP if state['profile']['place'] == 'california' else None}

    return _run(work, save=True)


def load_brokers():
    def work(state):
        person.need_profile(state)
        result = roster.load_brokers(state)
        return {**result, 'credit': registry.REGISTRY_CREDIT, **_summary(state)}

    return _run(work, save=True)


def write_letters(limit, match, everything):
    def work(state):
        person.need_profile(state)
        if not state['brokers']:
            roster.load_brokers(state)
        made = tracker.prepare(state, int(limit), match or '', everything=bool(everything))
        return {'written': len(made), **_summary(state)}

    return _run(work, save=True)


def queue():
    def work(state):
        profile = person.need_profile(state)
        items = []
        for item in records.unsent(state):
            request = state['requests'][item['ref']]
            broker = state['brokers'][request['broker']]
            sender = person.for_broker(profile, broker)['email']
            link, paste = pages.mail_link(item['to'], item['subject'], item['body'])
            items.append({**item, 'id': item['ref'] + ('' if item['label'] == 'request' else ':' + item['label']),
                          'sender': sender, 'mailto': link, 'mailto_paste': paste,
                          'mailto_full': pages.mailto(item['to'], item['subject'], item['body']),
                          'website': broker.get('website', ''), 'law': laws.LAW_NAME.get(request['law'], request['law'])})
        return items

    return _run(work)


def mark_sent(ids):
    return _run(lambda state: tracker.mark_sent(state, json.loads(ids)), save=True)


def skip(text):
    return _run(lambda state: roster.skip_brokers(state, text), save=True)


def export_state():
    try:
        return _ok(json.dumps(storage.load(), indent=1, ensure_ascii=False))
    except Exception as problem:
        return _fail(problem)


def import_state(text):
    def work(state):
        incoming = json.loads(text)
        if not isinstance(incoming, dict) or 'requests' not in incoming:
            raise errors.Oops('That file is not a saved state from this tool.')
        state.clear()
        state.update(incoming)
        return _summary(state)

    return _run(work, save=True)


def sent_requests():
    def work(state):
        person.need_profile(state)
        rows = []
        for ref, req in state['requests'].items():
            broker = state['brokers'].get(req['broker']) or {}
            rows.append({
                'ref': ref,
                'broker': broker.get('name', req['broker']),
                'email': broker.get('email', ''),
                'state': req.get('state', ''),
                'sent_at': req.get('sent_at', 0),
            })
        rows.sort(key=lambda r: (r['state'] == 'draft', r['broker'].lower()))
        return rows

    return _run(work)


def read_reply(ref, text):
    def work(state):
        result = replies.read_reply(state, ref or None, text or '')
        return {'result': result, **_summary(state)}

    return _run(work, save=True)


def form_pushback(ref, reason):
    def work(state):
        if reason == 'noid':
            out = tracker.form_demands_id(state, ref)
        else:
            out = tracker.form_problem(state, ref, reason)
        return {'result': out, **_summary(state)}

    return _run(work, save=True)


def reset():
    try:
        for name in ('state.json', 'state.bak'):
            path = storage.home() / name
            if path.exists():
                path.unlink()
        return _ok()
    except Exception as problem:
        return _fail(problem)
