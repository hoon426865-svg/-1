#!/usr/bin/env python3
"""Verify a private D1 SQL export against the frozen source manifest.
Verification imports into a NEW temporary SQLite file, never into the source.
Only matching hashes/counts and empty ephemeral tables yield verified.sql.
"""
import argparse, json, pathlib, sqlite3, tempfile, os, re
from importlib.machinery import SourceFileLoader
from contextlib import closing
module=SourceFileLoader('d1_export',str(pathlib.Path(__file__).with_name('export-sqlite-d1.py'))).load_module()

def trigger_tokens(sql):
    # Revision triggers contain identifiers and numbers only. Quoted export
    # identifiers/case/whitespace may differ, but their actual SQL must not.
    return [token[1:-1].lower() if token[0] in ('"','`','[') else token.lower()
            for token in re.findall(r'"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|\w+|[^\s]',sql)
            if token!=';']

def verify_revision_triggers(db):
    tables={r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    actual={name:trigger_tokens(sql) for name,sql in db.execute("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'revision_%'")}
    # Read the authoritative migrations instead of accepting one of several
    # historical trigger counts. Missing triggers cannot be masked by extras.
    expected,seen_tables,seen_triggers={},set(),set()
    with closing(sqlite3.connect(':memory:')) as reference:
        for index,file in enumerate(sorted((pathlib.Path(__file__).resolve().parent.parent/'migrations').glob('[0-9][0-9][0-9][0-9]_*.sql')),1):
            reference.executescript(file.read_text())
            current_tables={r[0] for r in reference.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            current_triggers={name:trigger_tokens(sql) for name,sql in reference.execute("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'revision_%'")}
            added_tables=current_tables-seen_tables
            if index<=2 or added_tables & tables:
                if not added_tables<=tables:
                    raise ValueError('Required migration tables are missing')
                expected.update({name:sql for name,sql in current_triggers.items() if name not in seen_triggers})
            seen_tables=current_tables
            seen_triggers=set(current_triggers)
    if not expected or any(actual.get(name)!=sql for name,sql in expected.items()):
        raise ValueError('Expected revision triggers missing or altered')

def verify(expected_path, export_path, output):
    expected=json.loads(pathlib.Path(expected_path).read_text())
    with tempfile.TemporaryDirectory(prefix='onwork-d1-verify-') as directory:
        with closing(sqlite3.connect(str(pathlib.Path(directory)/'verify.sqlite'))) as db:
            db.executescript(pathlib.Path(export_path).read_text())
            selected_columns=expected.get('table_columns')
            if selected_columns is not None and (not isinstance(selected_columns,dict) or set(selected_columns)!=set(expected['tables'])):
                raise ValueError('Source manifest columns are invalid')
            actual=module.manifest(db,list(expected['tables']),selected_columns)
            # Compatibility with already-created format-1 bundles, which did
            # not include column metadata, when the source predates 0010.
            if selected_columns is None and 'ops_items' in actual and actual['ops_items']!=expected['tables']['ops_items']:
                columns=[r[1] for r in db.execute('PRAGMA table_info(ops_items)')]
                if 'checklist' in columns:
                    actual['ops_items']=module.table_manifest(db,'ops_items',[c for c in columns if c!='checklist'])
            if actual!=expected['tables']:
                raise ValueError('D1 rows/content differ from source; keep maintenance mode and preserve both databases')
            for table in module.VOLATILE:
                if db.execute('SELECT count(*) FROM "'+table+'"').fetchone()[0]:
                    raise ValueError('Ephemeral credentials must not be migrated: '+table)
            for table, label in [('form_drafts','drafts'),('notices','notices')]:
                if table not in expected['tables'] and db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",(table,)).fetchone() and db.execute('SELECT 1 FROM "'+table+'" LIMIT 1').fetchone():
                    raise ValueError('Target contains '+label+' absent from the source')
            # Fresh legacy migration must not contain unexpected passkeys or
            # live enrollment/admin authorizations before service is enabled.
            for table in ['passkeys','passkey_challenges','passkey_used_tickets','passkey_invites','passkey_admin_challenges','passkey_account_state']:
                if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",(table,)).fetchone() and db.execute('SELECT count(*) FROM "'+table+'"').fetchone()[0]:
                    raise ValueError('Fresh migration contains unexpected authentication state: '+table)
            marker=db.execute('SELECT source_digest FROM worker_import WHERE id=1').fetchone()
            if not marker or marker[0]!=expected['source_sha256']:
                raise ValueError('Source snapshot marker mismatch')
            if db.execute('SELECT count(*) FROM worker_guard').fetchone()[0]:
                raise ValueError('Transaction guard is not empty')
            for table in ['test_reset_previews','test_reset_items','test_reset_guard']:
                if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",(table,)).fetchone() and db.execute('SELECT count(*) FROM "'+table+'"').fetchone()[0]:
                    raise ValueError('Reset confirmation state must not be migrated: '+table)
            verify_revision_triggers(db)
    os.umask(0o077)
    with open(output,'x') as f:
        f.write("UPDATE worker_import SET verified=1 WHERE id=1 AND source_digest='"+expected['source_sha256']+"';\n")
    print('D1 import verified: all persistent row counts AND contents match; sessions/tokens empty.')
    return True

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--manifest',required=True);p.add_argument('--d1-export',required=True);p.add_argument('--out',required=True)
    a=p.parse_args();verify(a.manifest,a.d1_export,a.out)
