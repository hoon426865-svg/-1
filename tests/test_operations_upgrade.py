import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('upgrade', ROOT / 'scripts/prepare-operations-upgrade.py')
upgrade = importlib.util.module_from_spec(spec)
spec.loader.exec_module(upgrade)


class OperationsUpgradeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.db = sqlite3.connect(':memory:')
        for file in upgrade.MIGRATIONS[:6]:
            self.db.executescript(file.read_text())
        self.db.executescript("""
            INSERT INTO users(id,login,password_hash,role,must_change) VALUES('admin','ADMIN','synthetic','admin',0);
            INSERT INTO employees(id,number,name,team,site_id) VALUES('e1','001','합성 직원','생산','site-1');
            INSERT INTO users(id,login,password_hash,role,employee_id,must_change) VALUES('u1','001','synthetic','employee','e1',0);
            INSERT INTO tasks(id,name) VALUES('t1','합성 작업');
            INSERT INTO production(id,employee_id,task_id,task_name,date,recorded_at,good,bad,request_key) VALUES('p1','e1','t1','합성 작업','2026-11-09','2026-11-09T01:00:00Z',8,1,'synthetic-request');
            INSERT INTO sessions(hash,user_id,csrf,expires) VALUES('synthetic-hash','u1','synthetic-csrf',99999999);
            INSERT INTO audit(id,actor_id,actor_login,occurred_at,action,target_id,reason) VALUES('a1','u1','001','2026-11-09T01:00:00Z','production','p1','합성 검사');
        """)

    def tearDown(self):
        self.db.close()
        self.temp.cleanup()

    def run_plan(self, name='check', **options):
        backup = self.root / (name + '.sql')
        backup.write_text('\n'.join(self.db.iterdump()))
        with contextlib.redirect_stdout(io.StringIO()):
            return upgrade.prepare(backup, self.root / name, **options)

    def apply_to_fixture(self, name):
        self.db.executescript((self.root / name / 'migration.sql').read_text())

    def test_stage_six_backfills_seven_through_twelve_preserving_existing_rows(self):
        before = {name: upgrade.digest(self.db, name) for name in ['users', 'employees', 'production', 'audit', 'sessions', 'worker_revision']}
        report = self.run_plan()
        self.assertEqual(report['pending_migrations'], upgrade.KNOWN_MIGRATIONS[6:])
        self.apply_to_fixture('check')
        self.assertEqual(before, {name: upgrade.digest(self.db, name) for name in before})
        with self.assertRaises(sqlite3.IntegrityError):
            self.db.execute('DELETE FROM audit')
        again = self.run_plan('again', expect_current=True)
        self.assertEqual(again['pending_migrations'], [])
        self.assertEqual((self.root / 'again/migration.sql').read_text(), '')

    def test_stage_seven_applies_remaining_migrations_and_tracks_them_atomically(self):
        self.db.executescript(upgrade.MIGRATIONS[6].read_text())
        self.db.executescript("CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP); INSERT INTO d1_migrations(name) VALUES('0007_test_data_reset.sql');")
        report = self.run_plan()
        self.assertEqual(report['pending_migrations'], upgrade.KNOWN_MIGRATIONS[7:])
        self.apply_to_fixture('check')
        self.assertEqual(self.db.execute('SELECT name FROM d1_migrations ORDER BY id').fetchall(), [(name,) for name in upgrade.KNOWN_MIGRATIONS[6:]])

    def test_stage_eight_preserves_populated_inventory_and_history_with_additive_column(self):
        for file in upgrade.MIGRATIONS[6:8]:
            self.db.executescript(file.read_text())
        self.db.executescript("""
            INSERT INTO ops_items(id,drawing,name,model,kind,unit,supplier,source,criteria,warnings) VALUES('part','GC9-PR-9001','합성 부품','TEST','part','EA','합성 공급자','합성 출처','외관','');
            INSERT INTO ops_lots(id,item_id,code,supplier,origin,received,balance,status,created_by,created_at) VALUES('lot','part','LOT-1','합성','receipt',12,10,'released','admin','2026-11-09T01:00:00Z');
            INSERT INTO ops_movements VALUES('m1','lot','receipt',12,'합성 입고','admin','2026-11-09T01:00:00Z');
            INSERT INTO ops_movements VALUES('m2','lot','issue',-2,'합성 출고','admin','2026-11-09T02:00:00Z');
            INSERT INTO ops_inspections VALUES('q1','lot','incoming',2,0,'pass','외관','이상 없음','합성 검사','{}','admin','2026-11-09T01:30:00Z');
            INSERT INTO ops_permissions(user_id,quality) VALUES('u1',1);
            INSERT INTO ops_requests VALUES('admin','synthetic-operations-request','{}','{}');
        """)
        tables = [r[0] for r in self.db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        original_columns = {name: upgrade.columns(self.db, name) for name in tables}
        before = {name: upgrade.digest(self.db, name, original_columns[name]) for name in tables}
        report = self.run_plan()
        self.assertEqual(report['pending_migrations'], upgrade.KNOWN_MIGRATIONS[8:])
        self.apply_to_fixture('check')
        self.assertEqual(before, {name: upgrade.digest(self.db, name, original_columns[name]) for name in tables})
        self.assertEqual(self.db.execute("SELECT checklist FROM ops_items WHERE id='part'").fetchone()[0], '[]')
        self.assertNotIn('checklist', report['table_columns']['ops_items'])
        self.assertEqual(self.db.execute('SELECT count(*) FROM ops_deliveries').fetchone()[0], 0)
        self.assertEqual(self.run_plan('again', expect_current=True)['pending_migrations'], [])

    def test_stages_nine_through_twelve_are_detected_individually(self):
        for file in upgrade.MIGRATIONS[6:9]:
            self.db.executescript(file.read_text())
        for stage in (9, 10, 11, 12):
            report = self.run_plan('stage-' + str(stage))
            self.assertEqual(report['detected_stage'], stage)
            self.assertEqual(report['pending_migrations'], upgrade.KNOWN_MIGRATIONS[stage:])
            if stage < 12:
                self.db.executescript(upgrade.MIGRATIONS[stage].read_text())
        self.assertEqual(self.run_plan('complete', expect_current=True)['pending_migrations'], [])

    def test_stage_eleven_adds_notices_without_changing_checklists_or_drafts(self):
        for file in upgrade.MIGRATIONS[6:11]:
            self.db.executescript(file.read_text())
        self.db.executescript("""
            INSERT INTO ops_items(id,drawing,name,model,kind,unit,supplier,source,criteria,warnings,checklist)
            VALUES('checked-part','GC9-PR-9002','합성 검사표 품목','TEST','part','EA','','','합성 기준','','[{"id":"visual","label":"합성 외관","criterion":"합성 기준","type":"check"}]');
            INSERT INTO form_drafts(user_id,kind,fields_json,version,updated_at,expires_at)
            VALUES('u1','work-request','{"reason":"보존할 합성 초안"}',3,'2026-12-01T01:00:00Z',9999999999999);
            INSERT INTO form_drafts(user_id,kind,fields_json,version,updated_at,expires_at)
            VALUES('admin','as-delivery',NULL,4,'2026-12-01T01:00:00Z',9999999999999);
        """)
        tables = [r[0] for r in self.db.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
        before = {name: upgrade.digest(self.db, name) for name in tables}
        report = self.run_plan('notice-upgrade')
        self.assertEqual(report['detected_stage'], 11)
        self.assertEqual(report['pending_migrations'], ['0012_notices.sql'])
        self.apply_to_fixture('notice-upgrade')
        self.assertEqual(before, {name: upgrade.digest(self.db, name) for name in tables})
        self.assertEqual(self.db.execute('SELECT count(*) FROM notices').fetchone()[0], 0)
        self.assertEqual(self.run_plan('notice-again', expect_current=True)['pending_migrations'], [])

    def test_stage_twelve_preserves_notice_status_dates_and_versions_on_repeat(self):
        for file in upgrade.MIGRATIONS[6:12]:
            self.db.executescript(file.read_text())
        for index, status in enumerate(('draft', 'published', 'archived'), 1):
            self.db.execute("""INSERT INTO notices(id,title,body,important,status,starts_on,ends_on,created_by,updated_by,created_at,updated_at,version)
                VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""", ('notice-'+str(index), '합성 '+status, "보존할 공지 내용 '\n두 번째 줄", index % 2,
                status, '2026-12-09', '2026-12-31', 'admin', 'admin', '2026-12-09T01:00:00Z', '2026-12-09T02:00:00Z', index))
        before = upgrade.digest(self.db, 'notices')
        report = self.run_plan('notice-current', expect_current=True)
        self.assertEqual(report['detected_stage'], 12)
        self.assertEqual(report['pending_migrations'], [])
        self.assertEqual(report['table_hashes']['notices'], before)
        self.apply_to_fixture('notice-current')
        self.assertEqual(upgrade.digest(self.db, 'notices'), before)

    def test_partial_notice_table_or_missing_protection_is_rejected(self):
        for file in upgrade.MIGRATIONS[6:11]:
            self.db.executescript(file.read_text())
        self.db.execute('CREATE TABLE notices(id TEXT PRIMARY KEY)')
        with self.assertRaisesRegex(ValueError, 'partially applied'):
            self.run_plan('partial-notices')
        self.db.execute('DROP TABLE notices')
        self.db.executescript(upgrade.MIGRATIONS[11].read_text())
        self.db.execute('DROP TRIGGER revision_notices_update')
        with self.assertRaisesRegex(ValueError, 'partially applied'):
            self.run_plan('missing-notice-trigger')

    def test_column_addition_does_not_report_false_live_item_changes(self):
        for file in upgrade.MIGRATIONS[6:9]:
            self.db.executescript(file.read_text())
        self.db.execute("INSERT INTO ops_items(id,drawing,name,model,kind,unit,supplier,source,criteria,warnings) VALUES('part','GC9-PR-9001','합성 부품','TEST','part','EA','','','','')")
        self.run_plan('before')
        self.apply_to_fixture('before')
        after = self.run_plan('after', expect_current=True, before_report=self.root / 'before/report.json')
        self.assertEqual(after['live_snapshot_changed_tables'], [])
        self.assertIn('checklist', after['table_columns']['ops_items'])
        self.db.execute("UPDATE ops_items SET name='변경된 합성 부품' WHERE id='part'")
        changed = self.run_plan('changed', expect_current=True, before_report=self.root / 'before/report.json')
        self.assertEqual(changed['live_snapshot_changed_tables'], ['ops_items'])

    def test_old_report_without_column_metadata_remains_comparable(self):
        for file in upgrade.MIGRATIONS[6:9]:
            self.db.executescript(file.read_text())
        self.db.execute("INSERT INTO ops_items(id,drawing,name,model,kind,unit,supplier,source,criteria,warnings) VALUES('part','GC9-PR-9001','합성 부품','TEST','part','EA','','','','')")
        old = self.run_plan('before')
        del old['table_columns']
        old_report = self.root / 'old-report.json'
        old_report.write_text(json.dumps(old))
        self.apply_to_fixture('before')
        after = self.run_plan('after', expect_current=True, before_report=old_report)
        self.assertEqual(after['live_snapshot_changed_tables'], [])

    def test_partial_drafts_schema_and_wrong_checklist_default_stop(self):
        for file in upgrade.MIGRATIONS[6:10]:
            self.db.executescript(file.read_text())
        # A partly applied next migration must never be treated as stage ten.
        latest_schema, _, _ = upgrade.reference_schemas()
        added_tables = [name for name, (kind, _) in latest_schema[11].items()
                        if kind == 'table' and name not in latest_schema[10]]
        self.assertTrue(added_tables)
        self.db.execute('CREATE TABLE ' + upgrade.identifier(added_tables[0]) + '(id TEXT PRIMARY KEY)')
        with self.assertRaisesRegex(ValueError, 'partially applied'):
            self.run_plan('partial-drafts')
        self.db.execute('DROP TABLE ' + upgrade.identifier(added_tables[0]))
        self.db.execute('ALTER TABLE ops_items DROP COLUMN checklist')
        self.db.execute("ALTER TABLE ops_items ADD COLUMN checklist TEXT NOT NULL DEFAULT '{}' ")
        with self.assertRaisesRegex(ValueError, 'partially applied'):
            self.run_plan('wrong-default')

    def test_migration_that_changes_existing_row_is_rejected(self):
        for file in upgrade.MIGRATIONS[6:9]:
            self.db.executescript(file.read_text())
        modified = self.root / upgrade.KNOWN_MIGRATIONS[9]
        modified.write_text(upgrade.MIGRATIONS[9].read_text() + "\nUPDATE employees SET name='변경된 이름';\n")
        migrations = list(upgrade.MIGRATIONS)
        migrations[9] = modified
        with patch.object(upgrade, 'MIGRATIONS', migrations):
            with self.assertRaisesRegex(ValueError, 'Migration changed existing data'):
                self.run_plan('changed-by-migration')
        self.assertFalse((self.root / 'changed-by-migration/migration.sql').exists())

    def test_partial_schema_and_disagreeing_ledger_stop(self):
        self.db.execute('CREATE TABLE ops_items(id TEXT PRIMARY KEY)')
        with self.assertRaisesRegex(ValueError, 'partially applied'):
            self.run_plan('partial')
        self.db.execute('DROP TABLE ops_items')
        self.db.executescript("CREATE TABLE d1_migrations(name TEXT UNIQUE); INSERT INTO d1_migrations VALUES('0008_operations.sql');")
        with self.assertRaisesRegex(ValueError, 'ledger disagrees'):
            self.run_plan('ledger')

    def test_missing_protection_trigger_stops(self):
        for file in upgrade.MIGRATIONS[6:]:
            self.db.executescript(file.read_text())
        self.db.execute('DROP TRIGGER ops_production_lock')
        with self.assertRaisesRegex(ValueError, 'partially applied'):
            self.run_plan()

    def test_foreign_key_corruption_stops_before_generating_sql(self):
        self.db.execute("UPDATE production SET employee_id='missing'")
        with self.assertRaisesRegex(ValueError, 'foreign key'):
            self.run_plan()
        self.assertFalse((self.root / 'check/migration.sql').exists())

    def test_snapshot_comparison_records_concurrent_changes_without_overwriting(self):
        self.run_plan('before')
        self.apply_to_fixture('before')
        self.db.execute("UPDATE employees SET name='새 합성 이름' WHERE id='e1'")
        after = self.run_plan('after', expect_current=True, before_report=self.root / 'before/report.json')
        self.assertEqual(after['live_snapshot_changed_tables'], ['employees'])
        self.assertEqual(self.db.execute("SELECT name FROM employees WHERE id='e1'").fetchone()[0], '새 합성 이름')

    def test_post_check_requires_complete_schema(self):
        with self.assertRaisesRegex(ValueError, 'Post-upgrade schema'):
            self.run_plan(expect_current=True)

    def test_export_identifier_quoting_is_accepted_but_changed_constraints_are_not(self):
        self.assertEqual(upgrade.canonical('CREATE TABLE ops_items(id TEXT);'), upgrade.canonical('CREATE TABLE IF NOT EXISTS "ops_items"("id" TEXT)'))
        self.assertNotEqual(upgrade.canonical("CHECK(status IN('pending','released'))"), upgrade.canonical("CHECK(status IN('pending','held'))"))


if __name__ == '__main__':
    unittest.main()
