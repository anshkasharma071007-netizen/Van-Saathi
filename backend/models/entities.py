from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import (
    CheckConstraint,
    JSON,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    Index,
    String,
    Text,
    UniqueConstraint,
    false,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from backend.database.session import Base

DEMO_CAMERA_PREFIX = "DEMO-ST-"


def is_demo_camera_code(code: str | None) -> bool:
    return bool(code and code.startswith(DEMO_CAMERA_PREFIX))


def utcnow() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    email: Mapped[str] = mapped_column(String(180), unique=True, index=True)
    role: Mapped[str] = mapped_column(String(20), index=True)  # admin | range_officer | guard
    badge_id: Mapped[str | None] = mapped_column(String(40))
    password_hash: Mapped[str] = mapped_column(String(255))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    guard: Mapped["Guard | None"] = relationship(back_populates="user", uselist=False)


class Jurisdiction(Base):
    __tablename__ = "jurisdictions"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120), unique=True)
    priority: Mapped[int] = mapped_column(Integer, server_default="100")
    boundary: Mapped[dict] = mapped_column(JSON)
    is_demo: Mapped[bool] = mapped_column(Boolean, server_default=false())


class AuthorityJurisdiction(Base):
    __tablename__ = "authority_jurisdictions"

    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    jurisdiction_id: Mapped[int] = mapped_column(
        ForeignKey("jurisdictions.id", ondelete="CASCADE"), primary_key=True, index=True,
    )


class Village(Base):
    __tablename__ = "villages"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    code: Mapped[str] = mapped_column(String(20), unique=True)
    name: Mapped[str] = mapped_column(String(120), index=True)
    district: Mapped[str] = mapped_column(String(120), default="Seoni")
    lat: Mapped[float] = mapped_column(Float)
    lon: Mapped[float] = mapped_column(Float)
    population: Mapped[int] = mapped_column(Integer, default=0)
    households: Mapped[int] = mapped_column(Integer, default=0)
    boundary_geojson: Mapped[dict] = mapped_column(JSON)
    note: Mapped[str | None] = mapped_column(Text)
    risk_level: Mapped[str] = mapped_column(String(20), default="low")
    last_alert_at: Mapped[datetime | None] = mapped_column(DateTime)


class Citizen(Base):
    __tablename__ = "citizens"
    __table_args__ = (CheckConstraint("alert_radius_km IN (5, 10, 20, 25)", name="ck_citizen_alert_radius"),
                      Index("uq_citizens_login_email", "login_email", unique=True))

    id: Mapped[int] = mapped_column(primary_key=True)
    phone: Mapped[str | None] = mapped_column(String(16), unique=True)
    normalized_phone: Mapped[str | None] = mapped_column(String(13), index=True)
    name: Mapped[str] = mapped_column(String(120))
    email: Mapped[str | None] = mapped_column(String(254))
    login_email: Mapped[str | None] = mapped_column(String(254))
    email_verified_at: Mapped[datetime | None] = mapped_column(DateTime)
    contact_phone: Mapped[str | None] = mapped_column(String(16))
    wildlife_sos_enabled: Mapped[bool] = mapped_column(Boolean, server_default=false())
    location_label: Mapped[str | None] = mapped_column(String(250))
    alert_location_label: Mapped[str | None] = mapped_column(String(250))
    push_reports: Mapped[bool] = mapped_column(Boolean, server_default=false())
    push_nearby: Mapped[bool] = mapped_column(Boolean, server_default=false())
    push_proximity: Mapped[bool] = mapped_column(Boolean, server_default=false())
    push_proximity_foreground: Mapped[bool] = mapped_column(Boolean, server_default=false())
    push_proximity_saved: Mapped[bool] = mapped_column(Boolean, server_default=false())
    village_id: Mapped[int | None] = mapped_column(ForeignKey("villages.id"))
    lat: Mapped[float | None] = mapped_column(Float)
    lon: Mapped[float | None] = mapped_column(Float)

    alert_radius_km: Mapped[int] = mapped_column(Integer, server_default="25")
    alert_village_id: Mapped[int | None] = mapped_column(ForeignKey("villages.id", name="fk_citizen_alert_village"))
    alert_lat: Mapped[float | None] = mapped_column(Float)
    alert_lon: Mapped[float | None] = mapped_column(Float)

    village: Mapped[Village | None] = relationship(foreign_keys=[village_id])
    alert_village: Mapped[Village | None] = relationship(foreign_keys=[alert_village_id])


