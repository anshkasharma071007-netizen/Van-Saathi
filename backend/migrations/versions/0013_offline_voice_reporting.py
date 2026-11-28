"""Persist offline submission timing and private voice evidence.

Revision ID: 0013
Revises: 0012
"""
from alembic import op
import sqlalchemy as sa

revision = "0013"
down_revision = "0012"
branch_labels = None
depends_on = None


def upgrade():
    with op.batch_alter_table("sighting_reports") as batch:
        batch.add_column(sa.Column("client_submission_id", sa.String(36)))
        batch.add_column(sa.Column("event_at", sa.DateTime()))
        batch.add_column(sa.Column("location_acquired_at", sa.DateTime()))
        batch.add_column(sa.Column("location_accuracy_m", sa.Float()))
        batch.add_column(sa.Column("audio_path", sa.String(255)))
        batch.add_column(sa.Column("audio_content_type", sa.String(32)))
        batch.add_column(sa.Column("audio_duration_ms", sa.Integer()))
        batch.create_unique_constraint("uq_report_citizen_submission", ["citizen_id", "client_submission_id"])
    with op.batch_alter_table("wildlife_sos") as batch:
        batch.add_column(sa.Column("event_at", sa.DateTime()))
        batch.add_column(sa.Column("location_source", sa.String(12)))
        for column in ("lat", "lon", "accuracy_m", "acquired_at"):
            batch.alter_column(column, nullable=True)


def downgrade():
    # A fabricated emergency location would be unsafe. An owner must retain 0013
    # while any locationless SOS record exists.
    if op.get_bind().scalar(sa.text("SELECT count(*) FROM wildlife_sos WHERE lat IS NULL")):
        raise RuntimeError("Cannot downgrade while Wildlife SOS records have no location.")
    with op.batch_alter_table("wildlife_sos") as batch:
        for column in ("lat", "lon", "accuracy_m", "acquired_at"):
            batch.alter_column(column, nullable=False)
        batch.drop_column("location_source")
        batch.drop_column("event_at")
    with op.batch_alter_table("sighting_reports") as batch:
        batch.drop_constraint("uq_report_citizen_submission", type_="unique")
        for column in ("audio_duration_ms", "audio_content_type", "audio_path", "location_accuracy_m",
                       "location_acquired_at", "event_at", "client_submission_id"):
            batch.drop_column(column)
