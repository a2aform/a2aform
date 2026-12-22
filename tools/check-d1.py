#!/usr/bin/env python3
"""在空白内存 SQLite 上检查 D1 提案。无需网络、账户、迁移工具或第三方包。"""
from pathlib import Path
import sqlite3
import unittest

SCHEMA = Path(__file__).resolve().parents[1] / "design" / "d1" / "001-proposed.sql"


class D1Proposal(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.sql = self.db.execute
        self.sql("PRAGMA foreign_keys = ON")
        self.db.executescript(SCHEMA.read_text(encoding="utf-8"))
        for tenant in ("a", "b"):
            p = (tenant,)
            self.sql("INSERT INTO tenants(tenant_id, display_name) VALUES (?, '示例')", p)
            self.sql("INSERT INTO principals VALUES (?, 'owner', NULL)", p)
            self.sql("INSERT INTO forms(tenant_id,form_id,slug) VALUES (?, 'f', 'relocation')", p)
            self.sql("INSERT INTO form_versions VALUES (?, 'f', 3, '{}', 1)", p)
        self.sql("INSERT INTO principals VALUES ('a','other',NULL)")
        self.sql("INSERT INTO principals VALUES ('a','specialist',NULL)")
        self.sql("INSERT INTO form_roles VALUES ('a','f','other','REVIEWER')")
        self.sql("INSERT INTO form_roles VALUES ('a','f','specialist','REVIEWER')")
        self.sql("INSERT INTO form_roles VALUES ('a','f','owner','EDITOR')")
        for cid, owner in (("c", "owner"), ("second", "other")):
            self.sql("""INSERT INTO cases(tenant_id,case_id,form_id,form_version,applicant_id,
                     version,status,last_command_id,updated_at)
                     VALUES ('a',?,'f',3,?,5,'DRAFT',?,90)""", (cid, owner, "init-" + cid))
        self.sql("INSERT INTO prechecks VALUES ('a','c','pc',5,'snapshot',1,'[]',95)")
        self.sql("""INSERT INTO uploads VALUES ('a','c','file1','signedProof',
                 'a/c/file1','proof.pdf','application/pdf',123,'READY',85)""")
        self.sql("INSERT INTO case_files VALUES ('a','c','signedProof','file1','READY')")
        self.db.commit()

    def tearDown(self):
        self.assertEqual([], self.sql("PRAGMA foreign_key_check").fetchall())
        self.assertEqual("ok", self.sql("PRAGMA integrity_check").fetchone()[0])

    def reject(self, statement):
        with self.assertRaises(sqlite3.IntegrityError):
            with self.db:
                self.sql(statement)

    def prepare(self):
        with self.db:
            self.sql("""INSERT INTO confirmations VALUES
                ('a','c','cf','pc',5,'snapshot',1,6,'DRAFT','OPEN',100,700,NULL)""")
            self.sql("""UPDATE cases SET version=6,status='AWAITING_CONFIRMATION',
                last_command_id='prepare',updated_at=100 WHERE tenant_id='a' AND case_id='c'""")

    def approve(self, now=101, command="op1", user="owner"):
        # 仅演示已核验的本人会话进入数据层后的原子性。
        # Python 采用命名参数，Worker 应改为 D1 位置参数并一次性送入 DB.batch。
        values = dict(now=now, cmd=command, user=user)
        batch = [
            """UPDATE confirmations SET state='CONSUMED',consumed_by_command=:cmd
               WHERE tenant_id='a' AND case_id='c' AND confirmation_id='cf' AND state='OPEN'
               AND expires_at>:now AND awaiting_version=6 AND snapshot_ref='snapshot'""",
            """UPDATE cases SET status='SUBMITTED',version=7,last_command_id=:cmd,updated_at=:now
               WHERE tenant_id='a' AND case_id='c' AND version=6 AND status='AWAITING_CONFIRMATION'
               AND applicant_id=:user AND EXISTS (SELECT 1 FROM confirmations
               WHERE tenant_id='a' AND case_id='c' AND confirmation_id='cf' AND state='CONSUMED'
               AND consumed_by_command=:cmd)""",
            # 关键保护：前两条 UPDATE 任一未命中，新命令无法命中新版本，
            # 标量子查询产生 NULL，提交表的 NOT NULL 约束使整个事务失败。
            """INSERT INTO submissions VALUES ('a',
               (SELECT case_id FROM cases WHERE tenant_id='a' AND case_id='c' AND version=7
                AND status='SUBMITTED' AND last_command_id=:cmd),
               'r1',7,'cf',6,:cmd,'{"formVersion":3,"fields":{}}',:now)""",
            """INSERT INTO submission_files SELECT tenant_id,case_id,7,field_key,attachment_id,upload_state
               FROM case_files WHERE tenant_id='a' AND case_id='c'""",
            """INSERT INTO case_assignments VALUES ('a','c','f',
               (SELECT principal_id FROM principals WHERE tenant_id='a'
                AND principal_id='other' AND disabled_at IS NULL),'REVIEWER',7,:now)""",
            """INSERT INTO idempotency VALUES ('a',:user,'web','POST','/api/v1/confirmations/cf/approve',
               'confirm-00000001','req','c','{"receiptId":"r1","version":7}',:now,:now+86400)""",
            """INSERT INTO audit_events VALUES ('a',:cmd,'c',7,:user,'WEB','SUBMITTED',:now)""",
            """INSERT INTO outbox(tenant_id,event_id,case_id,version,kind,audience,next_attempt_at)
               VALUES ('a',:cmd,'c',7,'SUBMITTED','reviewers',:now)""",
        ]
        with self.db:
            for statement in batch:
                self.sql(statement, values)

    def count(self, table):
        return self.sql("SELECT count(*) FROM " + table).fetchone()[0]

    def reviewer_files(self, reviewer, tenant="a", version=7):
        # 读取原件时每次从请求者当前有权处理的正式版本起查，不能直接查草稿附件。
        return self.sql("""SELECT f.attachment_id FROM reviewer_submissions AS s
            JOIN submission_files AS f ON f.tenant_id=s.tenant_id AND f.case_id=s.case_id
              AND f.version=s.version
            WHERE s.tenant_id=? AND s.reviewer_id=? AND s.case_id='c' AND s.version=?""",
            (tenant, reviewer, version)).fetchall()

    def eligible_for_review(self, reviewer, version):
        return self.sql("""SELECT 1 FROM reviewer_submissions AS s
            JOIN cases AS c ON c.tenant_id=s.tenant_id AND c.case_id=s.case_id
            WHERE s.tenant_id='a' AND s.reviewer_id=? AND s.case_id='c' AND c.version=?
              AND s.review_status='SUBMITTED'
              AND NOT EXISTS (SELECT 1 FROM corrections AS x
                              WHERE x.tenant_id=s.tenant_id AND x.case_id=s.case_id
                                AND x.state<>'CLOSED')""", (reviewer, version)).fetchone() is not None

    def test_scope_and_version(self):
        self.reject("INSERT INTO forms(tenant_id,form_id,slug) VALUES ('a','g','relocation')")
        self.reject("INSERT INTO form_versions VALUES ('a','f',3,'{}',2)")
        self.reject("INSERT INTO tenant_hosts VALUES ('unverified.example','a','ACTIVE',NULL)")
        self.reject("INSERT INTO prechecks VALUES ('b','c','bad',5,'snapshot',1,'[]',90)")
        self.reject("INSERT INTO case_files VALUES ('a','second','signedProof','file1','READY')")
        self.reject("INSERT INTO case_files VALUES ('a','c','leasePages','file1','READY')")
        self.reject("UPDATE cases SET form_version=99 WHERE tenant_id='a' AND case_id='c'")

    def test_agent_case_owner(self):
        with self.db:
            self.sql("INSERT INTO agent_grants VALUES ('a','grant1','agent','owner','f','[]',300,NULL)")
            self.sql("INSERT INTO agent_tasks VALUES ('a','t1','ctx','grant1','c','owner','f','WORKING',100)")
        self.reject("INSERT INTO agent_tasks VALUES ('a','t2','ctx','grant1','second','owner','f','WORKING',100)")

    def test_upload_gate(self):
        self.reject("UPDATE uploads SET state='PURGE_PENDING' WHERE tenant_id='a' AND attachment_id='file1'")
        self.reject("UPDATE uploads SET size_bytes=10485761 WHERE tenant_id='a' AND attachment_id='file1'")
        with self.db:
            self.sql("""INSERT INTO uploads VALUES ('a','c','file2','signedProof',
                     'a/c/file2','scan.pdf','application/pdf',100,'QUARANTINED',95)""")
        self.reject("UPDATE case_files SET attachment_id='file2' WHERE tenant_id='a' AND case_id='c'")

    def test_bound_precheck(self):
        with self.db:
            self.sql("INSERT INTO prechecks VALUES ('a','c','bad',5,'snapshot',0,'[]',90)")
        insert = """INSERT INTO confirmations VALUES ('a','c','cf2','pc',5,
                    'snapshot',1,6,'DRAFT','OPEN',100,700,NULL)"""
        self.reject(insert.replace("'pc'", "'bad'"))
        self.reject(insert.replace("'snapshot'", "'other'"))
        self.reject(insert.replace("700", "701"))
        self.prepare()
        self.reject(insert)

    def test_no_match_rolls_back(self):
        self.prepare()
        for args in (dict(now=700), dict(user="other")):
            with self.assertRaises(sqlite3.IntegrityError):
                self.approve(**args)
            self.assertEqual("OPEN", self.sql("SELECT state FROM confirmations").fetchone()[0])
            self.assertEqual(0, self.count("submissions"))
        with self.db:
            self.sql("UPDATE cases SET version=7,last_command_id='edit' WHERE tenant_id='a' AND case_id='c'")
        with self.assertRaises(sqlite3.IntegrityError):
            self.approve()
        self.assertEqual(0, self.count("outbox"))
        self.assertEqual("OPEN", self.sql("SELECT state FROM confirmations").fetchone()[0])

    def test_late_failure_is_atomic(self):
        self.prepare()
        with self.db:
            self.sql("UPDATE principals SET disabled_at=99 WHERE tenant_id='a' AND principal_id='other'")
        with self.assertRaises(sqlite3.IntegrityError):
            self.approve()
        self.assertEqual("OPEN", self.sql("SELECT state FROM confirmations").fetchone()[0])
        self.assertEqual(0, self.count("submissions"))
        with self.db:
            self.sql("UPDATE principals SET disabled_at=NULL WHERE tenant_id='a' AND principal_id='other'")
            self.sql("""INSERT INTO outbox(tenant_id,event_id,case_id,version,kind,audience,next_attempt_at)
                     VALUES ('a','conflict','c',7,'SUBMITTED','reviewers',100)""")
        with self.assertRaises(sqlite3.IntegrityError):
            self.approve()
        self.assertEqual((6,"AWAITING_CONFIRMATION"), self.sql(
            "SELECT version,status FROM cases WHERE tenant_id='a' AND case_id='c'").fetchone())
        self.assertEqual("OPEN", self.sql("SELECT state FROM confirmations").fetchone()[0])
        for table in ("submissions","submission_files","case_assignments","idempotency","audit_events"):
            self.assertEqual(0, self.count(table))

    def test_reviewer_assignment(self):
        self.reject("INSERT INTO case_assignments VALUES ('a','c','f','other','REVIEWER',7,100)")
        self.prepare()
        self.approve()
        self.assertEqual([("file1",)], self.reviewer_files("other"))
        self.assertEqual([], self.reviewer_files("specialist"))
        self.assertEqual([], self.reviewer_files("other", tenant="b"))
        self.assertFalse(self.eligible_for_review("specialist", 7))
        self.assertTrue(self.eligible_for_review("other", 7))
        self.reject("UPDATE case_assignments SET reviewer_id='owner' WHERE tenant_id='a' AND case_id='c'")
        self.reject("UPDATE case_assignments SET case_id='second' WHERE tenant_id='a' AND case_id='c'")
        with self.db:
            self.sql("UPDATE case_assignments SET reviewer_id='specialist' WHERE tenant_id='a' AND case_id='c'")
        self.assertEqual([], self.reviewer_files("other"))
        self.assertEqual([("file1",)], self.reviewer_files("specialist"))

    def test_revoked_reviewer_has_no_access(self):
        self.prepare()
        self.approve()
        with self.db:
            self.sql("UPDATE principals SET disabled_at=110 WHERE tenant_id='a' AND principal_id='other'")
        self.assertEqual([], self.reviewer_files("other"))
        with self.db:
            self.sql("UPDATE principals SET disabled_at=NULL WHERE tenant_id='a' AND principal_id='other'")
            self.sql("DELETE FROM form_roles WHERE tenant_id='a' AND principal_id='other'")
        self.assertEqual(0, self.count("case_assignments"))
        self.assertEqual([], self.reviewer_files("other"))
        self.assertEqual(1, self.count("submissions"))

    def test_receipt_and_correction(self):
        self.prepare()
        self.approve()
        # 模拟两个应用请求同时未查到幂等记录。第二个请求失败后由服务层重读原回执。
        with self.assertRaises(sqlite3.IntegrityError):
            self.approve(command="op2")
        for table in ("submissions","submission_files","idempotency","audit_events","outbox"):
            self.assertEqual(1, self.count(table))
        self.assertEqual(86400, self.sql("SELECT expires_at-created_at FROM idempotency").fetchone()[0])
        self.reject("INSERT INTO idempotency SELECT * FROM idempotency")
        self.reject("INSERT INTO submissions VALUES ('a','second','r2',7,'cf',6,'op1','{}',102)")
        self.reject("""INSERT INTO corrections(tenant_id,case_id,correction_id,source_version,
                    keys_json,reason,reviewer_id,state,created_at) VALUES ('a','second','cr',7,
                    '["signedProof"]','请补清晰页','other','OPEN',102)""")
        with self.db:
            self.sql("""INSERT INTO corrections(tenant_id,case_id,correction_id,source_version,
                    keys_json,reason,reviewer_id,state,created_at) VALUES ('a','c','cr',7,
                    '["signedProof"]','请补清晰页','other','OPEN',102)""")
            self.sql("""UPDATE cases SET status='NEEDS_INFO',version=8,last_command_id='correct'
                    WHERE tenant_id='a' AND case_id='c' AND version=7""")
            self.sql("""INSERT INTO uploads VALUES ('a','c','file3','signedProof',
                     'a/c/file3','clear.pdf','application/pdf',321,'READY',103)""")
            self.sql("UPDATE case_files SET attachment_id='file3' WHERE tenant_id='a' AND case_id='c'")
            self.sql("UPDATE cases SET version=9,last_command_id='replace' WHERE tenant_id='a' AND case_id='c'")
        self.assertEqual("file1", self.sql("SELECT attachment_id FROM submission_files").fetchone()[0])
        self.assertEqual([("file1",)], self.reviewer_files("other"))
        self.assertEqual([], self.reviewer_files("other", version=9))
        self.reject("DELETE FROM uploads WHERE tenant_id='a' AND attachment_id='file1'")

    def escalate(self):
        # 聚焦再次无法补件的持久化结果，省略前端交互和第二次通知。
        with self.db:
            self.sql("DELETE FROM case_files WHERE tenant_id='a' AND case_id='c'")
            self.sql("""UPDATE cases SET manual_review_reason='alternativeUnavailable'
                        WHERE tenant_id='a' AND case_id='c'""")
            self.sql("""UPDATE prechecks SET issues_json='[{"code":"MANUAL_REVIEW_REQUESTED"}]'
                        WHERE tenant_id='a' AND precheck_id='pc'""")
        self.prepare()
        self.approve()
        with self.db:
            self.sql("""INSERT INTO corrections(tenant_id,case_id,correction_id,source_version,
                     keys_json,reason,reviewer_id,state,created_at)
                     VALUES ('a','c','cr',7,'["signedProof"]','请补证明','other','OPEN',102)""")
            self.sql("""UPDATE cases SET version=8,status='NEEDS_INFO',manual_review_reason=NULL
                     WHERE tenant_id='a' AND case_id='c'""")
            self.sql("""UPDATE cases SET version=9,manual_review_reason='alternativeUnavailable'
                     WHERE tenant_id='a' AND case_id='c'""")
            self.sql("""INSERT INTO prechecks VALUES ('a','c','pc2',9,'second',1,
                     '[{"code":"MANUAL_REVIEW_REQUESTED"}]',103)""")
            self.sql("""INSERT INTO confirmations VALUES ('a','c','cf2','pc2',9,'second',1,
                     10,'NEEDS_INFO','OPEN',103,703,NULL)""")
            self.sql("""UPDATE cases SET status='AWAITING_CONFIRMATION',version=10
                     WHERE tenant_id='a' AND case_id='c'""")
        with self.db:
            self.sql("""UPDATE confirmations SET state='CONSUMED',consumed_by_command='op2'
                     WHERE tenant_id='a' AND confirmation_id='cf2' AND state='OPEN'""")
            self.sql("""UPDATE cases SET status='SUBMITTED',version=11,last_command_id='op2'
                     WHERE tenant_id='a' AND case_id='c' AND version=10""")
            self.sql("""INSERT INTO submissions VALUES ('a','c','r2',11,'cf2',10,'op2',
                     '{"manualReviewReason":"alternativeUnavailable"}',104)""")
            self.sql("""UPDATE case_assignments SET reviewer_id='specialist',assigned_version=11,
                     assigned_at=104 WHERE tenant_id='a' AND case_id='c'""")
            self.sql("""UPDATE corrections SET state='ESCALATED',specialist_id='specialist',escalated_at=104
                     WHERE tenant_id='a' AND case_id='c' AND state='OPEN'""")

    def test_specialist_handoff(self):
        self.escalate()
        self.assertEqual(2, self.count("submissions"))
        self.assertEqual([("specialist",7),("specialist",11)], self.sql(
            """SELECT reviewer_id,version FROM reviewer_submissions WHERE tenant_id='a'
               AND case_id='c' ORDER BY version""").fetchall())
        self.assertFalse(self.eligible_for_review("specialist", 11))
        self.reject("""INSERT INTO corrections(tenant_id,case_id,correction_id,source_version,
                     keys_json,reason,reviewer_id,state,created_at)
                     VALUES ('a','c','cr2',11,'["signedProof"]','再次补件','other','OPEN',105)""")
        self.reject("""UPDATE corrections SET state='CLOSED',closed_at=105,closure_kind='RESUBMITTED'
                     WHERE tenant_id='a' AND correction_id='cr'""")
        self.reject("""UPDATE corrections SET state='CLOSED',closed_at=105,closure_kind='SPECIALIST_RESOLVED'
                     WHERE tenant_id='a' AND correction_id='cr'""")
        close = """UPDATE corrections SET state='CLOSED',closed_at=105,
                   closure_kind='SPECIALIST_RESOLVED',resolution_note='已人工核对替代证明'
                   WHERE tenant_id='a' AND case_id='c' AND state='ESCALATED' AND specialist_id=?1
                   AND EXISTS (SELECT 1 FROM reviewer_submissions s WHERE s.tenant_id='a'
                      AND s.case_id='c' AND s.reviewer_id=?1 AND s.version=11 AND s.review_status='SUBMITTED')"""
        with self.db:
            self.assertEqual(0, self.sql(close, ("other",)).rowcount)
            self.assertEqual(1, self.sql(close, ("specialist",)).rowcount)
            self.sql("""UPDATE cases SET version=12,last_command_id='resolution'
                     WHERE tenant_id='a' AND case_id='c' AND version=11""")
        self.assertFalse(self.eligible_for_review("other", 12))
        self.assertTrue(self.eligible_for_review("specialist", 12))
        self.assertEqual("SUBMITTED", self.sql(
            "SELECT status FROM cases WHERE tenant_id='a' AND case_id='c'").fetchone()[0])

    def test_withdrawn_escalation(self):
        self.escalate()
        with self.db:
            self.sql("""UPDATE corrections SET state='CLOSED',closed_at=105,closure_kind='WITHDRAWN'
                     WHERE tenant_id='a' AND case_id='c' AND state='ESCALATED'""")
            self.sql("""UPDATE cases SET version=12,status='WITHDRAWN',last_command_id='withdraw'
                     WHERE tenant_id='a' AND case_id='c' AND version=11""")
        self.assertEqual(0, self.count("reviewer_submissions"))
        self.assertEqual(2, self.count("submissions"))
        self.assertEqual(("specialist","WITHDRAWN"), self.sql(
            "SELECT specialist_id,closure_kind FROM corrections").fetchone())

    def test_notification_race(self):
        self.prepare()
        self.approve()
        self.reject("UPDATE outbox SET state='LEASED',lease_id='producer' WHERE tenant_id='a'")
        with self.db:
            self.sql("""UPDATE outbox SET state='LEASED',lease_id='producer',lease_until=200
                        WHERE tenant_id='a' AND event_id='op1' AND state='PENDING'""")
            # 消费者早于生产者回写，不能让过时的 QUEUED 覆盖 SENDING。
            self.sql("""UPDATE outbox SET state='SENDING',lease_id='sender',lease_until=230
                        WHERE tenant_id='a' AND event_id='op1' AND state IN ('LEASED','QUEUED')""")
            stale = self.sql("""UPDATE outbox SET state='QUEUED',lease_id=NULL,lease_until=NULL
                              WHERE tenant_id='a' AND event_id='op1' AND lease_id='producer'""")
            self.assertEqual(0, stale.rowcount)
            done = self.sql("""UPDATE outbox SET state='SENT',lease_id=NULL,lease_until=NULL
                             WHERE tenant_id='a' AND event_id='op1' AND lease_id='sender'""")
            self.assertEqual(1, done.rowcount)
        self.assertEqual("SENT", self.sql("SELECT state FROM outbox").fetchone()[0])


if __name__ == "__main__":
    unittest.main(verbosity=2)
