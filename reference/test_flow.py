"""在工程附件目录下运行 python -m unittest discover -s reference。"""
import unittest
from itertools import count

from flow import Actor, Flow


WEB, AI = Actor("lin", "web"), Actor("lin", "agent")
OTHER, HR = Actor("other", "web"), Actor("hr", "reviewer")
SPECIALIST = Actor("hr-02", "specialist")
C1, C2 = "cf_23", "cf_24"
FIRST, SECOND = "submit-relocation-01", "submit-relocation-02"
EXAMPLE = dict(renterName="林夏", address="青屿市松月路 18 号 302 室", leaseNo="ZL-2846",
               leaseStart="2026-06-01", leaseEnd="2027-05-31", leasePages="at_11",
               signedProof="at_12")


class FlowTests(unittest.TestCase):
    def setUp(self):
        self.seconds = 0
        ids = count(23)
        self.f = Flow("QY-0628-017", WEB.subject, now=lambda: self.seconds,
                      new_confirmation_id=lambda: f"cf_{next(ids)}")
        self.assertEqual((self.f.state, self.f.version), ("DRAFT", 1))

    def rejected(self, code, fn, *args):
        before = self.f.state, self.f.version, self.f.expires_at
        with self.assertRaisesRegex(ValueError, "^" + code + "$"):
            fn(*args)
        self.assertEqual((self.f.state, self.f.version, self.f.expires_at), before)

    def ready(self):
        self.assertEqual(self.f.edit(AI, 1, EXAMPLE), 2)
        self.assertEqual(self.f.precheck(AI, 2), {})
        self.assertEqual(self.f.prepare(AI, 2), 3)
        self.assertEqual((self.f.state, self.f.expires_at), ("AWAITING_CONFIRMATION", 600))
        self.assertEqual(self.f.confirmation_id, C1)

    def test_precheck(self):
        f = self.f
        self.assertEqual(len(f.precheck(WEB, 1)), 7)
        f.edit(AI, 1, {**EXAMPLE, "signedProof": "at_old"})
        self.assertEqual(f.precheck(AI, 2), {"signedProof": "LEASE_NO_MISMATCH"})
        self.assertEqual(f.version, 2)
        self.rejected("PRECHECK_REQUIRED", f.prepare, AI, 2)
        self.rejected("VERSION_CONFLICT", f.edit, WEB, 1, {"address": "新地址"})

    def test_partial_signature(self):
        f = self.f
        f.edit(AI, 1, {**EXAMPLE, "signedProof": "at_partial"})
        self.assertEqual(f.precheck(AI, 2), {"signedProof": "SIGNATURES_INCOMPLETE"})
        self.rejected("EXCEPTION_NOT_ALLOWED", f.manual_review, WEB, 2, "alternativeUnavailable")
        self.rejected("PRECHECK_REQUIRED", f.prepare, AI, 2)

    def escalate(self):
        f = self.f
        f.edit(AI, 1, {k: v for k, v in EXAMPLE.items() if k != "signedProof"})
        reason = "alternativeUnavailable"
        self.rejected("FIELD_NOT_ALLOWED", f.manual_review, AI, 2, reason)
        self.assertEqual(f.manual_review(WEB, 2, reason), 3)
        self.assertEqual(f.precheck(WEB, 3), {"signedProof": "MANUAL_REVIEW_REQUESTED"})
        f.prepare(WEB, 3)
        f.confirm(WEB, 4, FIRST, C1)
        self.assertFalse(f.needs_specialist)
        f.request_info(HR, 5, ["signedProof"])
        self.assertEqual(f.correction.state, "OPEN")
        self.assertTrue(f.reminders_enabled)
        self.assertEqual(f.precheck(AI, 6), {"signedProof": "MISSING"})
        f.manual_review(WEB, 6, reason)
        self.assertEqual(f.precheck(AI, 7), {"signedProof": "MANUAL_REVIEW_REQUESTED"})
        f.prepare(AI, 7)
        f.confirm(WEB, 8, SECOND, C2)
        self.assertTrue(f.needs_specialist)
        self.assertFalse(f.reminders_enabled)
        self.assertEqual(f.correction.state, "ESCALATED")
        self.assertEqual((f.state, f.version), ("SUBMITTED", 9))

    def test_manual_review(self):
        self.escalate()
        f = self.f
        self.rejected("CORRECTION_ESCALATED", f.request_info, HR, 9, ["signedProof"])
        self.rejected("CORRECTION_ESCALATED", f.request_info, HR, 9, ["address"])
        self.rejected("CORRECTION_ESCALATED", f.accept, HR, 9)
        self.assertEqual(f.confirm(WEB, 8, SECOND, C2).version, 9)
        self.assertEqual(f.correction.state, "ESCALATED")
        self.assertFalse(f.reminders_enabled)

    def test_specialist_closes_correction_before_review(self):
        self.escalate()
        f = self.f
        outcome = "已由专员核对替代材料"
        for actor in (WEB, AI, HR):
            self.rejected("FORBIDDEN", f.resolve_correction, actor, 9, outcome)
        self.rejected("INVALID_VALUE", f.resolve_correction, SPECIALIST, 9, "  ")
        self.assertEqual(f.resolve_correction(SPECIALIST, 9, outcome), 10)
        self.assertEqual((f.state, f.correction.state), ("SUBMITTED", "CLOSED"))
        self.assertEqual((f.correction.specialist, f.correction.resolution), ("hr-02", outcome))
        self.assertFalse(f.needs_specialist or f.reminders_enabled)
        self.rejected("INVALID_STATE", f.resolve_correction, SPECIALIST, 10, outcome)
        self.assertEqual(f.accept(HR, 10), 11)
        self.assertEqual(f.state, "ACCEPTED")

    def test_withdraw_during_escalation(self):
        self.escalate()
        f = self.f
        f.withdraw(WEB, 9)
        self.assertEqual((f.state, f.correction.state), ("WITHDRAWN", "CLOSED"))
        self.assertFalse(f.needs_specialist or f.reminders_enabled)
        self.rejected("INVALID_STATE", f.resolve_correction, SPECIALIST, 10, "已核对")

    def test_unknown_signatures_allow_review(self):
        f = self.f
        f.edit(AI, 1, {**EXAMPLE, "signedProof": "at_blurry"})
        self.assertEqual(f.precheck(AI, 2), {"signedProof": "REVIEW_REQUIRED"})
        f.prepare(AI, 2)
        f.confirm(WEB, 3, FIRST, C1)
        self.assertEqual(f.state, "SUBMITTED")
        self.assertFalse(f.needs_specialist)
        f.request_info(HR, 4, ["signedProof"])
        self.assertEqual(f.precheck(WEB, 5), {"signedProof": "REPLACEMENT_REQUIRED"})
        self.rejected("PRECHECK_REQUIRED", f.prepare, WEB, 5)

    def test_unknown_signatures_do_not_hide_blockers(self):
        f = self.f
        f.edit(AI, 1, {**EXAMPLE, "signedProof": "at_blurry", "leaseEnd": "2025-01-01"})
        self.assertEqual(f.precheck(AI, 2),
                         {"signedProof": "REVIEW_REQUIRED", "leaseEnd": "INVALID_RANGE"})
        self.rejected("PRECHECK_REQUIRED", f.prepare, WEB, 2)
        f.edit(WEB, 2, {"leaseEnd": EXAMPLE["leaseEnd"], "leaseNo": "ZL-1730"})
        self.assertEqual(f.precheck(WEB, 3)["signedProof"], "LEASE_NO_MISMATCH")
        self.rejected("PRECHECK_REQUIRED", f.prepare, AI, 3)

    def test_cancel_manual_review(self):
        f = self.f
        f.edit(AI, 1, {k: v for k, v in EXAMPLE.items() if k != "signedProof"})
        f.manual_review(WEB, 2, "alternativeUnavailable")
        f.precheck(WEB, 3)
        f.prepare(WEB, 3)
        self.rejected("FIELD_NOT_ALLOWED", f.manual_review, AI, 4, None)
        self.assertEqual(f.manual_review(WEB, 4, None), 5)
        self.rejected("CONFIRMATION_INVALIDATED", f.confirm, WEB, 4, FIRST, C1)
        self.assertEqual(f.precheck(WEB, 5), {"signedProof": "MISSING"})
        f.manual_review(WEB, 5, "alternativeUnavailable")
        f.edit(WEB, 6, {"signedProof": "at_12"})
        self.assertEqual(f.precheck(WEB, 7), {})

    def test_precheck_requires_editable(self):
        self.ready()
        f = self.f
        self.rejected("INVALID_STATE", f.precheck, WEB, 3)
        f.confirm(WEB, 3, FIRST, C1)
        self.rejected("INVALID_STATE", f.precheck, AI, 4)

    def test_approval_invalidated(self):
        self.ready()
        f = self.f
        self.assertEqual(f.edit(AI, 3, {"signedProof": "at_13"}), 4)
        self.assertEqual((f.state, f.expires_at), ("DRAFT", None))
        self.rejected("CONFIRMATION_INVALIDATED", f.confirm, WEB, 3, FIRST, C1)
        self.rejected("INVALID_STATE", f.confirm, WEB, 4, FIRST, C1)
        self.rejected("PRECHECK_REQUIRED", f.prepare, WEB, 4)
        f.precheck(WEB, 4)
        f.prepare(WEB, 4)
        f.edit(WEB, 5, {"address": "青屿市松月路 18 号 303 室"})
        self.assertEqual((f.version, f.state), (6, "DRAFT"))

    def test_expiry(self):
        self.ready()
        f = self.f
        self.seconds = 600
        with self.assertRaisesRegex(ValueError, "^CONFIRMATION_EXPIRED$"):
            f.confirm(WEB, 3, FIRST, C1)
        self.assertEqual((f.state, f.version, f.expires_at), ("DRAFT", 4, None))
        self.rejected("CONFIRMATION_EXPIRED", f.confirm, WEB, 3, FIRST, C1)
        self.rejected("PRECHECK_REQUIRED", f.prepare, WEB, 4)
        f.precheck(WEB, 4)
        self.assertEqual(f.prepare(WEB, 4), 5)
        self.seconds = 1199
        self.assertEqual(f.confirm(WEB, 5, SECOND, C2).version, 6)

    def test_correction_expiry(self):
        self.ready()
        f = self.f
        f.confirm(WEB, 3, FIRST, C1)
        f.request_info(HR, 4, ["signedProof"])
        f.edit(AI, 5, {"signedProof": "at_13"})
        f.precheck(AI, 6)
        f.prepare(AI, 6)
        self.seconds = 601
        f.tick()
        self.assertEqual((f.state, f.version, f.expires_at), ("NEEDS_INFO", 8, None))
        self.rejected("CONFIRMATION_EXPIRED", f.confirm, WEB, 7, SECOND, C2)
        self.rejected("FIELD_NOT_ALLOWED", f.edit, AI, 8, {"address": "X"})
        self.rejected("PRECHECK_REQUIRED", f.prepare, AI, 8)
        self.assertEqual(f.precheck(AI, 8), {})
        self.assertEqual(f.prepare(AI, 8), 9)

    def test_identity_and_retry(self):
        self.ready()
        f = self.f
        self.rejected("FORBIDDEN", f.precheck, OTHER, 3)
        self.rejected("FORBIDDEN", f.edit, OTHER, 3, {"address": "新地址"})
        self.rejected("FORBIDDEN", f.confirm, AI, 3, FIRST, C1)
        receipt = f.confirm(WEB, 3, FIRST, C1)
        self.assertEqual((f.state, f.version), ("SUBMITTED", 4))
        self.rejected("FORBIDDEN", f.accept, WEB, 4)
        for actor in (AI, OTHER, HR):
            self.rejected("FORBIDDEN", f.confirm, actor, 3, FIRST, C1)
        self.assertEqual(f.accept(HR, 4), 5)
        self.seconds = 700
        self.assertEqual(f.confirm(WEB, 3, FIRST, C1), receipt)
        self.assertEqual((f.state, f.version), ("ACCEPTED", 5))
        self.rejected("INVALID_STATE", f.withdraw, WEB, 5)

    def test_key_reuse_across_confirmation_paths(self):
        self.ready()
        f = self.f
        original = f.confirm(WEB, 3, FIRST, C1)
        f.request_info(HR, 4, ["signedProof"])
        f.edit(WEB, 5, {"signedProof": "at_13"})
        f.precheck(WEB, 6)
        f.prepare(AI, 6)
        self.assertEqual(f.confirmation_id, C2)
        updated = f.confirm(WEB, 7, FIRST, C2)
        self.assertEqual((original.version, updated.version), (4, 8))
        self.assertEqual(f.confirm(WEB, 3, FIRST, C1), original)
        self.assertEqual(f.confirm(WEB, 7, FIRST, C2), updated)
        self.assertEqual((f.state, f.version), ("SUBMITTED", 8))
        self.assertEqual(f.correction.state, "CLOSED")
        self.assertFalse(f.reminders_enabled)

    def test_conflict_requires_same_confirmation_and_key(self):
        self.ready()
        f = self.f
        original = f.confirm(WEB, 3, FIRST, C1)
        self.rejected("IDEMPOTENCY_CONFLICT", f.confirm, WEB, 4, FIRST, C1)
        self.rejected("CONFIRMATION_INVALIDATED", f.confirm, WEB, 3, SECOND, C1)
        self.assertEqual(f.confirm(WEB, 3, FIRST, C1), original)
        self.seconds = 86400
        self.rejected("CONFIRMATION_INVALIDATED", f.confirm, WEB, 3, FIRST, C1)

    def test_old_path_cannot_approve_new_version(self):
        self.ready()
        f = self.f
        f.edit(WEB, 3, {"signedProof": "at_13"})
        f.precheck(WEB, 4)
        f.prepare(AI, 4)
        self.rejected("CONFIRMATION_INVALIDATED", f.confirm, WEB, 5, FIRST, C1)
        self.assertEqual(f.confirm(WEB, 5, FIRST, C2).version, 6)

    def test_resubmit(self):
        self.ready()
        f = self.f
        original = f.confirm(WEB, 3, FIRST, C1)
        self.assertEqual(f.request_info(HR, 4, ["signedProof"]), 5)
        self.assertEqual(f.state, "NEEDS_INFO")
        self.rejected("PRECHECK_REQUIRED", f.prepare, WEB, 5)
        self.rejected("FIELD_NOT_ALLOWED", f.edit, AI, 5, {"signedProof": "at_13", "address": "X"})
        self.assertEqual(f.edit(AI, 5, {"signedProof": "at_13"}), 6)
        self.assertEqual(f.precheck(WEB, 6), {})
        self.assertEqual(f.prepare(AI, 6), 7)
        self.rejected("FIELD_NOT_ALLOWED", f.edit, WEB, 7, {"address": "X"})
        new = f.confirm(WEB, 7, SECOND, C2)
        self.assertEqual((new.case_id, new.version), (original.case_id, 8))
        self.assertEqual(f.confirm(WEB, 3, FIRST, C1), original)
        self.assertEqual(f.accept(HR, 8), 9)

    def test_withdrawal(self):
        self.ready()
        f = self.f
        self.rejected("FORBIDDEN", f.withdraw, AI, 3)
        self.assertEqual(f.withdraw(WEB, 3), 4)
        self.assertEqual(f.state, "WITHDRAWN")
        self.rejected("INVALID_STATE", f.edit, WEB, 4, {"address": "新地址"})
