"""Add private wildlife SOS records and opt-in.

Revision ID: 0012
Revises: 0011
"""
from alembic import op
import sqlalchemy as sa

revision = "0012"
down_revision = "0011"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("citizens", sa.Column("wildlife_sos_enabled", sa.Boolean(), nullable=False, server_default=sa.false()))
    op.create_table(
        "wildlife_sos",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("reference_code", sa.String(40), nullable=False, unique=True),
        sa.Column("citizen_id", sa.Integer(), sa.ForeignKey("citizens.id"), nullable=False),
        sa.Column("citizen_name", sa.String(120), nullable=False),
        sa.Column("contact_phone", sa.String(16), nullable=False),
        sa.Column("lat", sa.Float(), nullable=False),
        sa.Column("lon", sa.Float(), nullable=False),
        sa.Column("accuracy_m", sa.Float(), nullable=False),
        sa.Column("acquired_at", sa.DateTime(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("jurisdiction_id", sa.Integer(), sa.ForeignKey("jurisdictions.id")),
        sa.Column("status", sa.String(20), server_default="pending", nullable=False),
        sa.Column("acknowledged_by_id", sa.Integer(), sa.ForeignKey("users.id")),
        sa.Column("acknowledged_by", sa.String(120)),
        sa.Column("acknowledged_at", sa.DateTime()),
        sa.Column("acknowledgement_note", sa.Text()),
        sa.Column("resolved_by_id", sa.Integer(), sa.ForeignKey("users.id")),
        sa.Column("resolved_by", sa.String(120)),
        sa.Column("resolved_at", sa.DateTime()),
        sa.Column("resolution_note", sa.Text()),
        sa.CheckConstraint("status IN ('pending', 'acknowledged', 'resolved')", name="ck_wildlife_sos_status"),
    )
    op.create_index("ix_wildlife_sos_queue", "wildlife_sos", ["jurisdiction_id", "status", "created_at"])
    op.create_index("ix_wildlife_sos_citizen_time", "wildlife_sos", ["citizen_id", "created_at"])
    if op.get_bind().dialect.name == "postgresql":
        op.execute("REVOKE ALL ON wildlife_sos FROM PUBLIC")
        for role in ("anon", "authenticated", "service_role"):
            if op.get_bind().scalar(sa.text("SELECT 1 FROM pg_roles WHERE rolname = :role"), {"role": role}):
                op.execute(f"REVOKE ALL ON wildlife_sos FROM {role}")
        op.execute("ALTER TABLE wildlife_sos ENABLE ROW LEVEL SECURITY")
        op.execute("""
            CREATE POLICY wildlife_sos_runtime ON wildlife_sos
            TO PUBLIC USING (current_user NOT IN ('anon', 'authenticated', 'service_role'))
            WITH CHECK (current_user NOT IN ('anon', 'authenticated', 'service_role'))
        """)


def downgrade():
    op.drop_table("wildlife_sos")
    op.drop_column("citizens", "wildlife_sos_enabled")
