"""Printable authority records from persisted data and private evidence."""
from datetime import datetime
from threading import Lock
from html import escape
from io import BytesIO
from pathlib import Path
import re

from PIL import Image as PillowImage, ImageOps, UnidentifiedImageError
from fastapi import Response
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import CondPageBreak, Image, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from backend.models import utcnow
from backend.services.incident_lifecycle import report_location
from backend.services.media import PRIVATE_HEADERS, StorageUnavailable, local_evidence
from backend.services.serializers import iso, serialize_sighting
from geospatial.species import REPORT_ANIMALS, species_meta

ROOT = Path(__file__).resolve().parents[2]
FONT_DIR = ROOT / "mobile/assets/fonts"
LOGO = ROOT / "frontend/public/images/forest-guard-wordmark.png"
pdfmetrics.registerFont(TTFont("ForestBody", str(FONT_DIR / "Inter-Regular.ttf"), shapable=True))
pdfmetrics.registerFont(TTFont("ForestStrong", str(FONT_DIR / "Inter-Semibold.ttf"), shapable=True))
pdfmetrics.registerFont(TTFont("ForestHindi", str(ROOT / "backend/assets/fonts/NotoSansDevanagari-Regular.ttf"), shapable=True))

GREEN = colors.HexColor("#173A2A")
MUTED = colors.HexColor("#4D6357")
LINE = colors.HexColor("#D5E0D9")
INK = colors.HexColor("#243831")
PAPER = colors.HexColor("#F2F6F3")
PDF_RENDER_LOCK = Lock()
MARGIN = 42
BODY_WIDTH = A4[0] - 2 * MARGIN
DEVANAGARI = re.compile(r"([\u0900-\u097F\uA8E0-\uA8FF\u200C\u200D]+)")
CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")

