"""安家补贴单据的内存演示。仅用虚构数据，不可用于生产。

Actor 代表服务端核验后的上下文，不能由客户端自报。单线程运行，无网络、
持久化、真实鉴权或文件处理。生产实现还须在同一事务中检查版本并保存回执。
"""
from dataclasses import dataclass
from datetime import date
from time import monotonic
from uuid import uuid4


@dataclass(frozen=True)
class Actor:
    subject: str
    channel: str  # web 本人网页，agent 已获委托的助手，reviewer 经办人，specialist 专员


@dataclass(frozen=True)
class Receipt:
    case_id: str
    version: int


@dataclass
class Correction:
    keys: frozenset
    state: str = "OPEN"
    specialist: str = ""
    resolution: str = ""


def require(condition, code):
    if not condition:
        raise ValueError(code)


FIELDS = frozenset("renterName address leaseNo leaseStart leaseEnd leasePages signedProof".split())
# 文件处理已完成。签署证明中的 True 表示已签完，False 表示未签完，None 表示无法判读。
FILES = {"leasePages": {"at_11": ("ZL-2846", None)},
         "signedProof": {"at_12": ("ZL-2846", True), "at_13": ("ZL-2846", True),
                         "at_old": ("ZL-1730", True), "at_partial": ("ZL-2846", False),
                         "at_blurry": ("ZL-2846", None)}}
WARNINGS = frozenset({"MANUAL_REVIEW_REQUESTED", "REVIEW_REQUIRED"})


