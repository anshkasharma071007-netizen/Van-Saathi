"""Store proximity consent, Android capabilities, and citizen-level warning deduplication.

Revision ID: 0011
Revises: 0010
"""

import sqlalchemy as sa
from alembic import op

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None


def upgrade():
    for name in ("push_proximity", "push_proximity_saved", "push_proximity_foreground"):
        op.add_column("citizens", sa.Column(name, sa.Boolean(), nullable=False, server_default=sa.false()))
    op.add_column("citizen_push_devices", sa.Column("channel_version", sa.Integer(), nullable=False, server_default="0"))
    op.add_column("citizen_push_devices", sa.Column("language", sa.String(2), nullable=False, server_default="en"))
    op.create_table(
        "citizen_proximity_warnings",
        sa.Column("citizen_id", sa.Integer(), sa.ForeignKey("citizens.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("incident_id", sa.Integer(), sa.ForeignKey("incidents.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("severity_rank", sa.Integer(), nullable=False),
    )
    op.create_index("ix_citizen_proximity_warnings_incident", "citizen_proximity_warnings", ["incident_id"])
    if op.get_bind().dialect.name == "postgresql":
        op.execute("REVOKE ALL ON citizen_proximity_warnings FROM PUBLIC")
        for role in ("anon", "authenticated", "service_role"):
            if op.get_bind().scalar(sa.text("SELECT 1 FROM pg_roles WHERE rolname = :role"), {"role": role}):
                op.execute(f"REVOKE ALL ON citizen_proximity_warnings FROM {role}")


def downgrade():
    op.drop_table("citizen_proximity_warnings")
    for name in ("language", "channel_version"):
        op.drop_column("citizen_push_devices", name)
    for name in ("push_proximity_foreground", "push_proximity_saved", "push_proximity"):
        op.drop_column("citizens", name)