LABELS = {
    "Wildlife report": "वन्यजीव रिपोर्ट",
    "Wildlife SOS": "वन्यजीव SOS",
    "Confidential authority record": "प्राधिकरण का गोपनीय रिकॉर्ड",
    "Report details": "रिपोर्ट का विवरण",
    "Emergency details": "आपातकालीन विवरण",
    "Reference": "संदर्भ संख्या",
    "Title": "शीर्षक",
    "Jurisdiction": "अधिकार क्षेत्र",
    "Central administration": "केंद्रीय प्रशासन",
    "Citizen name": "नागरिक का नाम",
    "Contact": "संपर्क",
    "Phone number": "फ़ोन नंबर",
    "Submitted": "जमा करने का समय",
    "Location": "स्थान",
    "Coordinates": "निर्देशांक",
    "Location accuracy": "स्थान की सटीकता",
    "Location acquired": "स्थान प्राप्त करने का समय",
    "Category": "श्रेणी",
    "Animal reported by citizen": "नागरिक द्वारा बताया गया वन्यजीव",
    "Description": "विवरण",
    "Description submitted as voice recording": "विवरण आवाज़ की रिकॉर्डिंग के रूप में जमा किया गया",
    "Audio duration": "ऑडियो की अवधि",
    "Voice evidence reference": "आवाज़ के साक्ष्य का संदर्भ",
    "Recorded on device": "डिवाइस पर दर्ज किया गया",
    "Activated": "सक्रिय किया गया",
    "Received by server": "सर्वर को प्राप्त हुआ",
    "Delayed SOS": "देरी से प्राप्त SOS",
    "Location from time of activation": "सक्रिय करने के समय का स्थान",
    "Emergency location unavailable": "आपातकालीन स्थान उपलब्ध नहीं है",
    "Recent GPS fix": "हाल की जीपीएस स्थिति",
    "Photographic evidence": "फ़ोटो साक्ष्य",
    "No photograph submitted": "कोई फ़ोटो जमा नहीं की गई",
    "Photograph currently unavailable": "फ़ोटो अभी उपलब्ध नहीं है",
    "Demonstration data": "प्रदर्शन के लिए तैयार डेटा",
    "Representative photograph for this simulation": "इस सिमुलेशन के लिए प्रतिनिधि फ़ोटो",
    "Photo credit": "फ़ोटो का श्रेय",
    "AI analysis": "एआई विश्लेषण",
    "Analysis processing ended": "विश्लेषण की प्रक्रिया समाप्त हुई",
    "Analysis status": "विश्लेषण की स्थिति",
    "Model-reported confidence": "मॉडल का विश्वास स्तर",
    "No animal detected": "किसी वन्यजीव की पहचान नहीं हुई",
    "No AI inference was run on the representative photograph": "प्रतिनिधि फ़ोटो पर एआई विश्लेषण नहीं किया गया",
    "Authority assessment": "प्राधिकरण का आकलन",
    "Verification status": "सत्यापन की स्थिति",
    "Incident status": "घटना की स्थिति",
    "Status": "स्थिति",
    "Final risk": "अंतिम जोखिम स्तर",
    "Assessment method": "आकलन का तरीका",
    "Automatic": "स्वचालित",
    "Manual": "मैन्युअल",
    "Manual override": "मैन्युअल बदलाव",
    "Alert generated": "अलर्ट जारी हुआ",
    "Alert acknowledged": "अलर्ट की प्राप्ति की पुष्टि हुई",
    "Alert assigned": "अलर्ट सौंपा गया",
    "Patrol responding": "गश्ती दल कार्रवाई कर रहा है",
    "Risk escalated": "जोखिम स्तर बढ़ाया गया",
    "Confirmed animal": "पुष्ट वन्यजीव",
    "Reviewing officer": "समीक्षा करने वाले अधिकारी",
    "Reason": "कारण",
    "Officer remarks": "अधिकारी की टिप्पणी",
    "Shared with citizen": "नागरिक को भेजी गई टिप्पणी",
    "Resolution": "समाधान",
    "Activity history": "गतिविधि इतिहास",
    "Report approved": "रिपोर्ट मंज़ूर हुई",
    "Report rejected": "रिपोर्ट अस्वीकृत हुई",
    "Report forwarded": "रिपोर्ट आगे भेजी गई",
    "SOS submitted": "SOS भेजा गया",
    "Acknowledged": "प्राप्ति की पुष्टि",
    "Resolved": "समाधान हुआ",
    "Awaiting acknowledgement": "प्राप्ति की पुष्टि लंबित",
    "Pending": "लंबित",
    "Under Work": "कार्रवाई जारी",
    "Verified": "सत्यापित",
    "Rejected": "अस्वीकृत",
    "Forwarded": "आगे भेजा गया",
    "Closed": "बंद",
    "Open": "खुला",
    "Dismissed": "खारिज",
    "Sighting": "वन्यजीव देखा गया",
    "Conflict": "मानव-वन्यजीव संघर्ष",
    "Crop damage": "फ़सल का नुकसान",
    "Livestock depredation": "पशुधन पर हमला",
    "Property damage": "संपत्ति का नुकसान",
    "Human injury": "मानव घायल",
    "Human fatality": "मानव मृत्यु",
    "Low": "कम",
    "Moderate": "मध्यम",
    "High": "उच्च",
    "No photo": "फ़ोटो नहीं",
    "Representative photo": "प्रतिनिधि फ़ोटो",
    "Queued": "कतार में",
    "Processing": "विश्लेषण जारी",
    "Completed": "पूरा",
    "Failed": "विफल",
    "Unavailable": "अनुपलब्ध",
    "Asian elephant": "एशियाई हाथी",
    "Bengal tiger": "बंगाल बाघ",
    "Indian leopard": "भारतीय तेंदुआ",
    "Sloth bear": "स्लॉथ भालू",
    "Wild boar": "जंगली सूअर",
    "Chital (spotted deer)": "चीतल (चित्तीदार हिरण)",
    "Unknown": "अज्ञात",
    "Other animal": "अन्य वन्यजीव",
    "Unknown animal": "अज्ञात वन्यजीव",
    "Generated": "पीडीएफ़ बनने का समय",
    "Page": "पृष्ठ",
}

