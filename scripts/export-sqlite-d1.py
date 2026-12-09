#!/usr/bin/env python3
"""Online read-only snapshot -> private, exclusive D1 import bundle.
Never opens the source for writing, prints records, or overwrites a target.
Run during cutover after disabling writes in the old application.
"""
import argparse, hashlib, json, os, pathlib, sqlite3

PERSISTENT = ['schema_version','employees','tasks','users','attendance','production','overtime','audit','initial_setup','work_requests','work_request_history']
ATTENDANCE = ['attendance_policies','attendance_originals','attendance_adjustments','attendance_finalizations','test_reset_backups','ops_permissions','ops_items','ops_runs','ops_lots','ops_movements','ops_inspections','ops_requests','ops_deliveries','ops_delivery_inspections','form_drafts','notices']
VOLATILE = ['sessions','qr_challenges','qr_uses','deletion_confirmations','login_limits']

def table_manifest(db, table, selected_columns=None):
    columns = [r[1] for r in db.execute('PRAGMA table_info("'+table+'")')]
    if not columns:
        raise ValueError('Missing required table: '+table)
    if selected_columns is not None:
        if not isinstance(selected_columns,list) or not selected_columns or len(set(selected_columns))!=len(selected_columns) or any(not isinstance(c,str) or c not in columns for c in selected_columns):
            raise ValueError('Source columns are missing or invalid: '+table)
        extra=set(columns)-set(selected_columns)
        # The only supported additive source/target shape difference is the
        # checklist column introduced in 0010. It must retain its empty default.
        if extra and (table!='ops_items' or extra!={'checklist'} or db.execute("SELECT 1 FROM ops_items WHERE checklist!='[]' OR checklist IS NULL LIMIT 1").fetchone()):
            raise ValueError('Unexpected target-only column data: '+table)
        columns=selected_columns
    names=','.join('"'+c.replace('"','""')+'"' for c in columns)
    rows = list(db.execute('SELECT '+names+' FROM "'+table+'" ORDER BY '+names))
    payload = json.dumps([columns,rows],ensure_ascii=False,separators=(',',':')).encode()
    return {'rows':len(rows),'sha256':hashlib.sha256(payload).hexdigest()}

def manifest(db, selected=None, selected_columns=None):
    if db.execute('PRAGMA integrity_check').fetchone()[0] != 'ok' or list(db.execute('PRAGMA foreign_key_check')):
        raise ValueError('SQLite integrity/foreign key validation failed')
    if db.execute('SELECT MAX(version) FROM schema_version').fetchone()[0] != 1:
        raise ValueError('Unsupported source schema')
    for (stored,) in db.execute('SELECT password_hash FROM users'):
        import re
        if not re.fullmatch('[a-f0-9]{32}:[a-f0-9]{128}',stored):
            raise ValueError('Unsupported account hash; do not reset or weaken passwords')
    selected = selected or PERSISTENT + [t for t in ATTENDANCE if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",(t,)).fetchone()]
    return {table:table_manifest(db,table,selected_columns.get(table) if selected_columns else None) for table in selected}

def export(source, destination):
    source=pathlib.Path(source).resolve(strict=True)
    destination=pathlib.Path(destination).resolve()
    if source.stat().st_size == 0:
        raise ValueError('Empty source database')
    os.umask(0o077)
    destination.mkdir(mode=0o700,parents=True,exist_ok=False)
    snapshot=destination/'source-snapshot.sqlite'
    # The backup API includes committed WAL entries in a consistent snapshot.
    original=sqlite3.connect(source.as_uri()+'?mode=ro',uri=True)
    copy=sqlite3.connect(snapshot)
    try:
        original.backup(copy)
        tables=manifest(copy)
        site_ids=[r[0] for r in copy.execute('SELECT DISTINCT site_id FROM employees')]
        if len(site_ids)>1:
            raise ValueError('Multiple site IDs need an explicit migration mapping; records were not modified')
        digest=hashlib.sha256(snapshot.read_bytes()).hexdigest()
        table_columns={table:[r[1] for r in copy.execute('PRAGMA table_info("'+table+'")')] for table in tables}
        # Account-owned unfinished work (including expiry/tombstone versions)
        # is persistent business data; no session or authentication data is kept.
        report={'format':2,'source_sha256':digest,'tables':tables,'table_columns':table_columns,'excluded_ephemeral_tables':VOLATILE,'site_ids':site_ids}
        (destination/'manifest.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
        # The guard refuses nonempty destinations; never INSERT OR REPLACE.
        selected=list(tables)
        # Originals are imported before attendance: the capture trigger then
        # leaves the preserved raw punches intact. Policies are seeded by D1.
        for t in ['attendance_policies','attendance_originals']:
            if t in selected:
                selected.remove(t)
                selected.insert(selected.index('attendance'),t)
        guards=' AND '.join('(SELECT count(*)=0 FROM "'+t+'")' for t in selected if t not in ['schema_version','attendance_policies'])
        lines=['-- Private account/employee data: never commit/upload as a CI artifact.',
               'CREATE TABLE migration_empty_guard(ok INTEGER NOT NULL CHECK(ok=1));',
               'INSERT INTO migration_empty_guard SELECT '+guards+';',
               "INSERT INTO worker_import(id,source_digest,verified) VALUES(1,'"+digest+"',0);"]
        for table in selected:
            if table=='schema_version': continue
            columns=[r[1] for r in copy.execute('PRAGMA table_info("'+table+'")')]
            for row in copy.execute('SELECT * FROM "'+table+'"'):
                literals=[]
                for value in row:
                    if value is None: literals.append('NULL')
                    elif isinstance(value,(int,float)): literals.append(str(value))
                    elif isinstance(value,bytes): literals.append("X'"+value.hex()+"'")
                    else:
                        if '\x00' in value: raise ValueError('NUL text requires a separate import encoding')
                        literals.append("'"+value.replace("'","''")+"'")
                verb='INSERT OR IGNORE' if table=='attendance_policies' else 'INSERT'
                lines.append(verb+' INTO "'+table+'"('+','.join('"'+c+'"' for c in columns)+') VALUES('+','.join(literals)+');')
        lines.append('DROP TABLE migration_empty_guard;')
        (destination/'import.sql').write_text('\n'.join(lines)+'\n')
        os.chmod(snapshot,0o600)
        print('Private migration bundle created; integrity verified; ephemeral credentials excluded.')
    finally:
        original.close();copy.close()
    return report

if __name__=='__main__':
    p=argparse.ArgumentParser();p.add_argument('--source',required=True);p.add_argument('--out',required=True)
    args=p.parse_args();export(args.source,args.out)