class CitizenSession(Base):
    __tablename__ = "citizen_sessions"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    citizen_id: Mapped[int] = mapped_column(ForeignKey("citizens.id", ondelete="CASCADE"), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    auth_method: Mapped[str] = mapped_column(String(8), server_default="legacy")

    citizen: Mapped[Citizen] = relationship()


class CitizenOtp(Base):
    __tablename__ = "citizen_otps"

    email_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    challenge: Mapped[str] = mapped_column(String(32))
    digest: Mapped[str | None] = mapped_column(String(64))
    expires_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    attempts: Mapped[int] = mapped_column(Integer)
    delivered: Mapped[bool] = mapped_column(Boolean)


class CitizenOtpLimit(Base):
    __tablename__ = "citizen_otp_limits"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    window_start: Mapped[datetime] = mapped_column(DateTime, index=True)
    count: Mapped[int] = mapped_column(Integer)


class CitizenPushDevice(Base):
    __tablename__ = "citizen_push_devices"

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    installation: Mapped[str] = mapped_column(String(36), unique=True)
    token: Mapped[str] = mapped_column(String(200), unique=True)
    session_hash: Mapped[str] = mapped_column(ForeignKey("citizen_sessions.token_hash", ondelete="CASCADE"), index=True)
    channel_version: Mapped[int] = mapped_column(Integer, server_default="0")
    language: Mapped[str] = mapped_column(String(2), server_default="en")


class CitizenPushDelivery(Base):
    __tablename__ = "citizen_push_deliveries"
    __table_args__ = (Index("ix_citizen_push_deliveries_due", "next_at"),)

    device_id: Mapped[str] = mapped_column(ForeignKey("citizen_push_devices.id", ondelete="CASCADE"), primary_key=True)
    event_key: Mapped[str] = mapped_column(String(50), primary_key=True)
    notification_id: Mapped[str] = mapped_column(String(36), unique=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    next_at: Mapped[datetime | None] = mapped_column(DateTime)
    ticket: Mapped[str | None] = mapped_column(String(100))
    attempts: Mapped[int] = mapped_column(Integer, default=0)


class Camera(Base):
    __tablename__ = "cameras"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    code: Mapped[str] = mapped_column(String(40), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(120))
    zone: Mapped[str] = mapped_column(String(80), index=True)
    lat: Mapped[float] = mapped_column(Float)
    lon: Mapped[float] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(20), default="online")  # online | maintenance | offline
    last_seen: Mapped[datetime | None] = mapped_column(DateTime)
    installed_on: Mapped[datetime | None] = mapped_column(DateTime)


class CameraUpload(Base):
    __tablename__ = "camera_uploads"

    id: Mapped[int] = mapped_column(primary_key=True)
    camera_id: Mapped[int] = mapped_column(ForeignKey("cameras.id"), index=True)
    image_path: Mapped[str] = mapped_column(String(255))
    annotated_path: Mapped[str | None] = mapped_column(String(255))


class Guard(Base):
    __tablename__ = "guards"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    badge_id: Mapped[str] = mapped_column(String(40), unique=True)
    name: Mapped[str] = mapped_column(String(120))
    phone: Mapped[str | None] = mapped_column(String(40))
    zone: Mapped[str] = mapped_column(String(80))
    lat: Mapped[float] = mapped_column(Float)
    lon: Mapped[float] = mapped_column(Float)
    status: Mapped[str] = mapped_column(String(30), default="available")  # available | on_patrol | off_duty
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))

    user: Mapped[User | None] = relationship(back_populates="guard")
    alerts: Mapped[list["Alert"]] = relationship(back_populates="assigned_guard")