STATES = {"under_work": "Under Work", "representative": "Representative photo", "no_photo": "No photo"}
REVIEWS = {"verified": "Report approved", "rejected": "Report rejected", "forwarded": "Report forwarded"}
ALERT_EVENTS = {
    "generated": "Alert generated", "acknowledged": "Alert acknowledged", "assigned": "Alert assigned",
    "responding": "Patrol responding", "escalated": "Risk escalated",
}
RISK_METHODS = {"automatic": "Automatic", "manual": "Manual", "override": "Manual override"}
SOS_EVENTS = {"submitted": "SOS submitted", "acknowledged": "Acknowledged", "resolved": "Resolved"}


def markup(value):
    clean = CONTROL_CHARS.sub("", str(value))
    parts = DEVANAGARI.split(clean)
    for index, part in enumerate(parts):
        parts[index] = escape(part).replace("\n", "<br/>")
        if index % 2:
            parts[index] = f'<font name="ForestHindi">{parts[index]}</font>'
    return "".join(parts)


def state_label(value):
    return STATES.get(value, value.replace("_", " ").capitalize()) if value else None


def species_label(value):
    if not value:
        return None
    return REPORT_ANIMALS.get(value, species_meta(value))["name"]


def timestamp(value):
    if isinstance(value, datetime):
        value = iso(value)
    return value.replace("T", " ").removesuffix("Z") + " UTC" if value else None


class IncidentDocument:
    def __init__(self, title, reference, lang):
        self.lang = lang
        self.title = self.t(title)
        self.reference = reference
        self.generated = timestamp(utcnow().replace(microsecond=0))
        self.story = []
        self.normal = ParagraphStyle("body", fontName="ForestBody", fontSize=10, leading=16,
                                     textColor=INK, spaceAfter=5, shaping=True)
        self.label_style = ParagraphStyle("label", parent=self.normal, fontName="ForestStrong", textColor=MUTED)
        self.section_style = ParagraphStyle("section", parent=self.normal, fontName="ForestStrong", fontSize=13,
                                            leading=19, spaceBefore=12, spaceAfter=6, textColor=GREEN, keepWithNext=True)
        title_style = ParagraphStyle("title", parent=self.section_style, fontSize=24, leading=32, spaceBefore=0)
        self.story.append(Paragraph(markup(self.title), title_style))
        self.narrative_heading = ParagraphStyle("narrative heading", parent=self.section_style, keepWithNext=False)

    def t(self, value):
        return LABELS.get(value, value) if self.lang == "hi" else value

    def heading(self, label):
        self.story.append(Paragraph(markup(self.t(label)), self.section_style))

    def text(self, value):
        self.story.append(Paragraph(markup(value), self.normal))

    def table(self, fields):
        rows = [
            [Paragraph(markup(self.t(label)), self.label_style), Paragraph(markup(value), self.normal)]
            for label, value in fields if value not in (None, "")
        ]
        if not rows:
            return
        table = Table(rows, colWidths=(145, BODY_WIDTH - 145), hAlign="LEFT", splitInRow=1)
        table.setStyle(TableStyle([
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("LEFTPADDING", (0, 0), (-1, -1), 9),
            ("RIGHTPADDING", (0, 0), (-1, -1), 9),
            ("TOPPADDING", (0, 0), (-1, -1), 6),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
            ("BACKGROUND", (0, 0), (0, -1), PAPER),
            ("LINEBELOW", (0, 0), (-1, -1), 0.4, LINE),
        ]))
        self.story.append(table)

    def event(self, label, at, officer=None, note=None, shared_note=None):
        self.table([(label, timestamp(at)), ("Reviewing officer", officer), ("Officer remarks", note),
                    ("Shared with citizen", shared_note if shared_note != note else None)])
        self.story.append(Spacer(1, 6))

    def evidence(self, reference):
        self.heading("Photographic evidence")
        if not reference:
            self.text(self.t("No photograph submitted"))
            return
        try:
            with local_evidence(reference) as path, PillowImage.open(path) as original:
                photo = ImageOps.exif_transpose(original).convert("RGB")
                photo.thumbnail((1400, 1400))
                encoded = BytesIO()
                photo.save(encoded, format="JPEG", quality=90)
                encoded.seek(0)
                scale = min(BODY_WIDTH / photo.width, 295 / photo.height, 1)
                self.story.append(Image(encoded, width=photo.width * scale, height=photo.height * scale, hAlign="LEFT"))
        except (StorageUnavailable, OSError, UnidentifiedImageError, PillowImage.DecompressionBombError):
            self.text(self.t("Photograph currently unavailable"))

    def decorate(self, canvas, document):
        width, height = document.pagesize
        canvas.setTitle(f"{self.title} | {self.reference}")
        canvas.setAuthor("Forest Guard AI")
        canvas.setFillColor(PAPER)
        canvas.rect(0, height - 78, width, 78, fill=1, stroke=0)
        canvas.setFillColor(GREEN)
        canvas.rect(0, height - 78, width, 3, fill=1, stroke=0)
        canvas.drawImage(str(LOGO), MARGIN, height - 60, width=160, height=42, mask="auto")
        footer = ParagraphStyle("footer", parent=self.normal, fontSize=8, leading=12)
        label = Paragraph(markup(f"{self.t('Confidential authority record')}  ·  {self.t('Page')} {canvas.getPageNumber()}"), footer)
        label.wrap(BODY_WIDTH, 18)
        label.drawOn(canvas, MARGIN, 31)
        label = Paragraph(markup(f"{self.t('Generated')}  {self.generated}"), footer)
        label.wrap(BODY_WIDTH, 18)
        label.drawOn(canvas, MARGIN, 18)
        canvas.setStrokeColor(LINE)
        canvas.line(MARGIN, 48, width - MARGIN, 48)

    def response(self):
        buffer = BytesIO()
        doc = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=MARGIN - 6, rightMargin=MARGIN - 6,
                                topMargin=94, bottomMargin=58, lang=self.lang)
        # ReportLab font subset and shaping state is shared by registered fonts.
        with PDF_RENDER_LOCK:
            doc.build(self.story, onFirstPage=self.decorate, onLaterPages=self.decorate)
        reference = re.sub(r"[^A-Za-z0-9-]", "-", self.reference)
        return Response(buffer.getvalue(), media_type="application/pdf", headers={
            **PRIVATE_HEADERS, "Content-Disposition": f'attachment; filename="Forest-Guard-{reference}.pdf"',
        })