class Flow:
    slug = "relocation"

    def __init__(self, case_id, applicant, now=monotonic, allow_manual=True, new_confirmation_id=uuid4):
        require(case_id and applicant, "INVALID_ID")
        self.case_id, self.applicant, self.now = case_id, applicant, now
        self.state, self.version = "DRAFT", 1
        self._data, self._receipts = {}, {}
        self._originals = {}
        self._checked, self._manual = None, False
        self.allow_manual = allow_manual
        self.correction = None
        self._new_confirmation_id = new_confirmation_id
        self.confirmation_id = None
        self._expired = set()
        self.expires_at = None

    @property
    def needs_specialist(self):
        return self.correction is not None and self.correction.state == "ESCALATED"

    @property
    def reminders_enabled(self):
        return (self.state == "NEEDS_INFO" and self.correction is not None
                and self.correction.state == "OPEN")

    def _owner(self, actor, web_only=False):
        channels = ("web",) if web_only else ("web", "agent")
        require(actor.subject == self.applicant and actor.channel in channels, "FORBIDDEN")

    def _editable_state(self):
        return "NEEDS_INFO" if self._originals else "DRAFT"

    def tick(self):
        # 模拟定时任务，业务操作前也检查一次。每条超时确认只回退一次。
        if self.expires_at is not None and self.now() >= self.expires_at:
            self._expired.add(self.confirmation_id)
            self._move(self._editable_state())

    def _check(self, expected, *states):
        self.tick()
        require(expected == self.version, "VERSION_CONFLICT")
        require(self.state in states, "INVALID_STATE")

    def _move(self, state, expiry=None):
        self.version += 1
        self._checked = None
        self.confirmation_id = None
        self.state, self.expires_at = state, expiry
        return self.version

    def edit(self, actor, expected, patch):
        self._owner(actor)
        self._check(expected, "DRAFT", "NEEDS_INFO", "AWAITING_CONFIRMATION")
        allowed = self._originals.keys() if self._originals else FIELDS
        require(isinstance(patch, dict) and patch and patch.keys() <= allowed, "FIELD_NOT_ALLOWED")
        require(all(isinstance(v, str) and v.strip() for v in patch.values()), "INVALID_VALUE")
        changed = {k for k, v in patch.items() if self._data.get(k) != v}
        require(changed, "NO_CHANGE")
        self._data.update(patch)
        if "signedProof" in patch:
            self._manual = False
        # 即使只换了一个附件，也要本人重新查看并确认。
        return self._move(self._editable_state())

    def manual_review(self, actor, expected, reason):
        self._owner(actor)
        require(actor.channel == "web", "FIELD_NOT_ALLOWED")
        self._check(expected, "DRAFT", "NEEDS_INFO", "AWAITING_CONFIRMATION")
        require(reason in (None, "alternativeUnavailable"), "INVALID_VALUE")
        if reason is not None:
            require(self.allow_manual and "signedProof" not in self._data and
                    (not self._originals or "signedProof" in self._originals), "EXCEPTION_NOT_ALLOWED")
        require(self._manual != (reason is not None), "NO_CHANGE")
        self._manual = reason is not None
        return self._move(self._editable_state())

    def precheck(self, actor, expected):
        self._owner(actor)
        self._check(expected, "DRAFT", "NEEDS_INFO")
        fields = self._data
        issues = {key: "REPLACEMENT_REQUIRED" for key, old in self._originals.items()
                  if fields.get(key) == old}
        issues.update({key: "MISSING" for key in FIELDS - fields.keys()})
        if self._manual and "signedProof" not in fields:
            issues["signedProof"] = "MANUAL_REVIEW_REQUESTED"
        for key, catalog in FILES.items():
            if key in fields:
                if fields[key] not in catalog:
                    issues[key] = "INVALID_ATTACHMENT"
                elif "leaseNo" in fields and catalog[fields[key]][0] != fields["leaseNo"]:
                    issues[key] = "LEASE_NO_MISMATCH"
                elif key == "signedProof":
                    signed = catalog[fields[key]][1]
                    if signed is False:
                        issues[key] = "SIGNATURES_INCOMPLETE"
                    elif signed is None:
                        # 模糊的旧文件如果未替换，仍须保留阻断项。
                        issues.setdefault(key, "REVIEW_REQUIRED")
        for key in ("leaseStart", "leaseEnd"):
            if key in fields:
                try:
                    require(date.fromisoformat(fields[key]).isoformat() == fields[key], "DATE")
                except ValueError:
                    issues[key] = "INVALID_DATE"
        if "leaseStart" not in issues and "leaseEnd" not in issues:
            if fields["leaseStart"] > fields["leaseEnd"]:
                issues["leaseEnd"] = "INVALID_RANGE"
        # 只记已检查的版本，不修改单据。人工核对是警告，其余问题阻止提交。
        ok = all(code in WARNINGS for code in issues.values())
        self._checked = self.version if ok else None
        return issues

    def prepare(self, actor, expected):
        self._owner(actor)
        self._check(expected, "DRAFT", "NEEDS_INFO")
        require(self._checked == expected, "PRECHECK_REQUIRED")
        confirmation_id = str(self._new_confirmation_id())
        self._move("AWAITING_CONFIRMATION", self.now() + 600)
        self.confirmation_id = confirmation_id
        return self.version

    def confirm(self, actor, expected, key, confirmation_id):
        # 幂等重试也须先验本人。此实例的机构、主体、网页客户端和方法固定。
        # 路径中的 confirmationId 独立于请求体中的预期版本。
        self._owner(actor, web_only=True)
        require(isinstance(confirmation_id, str) and confirmation_id, "INVALID_CONFIRMATION")
        require(isinstance(key, str) and 16 <= len(key) <= 128, "INVALID_KEY")
        scope = (confirmation_id, key)
        if scope in self._receipts and self.now() < self._receipts[scope][2]:
            version, receipt, _ = self._receipts[scope]
            require(expected == version, "IDEMPOTENCY_CONFLICT")
            return receipt
        self.tick()
        require(confirmation_id not in self._expired, "CONFIRMATION_EXPIRED")
        require(expected == self.version, "CONFIRMATION_INVALIDATED")
        require(self.state == "AWAITING_CONFIRMATION", "INVALID_STATE")
        require(confirmation_id == self.confirmation_id, "CONFIRMATION_INVALIDATED")
        if self.correction and self.correction.state == "OPEN":
            missing_again = self._manual and "signedProof" in self.correction.keys
            self.correction.state = "ESCALATED" if missing_again else "CLOSED"
        self._originals = {}
        receipt = Receipt(self.case_id, self._move("SUBMITTED"))
        self._receipts[scope] = (expected, receipt, self.now() + 86400)
        return receipt

    def _review(self, actor, expected):
        require(actor.channel == "reviewer" and actor.subject, "FORBIDDEN")
        self._check(expected, "SUBMITTED")
        require(not self.needs_specialist, "CORRECTION_ESCALATED")

    def request_info(self, actor, expected, targets):
        self._review(actor, expected)
        selected = frozenset(targets)
        require(selected and selected <= FIELDS, "FIELD_NOT_ALLOWED")
        if "signedProof" in selected:
            self._manual = False
        self.correction = Correction(selected)
        self._originals = {key: self._data.get(key) for key in selected}
        return self._move("NEEDS_INFO")

    def resolve_correction(self, actor, expected, resolution):
        # 内部专员处置。关闭补件记录后，仍由经办人决定是否收齐。
        require(actor.channel == "specialist" and actor.subject, "FORBIDDEN")
        self._check(expected, "SUBMITTED")
        require(self.needs_specialist, "INVALID_STATE")
        require(isinstance(resolution, str) and resolution.strip(), "INVALID_VALUE")
        self.correction.specialist = actor.subject
        self.correction.resolution = resolution.strip()
        self.correction.state = "CLOSED"
        return self._move("SUBMITTED")

    def accept(self, actor, expected):
        self._review(actor, expected)
        return self._move("ACCEPTED")

    def withdraw(self, actor, expected):
        self._owner(actor, web_only=True)
        self._check(expected, "DRAFT", "AWAITING_CONFIRMATION", "SUBMITTED", "NEEDS_INFO")
        if self.correction:
            self.correction.state = "CLOSED"
        return self._move("WITHDRAWN")
