"""Types at the pluggable reader and public report boundaries."""
from __future__ import annotations

from dataclasses import dataclass, asdict
from typing import TYPE_CHECKING, Literal, Protocol, TypedDict

if TYPE_CHECKING:
    from .bpe_tokenizer import ByteLevelBpeTokenizer

Label = Literal["supported", "partial", "not_evidenced", "contradicted"]
LABELS = ("supported", "partial", "not_evidenced", "contradicted")
Policy = Literal["strict", "balanced"]


class Span(TypedDict):
    quote: str
    charStart: int
    charEnd: int


class ModelInfo(TypedDict, total=False):
    id: str
    version: str
    backend: str
    runtime: str
    sha256: str
    fallbackReason: str


class Calibration(TypedDict):
    temperature: float
    classBias: list[float]


@dataclass(frozen=True)
class ReaderInput:
    input_ids: list[int]
    resume_start: int
    membership: list[list[float]]


@dataclass(frozen=True)
class ReaderOutput:
    bio: list[list[float]]
    support: list[list[float]]
    evidence: list[list[float]]


class ReaderBackend(Protocol):
    tokenizer: ByteLevelBpeTokenizer
    max_tokens: int
    calibration: Calibration

    def load(self) -> None: ...
    def score(self, request: ReaderInput) -> ReaderOutput: ...
    def dispose(self) -> None: ...
    def get_info(self) -> ModelInfo: ...


@dataclass(frozen=True)
class Score:
    match_score: int
    verdict: str
    earned_points: float
    max_points: int
    required_supported: int
    required_total: int
    preferred_supported: int
    preferred_total: int
    mandatory_gaps: list[dict]

    def to_dict(self):
        return {
            "matchScore": self.match_score, "verdict": self.verdict,
            "earnedPoints": self.earned_points, "maxPoints": self.max_points,
            "requiredSupported": self.required_supported, "requiredTotal": self.required_total,
            "preferredSupported": self.preferred_supported, "preferredTotal": self.preferred_total,
            "mandatoryGaps": self.mandatory_gaps,
        }


@dataclass(frozen=True)
class Finding:
    reqId: str
    text: str
    necessity: str
    label: Label
    probabilities: dict[Label, float]
    confidence: str
    entropy: float
    evidenceSpans: list[dict]
    subSkills: list[dict]
    trace: dict
    duration: dict | None = None

    def to_dict(self):
        result = asdict(self)
        if self.duration is None:
            del result["duration"]
        return result


@dataclass(frozen=True)
class AuditReportV1:
    model: ModelInfo
    evaluation_date: str
    document_diagnostics: dict
    timeline: dict
    copy_audit: dict
    score: Score
    findings: list[Finding]

    def to_dict(self):
        return {
            "schemaVersion": "localats.audit.v1", "model": self.model,
            "evaluationDate": self.evaluation_date, "documentDiagnostics": self.document_diagnostics,
            "timeline": self.timeline, "copyAudit": self.copy_audit, "score": self.score.to_dict(),
            "findings": [finding.to_dict() for finding in self.findings],
        }