def wildlife_report_pdf(report, jurisdiction, lang, alert_events=()):
    data = serialize_sighting(report)
    document = IncidentDocument("Wildlife report", report.reference_code, lang)
    t = document.t
    representative = report.analysis_status == "representative"
    if report.is_simulated or representative:
        document.text(t("Demonstration data"))
    point = report_location(report)
    document.heading("Report details")
    document.table([
        ("Reference", report.reference_code), ("Title", report.title),
        ("Jurisdiction", jurisdiction.name if jurisdiction else t("Central administration")),
        ("Citizen name", report.reporter_name), ("Contact", report.contact), ("Submitted", timestamp(report.created_at)),
        ("Recorded on device", timestamp(report.event_at)),
        ("Location", report.location_label or data["village_name"]),
        ("Coordinates", f"{point[0]:.6f}, {point[1]:.6f}" if point else None),
        ("Category", t(state_label(report.category))),
        ("Animal reported by citizen", t(species_label(report.species))),
    ])
    if report.description or report.audio_path:
        document.story.append(CondPageBreak(56))
        document.story.append(Paragraph(markup(t("Description")), document.narrative_heading))
        if report.audio_path:
            document.text(t("Description submitted as voice recording"))
            seconds = (report.audio_duration_ms + 999) // 1000
            document.table([("Audio duration", f"{seconds // 60}:{seconds % 60:02d}"),
                            ("Voice evidence reference", report.reference_code)])
        if report.description:
            document.text(report.description)
    document.evidence(report.image_path)
    if representative:
        document.text(t("Representative photograph for this simulation"))
        credit = data.get("evidence_credit")
        if credit:
            document.table([("Photo credit", f"{credit['artist']} · {credit['license']}")])
    document.heading("AI analysis")
    document.table([("Analysis status", t(state_label(report.analysis_status)))])
    if representative:
        document.text(t("No AI inference was run on the representative photograph"))
    elif report.analysis_status == "completed":
        detections = report.analysis_results or []
        for detection in detections:
            confidence = detection.get("confidence")
            name = t(species_label(detection.get("species"))) or t("Unknown")
            document.table([(name, f"{t('Model-reported confidence')} {confidence:.0%}"
                                      if isinstance(confidence, (int, float)) and 0 <= confidence <= 1
                                      else t("Unavailable"))])
        if not detections:
            document.text(t("No animal detected"))
    document.heading("Authority assessment")
    incident = report.incident
    risk = data["risk"] or {}
    reviewer = next((item for item in reversed(data["review_history"]) if item.get("status") in REVIEWS), {})
    document.table([
        ("Verification status", t(state_label(report.status))),
        ("Incident status", t(state_label(incident.status)) if incident else t("Unavailable")),
        ("Status", t(state_label(data["lifecycle_status"]))),
        ("Reviewing officer", reviewer.get("reviewer_name")),
        ("Confirmed animal", t(species_label(incident.species)) if incident else None),
        ("Final risk", t(state_label(incident.severity)) if incident else t("Unavailable")),
        ("Assessment method", t(RISK_METHODS.get(risk.get("assessment_method")))),
        ("Reason", risk.get("assessment_reason")),
    ])
    document.heading("Activity history")
    document.event("Submitted", report.created_at)
    activity = []
    if report.analysis_finished_at:
        activity.append((iso(report.analysis_finished_at), "Analysis processing ended", None, None, None))
    for review in data["review_history"]:
        label = REVIEWS.get(review.get("status"), state_label(review.get("status")) or "Authority assessment")
        activity.append((review.get("at"), label, review.get("reviewer_name"), review.get("note"), review.get("citizen_note")))
    for event in alert_events:
        if event.kind == "resolved" and incident and incident.resolved_at:
            continue
        label = ALERT_EVENTS.get(event.kind, state_label(event.kind))
        activity.append((iso(event.created_at), label, event.actor, event.note, None))
    if incident and incident.resolved_at:
        activity.append((iso(incident.resolved_at), "Resolved", incident.resolved_by,
                         incident.resolution_note, incident.citizen_resolution_note))
    for at, label, officer, note, shared_note in sorted(activity, key=lambda event: event[0] or ""):
        document.event(label, at, officer, note, shared_note)
    return document.response()