class Detection(Base):
    __tablename__ = "detections"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    species: Mapped[str] = mapped_column(String(40), index=True)
    confidence: Mapped[float] = mapped_column(Float)
    species_confidence: Mapped[float | None] = mapped_column(Float)
    detector_confidence: Mapped[float | None] = mapped_column(Float)
    detected_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    camera_id: Mapped[int | None] = mapped_column(ForeignKey("cameras.id"))
    camera_code: Mapped[str | None] = mapped_column(String(40))
    zone: Mapped[str | None] = mapped_column(String(80))
    lat: Mapped[float] = mapped_column(Float, index=True)
    lon: Mapped[float] = mapped_column(Float, index=True)
    image_path: Mapped[str | None] = mapped_column(String(255))
    annotated_path: Mapped[str | None] = mapped_column(String(255))
    bbox: Mapped[list | None] = mapped_column(JSON)
    source_type: Mapped[str] = mapped_column(String(30), default="camera_trap")
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=True)
    track_id: Mapped[int | None] = mapped_column(ForeignKey("tracks.id"))
    risk_score: Mapped[float] = mapped_column(Float, default=0.0, index=True)
    risk_level: Mapped[str] = mapped_column(String(20), default="low", index=True)
    risk_basis: Mapped[str | None] = mapped_column(String(40))
    risk_components: Mapped[list | None] = mapped_column(JSON)
    nearest_village_id: Mapped[int | None] = mapped_column(ForeignKey("villages.id"))
    observed_distance_km: Mapped[float | None] = mapped_column(Float)
    notes: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    camera: Mapped[Camera | None] = relationship()
    track: Mapped["Track | None"] = relationship(back_populates="detections")
    nearest_village: Mapped[Village | None] = relationship()
    alerts: Mapped[list["Alert"]] = relationship(back_populates="detection")


class Track(Base):
    __tablename__ = "tracks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    species: Mapped[str] = mapped_column(String(40), index=True)
    started_at: Mapped[datetime] = mapped_column(DateTime)
    ended_at: Mapped[datetime] = mapped_column(DateTime)
    point_count: Mapped[int] = mapped_column(Integer, default=0)
    path_geojson: Mapped[dict] = mapped_column(JSON)
    distance_km: Mapped[float] = mapped_column(Float, default=0.0)
    direction: Mapped[str] = mapped_column(String(30), default="unknown")
    nearest_village_id: Mapped[int | None] = mapped_column(ForeignKey("villages.id"))
    confidence: Mapped[float] = mapped_column(Float, default=0.0)
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=True)
    method: Mapped[str] = mapped_column(
        String(120), default="Sequential camera detections (spatial-temporal association)"
    )

    detections: Mapped[list[Detection]] = relationship(back_populates="track")
    nearest_village: Mapped[Village | None] = relationship()


class Incident(Base):
    __tablename__ = "incidents"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    report_id: Mapped[int | None] = mapped_column(ForeignKey("sighting_reports.id"), unique=True)
    report_risk: Mapped[dict | None] = mapped_column(JSON)
    category: Mapped[str] = mapped_column(String(60), index=True)
    description: Mapped[str] = mapped_column(Text)
    lat: Mapped[float] = mapped_column(Float)
    lon: Mapped[float] = mapped_column(Float)
    village_id: Mapped[int | None] = mapped_column(ForeignKey("villages.id"))
    species: Mapped[str | None] = mapped_column(String(40))
    severity: Mapped[str] = mapped_column(String(20), default="moderate")
    status: Mapped[str] = mapped_column(String(20), default="open")  # open | verified | resolved | dismissed
    verified: Mapped[bool] = mapped_column(Boolean, default=False)
    reported_by: Mapped[str] = mapped_column(String(120), default="Forest department")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime)
    resolved_by: Mapped[str | None] = mapped_column(String(120))
    resolved_by_id: Mapped[int | None] = mapped_column(Integer)
    resolution_note: Mapped[str | None] = mapped_column(Text)
    citizen_resolution_note: Mapped[str | None] = mapped_column(Text)
    image_path: Mapped[str | None] = mapped_column(String(255))
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=True)
    is_public: Mapped[bool] = mapped_column(Boolean, default=False)

    village: Mapped[Village | None] = relationship()