def wildlife_sos_pdf(data, lang):
    document = IncidentDocument("Wildlife SOS", data["reference_code"], lang)
    t = document.t
    document.heading("Emergency details")
    if data["delayed"]:
        document.text(t("Delayed SOS"))
    if data["lat"] is None:
        document.text(t("Emergency location unavailable"))
    elif data["location_source"] == "recent":
        document.text(t("Recent GPS fix"))
    elif data["location_stale"]:
        document.text(t("Location from time of activation"))
    document.table([
        ("Reference", data["reference_code"]), ("Jurisdiction", data["jurisdiction"] or t("Central administration")),
        ("Citizen name", data["citizen_name"]), ("Phone number", data["contact_phone"]),
        ("Activated", timestamp(data["event_at"])), ("Received by server", timestamp(data["submitted_at"])),
        ("Coordinates", f"{data['lat']:.6f}, {data['lon']:.6f}" if data["lat"] is not None else None),
        ("Location accuracy", f"±{data['accuracy_m']:g} m" if data["accuracy_m"] is not None else None),
        ("Location acquired", timestamp(data["acquired_at"])),
        ("Status", t("Awaiting acknowledgement" if data["status"] == "pending" else state_label(data["status"]))),
    ])
    document.heading("Activity history")
    for event in data["events"]:
        document.event(SOS_EVENTS[event["event"]], event["at"], event["officer"], event["note"])
    return document.response()