class SightingReport(Base):
    __tablename__ = "sighting_reports"
    __table_args__ = (UniqueConstraint("citizen_id", "client_submission_id", name="uq_report_citizen_submission"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    reference_code: Mapped[str] = mapped_column(String(30), unique=True, index=True)
    citizen_id: Mapped[int | None] = mapped_column(ForeignKey("citizens.id"), index=True)
    jurisdiction_id: Mapped[int | None] = mapped_column(
        ForeignKey("jurisdictions.id", name="fk_report_jurisdiction"), index=True,
    )
    title: Mapped[str | None] = mapped_column(String(120))
    category: Mapped[str] = mapped_column(String(30), default="sighting")  # sighting | conflict
    species: Mapped[str] = mapped_column(String(40))
    description: Mapped[str] = mapped_column(Text)
    lat: Mapped[float | None] = mapped_column(Float)
    lon: Mapped[float | None] = mapped_column(Float)
    village_id: Mapped[int | None] = mapped_column(ForeignKey("villages.id"))
    reporter_name: Mapped[str] = mapped_column(String(120))
    contact: Mapped[str | None] = mapped_column(String(80))
    location_label: Mapped[str | None] = mapped_column(String(250))
    image_path: Mapped[str | None] = mapped_column(String(255))
    status: Mapped[str] = mapped_column(String(20), default="pending")  # pending | forwarded | closed
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=False)

    submission_key: Mapped[str | None] = mapped_column(String(36), unique=True)
    client_submission_id: Mapped[str | None] = mapped_column(String(36))
    submission_digest: Mapped[str | None] = mapped_column(String(64))
    event_at: Mapped[datetime | None] = mapped_column(DateTime)
    location_acquired_at: Mapped[datetime | None] = mapped_column(DateTime)
    location_accuracy_m: Mapped[float | None] = mapped_column(Float)
    audio_path: Mapped[str | None] = mapped_column(String(255))
    audio_content_type: Mapped[str | None] = mapped_column(String(32))
    audio_duration_ms: Mapped[int | None] = mapped_column(Integer)
    analysis_status: Mapped[str] = mapped_column(String(20), default="no_photo", server_default="no_photo", index=True)
    analysis_started_at: Mapped[datetime | None] = mapped_column(DateTime)
    analysis_finished_at: Mapped[datetime | None] = mapped_column(DateTime)
    analysis_results: Mapped[list | None] = mapped_column(JSON)
    review_history: Mapped[list | None] = mapped_column(JSON)
    incident: Mapped[Incident | None] = relationship()
    village: Mapped[Village | None] = relationship()


class ReportRead(Base):
    __tablename__ = "report_reads"

    report_id: Mapped[int] = mapped_column(ForeignKey("sighting_reports.id"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)


class CitizenNotification(Base):
    __tablename__ = "citizen_notifications"
    __table_args__ = (CheckConstraint(
        "event IN ('approved', 'rejected', 'resolved')", name="ck_citizen_notification_event"
    ),)

    report_id: Mapped[int] = mapped_column(ForeignKey("sighting_reports.id", ondelete="CASCADE"), primary_key=True)
    event: Mapped[str] = mapped_column(String(12), primary_key=True)
    citizen_id: Mapped[int] = mapped_column(ForeignKey("citizens.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    read_at: Mapped[datetime | None] = mapped_column(DateTime)


class AlertRead(Base):
    __tablename__ = "alert_reads"

    alert_id: Mapped[int] = mapped_column(ForeignKey("alerts.id", ondelete="CASCADE"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)


class Alert(Base):
    __tablename__ = "alerts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    incident_id: Mapped[int | None] = mapped_column(ForeignKey("incidents.id"), unique=True)
    detection_id: Mapped[int | None] = mapped_column(ForeignKey("detections.id"))
    species: Mapped[str] = mapped_column(String(40))
    severity: Mapped[str] = mapped_column(String(20), index=True)  # moderate | high
    score: Mapped[float] = mapped_column(Float)
    risk_basis: Mapped[str] = mapped_column(String(40), default="proximity")
    reason: Mapped[str] = mapped_column(Text)
    village_ids: Mapped[list] = mapped_column(JSON, default=list)
    radius_km: Mapped[float] = mapped_column(Float, default=3.5)
    status: Mapped[str] = mapped_column(String(20), default="active", index=True)
    priority_rank: Mapped[int] = mapped_column(Integer, default=3)
    assigned_guard_id: Mapped[int | None] = mapped_column(ForeignKey("guards.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow, index=True)
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime)
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime)
    public_summary: Mapped[str | None] = mapped_column(Text)
    public_lat: Mapped[float | None] = mapped_column(Float)
    public_lon: Mapped[float | None] = mapped_column(Float)
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=True)

    detection: Mapped[Detection | None] = relationship(back_populates="alerts")
    assigned_guard: Mapped[Guard | None] = relationship(back_populates="alerts")
    events: Mapped[list["AlertEvent"]] = relationship(
        back_populates="alert", cascade="all, delete-orphan", order_by="AlertEvent.created_at"
    )


class AlertEvent(Base):
    __tablename__ = "alert_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    alert_id: Mapped[int] = mapped_column(ForeignKey("alerts.id"), index=True)
    kind: Mapped[str] = mapped_column(String(30))
    note: Mapped[str] = mapped_column(Text)
    actor: Mapped[str] = mapped_column(String(120), default="System")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)

    alert: Mapped[Alert] = relationship(back_populates="events")


class RiskConfiguration(Base):
    __tablename__ = "risk_configuration"
    __table_args__ = (CheckConstraint("id = 1", name="ck_risk_configuration_singleton"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=False)
    settings: Mapped[dict] = mapped_column(JSON)


class CitizenProximityWarning(Base):
    __tablename__ = "citizen_proximity_warnings"
    __table_args__ = (Index("ix_citizen_proximity_warnings_incident", "incident_id"),)

    citizen_id: Mapped[int] = mapped_column(ForeignKey("citizens.id", ondelete="CASCADE"), primary_key=True)
    incident_id: Mapped[int] = mapped_column(ForeignKey("incidents.id", ondelete="CASCADE"), primary_key=True)
    severity_rank: Mapped[int]


class WildlifeSos(Base):
    __tablename__ = "wildlife_sos"
    __table_args__ = (
        CheckConstraint("status IN ('pending', 'acknowledged', 'resolved')", name="ck_wildlife_sos_status"),
        Index("ix_wildlife_sos_queue", "jurisdiction_id", "status", "created_at"),
        Index("ix_wildlife_sos_citizen_time", "citizen_id", "created_at"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    reference_code: Mapped[str] = mapped_column(String(40), unique=True)
    citizen_id: Mapped[int] = mapped_column(ForeignKey("citizens.id"))
    citizen_name: Mapped[str] = mapped_column(String(120))
    contact_phone: Mapped[str] = mapped_column(String(16))
    lat: Mapped[float | None] = mapped_column(Float)
    lon: Mapped[float | None] = mapped_column(Float)
    accuracy_m: Mapped[float | None] = mapped_column(Float)
    acquired_at: Mapped[datetime | None] = mapped_column(DateTime)
    event_at: Mapped[datetime | None] = mapped_column(DateTime)
    location_source: Mapped[str | None] = mapped_column(String(12))
    created_at: Mapped[datetime] = mapped_column(DateTime, default=utcnow)
    jurisdiction_id: Mapped[int | None] = mapped_column(ForeignKey("jurisdictions.id"))
    status: Mapped[str] = mapped_column(String(20), server_default="pending")
    acknowledged_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    acknowledged_by: Mapped[str | None] = mapped_column(String(120))
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime)
    acknowledgement_note: Mapped[str | None] = mapped_column(Text)
    resolved_by_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    resolved_by: Mapped[str | None] = mapped_column(String(120))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime)
    resolution_note: Mapped[str | None] = mapped_column(Text)

    jurisdiction: Mapped[Jurisdiction | None] = relationship()
